/**
 * Docs, Slides, Studio-adjacent and Drive lifecycle audit.
 * Uses real sessions, rendered server-action forms, API routes and PostgreSQL.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/docs-drive-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const STORAGE = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Docs Drive Audit ${suffix}`;
const slideTitle = `${marker} deck`;
const fileName = `${marker}.txt`.replace(/\s+/g, "-");
const tokens = {
  teacher: `dd-teacher-${suffix}`,
  student: `dd-student-${suffix}`,
  parent: `dd-parent-${suffix}`,
  admin: `dd-admin-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function postFile(path, role, form, file, fields = {}) {
  if (!form) throw new Error(`No upload form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (key !== "file") fd.append(key, String(value));
  }
  fd.append("file", file);
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}
async function del(bucket, key) {
  if (!STORAGE || !SERVICE || !key) return;
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  await fetch(`${STORAGE}/storage/v1/object/${bucket}/${encoded}`, {
    method: "DELETE", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
  }).catch(() => {});
}

let docId = "";
let copyDocId = "";
let deckId = "";
let copyDeckId = "";
let fileId = "";
const started = new Date().toISOString();
try {
  const fixtures = await pool.query("SELECT id, school_id FROM users WHERE id = ANY($1)", [["u-teacher", "u-student", "u-parent", "u-admin"]]);
  const byId = new Map(fixtures.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-parent", "u-admin"]) if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  const expires = new Date(Date.now() + 3600000).toISOString();
  for (const [token, userId] of [[tokens.teacher, "u-teacher"], [tokens.student, "u-student"], [tokens.parent, "u-parent"], [tokens.admin, "u-admin"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)", [token, userId, expires]);
  }

  // Docs lifecycle
  const docsPage = await get("/docs");
  check("teacher opens Docs with the create form", docsPage.status === 200 && docsPage.text.includes("New document"), String(docsPage.status));
  const createDocForm = findForm(docsPage.text, ["title", "template", "visibility"], "Create document");
  const createdDoc = await post("/docs", "teacher", createDocForm, { title: marker, template: "blank", visibility: "private", class_id: "" });
  const doc = await one("SELECT * FROM docs WHERE title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", marker);
  docId = doc?.id || "";
  check("document create persists a private owner record", [302, 303, 307].includes(createdDoc.status) && doc?.visibility === "private" && doc?.school_id === "s-northfield", `${createdDoc.status}`);
  check("document create writes a first revision", !!(await one("SELECT 1 FROM doc_revisions WHERE doc_id = $1", docId)));

  const docPage = await get(`/docs/${docId}`);
  check("document page renders the editor and owner controls", docPage.status === 200 && docPage.text.includes(marker) && docPage.text.includes("Document content"));
  const editRes = await fetch(`${BASE}/api/docs/${docId}`, {
    method: "PUT",
    headers: headers("teacher", { Origin: BASE, "Content-Type": "application/json" }),
    body: JSON.stringify({ title: `${marker} edited`, content: `<p>${marker} body</p>`, snapshot: true }),
  });
  const edited = await one("SELECT title, content FROM docs WHERE id = $1", docId);
  check("document autosave endpoint updates title and content", editRes.status === 200 && edited?.title === `${marker} edited` && edited?.content.includes(`${marker} body`), String(editRes.status));
  const xssPut = await fetch(`${BASE}/api/docs/${docId}`, {
    method: "PUT",
    headers: headers("teacher", { Origin: BASE, "Content-Type": "application/json" }),
    body: JSON.stringify({ content: `<p>${marker} body A &amp; B &lt; 3 &gt; 1</p><a href="https://example.test/?a=1&amp;b=2">link</a><script>window.__xss=1</script><svg onload="window.__xss=2"></svg><img src=x onerror="window.__xss=3"><a href="javascript:alert(1)">bad</a><p>trailing</p><svg>unclosed <strong>tail</strong>` }),
  });
  const xssRow = await one("SELECT content FROM docs WHERE id = $1", docId);
  const xssContent = String(xssRow?.content || "");
  check(
    "document save strips active markup with an allowlist",
    xssPut.status === 200 &&
      xssContent.includes(`${marker} body`) &&
      !/<script|onload|onerror|javascript:|<svg/i.test(xssContent) &&
      xssContent.includes("A &amp; B") &&
      xssContent.includes("&lt; 3 &gt; 1") &&
      xssContent.includes('href="https://example.test/?a=1&amp;b=2"') &&
      !xssContent.includes("&amp;amp;") &&
      xssContent.includes("trailing") &&
      xssContent.includes("<strong>tail</strong>"),
    `${xssPut.status} ${xssContent.slice(0, 240)}`
  );
  const xssAgain = await fetch(`${BASE}/api/docs/${docId}`, {
    method: "PUT",
    headers: headers("teacher", { Origin: BASE, "Content-Type": "application/json" }),
    body: JSON.stringify({ content: xssContent }),
  });
  const stableRow = await one("SELECT content FROM docs WHERE id = $1", docId);
  check("document sanitizer is idempotent", xssAgain.status === 200 && String(stableRow?.content || "") === xssContent, `${xssAgain.status}`);
  check("document save keeps recoverable history", (await one("SELECT count(*)::int n FROM doc_revisions WHERE doc_id = $1", docId)).n >= 2);

  const searchDocs = await get(`/docs?q=${encodeURIComponent(marker)}`);
  check("document search finds the matching document", searchDocs.status === 200 && searchDocs.text.includes(`${marker} edited`));
  const noDocs = await get(`/docs?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("document search excludes a non-matching document", !noDocs.text.includes(marker));

  const shareDocForm = findForm(docPage.text, ["doc_id", "email", "permission"], "Share document");
  const shared = await post(`/docs/${docId}`, "teacher", shareDocForm, { email: "student@schoolink.app", permission: "view" });
  const studentDoc = await get(`/docs/${docId}`, "student");
  check("owner shares a document with a school member", [302, 303, 307].includes(shared.status) && studentDoc.status === 200, String(shared.status));
  check("view share lets the student read but not edit", studentDoc.text.includes(`${marker} body`) && (await fetch(`${BASE}/api/docs/${docId}`, { method: "PUT", headers: headers("student", { Origin: BASE, "Content-Type": "application/json" }), body: JSON.stringify({ content: "forbidden" }) })).status === 403);

  const docAfterShare = await get(`/docs/${docId}`);
  const duplicateDocForm = findForm(docAfterShare.text, ["doc_id"], "Duplicate");
  const duplicatedDoc = await post(`/docs/${docId}`, "teacher", duplicateDocForm);
  const copy = await one("SELECT * FROM docs WHERE owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} edited (copy)`);
  copyDocId = copy?.id || "";
  check("duplicate document creates a private copy", [302, 303, 307].includes(duplicatedDoc.status) && copy?.visibility === "private" && copy?.owner_id === "u-teacher", `${duplicatedDoc.status}`);
  check("duplicate document copies the body and revision", copy?.content?.includes(`${marker} body`) && !!(await one("SELECT 1 FROM doc_revisions WHERE doc_id = $1", copyDocId)));

  const notifyDocForm = findForm(docAfterShare.text, ["doc_id"], "Notify people with access");
  const notifiedDoc = await post(`/docs/${docId}`, "teacher", notifyDocForm);
  check("document notify reaches the explicit share recipient", [302, 303, 307].includes(notifiedDoc.status) && !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${marker}%`, started)));

  const docReport = await get("/api/docs/export");
  check("Docs CSV report is private and scoped", docReport.status === 200 && docReport.headers.get("cache-control")?.includes("no-store") && docReport.text.includes(marker));
  const studentDocReport = await get("/api/docs/export", "student");
  check("student Docs report excludes the private duplicate", studentDocReport.status === 200 && studentDocReport.text.includes(`${marker} edited`) && !studentDocReport.text.includes(`${marker} edited (copy)`), `${studentDocReport.status} base=${studentDocReport.text.includes(`${marker} edited`)} copy=${studentDocReport.text.includes(`${marker} edited (copy)`)}`);
  const anonymousDocs = await fetch(`${BASE}/api/docs/export`, { redirect: "manual" });
  check("signed-out Docs report is denied", anonymousDocs.status === 401);

  // Slides lifecycle
  const slidesPage = await get("/slides");
  const createDeckForm = findForm(slidesPage.text, ["title", "template", "theme"], "Create presentation");
  const createdDeck = await post("/slides", "teacher", createDeckForm, { title: slideTitle, template: "lesson", theme: "ocean", class_id: "" });
  const deck = await one("SELECT * FROM decks WHERE title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", slideTitle);
  deckId = deck?.id || "";
  check("presentation create persists a deck with seeded slides", [302, 303, 307].includes(createdDeck.status) && !!deck && (await one("SELECT count(*)::int n FROM slides WHERE deck_id = $1", deckId)).n >= 5);

  const deckPage = await get(`/slides/${deckId}`);
  check("presentation page renders the editor and version controls", deckPage.status === 200 && deckPage.text.includes(slideTitle) && deckPage.text.includes("Version history"));
  const deckSearch = await get(`/slides?q=${encodeURIComponent(slideTitle)}`);
  check("presentation search finds the matching deck", deckSearch.status === 200 && deckSearch.text.includes(slideTitle));
  const noDeck = await get(`/slides?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("presentation search excludes non-matching decks", !noDeck.text.includes(slideTitle));

  const deckShareForm = findForm(deckPage.text, ["deck_id", "visibility", "class_id", "notify"], "Update sharing");
  const sharedDeck = await post(`/slides/${deckId}`, "teacher", deckShareForm, { visibility: "class", class_id: "c-bio", notify: "on" });
  const sharedDeckRow = await one("SELECT visibility, class_id FROM decks WHERE id = $1", deckId);
  check("owner shares a deck with one class", [302, 303, 307].includes(sharedDeck.status) && sharedDeckRow?.visibility === "class" && sharedDeckRow?.class_id === "c-bio");
  const studentDeck = await get(`/slides/${deckId}`, "student");
  check("class member can read the deck without edit controls", studentDeck.status === 200 && studentDeck.text.includes(slideTitle) && !studentDeck.text.includes("Update sharing"));
  check("deck share notifies the class audience", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${slideTitle}%`, started)));

  const duplicateDeckForm = findForm(deckPage.text, ["deck_id"], "Duplicate");
  const duplicatedDeck = await post(`/slides/${deckId}`, "teacher", duplicateDeckForm);
  const copiedDeck = await one("SELECT * FROM decks WHERE owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${slideTitle} (copy)`);
  copyDeckId = copiedDeck?.id || "";
  check("duplicate presentation creates a private copy", [302, 303, 307].includes(duplicatedDeck.status) && copiedDeck?.visibility === "private" && copiedDeck?.class_id === null, `${duplicatedDeck.status}`);
  check("duplicate presentation copies the slides", (await one("SELECT count(*)::int n FROM slides WHERE deck_id = $1", copyDeckId)).n === (await one("SELECT count(*)::int n FROM slides WHERE deck_id = $1", deckId)).n);

  const deckReport = await get("/api/docs/slides-export", "admin");
  check("presentation CSV report includes the deck", deckReport.status === 200 && deckReport.headers.get("cache-control")?.includes("no-store") && deckReport.text.includes(slideTitle));
  const studentDeckReport = await get("/api/docs/slides-export", "student");
  check("student presentation report excludes the private copy", studentDeckReport.status === 200 && studentDeckReport.text.includes(slideTitle) && !studentDeckReport.text.includes(`${slideTitle} (copy)`));

  // Drive lifecycle
  const drivePage = await get("/drive");
  const uploadForm = findForm(drivePage.text, ["file", "visibility"], "Upload");
  const upload = await postFile("/drive", "teacher", uploadForm, new File([`${marker} original file`], fileName, { type: "text/plain" }), { visibility: "private", class_id: "", folder_id: "" });
  const file = await one("SELECT * FROM files WHERE name = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", fileName);
  fileId = file?.id || "";
  check("Drive upload persists a private file and first version", [302, 303, 307].includes(upload.status) && file?.visibility === "private" && !!(await one("SELECT 1 FROM file_versions WHERE file_id = $1", fileId)), `${upload.status}`);
  const preview = await get(`/drive?preview=${fileId}`);
  check("Drive preview renders text for the owner", preview.status === 200 && preview.text.includes(`${marker} original file`));
  check("Drive search finds the uploaded file", (await get(`/drive?q=${encodeURIComponent(fileName)}`)).text.includes(fileName));
  check("private file is denied to another student", (await fetch(`${BASE}/api/files/${fileId}`, { headers: headers("student"), redirect: "manual" })).status === 403);

  const fileShareForm = findForm(preview.text, ["file_id", "email", "permission"], "Share");
  const sharedFile = await post(`/drive?preview=${fileId}`, "teacher", fileShareForm, { email: "student@schoolink.app", permission: "view" });
  const studentDownload = await fetch(`${BASE}/api/files/${fileId}`, { headers: headers("student"), redirect: "manual" });
  check("Drive share grants the student download access", [302, 303, 307].includes(sharedFile.status) && studentDownload.status === 200, `${sharedFile.status}/${studentDownload.status}`);
  check("Drive share notification is created", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND (title LIKE $1 OR body LIKE $1) AND created_at >= $2", `%${fileName}%`, started)));

  const versionForm = findForm(preview.text, ["file_id", "file"], "Add version");
  const versionUpload = await postFile(`/drive?preview=${fileId}`, "teacher", versionForm, new File([`${marker} version two`], fileName, { type: "text/plain" }), {});
  check("Drive version upload records a second version", [302, 303, 307].includes(versionUpload.status) && (await one("SELECT count(*)::int n FROM file_versions WHERE file_id = $1", fileId)).n === 2);
  const studentVersion = await fetch(`${BASE}/api/files/${fileId}?download=1`, { headers: headers("student"), redirect: "manual" });
  const studentText = await studentVersion.text();
  check("shared student downloads the current version", studentVersion.status === 200 && studentText.includes(`${marker} version two`));

  const driveReport = await get("/api/drive/export");
  check("Drive CSV report is private and scoped", driveReport.status === 200 && driveReport.headers.get("cache-control")?.includes("no-store") && driveReport.text.includes(fileName));
  const studentDriveReport = await get("/api/drive/export", "student");
  const parentDriveReport = await get("/api/drive/export", "parent");
  check("student Drive report includes the shared file", studentDriveReport.status === 200 && studentDriveReport.text.includes(fileName));
  check("parent Drive report does not inherit another user's private file", parentDriveReport.status === 200 && !parentDriveReport.text.includes(fileName));
  const anonymousDrive = await fetch(`${BASE}/api/drive/export`, { redirect: "manual" });
  check("signed-out Drive report is denied", anonymousDrive.status === 401);
} catch (error) {
  failed++;
  console.error("Docs/Drive audit crashed:", error);
} finally {
  try {
    const docs = await pool.query("SELECT id FROM docs WHERE title LIKE $1", [`${marker}%`]);
    for (const row of docs.rows) {
      await pool.query("DELETE FROM doc_revisions WHERE doc_id = $1", [row.id]);
      await pool.query("DELETE FROM records WHERE app = 'doc_comment' AND (meta::jsonb ->> 'doc_id') = $1", [row.id]);
      await pool.query("DELETE FROM records WHERE app = 'doc_share' AND (meta::jsonb ->> 'doc_id') = $1", [row.id]);
    }
    await pool.query("DELETE FROM docs WHERE title LIKE $1", [`${marker}%`]);
    const decks = await pool.query("SELECT id FROM decks WHERE title LIKE $1", [`${slideTitle}%`]);
    for (const row of decks.rows) {
      await pool.query("DELETE FROM slides WHERE deck_id = $1", [row.id]);
      await pool.query("DELETE FROM records WHERE app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = $1", [row.id]);
    }
    await pool.query("DELETE FROM decks WHERE title LIKE $1", [`${slideTitle}%`]);
    const files = await pool.query("SELECT id, storage_key, storage_bucket FROM files WHERE name = $1 OR name LIKE $2", [fileName, `${marker}%`]);
    for (const row of files.rows) {
      const versions = await pool.query("SELECT storage_key, storage_bucket FROM file_versions WHERE file_id = $1", [row.id]);
      for (const object of [row, ...versions.rows]) await del(object.storage_bucket, object.storage_key);
      await pool.query("DELETE FROM file_versions WHERE file_id = $1", [row.id]);
      await pool.query("DELETE FROM file_shares WHERE file_id = $1", [row.id]);
      await pool.query("DELETE FROM file_stars WHERE file_id = $1", [row.id]);
      await pool.query("DELETE FROM files WHERE id = $1", [row.id]);
    }
    await pool.query("DELETE FROM notifications WHERE (title LIKE $1 OR body LIKE $1) AND created_at >= $2", [`%${marker}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND target = ANY($2)", [started, [docId, copyDocId, deckId, copyDeckId, fileId]]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nDocs/Drive suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
