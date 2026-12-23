/**
 * Assessment lifecycle, feedback, scoped results and progress denial audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assess-progress-test.mjs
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
const quizId = `quiz_audit_${suffix}`;
const attemptId = `att_audit_${suffix}`;
const marker = `Assessment Audit ${suffix}`;
const feedbackMarker = `Feedback ${suffix}: strong cell diagram, review the membrane.`;
const tokens = {
  teacher: `assess-teacher-${suffix}`,
  student: `assess-student-${suffix}`,
  parent: `assess-parent-${suffix}`,
  admin: `assess-admin-${suffix}`,
  other: `assess-other-${suffix}`,
  district: `assess-district-${suffix}`,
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
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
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
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let created = false;
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    district: await one("SELECT id FROM users WHERE id = 'u-district'"),
    cls: await one("SELECT id, school_id, teacher_id FROM classes WHERE id = 'c-bio'"),
    link: await one("SELECT 1 FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student' AND status = 'verified'"),
    enrolled: await one("SELECT 1 FROM enrollments WHERE class_id = 'c-bio' AND user_id = 'u-student' AND role = 'student' AND status = 'enrolled'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Assessment fixtures are missing.");

  for (const [role, userId] of [["teacher", fixtures.teacher.id], ["student", fixtures.student.id], ["parent", fixtures.parent.id], ["admin", fixtures.admin.id], ["other", fixtures.other.id], ["district", fixtures.district.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [tokens[role], userId]);
  }
  await pool.query(
    `INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at)
     VALUES ($1,'s-northfield','c-bio',$2,$3,$4,'assess',20,'published',$5,now())`,
    [quizId, fixtures.teacher.id, `${marker} Cell Check`, "Assessment lifecycle fixture", JSON.stringify({ show_answers: true, access_code: "", max_attempts: 2, randomize: false })]
  );
  created = true;
  await pool.query(
    `INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES
     ($1,$3,1,'mcq',$4,$5,'Mitochondrion',1,'Energy production'),
     ($2,$3,2,'short',$6,'[]','Cell membrane controls entry and exit.',2,'Look for selective permeability.')`,
    [`q_audit_a_${suffix}`, `q_audit_b_${suffix}`, quizId, `${marker} Which organelle makes ATP?`, JSON.stringify(["Nucleus", "Mitochondrion", "Ribosome"]), `${marker} Explain one function of the cell membrane.`]
  );
  await pool.query(
    `INSERT INTO attempts (id, quiz_id, user_id, answers, score, max_score, status, started_at, submitted_at)
     VALUES ($1,$2,$3,$4,1,3,'submitted',now()-interval '10 minutes',now()-interval '2 minutes')`,
    [attemptId, quizId, fixtures.student.id, JSON.stringify({ [`q_audit_a_${suffix}`]: "Mitochondrion", [`q_audit_b_${suffix}`]: "It controls what enters and leaves." })]
  );

  const teacherResult = await get(`/assess/${quizId}?attempt=${attemptId}`, "teacher");
  check("owner sees the assessment lifecycle controls", teacherResult.status === 200 && teacherResult.text.includes("Assessment lifecycle") && teacherResult.text.includes("Close assessment") && teacherResult.text.includes("Results CSV"), String(teacherResult.status));
  const closeForm = findForm(teacherResult.text, ["quiz_id", "status"], "Close assessment");
  check("close form posts a real status action", !!closeForm, "missing status form");
  const feedbackForm = findForm(teacherResult.text, ["quiz_id", "attempt_id", "feedback"], "Save feedback");
  check("owner gets a written-feedback form", !!feedbackForm, "missing feedback form");

  const closed = await post(`/assess/${quizId}?attempt=${attemptId}`, "teacher", closeForm, { status: "closed" });
  const closedRow = await one("SELECT status FROM quizzes WHERE id = $1", quizId);
  check("closing persists and redirects", [302, 303, 307].includes(closed.status) && closedRow?.status === "closed", `${closed.status} ${closedRow?.status}`);
  const closedAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'quiz.status.closed' AND target = $1", quizId);
  check("closing writes an audit entry", !!closedAudit);
  const closedNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND link = $1 AND title = 'Assessment closed' AND created_at > now()-interval '5 minutes'", `/assess/${quizId}`);
  check("closing notifies the class student", !!closedNotice);

  const closedStudent = await get(`/assess/${quizId}`, "student");
  check("closed assessment blocks new attempts but keeps results", closedStudent.status === 200 && closedStudent.text.includes("This assessment is closed") && !closedStudent.text.includes("Take assessment") && closedStudent.text.includes("1/3"), String(closedStudent.status));

  const savedFeedback = await post(`/assess/${quizId}?attempt=${attemptId}`, "teacher", feedbackForm, { feedback: feedbackMarker });
  const feedbackRow = await one("SELECT id, body FROM records WHERE app = 'assessment_feedback' AND title = $1 AND status = 'active'", attemptId);
  check("written feedback saves for the attempt", [302, 303, 307].includes(savedFeedback.status) && feedbackRow?.body === feedbackMarker, `${savedFeedback.status} ${feedbackRow?.body || "none"}`);
  const feedbackAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'quiz.attempt.feedback' AND target = $1", attemptId);
  check("feedback writes an audit entry", !!feedbackAudit);
  const feedbackNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = 'Assessment feedback' AND link = $1 AND created_at > now()-interval '5 minutes'", `/assess/${quizId}?attempt=${attemptId}`);
  check("feedback notifies the student", !!feedbackNotice);
  const editedFeedbackMarker = `${feedbackMarker} Edited.`;
  const editedFeedback = await post(`/assess/${quizId}?attempt=${attemptId}`, "teacher", feedbackForm, { feedback: editedFeedbackMarker });
  const editedFeedbackRow = await one("SELECT id, body FROM records WHERE app = 'assessment_feedback' AND title = $1 AND status = 'active'", attemptId);
  check("editing feedback updates the same record", [302, 303, 307].includes(editedFeedback.status) && editedFeedbackRow?.id === feedbackRow?.id && editedFeedbackRow?.body === editedFeedbackMarker, `${editedFeedback.status} ${editedFeedbackRow?.body || "none"}`);
  await post(`/assess/${quizId}?attempt=${attemptId}`, "teacher", feedbackForm, { feedback: feedbackMarker });

  const studentResult = await get(`/assess/${quizId}?attempt=${attemptId}`, "student");
  check("student reads the teacher feedback on their result", studentResult.status === 200 && studentResult.text.includes(feedbackMarker), String(studentResult.status));
  const parentResult = await get(`/assess/${quizId}?attempt=${attemptId}`, "parent");
  check("verified guardian reads the child's feedback", parentResult.status === 200 && parentResult.text.includes(feedbackMarker), String(parentResult.status));
  const otherResult = await get(`/assess/${quizId}?attempt=${attemptId}`, "other");
  check("unrelated teacher cannot open another class assessment", otherResult.status === 404, String(otherResult.status));

  const teacherProgress = await get("/progress/assessments", "teacher");
  check("teacher progress lists the scoped result and feedback", teacherProgress.status === 200 && teacherProgress.text.includes(`${marker} Cell Check`) && teacherProgress.text.includes("Ava Chen") && teacherProgress.text.includes(feedbackMarker), String(teacherProgress.status));
  const studentProgress = await get("/progress/assessments", "student");
  check("student progress lists only their own result", studentProgress.status === 200 && studentProgress.text.includes(`${marker} Cell Check`) && studentProgress.text.includes(feedbackMarker), String(studentProgress.status));
  const parentProgress = await get("/progress/assessments", "parent");
  check("guardian progress lists the verified child's result", parentProgress.status === 200 && parentProgress.text.includes(`${marker} Cell Check`) && parentProgress.text.includes("Ava Chen"), String(parentProgress.status));
  const otherProgress = await get("/progress/assessments", "other");
  check("unrelated teacher sees no class result", otherProgress.status === 200 && !otherProgress.text.includes(`${marker} Cell Check`), String(otherProgress.status));
  const districtProgress = await get("/progress/assessments", "district");
  check("district account receives no individual results", districtProgress.status === 200 && districtProgress.text.includes("Individual results are not exposed") && !districtProgress.text.includes(`${marker} Cell Check`), String(districtProgress.status));

  const teacherCsv = await get(`/api/assess/${quizId}/export`, "teacher");
  check("owner exports a scoped results CSV", teacherCsv.status === 200 && teacherCsv.text.includes("Ava Chen") && teacherCsv.text.includes(feedbackMarker) && teacherCsv.text.includes("Feedback"), String(teacherCsv.status));
  const studentCsv = await get(`/api/assess/${quizId}/export`, "student");
  check("student exports only their own results CSV", studentCsv.status === 200 && studentCsv.text.includes("Ava Chen") && !studentCsv.text.includes("Liam Ortiz"), String(studentCsv.status));
  const parentCsv = await get(`/api/assess/${quizId}/export`, "parent");
  check("verified guardian exports the child's CSV", parentCsv.status === 200 && parentCsv.text.includes("Ava Chen"), String(parentCsv.status));
  const otherCsv = await get(`/api/assess/${quizId}/export`, "other");
  check("unrelated teacher is denied the results CSV", otherCsv.status === 403, String(otherCsv.status));
  const districtCsv = await get(`/api/assess/${quizId}/export`, "district");
  check("district account is denied the results CSV", districtCsv.status === 403, String(districtCsv.status));
  const anonCsv = await fetch(`${BASE}/api/assess/${quizId}/export`, { redirect: "manual" });
  check("signed-out results CSV is denied", anonCsv.status === 401, String(anonCsv.status));

  const reopenPage = await get(`/assess/${quizId}?attempt=${attemptId}`, "teacher");
  const reopenForm = findForm(reopenPage.text, ["quiz_id", "status"], "Reopen assessment");
  check("closed assessment exposes a reopen form", !!reopenForm);
  const reopened = await post(`/assess/${quizId}`, "teacher", reopenForm, { status: "published" });
  const reopenedRow = await one("SELECT status FROM quizzes WHERE id = $1", quizId);
  check("reopening persists", [302, 303, 307].includes(reopened.status) && reopenedRow?.status === "published", `${reopened.status} ${reopenedRow?.status}`);
  await pool.query("UPDATE quizzes SET status = 'draft' WHERE id = $1", [quizId]);
  const draftPage = await get(`/assess/${quizId}?attempt=${attemptId}`, "teacher");
  const publishForm = findForm(draftPage.text, ["quiz_id", "status"], "Publish assessment");
  check("draft assessment exposes a publish form", !!publishForm);
  const published = await post(`/assess/${quizId}`, "teacher", publishForm, { status: "published" });
  const publishedRow = await one("SELECT status FROM quizzes WHERE id = $1", quizId);
  check("publishing a draft persists", [302, 303, 307].includes(published.status) && publishedRow?.status === "published", `${published.status} ${publishedRow?.status}`);

  const studentClose = await post(`/assess/${quizId}`, "student", reopenForm, { status: "closed" });
  const afterStudentClose = await one("SELECT status FROM quizzes WHERE id = $1", quizId);
  check("student cannot close the assessment", [302, 303, 307, 500].includes(studentClose.status) && afterStudentClose?.status === "published", `${studentClose.status} ${afterStudentClose?.status}`);
  const forbiddenFeedback = await post(`/assess/${quizId}?attempt=${attemptId}`, "student", feedbackForm, { feedback: "forbidden override" });
  const afterForbiddenFeedback = await one("SELECT body FROM records WHERE app = 'assessment_feedback' AND title = $1 AND status = 'active'", attemptId);
  check("student cannot overwrite teacher feedback", [302, 303, 307, 500].includes(forbiddenFeedback.status) && afterForbiddenFeedback?.body === feedbackMarker, `${forbiddenFeedback.status} ${afterForbiddenFeedback?.body || "none"}`);
  const crossSchool = await get(`/assess/${quizId}`, "other");
  check("cross-class assessment remains hidden", crossSchool.status === 404, String(crossSchool.status));
} catch (error) {
  failed++;
  console.error("Assessment progress audit crashed:", error);
} finally {
  if (created) {
    await pool.query("DELETE FROM notifications WHERE link = ANY($1) AND created_at > now()-interval '1 day'", [[`/assess/${quizId}`, `/assess/${quizId}?attempt=${attemptId}`]]);
    await pool.query("DELETE FROM records WHERE app = 'assessment_feedback' AND title = $1", [attemptId]);
    await pool.query("DELETE FROM attempts WHERE quiz_id = $1", [quizId]);
    await pool.query("DELETE FROM questions WHERE quiz_id = $1", [quizId]);
    await pool.query("DELETE FROM quizzes WHERE id = $1", [quizId]);
    await pool.query("DELETE FROM audit_logs WHERE target IN ($1,$2) AND created_at > now()-interval '1 day'", [quizId, attemptId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAssessment progress suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
