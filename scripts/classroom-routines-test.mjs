/**
 * Classroom routines audit: real class-staff forms, database rows, review,
 * audience rules, notifications, history and scoped CSV.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/classroom-routines-test.mjs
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
let createdId = "";
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}

const suffix = Math.random().toString(36).slice(2, 9);
const title = `Routine Audit ${suffix}`;
const editedTitle = `Routine Audit Edited ${suffix}`;
const tokens = {
  teacher: `routine-teacher-${suffix}`,
  student: `routine-student-${suffix}`,
  parent: `routine-parent-${suffix}`,
  other: `routine-other-${suffix}`,
  otherClass: `routine-other-class-${suffix}`,
};

function cookie(role) {
  return `schoolink_session=${tokens[role]}`;
}

async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name && !name.startsWith("$ACTION")) inputs[name] = value;
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}

function findForm(html, intent) {
  return parseForms(html).find((form) => form.inputs.intent === intent);
}

async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}

try {
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'classroom_routine.%' AND target IN (SELECT id FROM records WHERE app = 'classroom_routine' AND title LIKE 'Routine Audit %')");
  await pool.query("DELETE FROM records WHERE app = 'classroom_routine' AND title LIKE 'Routine Audit %'");
  await pool.query("DELETE FROM notifications WHERE title LIKE 'Class routine: Routine Audit %'");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, "u-teacher"],
    [tokens.student, "u-student"],
    [tokens.parent, "u-parent"],
    [tokens.other, "u-teacher2"],
    [tokens.otherClass, "u-teacher3"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  const list = await get("/classroom/c-bio/routines", "teacher");
  check("Class teacher opens routines", list.status === 200 && list.text.includes("Class routine library"), String(list.status));
  const createForm = findForm(list.text, "create_routine");
  check("Create form is rendered", !!createForm && list.text.includes("Create draft"));

  await post("/classroom/c-bio/routines", "teacher", createForm, {
    class_id: "c-bio", title, body: "Enter quietly, read the board, and start the bell work.", category: "Arrival", schedule: "First five minutes", audience: "class", pinned: "1",
  });
  const created = (await pool.query(
    "SELECT * FROM records WHERE app='classroom_routine' AND school_id='s-northfield' AND title=$1 ORDER BY created_at DESC LIMIT 1", [title]
  )).rows[0];
  createdId = created?.id || "";
  check("Create stores a draft for the class", !!created && created.status === "draft" && JSON.parse(created.meta || "{}").class_id === "c-bio", created?.status);
  check("Create records the author", created?.owner_id === "u-teacher");

  const detail = await get(`/classroom/c-bio/routines?routine=${encodeURIComponent(created?.id || "")}`, "teacher");
  check("View renders saved instructions", detail.text.includes(title) && detail.text.includes("Enter quietly"));
  check("View shows the draft state", detail.text.includes("draft"));

  const editForm = findForm(detail.text, "update_routine");
  await post("/classroom/c-bio/routines", "teacher", editForm, {
    class_id: "c-bio", routine_id: created?.id, title: editedTitle, body: "Enter quietly, read the board, and open the starter.", category: "Arrival", schedule: "First five minutes", audience: "class", pinned: "1",
  });
  const edited = (await pool.query("SELECT * FROM records WHERE id=$1", [created?.id])).rows[0];
  check("Edit persists title and instructions", edited?.title === editedTitle && edited?.body?.includes("starter"));

  const search = await get("/classroom/c-bio/routines?q=Routine%20Audit%20Edited", "teacher");
  check("Search finds the routine", search.text.includes(editedTitle));
  const noMatch = await get("/classroom/c-bio/routines?q=zz-no-routine", "teacher");
  check("Search hides a non-match", !noMatch.text.includes(editedTitle));

  const organizeForm = findForm(detail.text, "organize_routine");
  await post("/classroom/c-bio/routines", "teacher", organizeForm, { class_id: "c-bio", routine_id: created?.id });
  const organized = (await pool.query("SELECT meta FROM records WHERE id=$1", [created?.id])).rows[0];
  check("Organize unpins the routine", JSON.parse(organized?.meta || "{}").pinned === false, String(JSON.parse(organized?.meta || "{}").pinned));

  const shareForm = findForm(detail.text, "share_routine");
  await post("/classroom/c-bio/routines", "teacher", shareForm, { class_id: "c-bio", routine_id: created?.id, audience: "families" });
  const familyOnly = (await pool.query("SELECT visibility FROM records WHERE id=$1", [created?.id])).rows[0];
  check("Share changes the audience", familyOnly?.visibility === "families", familyOnly?.visibility);
  const studentBeforePublish = await get("/classroom/c-bio/routines", "student");
  check("Student cannot read a family-only draft", !studentBeforePublish.text.includes(editedTitle));

  const reviewForm = findForm(detail.text, "review_routine");
  await post("/classroom/c-bio/routines", "teacher", reviewForm, { class_id: "c-bio", routine_id: created?.id, status: "published", review_note: "Reviewed for the new term." });
  const published = (await pool.query("SELECT status, meta FROM records WHERE id=$1", [created?.id])).rows[0];
  check("Review publishes with a note", published?.status === "published" && JSON.parse(published?.meta || "{}").review_note === "Reviewed for the new term.");
  const parentView = await get("/classroom/c-bio/routines", "parent");
  check("Verified guardian reads a published routine", parentView.text.includes(editedTitle));
  const studentStillHidden = await get("/classroom/c-bio/routines", "student");
  check("Families-only routine stays hidden from students", !studentStillHidden.text.includes(editedTitle));

  const shareClassForm = findForm(parentView.text, "share_routine");
  check("Staff controls are not rendered to a guardian", !shareClassForm);
  await post("/classroom/c-bio/routines", "teacher", shareForm, { class_id: "c-bio", routine_id: created?.id, audience: "class" });
  await post("/classroom/c-bio/routines", "teacher", findForm(detail.text, "review_routine"), { class_id: "c-bio", routine_id: created?.id, status: "published", review_note: "Shared with students and families." });
  const studentView = await get("/classroom/c-bio/routines", "student");
  check("Student reads a class-published routine", studentView.text.includes(editedTitle));

  const notifyForm = findForm(detail.text, "notify_routine");
  await post("/classroom/c-bio/routines", "teacher", notifyForm, { class_id: "c-bio", routine_id: created?.id });
  const notification = (await pool.query(
    "SELECT COUNT(*)::int AS n FROM notifications WHERE category='classroom' AND title=$1 AND user_id IN ('u-student','u-parent')", [`Class routine: ${editedTitle}`]
  )).rows[0];
  check("Notify reaches the class audience", Number(notification?.n || 0) >= 1, String(notification?.n));

  const history = await get(`/classroom/c-bio/routines?routine=${encodeURIComponent(created?.id || "")}`, "teacher");
  check("History shows create and review", history.text.includes("classroom_routine.create") && history.text.includes("classroom_routine.review"));

  const report = await fetch(`${BASE}/api/classroom/c-bio/routines/export`, { headers: { Cookie: cookie("teacher") } });
  const reportText = await report.text();
  check("CSV report contains the routine", report.status === 200 && reportText.includes(editedTitle), String(report.status));
  check("CSV report is private and no-store", (report.headers.get("cache-control") || "").includes("no-store"));
  const studentReport = await fetch(`${BASE}/api/classroom/c-bio/routines/export`, { headers: { Cookie: cookie("student") } });
  check("Student cannot export staff report", studentReport.status === 403, String(studentReport.status));
  const otherSchool = await get("/classroom/c-bio/routines", "other");
  check("Another school cannot open the class", otherSchool.status === 404, String(otherSchool.status));
  const otherClass = await get("/classroom/c-bio/routines", "otherClass");
  check("Another class teacher cannot open the class", otherClass.status === 404, String(otherClass.status));

  const editedAgain = findForm(history.text, "update_routine");
  await post("/classroom/c-bio/routines", "teacher", editedAgain, {
    class_id: "c-bio", routine_id: created?.id, title: editedTitle, body: "Updated steps for the next term.", category: "Transition", schedule: "Before lunch", audience: "class", pinned: "",
  });
  const afterEdit = (await pool.query("SELECT status FROM records WHERE id=$1", [created?.id])).rows[0];
  check("Editing a published routine returns it to review", afterEdit?.status === "draft", afterEdit?.status);
} catch (error) {
  console.error("Classroom routines audit crashed:", error);
  failed++;
} finally {
  if (createdId) {
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`Class routine: %${suffix}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [createdId]);
    await pool.query("DELETE FROM records WHERE id = $1", [createdId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}

console.log(`\nClassroom routines suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
