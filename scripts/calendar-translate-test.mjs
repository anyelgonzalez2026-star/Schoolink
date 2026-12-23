/**
 * Calendar saved views and saved Translation phrasebook audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/calendar-translate-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Calendar Translation Audit ${suffix}`;
const viewName = `${marker} view`;
const phraseTitle = `${marker} phrase`;
const tokens = {
  teacher: `ct-teacher-${suffix}`,
  teacher3: `ct-teacher3-${suffix}`,
  student: `ct-student-${suffix}`,
  other: `ct-other-${suffix}`,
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
      if (name && !(name in inputs)) inputs[name] = "";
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
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

const started = new Date().toISOString();
let viewId = "";
let phraseId = "";
try {
  const fixtures = {
    teacher: await one("SELECT id, email FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    teacher3: await one("SELECT id, email FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    student: await one("SELECT id, email FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    cls: await one("SELECT id, teacher_id FROM classes WHERE id = 'c-bio' AND school_id = 's-northfield'"),
  };
  if (!fixtures.teacher || !fixtures.teacher3 || !fixtures.student || !fixtures.other || !fixtures.cls || fixtures.cls.teacher_id !== fixtures.teacher.id) {
    throw new Error("Calendar/Translate fixtures are missing.");
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["student", "u-student"], ["other", "u-teacher2"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }

  // Calendar saved views.
  const calendarPage = await get("/calendar?month=2027-01&view=month&type=deadline&class=c-bio&q=calendar", "teacher");
  check("teacher opens calendar filters", calendarPage.status === 200 && calendarPage.text.includes("Search calendar"), String(calendarPage.status));
  const saveView = findForm(calendarPage.text, ["name", "month", "view", "type", "class_id", "q"], "Save calendar view");
  check("calendar save-view form has real filter fields", !!saveView, "missing save-view form");
  const createdView = await post("/calendar", "teacher", saveView, {
    name: viewName, month: "2027-01", view: "agenda", type: "deadline", class_id: "c-bio", q: "calendar", visibility: "private",
  });
  const viewRow = await one("SELECT * FROM records WHERE app = 'calendar_view' AND title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", viewName);
  viewId = viewRow?.id || "";
  let viewMeta = {};
  try { viewMeta = JSON.parse(viewRow?.meta || "{}"); } catch {}
  check("saved view persists the current filters", [200, 302, 303, 307].includes(createdView.status) && !!viewRow && viewMeta.month === "2027-01" && viewMeta.view === "agenda" && viewMeta.type === "deadline" && viewMeta.class_id === "c-bio", `${createdView.status}`);
  const viewList = await get("/calendar", "teacher");
  check("saved view renders with an apply link", viewList.status === 200 && viewList.text.includes(viewName) && viewList.text.includes("month=2027-01") && viewList.text.includes("view=agenda"));
  const hiddenView = await get("/calendar", "teacher3");
  check("private view stays hidden from another teacher", !hiddenView.text.includes(viewName));
  const shareViewForm = findForm(viewList.text, ["view_id", "email"], "Share");
  const sharedView = await post("/calendar", "teacher", shareViewForm, { email: fixtures.teacher3.email });
  const sharedNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1 AND created_at >= $2", `%${viewName}%`, started);
  check("sharing a saved view notifies the recipient", [200, 302, 303, 307].includes(sharedView.status) && !!sharedNotice, `${sharedView.status}`);
  const sharedList = await get("/calendar", "teacher3");
  check("recipient sees the shared saved view", sharedList.status === 200 && sharedList.text.includes(viewName) && sharedList.text.includes("shared"));
  const archiveViewForm = findForm(viewList.text, ["view_id"], "Archive view");
  const forgedArchive = await post("/calendar", "student", archiveViewForm, { view_id: viewId });
  const stillActive = await one("SELECT status FROM records WHERE id = $1", viewId);
  check("student cannot archive another user's view", [200, 302, 303, 307, 500].includes(forgedArchive.status) && stillActive?.status === "active", `${forgedArchive.status}`);
  const archivedView = await post("/calendar", "teacher", archiveViewForm, { view_id: viewId });
  const archivedRow = await one("SELECT status FROM records WHERE id = $1", viewId);
  const afterArchive = await get("/calendar", "teacher3");
  check("owner archives a view and shared access ends", [200, 302, 303, 307].includes(archivedView.status) && archivedRow?.status === "archived" && !afterArchive.text.includes(viewName), `${archivedView.status}`);

  // Translation phrasebook.
  const translatePage = await get("/translate", "teacher");
  check("teacher opens the saved phrase form", translatePage.status === 200 && translatePage.text.includes("Save a reviewed phrase"), String(translatePage.status));
  const createPhrase = findForm(translatePage.text, ["title", "source_text", "translated_text", "source_language", "target_language"], "Save phrase");
  check("translation save form has real fields", !!createPhrase, "missing translation form");
  const createdPhrase = await post("/translate", "teacher", createPhrase, {
    title: phraseTitle, source_language: "en", target_language: "es",
    source_text: `${marker} original attendance message`, translated_text: `${marker} mensaje de asistencia`, context: "Reviewed school attendance phrase",
  });
  const phraseRow = await one("SELECT * FROM records WHERE app = 'translation_saved' AND title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", phraseTitle);
  phraseId = phraseRow?.id || "";
  let phraseMeta = {};
  try { phraseMeta = JSON.parse(phraseRow?.meta || "{}"); } catch {}
  check("saved phrase persists source and translation", [200, 302, 303, 307].includes(createdPhrase.status) && !!phraseRow && phraseRow.body.includes("original attendance") && phraseMeta.translated_text.includes("mensaje de asistencia") && phraseMeta.target_language === "es", `${createdPhrase.status}`);
  const searchPhrase = await get(`/translate?q=${encodeURIComponent("attendance")}`, "teacher");
  const noPhrase = await get(`/translate?q=${encodeURIComponent(`no-match-${suffix}`)}`, "teacher");
  check("saved phrase search finds a match and hides a non-match", searchPhrase.status === 200 && searchPhrase.text.includes(phraseTitle) && !noPhrase.text.includes(phraseTitle));
  const editPhrase = findForm(searchPhrase.text, ["translation_id", "title", "source_text", "translated_text"], "Save changes");
  const editedPhrase = await post("/translate", "teacher", editPhrase, {
    translation_id: phraseId, title: phraseTitle, source_language: "en", target_language: "fr",
    source_text: `${marker} edited original`, translated_text: `${marker} message modifié`, context: "Edited phrase context",
  });
  const editedRow = await one("SELECT body, meta FROM records WHERE id = $1", phraseId);
  const editedMeta = JSON.parse(editedRow?.meta || "{}");
  check("editing a phrase updates the same record", [200, 302, 303, 307].includes(editedPhrase.status) && editedRow?.body.includes("edited original") && editedMeta.target_language === "fr" && editedMeta.translated_text.includes("message modifié"), `${editedPhrase.status}`);
  const sharePhraseForm = findForm((await get("/translate", "teacher")).text, ["translation_id", "email"], "Share");
  const sharedPhrase = await post("/translate", "teacher", sharePhraseForm, { translation_id: phraseId, email: fixtures.teacher3.email });
  const phraseNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1 AND created_at >= $2", `%${phraseTitle}%`, started);
  const sharedPhrasePage = await get("/translate", "teacher3");
  check("sharing a phrase notifies the recipient and gives read access", [200, 302, 303, 307].includes(sharedPhrase.status) && !!phraseNotice && sharedPhrasePage.text.includes(phraseTitle) && sharedPhrasePage.text.includes("Read-only shared phrase"));
  const forgedEdit = await post("/translate", "teacher3", editPhrase, { translation_id: phraseId, title: "Forged", source_text: "bad", translated_text: "bad" });
  const afterForged = await one("SELECT title FROM records WHERE id = $1", phraseId);
  check("shared reader cannot edit the phrase", [200, 302, 303, 307, 500].includes(forgedEdit.status) && afterForged?.title === phraseTitle, `${forgedEdit.status}`);
  const archivePhrase = findForm((await get("/translate", "teacher")).text, ["translation_id", "archive"], "Archive phrase");
  const archivedPhrase = await post("/translate", "teacher", archivePhrase, { translation_id: phraseId, archive: "1" });
  const hiddenPhrase = await get("/translate", "teacher3");
  check("owner archives a phrase and shared access ends", [200, 302, 303, 307].includes(archivedPhrase.status) && !hiddenPhrase.text.includes(phraseTitle), `${archivedPhrase.status}`);
  const restorePhrase = findForm((await get("/translate", "teacher")).text, ["translation_id", "archive"], "Restore phrase");
  const restoredPhrase = await post("/translate", "teacher", restorePhrase, { translation_id: phraseId, archive: "0" });
  check("owner restores the phrase", [200, 302, 303, 307].includes(restoredPhrase.status) && (await one("SELECT status FROM records WHERE id = $1", phraseId))?.status === "active", `${restoredPhrase.status}`);
  const teacherCsv = await get("/api/translate/export", "teacher");
  const otherCsv = await get("/api/translate/export", "other");
  const anonymousCsv = await fetch(`${BASE}/api/translate/export`, { redirect: "manual" });
  check("translation CSV is private and school-scoped", teacherCsv.status === 200 && teacherCsv.headers.get("cache-control")?.includes("no-store") && teacherCsv.text.includes(phraseTitle) && !otherCsv.text.includes(phraseTitle) && anonymousCsv.status === 401);
  const auditCount = await one("SELECT count(*)::int AS n FROM audit_logs WHERE target = $1 AND action LIKE 'translation.save.%'", phraseId);
  check("translation save, edit, share and archive actions are audited", Number(auditCount?.n || 0) >= 4, String(auditCount?.n || 0));
} catch (error) {
  failed++;
  console.error("Calendar/Translate audit crashed:", error);
} finally {
  if (viewId) {
    await pool.query("DELETE FROM notifications WHERE (title LIKE $1 OR body LIKE $1) AND created_at >= $2", [`%${viewName}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [viewId]);
    await pool.query("DELETE FROM records WHERE id = $1", [viewId]);
  }
  if (phraseId) {
    await pool.query("DELETE FROM notifications WHERE (title LIKE $1 OR body LIKE $1) AND created_at >= $2", [`%${phraseTitle}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND target = $2", [started, phraseId]);
    await pool.query("DELETE FROM records WHERE id = $1", [phraseId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nCalendar/Translate suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
