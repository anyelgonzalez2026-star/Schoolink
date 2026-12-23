/**
 * Group assignment lifecycle, authorization and report audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assignments-scheduling-attendance-test.mjs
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
const assignmentId = `asg_group_${suffix}`;
const marker = `Group Assignment Audit ${suffix}`;
const reviewNote = `${marker} reviewed for balance and learning needs`;
const tokens = {
  teacher: `group-teacher-${suffix}`,
  student: `group-student-${suffix}`,
  parent: `group-parent-${suffix}`,
  admin: `group-admin-${suffix}`,
  other: `group-other-${suffix}`,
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
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) for (const item of value) fd.append(key, String(item));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }
function groupRows() {
  return all(
    `SELECT * FROM records WHERE app = 'assignment_group' AND school_id = 's-northfield'
       AND (meta::jsonb ->> 'assignment_id') = $1 ORDER BY created_at`,
    assignmentId
  );
}
function metaOf(group) {
  try { return JSON.parse(group?.meta || "{}"); } catch { return {}; }
}

let created = false;
const started = new Date().toISOString();
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    student: await one("SELECT id, name FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    student2: await one("SELECT id, name FROM users WHERE id = 'u-student2' AND school_id = 's-northfield'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    cls: await one("SELECT id, teacher_id FROM classes WHERE id = 'c-bio' AND school_id = 's-northfield'"),
    link: await one("SELECT 1 FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student' AND status = 'verified'"),
    enrolled1: await one("SELECT 1 FROM enrollments WHERE class_id = 'c-bio' AND user_id = 'u-student' AND role = 'student' AND status = 'enrolled'"),
    enrolled2: await one("SELECT 1 FROM enrollments WHERE class_id = 'c-bio' AND user_id = 'u-student2' AND role = 'student' AND status = 'enrolled'"),
  };
  if (Object.values(fixtures).some((row) => !row) || fixtures.cls.teacher_id !== fixtures.teacher.id) {
    throw new Error("Group assignment fixtures are missing or c-bio is not owned by u-teacher.");
  }
  for (const [role, userId] of [[
    "teacher", fixtures.teacher.id,
  ], ["student", fixtures.student.id], ["parent", fixtures.parent.id], ["admin", fixtures.admin.id], ["other", fixtures.other.id]]) {
    await pool.query(
      "INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING",
      [tokens[role], userId]
    );
  }
  await pool.query(
    `INSERT INTO assignments (id, class_id, school_id, title, instructions, type, points, due_at, rubric, status, allow_late, created_by, created_at)
     VALUES ($1,'c-bio','s-northfield',$2,$3,'project',100,now()+interval '3 days',NULL,'published',1,$4,now())`,
    [assignmentId, marker, `${marker} instructions`, fixtures.teacher.id]
  );
  created = true;

  const teacherPage = await get(`/assignments/${assignmentId}/groups`, "teacher");
  check("teacher opens group assignment controls", teacherPage.status === 200 && teacherPage.text.includes("Create a group") && teacherPage.text.includes("Share and review"), String(teacherPage.status));
  const createForm = findForm(teacherPage.text, ["assignment_id", "name", "members"], "Create group");
  check("create group form has real fields", !!createForm, "missing create form");

  const createdGroup = await post(`/assignments/${assignmentId}/groups`, "teacher", createForm, {
    name: "Group A", members: [fixtures.student.id],
  });
  let groups = await groupRows();
  const first = groups[0];
  check("create group persists one enrolled member", [302, 303, 307].includes(createdGroup.status) && groups.length === 1 && first?.title === "Group A" && metaOf(first).member_ids?.length === 1, `${createdGroup.status}`);

  const afterCreate = await get(`/assignments/${assignmentId}/groups`, "teacher");
  const editForm = findForm(afterCreate.text, ["group_id", "name", "members"], "Save group");
  check("created group exposes an edit form", !!editForm, "missing edit form");
  const edited = await post(`/assignments/${assignmentId}/groups`, "teacher", editForm, {
    name: "Group A Edited", members: [fixtures.student.id, fixtures.student2.id],
  });
  groups = await groupRows();
  check("edit updates the same group and members", [302, 303, 307].includes(edited.status) && groups[0]?.id === first?.id && groups[0]?.title === "Group A Edited" && metaOf(groups[0]).member_ids?.length === 2, `${edited.status}`);

  const search = await get(`/assignments/${assignmentId}/groups?q=${encodeURIComponent("Edited")}`, "teacher");
  const noSearch = await get(`/assignments/${assignmentId}/groups?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("group search finds a match and hides a non-match", search.status === 200 && search.text.includes("Group A Edited") && !noSearch.text.includes("Group A Edited"), String(search.status));

  const studentDraft = await get(`/assignments/${assignmentId}/groups`, "student");
  check("student cannot see draft groups", studentDraft.status === 200 && !studentDraft.text.includes("Group A Edited") && studentDraft.text.includes("No shared group yet"), String(studentDraft.status));

  const splitForm = findForm(teacherPage.text, ["assignment_id", "group_size"], "balanced groups");
  const organized = await post(`/assignments/${assignmentId}/groups`, "teacher", splitForm, { group_size: "2" });
  groups = await groupRows();
  const groupedIds = groups.flatMap((group) => metaOf(group).member_ids || []);
  const roster = await all("SELECT user_id AS id FROM enrollments WHERE class_id = 'c-bio' AND role = 'student' AND status = 'enrolled'");
  const rosterIds = roster.map((row) => row.id).sort();
  check("balanced split covers every enrolled student once", [302, 303, 307].includes(organized.status) && groups.length >= 1 && [...new Set(groupedIds)].sort().join(",") === rosterIds.join(",") && groupedIds.length === rosterIds.length, `${organized.status} groups=${groups.length}`);

  const shareForm = findForm(teacherPage.text, ["assignment_id"], "Share groups with class");
  const shared = await post(`/assignments/${assignmentId}/groups`, "teacher", shareForm, {});
  groups = await groupRows();
  check("share publishes every group to the class", [302, 303, 307].includes(shared.status) && groups.every((group) => group.status === "published" && group.visibility === "class"), `${shared.status}`);

  const studentShared = await get(`/assignments/${assignmentId}/groups`, "student");
  const parentShared = await get(`/assignments/${assignmentId}/groups`, "parent");
  check("student sees only their shared group", studentShared.status === 200 && studentShared.text.includes("Group 1") && studentShared.text.includes(fixtures.student.name), String(studentShared.status));
  check("verified guardian sees their child's shared group", parentShared.status === 200 && parentShared.text.includes("Group 1") && parentShared.text.includes(fixtures.student.name), String(parentShared.status));
  const otherPage = await get(`/assignments/${assignmentId}/groups`, "other");
  check("unrelated teacher cannot open the group page", otherPage.status === 404, String(otherPage.status));

  const notifyForm = findForm(teacherPage.text, ["assignment_id"], "Notify students and guardians");
  const notified = await post(`/assignments/${assignmentId}/groups`, "teacher", notifyForm, {});
  const studentNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND link = $2 AND created_at >= $3", `%${marker}%`, `/assignments/${assignmentId}/groups`, started);
  const parentNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND title LIKE $1 AND link = $2 AND created_at >= $3", `%${marker}%`, `/assignments/${assignmentId}/groups`, started);
  check("group notify reaches the student and verified guardian", [302, 303, 307].includes(notified.status) && !!studentNotice && !!parentNotice, `${notified.status}`);

  const reviewForm = findForm(teacherPage.text, ["assignment_id", "review_note"], "Save review");
  const reviewed = await post(`/assignments/${assignmentId}/groups`, "teacher", reviewForm, { review_note: reviewNote });
  groups = await groupRows();
  const groupReview = groups.every((group) => metaOf(group).review_note === reviewNote && !!metaOf(group).reviewed_at);
  const reviewAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'assignment.group.review' AND target = $1", assignmentId);
  check("review records the note, reviewer and audit entry", [302, 303, 307].includes(reviewed.status) && groupReview && !!reviewAudit, `${reviewed.status}`);

  const history = await get(`/assignments/${assignmentId}/groups`, "teacher");
  check("group history renders create, share, review and notify actions", history.status === 200 && history.text.includes("create") && history.text.includes("share") && history.text.includes("review") && history.text.includes("notify"), String(history.status));

  const csv = await get(`/api/assignments/${assignmentId}/groups/export`, "teacher");
  check("teacher exports a private scoped group CSV", csv.status === 200 && csv.headers.get("cache-control")?.includes("no-store") && csv.text.includes("Group 1") && csv.text.includes(fixtures.student.name), String(csv.status));
  const studentCsv = await get(`/api/assignments/${assignmentId}/groups/export`, "student");
  const parentCsv = await get(`/api/assignments/${assignmentId}/groups/export`, "parent");
  const anonymousCsv = await fetch(`${BASE}/api/assignments/${assignmentId}/groups/export`, { redirect: "manual" });
  check("student, guardian and signed-out CSV requests are denied", studentCsv.status === 403 && parentCsv.status === 403 && anonymousCsv.status === 401, `${studentCsv.status}/${parentCsv.status}/${anonymousCsv.status}`);

  const beforeForged = (await groupRows()).length;
  const forged = await post(`/assignments/${assignmentId}/groups`, "student", createForm, { name: "Forged group", members: [fixtures.student.id] });
  check("student cannot create a group", [302, 303, 307, 500].includes(forged.status) && (await groupRows()).length === beforeForged, `${forged.status}`);

  const outside = await post(`/assignments/${assignmentId}/groups`, "teacher", createForm, { name: "Outside student", members: [fixtures.parent.id] });
  check("group rejects a member outside the class roster", [302, 303, 307].includes(outside.status) && (await groupRows()).length === beforeForged, `${outside.status}`);
} catch (error) {
  failed++;
  console.error("Group assignment audit crashed:", error);
} finally {
  if (created) {
    await pool.query("DELETE FROM notifications WHERE link = $1 AND created_at >= $2", [`/assignments/${assignmentId}/groups`, started]);
    await pool.query("DELETE FROM records WHERE app = 'assignment_group' AND school_id = 's-northfield' AND (meta::jsonb ->> 'assignment_id') = $1", [assignmentId]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [assignmentId, started]);
    await pool.query("DELETE FROM assignments WHERE id = $1", [assignmentId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nGroup assignment suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
