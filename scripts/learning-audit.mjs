/**
 * Learning goals and reflections audit.
 * Uses real sessions, forms, page routes and CSV exports. Cleans its records.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/learning-audit.mjs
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
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const users = { teacher: "u-teacher", student: "u-student", otherSchool: "u-teacher2" };
const tokens = {};
for (const [role, userId] of Object.entries(users)) {
  const token = `learning-audit-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await pool.query(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5)",
    [token, userId, stamp, expires, "schoolink-learning-audit"]
  );
}
function cookie(role) {
  return `schoolink_session=${tokens[role]}`;
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
function parseForms(html) {
  const forms = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_[a-f0-9]+/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1];
      if (name && !name.startsWith("$ACTION")) inputs[name] = value || "";
    }
    for (const tag of match[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    for (const tag of match[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    forms.push({ actionId, inputs });
  }
  return forms;
}
function findForm(html, required, predicate = () => true) {
  return parseForms(html).find(
    (form) => required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) && predicate(form)
  );
}
async function post(path, role, form, fields) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value ?? ""));
  const res = await fetch(BASE + path, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE, Cookie: cookie(role) },
  });
  return { status: res.status, location: res.headers.get("location") || "", text: await res.text().catch(() => "") };
}

const createdGoals = [];
const createdReflections = [];
const prefix = `AUDIT Learning ${Date.now().toString(36)}`;

try {
  // 1. Create a private goal, then a goal shared with authorized staff.
  const goalsPage = await get("/learning-paths?tab=goals", "student");
  const goalForm = findForm(goalsPage.text, ["title", "skill", "current", "target", "visibility", "note"]);
  check("student can open the goals tab", goalsPage.status === 200 && !!goalForm);
  const privateTitle = `${prefix} Private`;
  const privateCreate = await post("/learning-paths?tab=goals", "student", goalForm, {
    title: privateTitle,
    skill: "Audit skill",
    current: 10,
    target: 80,
    visibility: "private",
    note: "Private goal",
  });
  const privateGoal = (
    await pool.query(
      "SELECT id, owner_id, status, visibility, meta FROM records WHERE app = 'learning_goal' AND title = $1 AND owner_id = 'u-student'",
      [privateTitle]
    )
  ).rows[0];
  if (privateGoal) createdGoals.push(privateGoal.id);
  check("create a private learning goal", [200, 303, 307].includes(privateCreate.status) && privateGoal?.visibility === "private" && privateGoal?.status === "active");

  const sharedPage = await get("/learning-paths?tab=goals", "student");
  const sharedForm = findForm(sharedPage.text, ["title", "skill", "current", "target", "visibility", "note"]);
  const sharedTitle = `${prefix} Shared`;
  const sharedCreate = await post("/learning-paths?tab=goals", "student", sharedForm, {
    title: sharedTitle,
    skill: "Audit shared skill",
    current: 10,
    target: 80,
    visibility: "school",
    note: "Shared goal",
  });
  const sharedGoal = (
    await pool.query(
      "SELECT id, owner_id, status, visibility, meta FROM records WHERE app = 'learning_goal' AND title = $1 AND owner_id = 'u-student'",
      [sharedTitle]
    )
  ).rows[0];
  if (sharedGoal) createdGoals.push(sharedGoal.id);
  check("create a shared learning goal", [200, 303, 307].includes(sharedCreate.status) && sharedGoal?.visibility === "school");

  // 2. Private goals stay private. Shared goals are visible to the class teacher.
  const teacherPrivatePage = await get("/learning-paths?tab=goals", "teacher");
  check("teacher cannot see a student's private goal", teacherPrivatePage.status === 200 && !teacherPrivatePage.text.includes(privateTitle));
  check("teacher can see a shared student goal", teacherPrivatePage.text.includes(sharedTitle));
  const otherSchoolPage = await get("/learning-paths?tab=goals", "otherSchool");
  check("another school cannot see the shared goal", otherSchoolPage.status === 200 && !otherSchoolPage.text.includes(sharedTitle));

  // 3. Search and update. The teacher update creates a student notification and version history.
  const searchPage = await get(`/learning-paths?tab=goals&q=${encodeURIComponent(prefix)}`, "student");
  check("search finds the student's goals", searchPage.status === 200 && searchPage.text.includes(privateTitle) && searchPage.text.includes(sharedTitle));
  const teacherSharedPage = await get(`/learning-paths?tab=goals&q=${encodeURIComponent(sharedTitle)}`, "teacher");
  const updateForm = findForm(teacherSharedPage.text, ["goal_id", "current", "target", "status", "note"], (form) => form.inputs.goal_id === sharedGoal.id);
  const update = await post(`/learning-paths?tab=goals&q=${encodeURIComponent(sharedTitle)}`, "teacher", updateForm, {
    goal_id: sharedGoal.id,
    current: 40,
    target: 80,
    status: "active",
    note: "Updated by teacher",
  });
  const updatedGoal = (await pool.query("SELECT meta, status FROM records WHERE id = $1", [sharedGoal.id])).rows[0];
  const updatedMeta = JSON.parse(updatedGoal?.meta || "{}");
  check("teacher can update a shared goal", [200, 303, 307].includes(update.status) && updatedMeta.current === 40 && updatedMeta.target === 80, `status=${update.status} location=${update.location}`);
  const notification = (
    await pool.query(
      "SELECT id FROM notifications WHERE user_id = 'u-student' AND title = $1 ORDER BY created_at DESC LIMIT 1",
      [`Goal updated: ${sharedTitle}`]
    )
  ).rows[0];
  check("teacher goal update notifies the student", !!notification);
  const history = (
    await pool.query(
      "SELECT action, meta FROM audit_logs WHERE target = $1 AND action IN ('learning_goal.create','learning_goal.update') ORDER BY created_at",
      [sharedGoal.id]
    )
  ).rows;
  check("goal changes are recorded in history", history.length >= 2 && history.some((row) => row.action === "learning_goal.update"));
  const studentPage = await get(`/learning-paths?tab=goals&q=${encodeURIComponent(sharedTitle)}`, "student");
  check("goal history is visible to the owner", studentPage.text.includes("Goal history") && /Progress changed from 10% to 40%/.test(studentPage.text));

  // 4. Role-scoped goal reports.
  const studentGoalsCsv = await fetch(`${BASE}/api/learning-paths/export?type=goals`, { headers: { Cookie: cookie("student") } });
  const studentGoalsText = await studentGoalsCsv.text();
  check("student goal report includes own goals", studentGoalsCsv.status === 200 && studentGoalsText.includes(privateTitle) && studentGoalsText.includes(sharedTitle));
  const teacherGoalsCsv = await fetch(`${BASE}/api/learning-paths/export?type=goals`, { headers: { Cookie: cookie("teacher") } });
  const teacherGoalsText = await teacherGoalsCsv.text();
  check("teacher goal report excludes private goals", teacherGoalsCsv.status === 200 && teacherGoalsText.includes(sharedTitle) && !teacherGoalsText.includes(privateTitle));
  check("goal report is private and non-cacheable", teacherGoalsCsv.headers.get("cache-control") === "private, no-store" && teacherGoalsCsv.headers.get("x-content-type-options") === "nosniff");

  // 5. Reflections: private first, then shared with the class teacher.
  const reflectionPage = await get("/learning-paths?tab=reflections", "student");
  const reflectionForm = findForm(reflectionPage.text, ["title", "skill", "mood", "visibility", "body"]);
  check("student can open the reflections tab", reflectionPage.status === 200 && !!reflectionForm);
  const reflectionTitle = `${prefix} Reflection`;
  const reflectionCreate = await post("/learning-paths?tab=reflections", "student", reflectionForm, {
    title: reflectionTitle,
    skill: "Audit reflection",
    mood: "curious",
    visibility: "private",
    body: "A private reflection for the audit.",
  });
  const reflection = (
    await pool.query("SELECT id, visibility FROM records WHERE app = 'learning_reflection' AND title = $1 AND owner_id = 'u-student'", [reflectionTitle])
  ).rows[0];
  if (reflection) createdReflections.push(reflection.id);
  check("create a private reflection", [200, 303, 307].includes(reflectionCreate.status) && reflection?.visibility === "private");
  const teacherReflectionPage = await get("/learning-paths?tab=reflections", "teacher");
  check("teacher cannot see a private reflection", !teacherReflectionPage.text.includes(reflectionTitle));

  const ownerReflectionPage = await get(`/learning-paths?tab=reflections&q=${encodeURIComponent(reflectionTitle)}`, "student");
  const reflectionEdit = findForm(ownerReflectionPage.text, ["reflection_id", "title", "skill", "mood", "body", "visibility"], (form) => form.inputs.reflection_id === reflection.id);
  const shareReflection = await post(`/learning-paths?tab=reflections&q=${encodeURIComponent(reflectionTitle)}`, "student", reflectionEdit, {
    reflection_id: reflection.id,
    title: reflectionTitle,
    skill: "Audit reflection",
    mood: "proud",
    body: "A reflection now shared with the teacher.",
    visibility: "school",
  });
  const sharedReflection = (await pool.query("SELECT visibility FROM records WHERE id = $1", [reflection.id])).rows[0];
  check("student can share a reflection without editing rights for others", [200, 303, 307].includes(shareReflection.status) && sharedReflection?.visibility === "school");
  const teacherSharedReflection = await get(`/learning-paths?tab=reflections&q=${encodeURIComponent(reflectionTitle)}`, "teacher");
  check("teacher can see the shared reflection", teacherSharedReflection.text.includes(reflectionTitle) && teacherSharedReflection.text.includes("reflection now shared"));
  const reflectionNotice = (
    await pool.query(
      "SELECT id FROM notifications WHERE user_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1",
      [`Shared reflection: ${reflectionTitle}`]
    )
  ).rows[0];
  check("sharing a reflection notifies the class teacher", !!reflectionNotice);

  // 6. Role-scoped reflection reports.
  const studentReflectionCsv = await fetch(`${BASE}/api/learning-paths/export?type=reflections`, { headers: { Cookie: cookie("student") } });
  const studentReflectionText = await studentReflectionCsv.text();
  check("student reflection report includes own reflection", studentReflectionCsv.status === 200 && studentReflectionText.includes(reflectionTitle));
  const teacherReflectionCsv = await fetch(`${BASE}/api/learning-paths/export?type=reflections`, { headers: { Cookie: cookie("teacher") } });
  const teacherReflectionText = await teacherReflectionCsv.text();
  check("teacher reflection report includes shared reflection", teacherReflectionCsv.status === 200 && teacherReflectionText.includes(reflectionTitle));
} finally {
  for (const goalId of createdGoals) {
    await pool.query("DELETE FROM notifications WHERE title LIKE 'Goal updated: AUDIT Learning%'").catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [goalId]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = $1", [goalId]).catch(() => {});
  }
  for (const reflectionId of createdReflections) {
    await pool.query("DELETE FROM notifications WHERE title LIKE 'Shared reflection: AUDIT Learning%'").catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [reflectionId]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = $1", [reflectionId]).catch(() => {});
  }
  for (const token of Object.values(tokens)) await pool.query("DELETE FROM sessions WHERE token = $1", [token]).catch(() => {});
  await pool.end();
}

console.log(`\nLearning suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
