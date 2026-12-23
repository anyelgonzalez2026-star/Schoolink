/**
 * Math, Science and Read practice lifecycle audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/math-science-read-test.mjs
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
const marker = `Practice Audit ${suffix}`;
const editedMarker = `${marker} edited`;
const tokens = {
  teacher: `ps-teacher-${suffix}`, student: `ps-student-${suffix}`, parent: `ps-parent-${suffix}`,
  admin: `ps-admin-${suffix}`, other: `ps-other-${suffix}`, outside: `ps-outside-${suffix}`,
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
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

const activityIds = [];
const responseIds = [];
const started = new Date().toISOString();
try {
  const users = await pool.query("SELECT id, school_id FROM users WHERE id = ANY($1)", [["u-teacher", "u-student", "u-parent", "u-admin", "u-teacher3", "u-teacher2"]]);
  const byId = new Map(users.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-parent", "u-admin", "u-teacher3", "u-teacher2"]) if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  const cls = await one("SELECT id, teacher_id FROM classes WHERE id = 'c-bio'");
  if (!cls || cls.teacher_id !== "u-teacher") throw new Error("c-bio fixture is missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, "u-teacher"], [tokens.student, "u-student"], [tokens.parent, "u-parent"],
    [tokens.admin, "u-admin"], [tokens.other, "u-teacher3"], [tokens.outside, "u-teacher2"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  // Math: create, edit, search, class sharing, notify, submit, review, archive/restore, history and report.
  const mathPage = await get("/math", "teacher");
  check("teacher opens Math with the practice form", mathPage.status === 200 && mathPage.text.includes("Math practice"), String(mathPage.status));
  const createForm = findForm(mathPage.text, ["subject", "title", "instructions", "class_id", "due_at"], "Publish practice");
  check("Math practice form has real fields", !!createForm);
  const created = await post("/math", "teacher", createForm, {
    subject: "math", title: marker, instructions: `${marker} instructions. Show each step.`,
    class_id: "c-bio", due_at: "2026-12-20T15:00",
  });
  let activity = await one("SELECT * FROM records WHERE app = 'practice_activity' AND title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", marker);
  if (activity) activityIds.push(activity.id);
  const meta = JSON.parse(activity?.meta || "{}");
  check("teacher creates a class-scoped Math practice", [302, 303, 307].includes(created.status) && !!activity && meta.subject === "math" && meta.class_id === "c-bio", `${created.status}`);

  const afterCreate = await get("/math", "teacher");
  const editForm = findForm(afterCreate.text, ["activity_id", "title", "instructions", "class_id"], "Save activity");
  check("created practice exposes an edit form", !!editForm);
  const edited = await post("/math", "teacher", editForm, {
    activity_id: activity.id, subject: "math", title: editedMarker,
    instructions: `${editedMarker} instructions with a second step.`, class_id: "c-bio", due_at: "2026-12-21T15:00",
  });
  const editedRow = await one("SELECT id, title, body FROM records WHERE id = $1", activity.id);
  check("edit updates the same practice record", [302, 303, 307].includes(edited.status) && editedRow?.id === activity.id && editedRow?.title === editedMarker && editedRow?.body.includes("second step"), `${edited.status}`);

  const search = await get(`/math?q=${encodeURIComponent(suffix)}`, "teacher");
  const noSearch = await get(`/math?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("practice search finds a match and hides a non-match", search.text.includes(editedMarker) && !noSearch.text.includes(editedMarker));

  const notifyForm = findForm(afterCreate.text, ["subject", "activity_id"], "Notify class");
  const notified = await post("/math", "teacher", notifyForm, { subject: "math", activity_id: activity.id });
  const studentNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${editedMarker}%`, started);
  const parentNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND title LIKE $1 AND created_at >= $2", `%${editedMarker}%`, started);
  check("notify reaches the enrolled student and verified guardian", [302, 303, 307].includes(notified.status) && !!studentNotice && !!parentNotice, `${notified.status}`);

  const studentPage = await get("/math", "student");
  const responseForm = findForm(studentPage.text, ["subject", "activity_id", "response"], "Submit response");
  check("student sees the class practice and a real response form", studentPage.status === 200 && studentPage.text.includes(editedMarker) && !!responseForm, String(studentPage.status));
  const submitted = await post("/math", "student", responseForm, { subject: "math", activity_id: activity.id, response: `${marker} student method and answer` });
  const response = await one("SELECT * FROM record_responses WHERE record_id = $1 AND user_id = 'u-student'", activity.id);
  if (response) responseIds.push(response.id);
  check("student response persists for the practice", [302, 303, 307].includes(submitted.status) && !!response && response.data.includes("student method"), `${submitted.status}`);

  const parentPage = await get("/math", "parent");
  check("verified guardian sees the child response and no submit form", parentPage.text.includes(editedMarker) && parentPage.text.includes("student method") && !findForm(parentPage.text, ["activity_id", "response"], "Submit response"));
  const otherPage = await get("/math", "other");
  const outsidePage = await get("/math", "outside");
  check("another teacher and another school cannot see the class practice", !otherPage.text.includes(editedMarker) && !outsidePage.text.includes(editedMarker));

  const reviewPage = await get("/math", "teacher");
  const reviewForm = findForm(reviewPage.text, ["subject", "response_id", "feedback"], "Save feedback");
  const feedback = `${marker} reviewed: check the second step.`;
  const reviewed = await post("/math", "teacher", reviewForm, { subject: "math", response_id: response.id, feedback });
  const reviewRow = await one("SELECT * FROM records WHERE app = 'practice_review' AND title = $1 AND status = 'active'", response.id);
  const reviewedNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = $1 AND created_at >= $2", `Practice feedback: ${editedMarker}`, started);
  check("teacher review saves feedback and notifies the student", [302, 303, 307].includes(reviewed.status) && reviewRow?.body === feedback && !!reviewedNotice, `${reviewed.status}`);
  const studentFeedback = await get("/math", "student");
  check("student reads the teacher feedback", studentFeedback.text.includes(feedback));

  const archiveForm = findForm(reviewPage.text, ["subject", "activity_id", "mode"], "Archive");
  const archived = await post("/math", "teacher", archiveForm, { subject: "math", activity_id: activity.id, mode: "archive" });
  const hiddenStudent = await get("/math", "student");
  check("archive hides the practice from students", [302, 303, 307].includes(archived.status) && !hiddenStudent.text.includes(editedMarker), `${archived.status}`);
  const restorePage = await get("/math", "teacher");
  const restoreForm = findForm(restorePage.text, ["subject", "activity_id", "mode"], "Restore");
  const restored = await post("/math", "teacher", restoreForm, { subject: "math", activity_id: activity.id, mode: "restore" });
  const visibleStudent = await get("/math", "student");
  check("restore publishes the practice again", [302, 303, 307].includes(restored.status) && visibleStudent.text.includes(editedMarker), `${restored.status}`);

  const history = await get("/math", "teacher");
  check("practice history renders create, edit, notify, review, organize and restore", ["create", "edit", "notify", "review", "organize", "restore"].every((word) => history.text.includes(word)));

  const mathCsv = await get("/api/math/export", "teacher");
  const adminCsv = await get("/api/math/export", "admin");
  const studentCsv = await get("/api/math/export", "student");
  const otherCsv = await get("/api/math/export", "other");
  const outsideCsv = await get("/api/math/export", "outside");
  const anonCsv = await fetch(`${BASE}/api/math/export`, { redirect: "manual" });
  check("Math CSV is private, scoped and includes the practice", mathCsv.status === 200 && mathCsv.headers.get("cache-control")?.includes("no-store") && mathCsv.text.includes(editedMarker));
  check("administrator report includes the school practice", adminCsv.status === 200 && adminCsv.text.includes(editedMarker));
  check("student is denied and other teachers or schools see no foreign practice", studentCsv.status === 403 && otherCsv.status === 200 && !otherCsv.text.includes(editedMarker) && outsideCsv.status === 200 && !outsideCsv.text.includes(editedMarker) && anonCsv.status === 401, `${studentCsv.status}/${otherCsv.status}/${outsideCsv.status}/${anonCsv.status}`);

  // Science and Read use the same authorized lifecycle with their own reports.
  const sciencePage = await get("/science", "teacher");
  const scienceForm = findForm(sciencePage.text, ["subject", "title", "instructions", "class_id"], "Publish practice");
  const scienceCreated = await post("/science", "teacher", scienceForm, {
    subject: "science", title: `${marker} science`, instructions: `${marker} science observation and reasoning`, class_id: "c-bio", due_at: "",
  });
  const scienceRow = await one("SELECT * FROM records WHERE app = 'practice_activity' AND title = $1", `${marker} science`);
  if (scienceRow) activityIds.push(scienceRow.id);
  const scienceCsv = await get("/api/science/export", "teacher");
  check("Science practice persists and appears in its report", [302, 303, 307].includes(scienceCreated.status) && scienceCsv.status === 200 && scienceCsv.text.includes(`${marker} science`), `${scienceCreated.status}/${scienceCsv.status}`);

  const readPage = await get("/read", "teacher");
  const readForm = findForm(readPage.text, ["subject", "title", "instructions", "class_id"], "Publish practice");
  const readCreated = await post("/read", "teacher", readForm, {
    subject: "read", title: `${marker} read`, instructions: `${marker} reading response and evidence`, class_id: "c-bio", due_at: "",
  });
  const readRow = await one("SELECT * FROM records WHERE app = 'practice_activity' AND title = $1", `${marker} read`);
  if (readRow) activityIds.push(readRow.id);
  const readCsv = await get("/api/read/export", "teacher");
  check("Reading practice persists and appears in its report", [302, 303, 307].includes(readCreated.status) && readCsv.status === 200 && readCsv.text.includes(`${marker} read`), `${readCreated.status}/${readCsv.status}`);

  const beforeForge = (await one("SELECT count(*)::int n FROM records WHERE app = 'practice_activity' AND title LIKE $1", `${marker}%`)).n;
  const forged = await post("/math", "student", createForm, { subject: "math", title: `${marker} forged`, instructions: "forged", class_id: "c-bio" });
  const afterForge = (await one("SELECT count(*)::int n FROM records WHERE app = 'practice_activity' AND title LIKE $1", `${marker}%`)).n;
  check("student cannot create practice", [302, 303, 307, 500].includes(forged.status) && beforeForge === afterForge, `${forged.status}`);
  const forgedReview = await post("/math", "student", reviewForm, { subject: "math", response_id: response.id, feedback: "forged" });
  const afterForgedReview = await one("SELECT body FROM records WHERE app = 'practice_review' AND title = $1 AND status = 'active'", response.id);
  check("student cannot overwrite teacher feedback", [302, 303, 307, 500].includes(forgedReview.status) && afterForgedReview?.body === feedback, `${forgedReview.status}`);
} catch (error) {
  failed++;
  console.error("Math/Science/Read audit crashed:", error);
} finally {
  if (activityIds.length) {
    const rows = await all("SELECT id FROM record_responses WHERE record_id = ANY($1)", activityIds);
    const ids = rows.map((row) => row.id);
    if (ids.length) {
      await pool.query("DELETE FROM records WHERE app = 'practice_review' AND title = ANY($1)", [ids]);
      await pool.query("DELETE FROM record_responses WHERE id = ANY($1)", [ids]);
    }
    await pool.query("DELETE FROM records WHERE id = ANY($1) AND app = 'practice_activity'", [activityIds]);
    await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND (body LIKE $2 OR title LIKE $2)", [started, `%${marker}%`]);
    await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND target = ANY($2)", [started, activityIds]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nMath/Science/Read suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
