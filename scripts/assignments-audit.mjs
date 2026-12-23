/**
 * Assignment domain audit. Exercises real forms and routes against a running app.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assignments-audit.mjs
 */
import pg from "pg";

const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3000";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } });

function toPg(sql) {
  let out = "";
  let n = 0;
  let quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "\x27") {
      if (quoted && sql[i + 1] === "\x27") { out += "\x27\x27"; i++; continue; }
      quoted = !quoted;
      out += ch;
      continue;
    }
    if (ch === "?" && !quoted) { n += 1; out += "$" + n; continue; }
    out += ch;
  }
  return out;
}
async function one(sql, ...args) {
  const result = await pool.query(toPg(sql), args);
  return result.rows[0];
}
async function all(sql, ...args) {
  const result = await pool.query(toPg(sql), args);
  return result.rows;
}
async function run(sql, ...args) {
  return pool.query(toPg(sql), args);
}

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const roles = { teacher: "u-teacher", student: "u-student", other: "u-teacher2" };
const tokens = {};
for (const [role, userId] of Object.entries(roles)) {
  const token = `assign-audit-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await run("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)", token, userId, stamp, expires, "schoolink-assignments-audit");
}

let passed = 0;
let failed = 0;
const lines = [];
function check(name, ok, detail = "") {
  if (ok) { passed++; lines.push(`PASS  ${name}`); }
  else { failed++; lines.push(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
function cookie(role) { return `schoolink_session=${tokens[role]}`; }
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location"), text };
}
function parseForms(html) {
  const out = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = m[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1];
      if (name && !name.startsWith("$ACTION")) inputs[name] = value || "";
    }
    for (const tag of m[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    for (const tag of m[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: m[1] });
  }
  return out;
}
function findForm(html, required, predicate = () => true) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) && predicate(form)
  );
}
async function post(path, role, form, fields) {
  if (!form) throw new Error(`No form on ${path}`);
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

const createdAssignments = [];
let classId = "";
try {
  const cls = await one("SELECT id FROM classes WHERE teacher_id = 'u-teacher' AND archived = 0 LIMIT 1");
  classId = cls?.id || "";
  if (!classId) throw new Error("No class owned by u-teacher.");

  // 1. Create an assignment with a rubric.
  const classPage = await get(`/classroom/${classId}?tab=assignments`, "teacher");
  const createForm = findForm(classPage.text, ["class_id", "title", "instructions", "type", "points", "due_at", "rubric"]);
  const createRes = await post(`/classroom/${classId}?tab=assignments`, "teacher", createForm, {
    class_id: classId,
    title: "AUDIT Rubric Assignment",
    instructions: "Explain the audit rubric.",
    type: "homework",
    points: "100",
    due_at: "2026-12-20T17:00",
    allow_late: "on",
    rubric: "Argument | 40\nEvidence | 40\nWriting | 20",
  });
  const assignment = await one("SELECT id, title, points, due_at, rubric, allow_late FROM assignments WHERE title = 'AUDIT Rubric Assignment' AND class_id = ?", classId);
  if (assignment) createdAssignments.push(assignment.id);
  const rubric = assignment?.rubric ? JSON.parse(assignment.rubric) : [];
  check("create assignment with a rubric", !!assignment && rubric.length === 3 && rubric[0].criterion === "Argument" && rubric.reduce((n, r) => n + r.points, 0) === 100 && [200, 303, 307].includes(createRes.status), JSON.stringify(rubric));
  const createNote = await one("SELECT id FROM notifications WHERE title LIKE 'New assignment: AUDIT Rubric Assignment%' LIMIT 1");
  check("assignment creation notifies the class", !!createNote);
  if (!assignment) throw new Error("Assignment creation failed.");

  // 2. Edit the assignment and its rubric.
  const detail = await get(`/assignments/${assignment.id}`, "teacher");
  const editForm = findForm(detail.text, ["assignment_id", "title", "instructions", "type", "points", "due_at", "rubric"]);
  const editRes = await post(`/assignments/${assignment.id}`, "teacher", editForm, {
    assignment_id: assignment.id,
    title: "AUDIT Rubric Assignment Edited",
    instructions: "Edited instructions.",
    type: "project",
    points: "120",
    due_at: "2026-12-21T17:00",
    allow_late: "on",
    rubric: "Research | 50\nEvidence | 50\nPresentation | 20",
  });
  const edited = await one("SELECT title, type, points, rubric FROM assignments WHERE id = ?", assignment.id);
  const editedRubric = edited?.rubric ? JSON.parse(edited.rubric) : [];
  check("edit assignment details and rubric", edited?.title === "AUDIT Rubric Assignment Edited" && edited?.points === 120 && edited?.type === "project" && editedRubric.length === 3 && editedRubric.reduce((n, r) => n + r.points, 0) === 120 && [200, 303, 307].includes(editRes.status), JSON.stringify(edited));
  // 3. Rubric is visible on the page.
  const afterEdit = await get(`/assignments/${assignment.id}`, "teacher");
  check("view the deadline and late policy", afterEdit.text.includes("120 points") && afterEdit.text.includes("Late work") && afterEdit.text.includes("Dec 21"));
  check("view the rubric", afterEdit.status === 200 && afterEdit.text.includes("Research") && afterEdit.text.includes("Presentation"));
  check("view the edited instructions", afterEdit.text.includes("Edited instructions."));

  // 4. Reject a late submission when late work is not accepted.
  const lateForm = findForm(classPage.text, ["class_id", "title", "points", "rubric"]);
  await post(`/classroom/${classId}?tab=assignments`, "teacher", lateForm, {
    class_id: classId,
    title: "AUDIT Closed Late Assignment",
    instructions: "Late work is closed.",
    type: "homework",
    points: "50",
    due_at: "2026-12-01T09:00",
    rubric: "",
  });
  const closed = await one("SELECT id FROM assignments WHERE title = 'AUDIT Closed Late Assignment' AND class_id = ?", classId);
  if (closed) createdAssignments.push(closed.id);
  const closedPage = closed ? await get(`/assignments/${closed.id}`, "student") : { text: "" };
  const closedForm = closed ? findForm(closedPage.text, ["assignment_id", "content"]) : null;
  const closedRes = closed ? await post(`/assignments/${closed.id}`, "student", closedForm, { assignment_id: closed.id, content: "Late attempt" }) : { status: 0 };
  const closedSub = closed ? await one("SELECT id FROM submissions WHERE assignment_id = ? AND student_id = 'u-student'", closed.id) : null;
  check("late work is rejected when not accepted", !!closed && !closedSub && [200, 303, 307].includes(closedRes.status) && String(closedRes.location || "").includes("error"), `status=${closedRes.status} location=${closedRes.location}`);

  // 5. Accept a late submission when late work is allowed.
  await post(`/classroom/${classId}?tab=assignments`, "teacher", lateForm, {
    class_id: classId,
    title: "AUDIT Open Late Assignment",
    instructions: "Late work is allowed.",
    type: "homework",
    points: "50",
    due_at: "2026-12-01T09:00",
    allow_late: "on",
    rubric: "",
  });
  const open = await one("SELECT id FROM assignments WHERE title = 'AUDIT Open Late Assignment' AND class_id = ?", classId);
  if (open) createdAssignments.push(open.id);
  const openPage = open ? await get(`/assignments/${open.id}`, "student") : { text: "" };
  const openForm = open ? findForm(openPage.text, ["assignment_id", "content"]) : null;
  const openRes = open ? await post(`/assignments/${open.id}`, "student", openForm, { assignment_id: open.id, content: "Late but allowed" }) : { status: 0 };
  const openSub = open ? await one("SELECT id, content FROM submissions WHERE assignment_id = ? AND student_id = 'u-student'", open.id) : null;
  check("late work is accepted when allowed", !!openSub && openSub.content === "Late but allowed" && [200, 303, 307].includes(openRes.status), `status=${openRes.status}`);

  // 6. Student submits on time, then updates the submission before grading.
  const studentPage = await get(`/assignments/${assignment.id}`, "student");
  const submitForm = findForm(studentPage.text, ["assignment_id", "content"]);
  const submitRes = await post(`/assignments/${assignment.id}`, "student", submitForm, { assignment_id: assignment.id, content: "First draft" });
  const submission = await one("SELECT id, content, status FROM submissions WHERE assignment_id = ? AND student_id = 'u-student'", assignment.id);
  check("student submits an assignment", !!submission && submission.status === "submitted" && submission.content === "First draft" && [200, 303, 307].includes(submitRes.status));
  const submitNotes = await all("SELECT id, category, title, user_id, link FROM notifications WHERE title = 'Submission ready to grade' AND user_id = 'u-teacher' ORDER BY created_at DESC LIMIT 5");
  const submitNote = submitNotes.find((row) => String(row.link || "").startsWith("/assignments/") && createdAssignments.includes(String(row.link).replace("/assignments/", "")));
  check("submission notifies the teacher", !!submitNote, JSON.stringify(submitNotes));
  const studentAgain = await get(`/assignments/${assignment.id}`, "student");
  const updateForm = findForm(studentAgain.text, ["assignment_id", "content"]);
  await post(`/assignments/${assignment.id}`, "student", updateForm, { assignment_id: assignment.id, content: "Revised draft" });
  const revised = submission ? await one("SELECT content FROM submissions WHERE id = ?", submission.id) : null;
  check("student revises a submission before grading", revised?.content === "Revised draft");

  // 7. Grade with feedback and notify the student and guardians.
  const gradingPage = await get(`/assignments/${assignment.id}`, "teacher");
  const gradeForm = findForm(gradingPage.text, ["submission_id", "grade", "feedback"]);
  const gradeRes = submission ? await post(`/assignments/${assignment.id}`, "teacher", gradeForm, { submission_id: submission.id, grade: "95", feedback: "Strong evidence and clear writing." }) : { status: 0 };
  const graded = submission ? await one("SELECT grade, feedback, status FROM submissions WHERE id = ?", submission.id) : null;
  const gradeNote = await one("SELECT id FROM notifications WHERE category = 'grades' AND link = ? ORDER BY created_at DESC LIMIT 1", `/assignments/${assignment.id}`);
  check("grade a submission with feedback", graded?.status === "graded" && graded?.grade === 95 && graded?.feedback === "Strong evidence and clear writing." && [200, 303, 307].includes(gradeRes.status));
  check("grading notifies the student", !!gradeNote);

  // 7b. Edit the feedback by grading again, then view it as the student.
  const regradeRes = submission ? await post(`/assignments/${assignment.id}`, "teacher", gradeForm, { submission_id: submission.id, grade: "98", feedback: "Updated feedback after moderation." }) : { status: 0 };
  const regraded = submission ? await one("SELECT grade, feedback FROM submissions WHERE id = ?", submission.id) : null;
  const studentFeedback = await get(`/assignments/${assignment.id}`, "student");
  check("edit feedback after grading", regraded?.grade === 98 && regraded?.feedback === "Updated feedback after moderation." && [200, 303, 307].includes(regradeRes.status));
  const cleanFeedback = studentFeedback.text.replace(/<!-- -->/g, "");
  const snippet = cleanFeedback.slice(Math.max(0, cleanFeedback.indexOf("Updated feedback") - 300), cleanFeedback.indexOf("Updated feedback") + 120);
  check("student views the feedback", studentFeedback.status === 200 && cleanFeedback.includes("98/120") && cleanFeedback.includes("Updated feedback after moderation."), `status=${studentFeedback.status} snippet=${snippet}`);

  // 8. Points cannot drop below an existing grade.
  const beforeGuard = await get(`/assignments/${assignment.id}`, "teacher");
  const guardForm = findForm(beforeGuard.text, ["assignment_id", "title", "points", "rubric"]);
  const guardRes = await post(`/assignments/${assignment.id}`, "teacher", guardForm, {
    assignment_id: assignment.id,
    title: "AUDIT Rubric Assignment Edited",
    instructions: "Edited instructions.",
    type: "project",
    points: "10",
    due_at: "2026-12-21T17:00",
    allow_late: "on",
    rubric: "Research | 5\nEvidence | 5",
  });
  const afterGuard = await one("SELECT points FROM assignments WHERE id = ?", assignment.id);
  check("points cannot fall below a grade", afterGuard?.points === 120 && String(guardRes.location || "").includes("error"), `points=${afterGuard?.points} status=${guardRes.status}`);

  // 9. Duplicate the assignment as a template.
  const duplicateForm = findForm(beforeGuard.text, ["assignment_id", "class_id"]);
  const duplicateRes = await post(`/assignments/${assignment.id}`, "teacher", duplicateForm, { assignment_id: assignment.id, class_id: classId });
  const duplicate = await one("SELECT id, title, points, due_at, rubric FROM assignments WHERE title = 'AUDIT Rubric Assignment Edited (copy)' AND class_id = ?", classId);
  if (duplicate) createdAssignments.push(duplicate.id);
  const dupRubric = duplicate?.rubric ? JSON.parse(duplicate.rubric) : [];
  check("duplicate an assignment as a template", !!duplicate && duplicate.points === 120 && duplicate.due_at == null && dupRubric.length === 3 && [200, 303, 307].includes(duplicateRes.status), JSON.stringify(duplicate));

  // 10. Teacher exports the grading CSV; student is denied.
  const csv = await get(`/api/assignments/${assignment.id}/export`, "teacher");
  const csvStudent = await get(`/api/assignments/${assignment.id}/export`, "student");
  check("teacher exports the grading CSV", csv.status === 200 && csv.text.split("\r\n")[0].includes("Student") && csv.text.includes("Ava Chen") && csv.text.includes("98"));
  check("student cannot export the grading CSV", csvStudent.status === 403);

  // 11. Student cannot edit the assignment.
  const studentEdit = findForm(studentPage.text, ["assignment_id", "title", "points", "rubric"]);
  const unchanged = await one("SELECT title, points FROM assignments WHERE id = ?", assignment.id);
  check("student cannot edit the assignment", !studentEdit && unchanged?.title === "AUDIT Rubric Assignment Edited");
} catch (error) {
  check("audit completed without an exception", false, error instanceof Error ? error.message : String(error));
} finally {
  if (createdAssignments.length) {
    const placeholders = createdAssignments.map(() => "?").join(",");
    await run(`DELETE FROM submissions WHERE assignment_id IN (${placeholders})`, ...createdAssignments);
    await run(`DELETE FROM notifications WHERE link IN (${createdAssignments.map(() => "?").join(",")})`, ...createdAssignments.map((id) => `/assignments/${id}`));
    await run(`DELETE FROM assignments WHERE id IN (${placeholders})`, ...createdAssignments);
    await run(`DELETE FROM audit_logs WHERE target IN (${placeholders})`, ...createdAssignments);
  }
  await run("DELETE FROM notifications WHERE title LIKE 'New assignment: AUDIT%'");
  await run("DELETE FROM sessions WHERE token LIKE 'assign-audit-%'");
  await run("DELETE FROM audit_logs WHERE meta LIKE '%AUDIT Rubric Assignment%'");
  await pool.end();
  console.log(lines.join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
