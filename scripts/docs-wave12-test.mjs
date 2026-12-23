/**
 * Documents and productivity wave-12 audit.
 * Uses real forms, stored records, document revisions and scoped CSV exports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/docs-wave12-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `Docs Wave12 ${suffix}`;
const tokens = {
  teacher: `dw12-teacher-${suffix}`,
  teacher3: `dw12-teacher3-${suffix}`,
  other: `dw12-other-${suffix}`,
  student: `dw12-student-${suffix}`,
  parent: `dw12-parent-${suffix}`,
  admin: `dw12-admin-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });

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
function findForm(html, required = [], mustContain = "", match = {}) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    Object.entries(match).every(([key, value]) => form.inputs[key] === value) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  const merged = { ...form.inputs };
  for (const [key, value] of Object.entries(fields)) {
    if (Array.isArray(value)) { delete merged[key]; for (const item of value) fd.append(key, String(item)); }
    else merged[key] = value;
  }
  for (const [key, value] of Object.entries(merged)) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const rows = async (sql, ...params) => (await pool.query(sql, params)).rows;

const docId = `doc_w12_${suffix}`;
const deckId = `deck_w12_${suffix}`;
const designId = `design_w12_${suffix}`;
const docContent = "Cells contain organelles. " + marker;
const createdIds = [];
const beforeDocRevisions = [];

try {
  const teacher = await one("SELECT * FROM users WHERE id = 'u-teacher'");
  const teacher3 = await one("SELECT * FROM users WHERE id = 'u-teacher3'");
  const other = await one("SELECT * FROM users WHERE id = 'u-teacher2'");
  const student = await one("SELECT * FROM users WHERE id = 'u-student'");
  const parent = await one("SELECT * FROM users WHERE id = 'u-parent'");
  const admin = await one("SELECT * FROM users WHERE id = 'u-admin'");
  if (!teacher || !teacher3 || !other || !student || !parent || !admin) throw new Error("Fixtures are missing.");

  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.student, student.id], [tokens.parent, parent.id], [tokens.admin, admin.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  const stamp = new Date().toISOString();
  await pool.query(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,'school',$6,$7,$7)`,
    [docId, teacher.school_id, teacher.id, `${marker} Cell Notes`, `<p>${docContent}</p>`, "c-bio", stamp]
  );
  await pool.query(
    "INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES ($1,$2,$3,$4,$5,$6)",
    [`rev_w12_${suffix}`, docId, `${marker} Cell Notes`, `<p>${docContent}</p>`, teacher.id, stamp]
  );
  await pool.query(
    `INSERT INTO decks (id, school_id, owner_id, title, theme, visibility, class_id, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'scholar','school',$5,$6,$6)`,
    [deckId, teacher.school_id, teacher.id, `${marker} Cell Deck`, "c-bio", stamp]
  );
  await pool.query(
    "INSERT INTO slides (id, deck_id, position, title, body, notes, layout, bg) VALUES ($1,$2,0,$3,$4,$5,'title','#ffffff')",
    [`slide_w12_${suffix}`, deckId, `${marker} Slide`, "Cell body", "Speaker note"]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,$2,'studio',$3,$4,'Poster','', 'active','school',$5,$6,$6)`,
    [designId, teacher.school_id, teacher.id, `${marker} Studio Design`, JSON.stringify({ width: 1000, height: 625, background: "#ffffff", elements: [] }), stamp]
  );

  /* ---------------------------- Document editing ---------------------------- */
  const docPage = await get(`/docs/${docId}`, "teacher");
  check("SK-0703 View Document Editing", docPage.status === 200 && docPage.text.includes(`${marker} Cell Notes`) && docPage.text.includes("Review and history"), `${docPage.status}`);
  const docSearch = await get(`/docs?q=${encodeURIComponent(marker)}`, "teacher");
  const docMiss = await get("/docs?q=zzz-no-doc-zzz", "teacher");
  check("SK-0704 Search Document Editing", docSearch.text.includes(`${marker} Cell Notes`) && !docMiss.text.includes(`${marker} Cell Notes`));
  let docForm = findForm(docPage.text, ["doc_id", "decision", "note"], "Review decision");
  let posted = await post(`/docs/${docId}`, "teacher", docForm, { doc_id: docId, decision: "changes", note: `${marker} tighten the summary` });
  const docReview = await one("SELECT status, body FROM records WHERE app = 'doc_review' AND (meta::jsonb ->> 'doc_id') = $1 ORDER BY created_at DESC LIMIT 1", docId);
  check("SK-0708 Review Document Editing", [200, 302, 303, 307].includes(posted.status) && docReview?.status === "changes" && String(docReview.body).includes("tighten"), `${posted.status} ${docReview?.status}`);
  check("SK-0709 History Document Editing", docPage.text.includes("doc.review") || (await get(`/docs/${docId}`, "teacher")).text.includes("doc.review"));

  /* -------------------------- Presentation editing -------------------------- */
  const deckPage = await get(`/slides/${deckId}`, "teacher");
  check("SK-0713 View Presentation Editing", deckPage.status === 200 && deckPage.text.includes(`${marker} Cell Deck`) && deckPage.text.includes(`${marker} Slide`), `${deckPage.status}`);
  const deckEdit = findForm(deckPage.text, ["deck_id", "title", "theme"]);
  posted = await post(`/slides/${deckId}`, "teacher", deckEdit, { deck_id: deckId, title: `${marker} Cell Deck Edited`, theme: "midnight" });
  const deckAfter = await one("SELECT title, theme FROM decks WHERE id = $1", deckId);
  check("SK-0712 Edit Presentation Editing", [200, 302, 303, 307].includes(posted.status) && deckAfter?.theme === "midnight" && deckAfter?.title.includes("Edited"), `${posted.status}`);
  const deckAccess = findForm((await get(`/slides/${deckId}`, "teacher")).text, ["deck_id", "visibility", "notify"]);
  posted = await post(`/slides/${deckId}`, "teacher", deckAccess, { deck_id: deckId, visibility: "school", class_id: "", notify: "on" });
  const deckNotice = await one("SELECT id FROM notifications WHERE title LIKE $1 AND body LIKE $2", `%${marker} Cell Deck Edited%`, "%presentation%");
  check("SK-0717 Notify Presentation Editing", [200, 302, 303, 307].includes(posted.status) && !!deckNotice, `${posted.status}`);
  const deckReviewForm = findForm((await get(`/slides/${deckId}`, "teacher")).text, ["deck_id", "decision", "note"], "Save review");
  posted = await post(`/slides/${deckId}`, "teacher", deckReviewForm, { deck_id: deckId, decision: "approved", note: `${marker} deck approved` });
  const deckReview = await one("SELECT status FROM records WHERE app = 'deck_review' AND (meta::jsonb ->> 'deck_id') = $1 ORDER BY created_at DESC LIMIT 1", deckId);
  check("SK-0718 Review Presentation Editing", [200, 302, 303, 307].includes(posted.status) && deckReview?.status === "approved", `${posted.status}`);
  check("SK-0719 History Presentation Editing", (await get(`/slides/${deckId}`, "teacher")).text.includes("deck.review"));

  /* ------------------------------ Design Studio ------------------------------ */
  const studioSearch = await get(`/studio?q=${encodeURIComponent(marker)}`, "teacher");
  const studioMiss = await get("/studio?q=zzz-no-design-zzz", "teacher");
  check("SK-0724 Search Design Studio", studioSearch.text.includes(`${marker} Studio Design`) && !studioMiss.text.includes(`${marker} Studio Design`));
  let studioPage = await get(`/studio?design=${designId}`, "teacher");
  let studioForm = findForm(studioPage.text, ["design_id", "mode"], "Pin");
  posted = await post("/studio", "teacher", studioForm, { design_id: designId, mode: "pin" });
  const designMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", designId))?.meta || "{}");
  check("SK-0725 Organize Design Studio", [200, 302, 303, 307].includes(posted.status) && designMeta.pinned === true, `${posted.status}`);
  studioPage = await get(`/studio?design=${designId}`, "teacher");
  studioForm = findForm(studioPage.text, ["design_id", "visibility", "message", "notify"]);
  posted = await post("/studio", "teacher", studioForm, { design_id: designId, visibility: "school", class_id: "", message: `${marker} design notice`, notify: "on" });
  const designNotice = await one("SELECT id FROM notifications WHERE title LIKE $1", `%${marker} Studio Design%`);
  check("SK-0727 Notify Design Studio", [200, 302, 303, 307].includes(posted.status) && !!designNotice, `${posted.status}`);
  studioForm = findForm((await get(`/studio?design=${designId}`, "teacher")).text, ["design_id", "decision", "note"], "Review decision");
  posted = await post("/studio", "teacher", studioForm, { design_id: designId, decision: "approved", note: `${marker} design approved` });
  const studioReview = await one("SELECT status FROM records WHERE app = 'studio_review' AND (meta::jsonb ->> 'design_id') = $1 ORDER BY created_at DESC LIMIT 1", designId);
  check("SK-0728 Review Design Studio", [200, 302, 303, 307].includes(posted.status) && studioReview?.status === "approved", `${posted.status}`);
  check("SK-0729 History Design Studio", (await get(`/studio?design=${designId}`, "teacher")).text.includes("studio.review"));
  const studioCsv = await get("/api/docs/studio/export", "teacher");
  check("SK-0730 Report Design Studio", studioCsv.status === 200 && studioCsv.text.includes(`${marker} Studio Design`) && /private, no-store/i.test(studioCsv.headers.get("cache-control") || ""), `${studioCsv.status}`);

  /* ------------------------------- Collaboration ------------------------------- */
  let page = await get("/docs/workspace?kind=collab", "teacher");
  let form = findForm(page.text, ["kind", "title", "doc_id", "purpose", "members"], "Create collaboration room");
  posted = await post("/docs/workspace?kind=collab", "teacher", form, {
    kind: "collab", title: `${marker} Collab Room`, doc_id: docId, purpose: "lab review", due_date: "2027-01-15",
    members: [teacher3.id], notes: `${marker} room notes`,
  });
  let collab = await one("SELECT id, meta FROM records WHERE app = 'doc_collaboration' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} Collab Room`);
  if (collab) createdIds.push(collab.id);
  check("SK-0731 Create Collaboration", [200, 302, 303, 307].includes(posted.status) && !!collab && JSON.parse(collab.meta).purpose === "lab review", `${posted.status} ${collab ? "saved" : "missing"}`);

  page = await get(`/docs/workspace?kind=collab&edit=${collab.id}`, "teacher");
  form = findForm(page.text, ["kind", "item_id", "title", "purpose"], "Save changes");
  posted = await post("/docs/workspace?kind=collab", "teacher", form, { kind: "collab", item_id: collab.id, title: `${marker} Collab Room Edited`, doc_id: docId, purpose: "final review", due_date: "2027-01-20", members: [teacher3.id], notes: `${marker} revised notes` });
  collab = { ...collab, ...(await one("SELECT title FROM records WHERE id = $1", collab.id)) };
  check("SK-0732 Edit Collaboration", [200, 302, 303, 307].includes(posted.status) && collab?.title.includes("Edited"), `${posted.status}`);
  check("SK-0733 View Collaboration", (await get("/docs/workspace?kind=collab", "teacher")).text.includes(`${marker} Collab Room Edited`));
  const collabSearch = await get(`/docs/workspace?kind=collab&q=${encodeURIComponent(marker)}`, "teacher");
  const collabMiss = await get("/docs/workspace?kind=collab&q=zzz-no-room-zzz", "teacher");
  check("SK-0734 Search Collaboration", collabSearch.text.includes(`${marker} Collab Room Edited`) && !collabMiss.text.includes(`${marker} Collab Room Edited`));
  page = await get("/docs/workspace?kind=collab", "teacher");
  form = findForm(page.text, ["kind", "item_id", "mode"], "Pin", { item_id: collab.id });
  posted = await post("/docs/workspace?kind=collab", "teacher", form, { kind: "collab", item_id: collab.id, mode: "pin" });
  check("SK-0735 Organize Collaboration", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collab.id))?.meta || "{}").pinned === true, `${posted.status}`);

  page = await get("/docs/workspace?kind=collab", "teacher");
  form = findForm(page.text, ["kind", "item_id", "audience", "staff_ids"], "Share", { item_id: collab.id });
  posted = await post("/docs/workspace?kind=collab", "teacher", form, { kind: "collab", item_id: collab.id, audience: "staff", staff_ids: [teacher3.id], class_id: "", message: `${marker} collab share`, notify: "on" });
  const collabShared = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collab.id))?.meta || "{}");
  check("SK-0736 Share Collaboration", [200, 302, 303, 307].includes(posted.status) && (collabShared.shared_with || []).includes(teacher3.id), `${posted.status}`);

  page = await get("/docs/workspace?kind=collab", "teacher");
  form = findForm(page.text, ["kind", "item_id", "message"], "Notify", { item_id: collab.id });
  posted = await post("/docs/workspace?kind=collab", "teacher", form, { kind: "collab", item_id: collab.id, message: `${marker} collab notice` });
  const collabNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%Collab Room Edited%`);
  check("SK-0737 Notify Collaboration", [200, 302, 303, 307].includes(posted.status) && !!collabNotice, `${posted.status}`);

  page = await get("/docs/workspace?kind=collab", "teacher");
  form = findForm(page.text, ["kind", "item_id", "decision", "note"], "Save review", { item_id: collab.id });
  posted = await post("/docs/workspace?kind=collab", "teacher", form, { kind: "collab", item_id: collab.id, decision: "approved", note: `${marker} room approved` });
  check("SK-0738 Review Collaboration", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collab.id))?.meta || "{}").review?.status === "approved", `${posted.status}`);
  check("SK-0739 History Collaboration", (await get("/docs/workspace?kind=collab", "teacher")).text.includes("doc_collaboration.share"));
  const collabCsv = await get("/api/docs/workspace/export?kind=collab", "teacher");
  const otherCollabCsv = await get("/api/docs/workspace/export?kind=collab", "other");
  check("SK-0740 Report Collaboration", collabCsv.status === 200 && collabCsv.text.includes(`${marker} Collab Room Edited`) && !otherCollabCsv.text.includes(`${marker} Collab Room Edited`) && /private, no-store/i.test(collabCsv.headers.get("cache-control") || ""), `${collabCsv.status}/${otherCollabCsv.status}`);

  /* --------------------------- Templates and assets --------------------------- */
  page = await get("/docs/workspace?kind=template", "teacher");
  form = findForm(page.text, ["kind", "title", "category", "scope", "url"], "Create template or asset");
  posted = await post("/docs/workspace?kind=template", "teacher", form, {
    kind: "template", title: `${marker} Lab Template`, category: "science", tags: "lab, report", scope: "document",
    url: "https://example.org/template", body: `${marker} template body`,
  });
  let template = await one("SELECT id, meta FROM records WHERE app = 'doc_template_asset' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} Lab Template`);
  if (template) createdIds.push(template.id);
  page = await get(`/docs/workspace?kind=template&edit=${template.id}`, "teacher");
  form = findForm(page.text, ["kind", "item_id", "title", "category"], "Save changes");
  posted = await post("/docs/workspace?kind=template", "teacher", form, { kind: "template", item_id: template.id, title: `${marker} Lab Template Edited`, category: "biology", tags: "lab, cell", scope: "document", url: "https://example.org/template2", body: `${marker} revised template` });
  template = { ...template, ...(await one("SELECT title FROM records WHERE id = $1", template.id)) };
  check("SK-0742 Edit Templates And Assets", [200, 302, 303, 307].includes(posted.status) && template?.title.includes("Edited"), `${posted.status}`);
  check("SK-0743 View Templates And Assets", (await get("/docs/workspace?kind=template", "teacher")).text.includes(`${marker} Lab Template Edited`));
  const templateSearch = await get(`/docs/workspace?kind=template&q=${encodeURIComponent("Lab Template Edited")}`, "teacher");
  const templateMiss = await get("/docs/workspace?kind=template&q=zzz-no-template-zzz", "teacher");
  check("SK-0744 Search Templates And Assets", templateSearch.text.includes(`${marker} Lab Template Edited`) && !templateMiss.text.includes(`${marker} Lab Template Edited`));
  page = await get("/docs/workspace?kind=template", "teacher");
  form = findForm(page.text, ["kind", "item_id", "mode"], "Pin", { item_id: template.id });
  posted = await post("/docs/workspace?kind=template", "teacher", form, { kind: "template", item_id: template.id, mode: "pin" });
  check("SK-0745 Organize Templates And Assets", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", template.id))?.meta || "{}").pinned === true, `${posted.status}`);
  page = await get("/docs/workspace?kind=template", "teacher");
  form = findForm(page.text, ["kind", "item_id", "audience", "staff_ids"], "Share", { item_id: template.id });
  posted = await post("/docs/workspace?kind=template", "teacher", form, { kind: "template", item_id: template.id, audience: "staff", staff_ids: [teacher3.id], class_id: "", message: `${marker} template share`, notify: "on" });
  check("SK-0746 Share Templates And Assets", [200, 302, 303, 307].includes(posted.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", template.id))?.meta || "{}").shared_with || []).includes(teacher3.id), `${posted.status}`);
  page = await get("/docs/workspace?kind=template", "teacher");
  form = findForm(page.text, ["kind", "item_id", "message"], "Notify", { item_id: template.id });
  posted = await post("/docs/workspace?kind=template", "teacher", form, { kind: "template", item_id: template.id, message: `${marker} template reminder` });
  const templateNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%Lab Template Edited%`);
  check("SK-0747 Notify Templates And Assets", [200, 302, 303, 307].includes(posted.status) && !!templateNotice, `${posted.status}`);
  page = await get("/docs/workspace?kind=template", "teacher");
  form = findForm(page.text, ["kind", "item_id", "decision", "note"], "Save review", { item_id: template.id });
  posted = await post("/docs/workspace?kind=template", "teacher", form, { kind: "template", item_id: template.id, decision: "approved", note: `${marker} template approved` });
  check("SK-0748 Review Templates And Assets", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", template.id))?.meta || "{}").review?.status === "approved", `${posted.status}`);
  check("SK-0749 History Templates And Assets", (await get("/docs/workspace?kind=template", "teacher")).text.includes("doc_template_asset.review"));
  const templateCsv = await get("/api/docs/workspace/export?kind=template", "teacher");
  check("SK-0750 Report Templates And Assets", templateCsv.status === 200 && templateCsv.text.includes(`${marker} Lab Template Edited`) && /private, no-store/i.test(templateCsv.headers.get("cache-control") || ""), `${templateCsv.status}`);

  /* ----------------------------- Version management ----------------------------- */
  page = await get("/docs/workspace?kind=version", "teacher");
  form = findForm(page.text, ["kind", "title", "doc_id", "note"], "Create version plan");
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", title: `${marker} Version One`, doc_id: docId, note: `${marker} first snapshot` });
  let version = await one("SELECT id, body, meta FROM records WHERE app = 'doc_version_plan' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} Version One`);
  if (version) createdIds.push(version.id);
  check("SK-0761 Create Version Management", [200, 302, 303, 307].includes(posted.status) && !!version && String(version.body).includes(marker), `${posted.status} ${version ? "saved" : "missing"}`);
  page = await get(`/docs/workspace?kind=version&edit=${version.id}`, "teacher");
  form = findForm(page.text, ["kind", "item_id", "title", "doc_id", "note"], "Save changes");
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", item_id: version.id, title: `${marker} Version One Edited`, doc_id: docId, note: `${marker} labelled snapshot` });
  check("SK-0762 Edit Version Management", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT title FROM records WHERE id = $1", version.id))?.title.includes("Edited"), `${posted.status}`);
  check("SK-0763 View Version Management", (await get("/docs/workspace?kind=version", "teacher")).text.includes(`${marker} Version One Edited`));
  const versionSearch = await get(`/docs/workspace?kind=version&q=${encodeURIComponent("Version One Edited")}`, "teacher");
  const versionMiss = await get("/docs/workspace?kind=version&q=zzz-no-version-zzz", "teacher");
  check("SK-0764 Search Version Management", versionSearch.text.includes(`${marker} Version One Edited`) && !versionMiss.text.includes(`${marker} Version One Edited`));
  page = await get("/docs/workspace?kind=version", "teacher");
  form = findForm(page.text, ["kind", "item_id", "mode"], "Pin", { item_id: version.id });
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", item_id: version.id, mode: "pin" });
  check("SK-0765 Organize Version Management", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", version.id))?.meta || "{}").pinned === true, `${posted.status}`);
  page = await get("/docs/workspace?kind=version", "teacher");
  form = findForm(page.text, ["kind", "item_id", "audience", "staff_ids"], "Share", { item_id: version.id });
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", item_id: version.id, audience: "staff", staff_ids: [teacher3.id], class_id: "", message: `${marker} version share`, notify: "on" });
  check("SK-0766 Share Version Management", [200, 302, 303, 307].includes(posted.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", version.id))?.meta || "{}").shared_with || []).includes(teacher3.id), `${posted.status}`);
  page = await get("/docs/workspace?kind=version", "teacher");
  form = findForm(page.text, ["kind", "item_id", "message"], "Notify", { item_id: version.id });
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", item_id: version.id, message: `${marker} version reminder` });
  const versionNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%Version One Edited%`);
  check("SK-0767 Notify Version Management", [200, 302, 303, 307].includes(posted.status) && !!versionNotice, `${posted.status}`);
  page = await get("/docs/workspace?kind=version", "teacher");
  form = findForm(page.text, ["kind", "item_id", "decision", "note"], "Save review", { item_id: version.id });
  posted = await post("/docs/workspace?kind=version", "teacher", form, { kind: "version", item_id: version.id, decision: "approved", note: `${marker} version approved` });
  check("SK-0768 Review Version Management", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", version.id))?.meta || "{}").review?.status === "approved", `${posted.status}`);
  check("SK-0769 History Version Management", (await get("/docs/workspace?kind=version", "teacher")).text.includes("doc_version_plan.review"));
  const versionCsv = await get("/api/docs/workspace/export?kind=version", "teacher");
  check("SK-0770 Report Version Management", versionCsv.status === 200 && versionCsv.text.includes(`${marker} Version One Edited`) && /private, no-store/i.test(versionCsv.headers.get("cache-control") || ""), `${versionCsv.status}`);
  await pool.query("UPDATE docs SET content = '<p>changed</p>' WHERE id = $1", [docId]);
  const restoreForm = findForm((await get("/docs/workspace?kind=version", "teacher")).text, ["item_id"], "Restore document", { item_id: version.id });
  posted = await post("/docs/workspace?kind=version", "teacher", restoreForm, { item_id: version.id });
  const restoredDoc = await one("SELECT content FROM docs WHERE id = $1", docId);
  check("SK-0761 restore version writes the snapshot back", [200, 302, 303, 307].includes(posted.status) && String(restoredDoc?.content).includes(marker), `${posted.status}`);

  /* ------------------------------ Import and export ------------------------------ */
  page = await get("/docs/workspace?kind=transfer", "teacher");
  form = findForm(page.text, ["kind", "title", "format", "scope", "include"], "Create import or export profile");
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", title: `${marker} Export Profile`, format: "markdown", scope: "document", include: "body, comments", body: `${marker} export notes` });
  let transfer = await one("SELECT id, meta FROM records WHERE app = 'doc_transfer_profile' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} Export Profile`);
  if (transfer) createdIds.push(transfer.id);
  page = await get(`/docs/workspace?kind=transfer&edit=${transfer.id}`, "teacher");
  form = findForm(page.text, ["kind", "item_id", "format", "scope"], "Save changes");
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", item_id: transfer.id, title: `${marker} Export Profile Edited`, format: "html", scope: "workspace", include: "body, revisions", body: `${marker} revised export` });
  transfer = { ...transfer, ...(await one("SELECT title, meta FROM records WHERE id = $1", transfer.id)) };
  check("SK-0772 Edit Import And Export", [200, 302, 303, 307].includes(posted.status) && transfer?.title.includes("Edited") && JSON.parse(transfer.meta).format === "html", `${posted.status}`);
  check("SK-0773 View Import And Export", (await get("/docs/workspace?kind=transfer", "teacher")).text.includes(`${marker} Export Profile Edited`));
  const transferSearch = await get(`/docs/workspace?kind=transfer&q=${encodeURIComponent("Export Profile Edited")}`, "teacher");
  const transferMiss = await get("/docs/workspace?kind=transfer&q=zzz-no-transfer-zzz", "teacher");
  check("SK-0774 Search Import And Export", transferSearch.text.includes(`${marker} Export Profile Edited`) && !transferMiss.text.includes(`${marker} Export Profile Edited`));
  page = await get("/docs/workspace?kind=transfer", "teacher");
  form = findForm(page.text, ["kind", "item_id", "mode"], "Pin", { item_id: transfer.id });
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", item_id: transfer.id, mode: "pin" });
  check("SK-0775 Organize Import And Export", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", transfer.id))?.meta || "{}").pinned === true, `${posted.status}`);
  page = await get("/docs/workspace?kind=transfer", "teacher");
  form = findForm(page.text, ["kind", "item_id", "audience", "staff_ids"], "Share", { item_id: transfer.id });
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", item_id: transfer.id, audience: "staff", staff_ids: [teacher3.id], class_id: "", message: `${marker} transfer share`, notify: "on" });
  check("SK-0776 Share Import And Export", [200, 302, 303, 307].includes(posted.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", transfer.id))?.meta || "{}").shared_with || []).includes(teacher3.id), `${posted.status}`);
  page = await get("/docs/workspace?kind=transfer", "teacher");
  form = findForm(page.text, ["kind", "item_id", "message"], "Notify", { item_id: transfer.id });
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", item_id: transfer.id, message: `${marker} transfer reminder` });
  const transferNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%Export Profile Edited%`);
  check("SK-0777 Notify Import And Export", [200, 302, 303, 307].includes(posted.status) && !!transferNotice, `${posted.status}`);
  page = await get("/docs/workspace?kind=transfer", "teacher");
  form = findForm(page.text, ["kind", "item_id", "decision", "note"], "Save review", { item_id: transfer.id });
  posted = await post("/docs/workspace?kind=transfer", "teacher", form, { kind: "transfer", item_id: transfer.id, decision: "approved", note: `${marker} transfer approved` });
  check("SK-0778 Review Import And Export", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", transfer.id))?.meta || "{}").review?.status === "approved", `${posted.status}`);
  check("SK-0779 History Import And Export", (await get("/docs/workspace?kind=transfer", "teacher")).text.includes("doc_transfer_profile.review"));
  const transferCsv = await get("/api/docs/workspace/export?kind=transfer", "teacher");
  check("SK-0780 Report Import And Export", transferCsv.status === 200 && transferCsv.text.includes(`${marker} Export Profile Edited`) && /private, no-store/i.test(transferCsv.headers.get("cache-control") || ""), `${transferCsv.status}`);

  /* --------------------------- Productivity organization --------------------------- */
  page = await get("/docs/workspace?kind=view", "teacher");
  form = findForm(page.text, ["kind", "title", "filter", "layout"], "Create saved working view");
  posted = await post("/docs/workspace?kind=view", "teacher", form, { kind: "view", title: `${marker} Working View`, filter: "mine", layout: "board", body: `${marker} view notes` });
  const view = await one("SELECT id FROM records WHERE app = 'doc_saved_view' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} Working View`);
  if (view) createdIds.push(view.id);
  page = await get("/docs/workspace?kind=view", "teacher");
  form = findForm(page.text, ["kind", "item_id", "decision", "note"], "Save review", { item_id: view.id });
  posted = await post("/docs/workspace?kind=view", "teacher", form, { kind: "view", item_id: view.id, decision: "approved", note: `${marker} view approved` });
  check("SK-0788 Review Productivity Organization", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", view.id))?.meta || "{}").review?.status === "approved", `${posted.status}`);
  check("SK-0789 History Productivity Organization", (await get("/docs/workspace?kind=view", "teacher")).text.includes("doc_saved_view.review"));
  const viewCsv = await get("/api/docs/workspace/export?kind=view", "teacher");
  check("SK-0790 Report Productivity Organization", viewCsv.status === 200 && viewCsv.text.includes(`${marker} Working View`) && /private, no-store/i.test(viewCsv.headers.get("cache-control") || ""), `${viewCsv.status}`);

  /* ------------------------------ Document permissions ------------------------------ */
  const sharePage = await get(`/docs/${docId}`, "teacher");
  const shareForm = findForm(sharePage.text, ["doc_id", "email", "permission"]);
  await post(`/docs/${docId}`, "teacher", shareForm, { doc_id: docId, email: teacher3.email, permission: "view" });
  const permForm = findForm((await get(`/docs/${docId}`, "teacher")).text, ["doc_id", "message"], "Notify people with access");
  posted = await post(`/docs/${docId}`, "teacher", permForm, { doc_id: docId, message: `${marker} access reviewed` });
  const permNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%Cell Notes%`);
  check("SK-0797 Notify Document Permissions", [200, 302, 303, 307].includes(posted.status) && !!permNotice, `${posted.status}`);

  /* ---------------------------------- Isolation ---------------------------------- */
  const otherWorkspace = await get("/docs/workspace?kind=collab", "other");
  const studentWorkspace = await get("/docs/workspace?kind=collab", "student");
  const studentCsv = await get("/api/docs/workspace/export?kind=collab", "student");
  check("workspace hides another school and denies students", !otherWorkspace.text.includes(`${marker} Collab Room`) && studentCsv.status === 403 && studentWorkspace.text.includes("Only school staff"), `${otherWorkspace.status}/${studentWorkspace.status}/${studentCsv.status}`);
} catch (error) {
  failed++;
  console.log(`FAIL  suite error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  const targets = [...createdIds, docId, deckId, designId].filter(Boolean);
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [targets]).catch(() => {});
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [targets]).catch(() => {});
  await pool.query("DELETE FROM slides WHERE deck_id = $1", [deckId]).catch(() => {});
  await pool.query("DELETE FROM decks WHERE id = $1", [deckId]).catch(() => {});
  await pool.query("DELETE FROM doc_revisions WHERE doc_id = $1", [docId]).catch(() => {});
  await pool.query("DELETE FROM docs WHERE id = $1", [docId]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  await pool.end();
}

console.log(`\nDocuments wave 12: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
