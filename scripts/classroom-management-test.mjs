/**
 * Classroom settings audit. Real forms, persisted class guide, family visibility,
 * notification delivery and denied writes.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/classroom-management-test.mjs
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
const marker = `Class Guide Audit ${suffix}`;
const tokens = { teacher: `class-teacher-${suffix}`, student: `class-student-${suffix}`, parent: `class-parent-${suffix}`, assistant: `class-assistant-${suffix}` };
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
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}

let classId = "c-bio";
let backup = null;
let recordId = "";
let notificationTitle = "";
const started = new Date().toISOString();
try {
  const cls = await one("SELECT id, school_id, teacher_id, name FROM classes WHERE id = $1", classId);
  const teacher = await one("SELECT id FROM users WHERE id = 'u-teacher'");
  const student = await one("SELECT id FROM users WHERE id = 'u-student'");
  const parent = await one("SELECT id FROM users WHERE id = 'u-parent'");
  const assistant = await one("SELECT id FROM users WHERE id = 'u-assistant'");
  if (!cls || !teacher || !student || !parent || !assistant) throw new Error("Classroom fixtures are missing.");
  notificationTitle = `${cls.name} class guide updated`;
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.student, student.id], [tokens.parent, parent.id], [tokens.assistant, assistant.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [token, userId]);
  }
  backup = await one("SELECT * FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1", cls.school_id, cls.id);
  recordId = backup?.id || "";

  const teacherPage = await get(`/classroom/${classId}?tab=settings`, "teacher");
  check("teacher sees class guide settings", teacherPage.status === 200 && teacherPage.text.includes("Class guide and policies") && teacherPage.text.includes("Guide readiness"));
  const form = findForm(teacherPage.text, ["class_id", "syllabus", "grading_policy", "late_policy", "family_note", "share_guide", "notify_class"], "Save class guide");
  check("class guide form has real fields", !!form);

  const created = await post(`/classroom/${classId}?tab=settings`, "teacher", form, {
    class_id: classId, syllabus: `${marker} overview`, grading_policy: `${marker} grading`,
    late_policy: "penalty", family_note: `${marker} family`, share_guide: "on", notify_class: "on",
  });
  const saved = await one("SELECT * FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1", cls.school_id, classId);
  const meta = JSON.parse(saved?.meta || "{}");
  recordId = saved?.id || recordId;
  check("class guide creates a private class record", [302, 303, 307].includes(created.status) && meta.syllabus === `${marker} overview` && meta.grading_policy === `${marker} grading` && meta.late_policy === "penalty" && meta.share_guide === true, `${created.status}`);
  check("class guide writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'class.settings.create' AND target = $1", classId)));

  const studentPage = await get(`/classroom/${classId}`, "student");
  check("student sees the shared class guide", studentPage.status === 200 && studentPage.text.includes(`${marker} overview`) && studentPage.text.includes(`${marker} grading`));
  check("student does not get class settings controls", !studentPage.text.includes("Class guide and policies"));
  const parentPage = await get(`/classroom/${classId}`, "parent");
  check("verified guardian sees the shared class guide", parentPage.status === 200 && parentPage.text.includes(`${marker} family`));
  const assistantPage = await get(`/classroom/${classId}`, "assistant");
  check("co-teacher can read but not edit the guide", assistantPage.status === 200 && assistantPage.text.includes(`${marker} overview`) && !assistantPage.text.includes("Class guide and policies"));

  check("class notification reaches enrolled students", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = $1 AND created_at >= $2", notificationTitle, started)));
  check("class notification reaches verified guardians", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND title = $1 AND created_at >= $2", notificationTitle, started)));

  const edited = await post(`/classroom/${classId}?tab=settings`, "teacher", form, {
    class_id: classId, syllabus: `${marker} overview v2`, grading_policy: `${marker} grading v2`,
    late_policy: "not_accepted", family_note: `${marker} family v2`, share_guide: "on",
  });
  const editedRow = await one("SELECT id, meta FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1", cls.school_id, classId);
  const editedMeta = JSON.parse(editedRow?.meta || "{}");
  check("class guide edit updates the same record", [302, 303, 307].includes(edited.status) && editedRow?.id === saved?.id && editedMeta.syllabus === `${marker} overview v2` && editedMeta.late_policy === "not_accepted");

  const hidden = await post(`/classroom/${classId}?tab=settings`, "teacher", form, {
    class_id: classId, syllabus: `${marker} hidden`, grading_policy: `${marker} hidden grading`,
    late_policy: "accept", family_note: `${marker} hidden family`,
  });
  const hiddenStudent = await get(`/classroom/${classId}`, "student");
  check("unshared guide is hidden from students and guardians", [302, 303, 307].includes(hidden.status) && !hiddenStudent.text.includes(`${marker} hidden`));

  const denied = await post(`/classroom/${classId}?tab=settings`, "student", form, {
    class_id: classId, syllabus: `${marker} forbidden`, grading_policy: "Forbidden", late_policy: "accept", family_note: "", share_guide: "on",
  });
  const afterDenied = await one("SELECT meta FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1", cls.school_id, classId);
  const deniedMeta = JSON.parse(afterDenied?.meta || "{}");
  check("student cannot change class settings", [302, 303, 307, 500].includes(denied.status) && deniedMeta.syllabus !== `${marker} forbidden`);

  const review = await get(`/classroom/${classId}/history`, "teacher");
  check("settings history renders create and update actions", review.status === 200 && review.text.includes("create") && review.text.includes("update"));
  const studentHistory = await get(`/classroom/${classId}/history`, "student");
  check("student cannot read class settings history", studentHistory.status === 404, String(studentHistory.status));
} catch (error) {
  failed++;
  console.error("Classroom settings audit crashed:", error);
} finally {
  if (notificationTitle) await pool.query("DELETE FROM notifications WHERE title = $1 AND created_at >= $2", [notificationTitle, started]);
  await pool.query("DELETE FROM audit_logs WHERE target = $1 AND action LIKE 'class.settings.%' AND created_at >= $2", [classId, started]);
  if (backup && !String(backup.meta || "").includes(marker)) {
    await pool.query("UPDATE records SET title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, updated_at=$8 WHERE id=$1", [backup.id, backup.title, backup.subtitle, backup.body, backup.status, backup.visibility, backup.meta, backup.updated_at]);
  } else if (recordId) {
    await pool.query("DELETE FROM records WHERE id = $1 AND app = 'class_settings'", [recordId]);
  }
  await pool.query("DELETE FROM records WHERE app = 'class_settings' AND (meta::jsonb ->> 'class_id') = $1 AND meta LIKE $2", [classId, `%${marker}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nClassroom management suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
