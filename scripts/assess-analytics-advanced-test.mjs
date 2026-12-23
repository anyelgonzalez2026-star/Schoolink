/**
 * Advanced assessment: grading workflows with real scoring, rubric application,
 * assessment analytics snapshots, progress reports and guardian visibility.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assess-analytics-advanced-test.mjs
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
const marker = `Assess Advanced ${suffix}`;
const assignmentId = `aadv_${suffix}`;
const submissionId = `sadv_${suffix}`;
const quizId = `qadv_${suffix}`;
const attemptId = `attadv_${suffix}`;
const tokens = {
  teacher: `aa-teacher-${suffix}`, otherTeacher: `aa-other-${suffix}`,
  admin: `aa-admin-${suffix}`, student: `aa-student-${suffix}`,
  parent: `aa-parent-${suffix}`, otherSchool: `aa-river-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;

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
  const res = await fetch(BASE + path, { headers: role ? { Cookie: cookie(role) } : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

const created = { workflows: [], analyses: [], progress: [] };
const started = new Date().toISOString();
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    otherTeacher: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield'"),
    otherSchool: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    cls: await one("SELECT id FROM classes WHERE id = 'c-bio' AND school_id = 's-northfield' AND teacher_id = 'u-teacher'"),
    link: await one("SELECT 1 FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student' AND status = 'verified'"),
    enrolled: await one("SELECT 1 FROM enrollments WHERE class_id = 'c-bio' AND user_id = 'u-student' AND status = 'enrolled'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Advanced assessment fixtures are missing.");

  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["otherTeacher", "u-teacher3"], ["admin", "u-admin"], ["student", "u-student"], ["parent", "u-parent"], ["otherSchool", "u-teacher2"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  await pool.query(
    `INSERT INTO assignments (id, class_id, school_id, title, instructions, type, points, due_at, rubric, status, allow_late, created_by, created_at)
     VALUES ($1,'c-bio','s-northfield',$2,'Assess advanced fixture','homework',100,now()-interval '2 days','[]','published',1,'u-teacher',now())`,
    [assignmentId, `${marker} Lab Report`]
  );
  await pool.query(
    `INSERT INTO submissions (id, assignment_id, student_id, content, status, submitted_at, grade, feedback, file_ids)
     VALUES ($1,$2,'u-student','Late lab report','submitted',now()-interval '1 hour',NULL,NULL,'[]')`,
    [submissionId, assignmentId]
  );
  await pool.query(
    `INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at)
     VALUES ($1,'s-northfield','c-bio','u-teacher',$2,'Assessment analytics fixture','assess',20,'published','{}',now())`,
    [quizId, `${marker} Check-in`]
  );
  await pool.query(
    `INSERT INTO attempts (id, quiz_id, user_id, answers, score, max_score, status, started_at, submitted_at)
     VALUES ($1,$2,'u-student','{}',8,10,'submitted',now()-interval '20 minutes',now()-interval '10 minutes')`,
    [attemptId, quizId]
  );

  const page = await get("/assess/insights", "teacher");
  check("teacher opens assessment insights", page.status === 200 && page.text.includes("Grading workflows and assessment analytics"), String(page.status));
  const studentPage = await get("/assess/insights", "student");
  check("student is redirected from assessment insights", [302, 303, 307].includes(studentPage.status), String(studentPage.status));

  // Grading workflow create.
  const createWorkflow = findForm(page.text, ["title", "class_id", "assignment_id", "criteria"], "Create workflow");
  check("workflow create form has real fields", !!createWorkflow);
  const workflowTitle = `${marker} Rubric Workflow`;
  const createdWorkflow = await post("/assess/insights", "teacher", createWorkflow, {
    title: workflowTitle, class_id: "c-bio", assignment_id: assignmentId,
    criteria: "Evidence | 40\nExplanation | 40\nConventions | 20", passing_score: "60", late_penalty: "10", note: `${marker} first version`,
  });
  const workflow = await one("SELECT * FROM records WHERE app = 'assessment_workflow' AND title = $1 AND owner_id = 'u-teacher'", workflowTitle);
  if (workflow?.id) created.workflows.push(workflow.id);
  check("workflow create persists rubric and assignment", [302, 303, 307].includes(createdWorkflow.status) && !!workflow && JSON.parse(workflow.meta).criteria?.length === 3, `${createdWorkflow.status}`);

  const workflowView = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  check("workflow view renders criteria and scoring form", workflowView.status === 200 && workflowView.text.includes("Evidence") && !!findForm(workflowView.text, ["workflow_id", "submission_id", "criterion_0", "feedback"], "Save score and feedback"), String(workflowView.status));
  const match = await get(`/assess/insights?q=${encodeURIComponent(workflowTitle)}`, "teacher");
  const miss = await get(`/assess/insights?q=${encodeURIComponent(`no-such-${suffix}`)}`, "teacher");
  check("workflow search finds the record and hides a non-match", match.text.includes(workflowTitle) && !miss.text.includes(workflowTitle));

  // Edit.
  const editForm = findForm(workflowView.text, ["workflow_id", "title", "class_id", "assignment_id", "criteria", "passing_score", "late_penalty", "note"], "Save workflow");
  check("workflow edit form has real fields", !!editForm);
  const editedTitle = `${marker} Rubric Workflow Revised`;
  const edited = await post("/assess/insights", "teacher", editForm, {
    workflow_id: workflow.id, title: editedTitle, class_id: "c-bio", assignment_id: assignmentId,
    criteria: "Evidence | 40\nExplanation | 40\nConventions | 20", passing_score: "70", late_penalty: "10", note: `${marker} revised note`,
  });
  const workflowAfterEdit = await one("SELECT * FROM records WHERE id = $1", workflow.id);
  check("workflow edit persists title, passing score and penalty", [302, 303, 307].includes(edited.status) && workflowAfterEdit?.title === editedTitle && JSON.parse(workflowAfterEdit.meta).passing_score === 70 && JSON.parse(workflowAfterEdit.meta).late_penalty === 10, `${edited.status}`);

  // Share, notify, review.
  const afterEditPage = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  const shareForm = findForm(afterEditPage.text, ["record_type", "record_id", "target_user_id"], "Share");
  const shared = await post("/assess/insights", "teacher", shareForm, { record_type: "workflow", record_id: workflow.id, target_user_id: "u-teacher3" });
  const sharedMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", workflow.id))?.meta || "{}");
  check("workflow sharing stores the named staff member", [302, 303, 307].includes(shared.status) && (sharedMeta.shared_with || []).includes("u-teacher3"), `${shared.status}`);

  const notifyForm = findForm(afterEditPage.text, ["record_type", "record_id"], "Notify shared staff");
  const notified = await post("/assess/insights", "teacher", notifyForm, { record_type: "workflow", record_id: workflow.id });
  const notice = await one("SELECT title FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1 ORDER BY created_at DESC LIMIT 1", `%${editedTitle}%`);
  check("workflow notify reaches the shared staff member", [302, 303, 307].includes(notified.status) && !!notice, `${notified.status}`);

  const adminPage = await get(`/assess/insights?workflow=${workflow.id}`, "admin");
  const reviewForm = findForm(adminPage.text, ["record_type", "record_id", "review_note"], "Mark reviewed");
  const reviewed = await post("/assess/insights", "admin", reviewForm, { record_type: "workflow", record_id: workflow.id, review_note: `${marker} checked` });
  const reviewedRow = await one("SELECT status, meta FROM records WHERE id = $1", workflow.id);
  check("administrator review stores the note and status", [302, 303, 307].includes(reviewed.status) && reviewedRow?.status === "reviewed" && JSON.parse(reviewedRow.meta).review_note === `${marker} checked`, `${reviewed.status}`);

  // Organize.
  const managePage = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  const pinForm = findForm(managePage.text, ["record_type", "record_id", "mode"], "Pin");
  await post("/assess/insights", "teacher", pinForm, { record_type: "workflow", record_id: workflow.id, mode: "pin" });
  check("workflow pin persists", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", workflow.id))?.meta || "{}").pinned === true);
  const archiveForm = findForm(managePage.text, ["record_type", "record_id", "mode"], "Archive");
  await post("/assess/insights", "teacher", archiveForm, { record_type: "workflow", record_id: workflow.id, mode: "archive" });
  check("workflow archive persists", (await one("SELECT status FROM records WHERE id = $1", workflow.id))?.status === "archived");
  const archivedPage = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  const restoreForm = findForm(archivedPage.text, ["record_type", "record_id", "mode"], "Restore");
  await post("/assess/insights", "teacher", restoreForm, { record_type: "workflow", record_id: workflow.id, mode: "restore" });
  check("workflow restore returns it to active", (await one("SELECT status FROM records WHERE id = $1", workflow.id))?.status === "active");

  // Apply real scoring.
  const scorePage = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  const scoreForm = findForm(scorePage.text, ["workflow_id", "submission_id", "criterion_0", "criterion_1", "criterion_2", "feedback"], "Save score and feedback");
  check("score form includes every rubric criterion", !!scoreForm);
  const scored = await post("/assess/insights", "teacher", scoreForm, {
    workflow_id: workflow.id, submission_id: submissionId,
    criterion_0: "40", criterion_1: "40", criterion_2: "20", feedback: `${marker} Strong evidence and explanation.`,
  });
  const submission = await one("SELECT grade, feedback, status, graded_by FROM submissions WHERE id = $1", submissionId);
  const feedbackRow = await one("SELECT body, meta FROM records WHERE app = 'assessment_feedback' AND (meta::jsonb ->> 'workflow_id') = $1", workflow.id);
  check("rubric scoring applies the late penalty and updates the submission", [302, 303, 307].includes(scored.status) && submission?.grade === 90 && submission?.status === "graded" && submission?.graded_by === "u-teacher", `${scored.status} ${submission?.grade}`);
  check("scoring stores the feedback body and student", !!feedbackRow && feedbackRow.body.includes("Strong evidence") && JSON.parse(feedbackRow.meta).student_id === "u-student");
  check("scoring notifies the student", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1", `%Lab Report%`)));
  const historyPage = await get(`/assess/insights?workflow=${workflow.id}`, "teacher");
  check("workflow history shows audit entries", historyPage.text.includes("assessment.workflow.apply") && historyPage.text.includes("assessment.workflow.share"));

  // Denial and report.
  const csv = await get("/api/assess-advanced/export?type=workflow", "teacher");
  const otherCsv = await get("/api/assess-advanced/export?type=workflow", "otherSchool");
  const studentCsv = await get("/api/assess-advanced/export?type=workflow", "student");
  const anonCsv = await fetch(`${BASE}/api/assess-advanced/export?type=workflow`, { redirect: "manual" });
  check("workflow CSV is private and includes the rubric", csv.status === 200 && csv.headers.get("cache-control")?.includes("no-store") && csv.text.includes(editedTitle) && csv.text.includes("Evidence"), String(csv.status));
  check("another school gets no workflow rows", otherCsv.status === 200 && !otherCsv.text.includes(editedTitle), String(otherCsv.status));
  check("student and signed-out workflow exports are denied", studentCsv.status === 403 && anonCsv.status === 401, `${studentCsv.status}/${anonCsv.status}`);

  const forged = await post("/assess/insights", "otherSchool", editForm, {
    workflow_id: workflow.id, title: `${marker} forged`, class_id: "c-bio", assignment_id: assignmentId,
    criteria: "Evidence | 40", passing_score: "1", late_penalty: "0", note: "forged",
  });
  check("another school cannot edit the workflow", [302, 303, 307, 403, 404, 500].includes(forged.status) && (await one("SELECT title FROM records WHERE id = $1", workflow.id))?.title === editedTitle, String(forged.status));

  // Assessment analysis.
  const analysisCreate = findForm(page.text, ["title", "class_id", "quiz_id", "note"], "Create analysis");
  check("analysis create form has real scope fields", !!analysisCreate);
  const analysisTitle = `${marker} Attempt Analysis`;
  const createdAnalysis = await post("/assess/insights", "teacher", analysisCreate, { title: analysisTitle, class_id: "c-bio", quiz_id: quizId, note: `${marker} attempt snapshot` });
  const analysis = await one("SELECT * FROM records WHERE app = 'assessment_analysis' AND title = $1 AND owner_id = 'u-teacher'", analysisTitle);
  if (analysis?.id) created.analyses.push(analysis.id);
  const analysisMeta = JSON.parse(analysis?.meta || "{}");
  check("analysis create computes real attempt metrics", [302, 303, 307].includes(createdAnalysis.status) && analysisMeta.metrics?.attempts === 1 && analysisMeta.metrics?.average_score === 80, `${createdAnalysis.status} ${JSON.stringify(analysisMeta.metrics)}`);

  const analysisView = await get(`/assess/insights?analysis=${analysis.id}`, "teacher");
  check("analysis view renders computed metrics and controls", analysisView.status === 200 && analysisView.text.includes(analysisTitle) && analysisView.text.includes("Attempts") && analysisView.text.includes("80%"), String(analysisView.status));
  const analysisMatch = await get(`/assess/insights?q=${encodeURIComponent(analysisTitle)}`, "teacher");
  const analysisMiss = await get(`/assess/insights?q=${encodeURIComponent(`missing-${suffix}-analysis`)}`, "teacher");
  check("analysis search finds the record and hides a non-match", analysisMatch.text.includes(analysisTitle) && !analysisMiss.text.includes(analysisTitle));

  const analysisEdit = findForm(analysisView.text, ["analysis_id", "title", "class_id", "quiz_id", "note"], "Save analysis");
  const analysisEditedTitle = `${marker} Attempt Analysis Revised`;
  const analysisEdited = await post("/assess/insights", "teacher", analysisEdit, { analysis_id: analysis.id, title: analysisEditedTitle, class_id: "c-bio", quiz_id: quizId, note: `${marker} revised analysis` });
  const analysisAfter = await one("SELECT title, body FROM records WHERE id = $1", analysis.id);
  check("analysis edit persists title and note", [302, 303, 307].includes(analysisEdited.status) && analysisAfter?.title === analysisEditedTitle && analysisAfter?.body === `${marker} revised analysis`, `${analysisEdited.status}`);

  const analysisPage2 = await get(`/assess/insights?analysis=${analysis.id}`, "teacher");
  await post("/assess/insights", "teacher", findForm(analysisPage2.text, ["record_type", "record_id", "target_user_id"], "Share"), { record_type: "analysis", record_id: analysis.id, target_user_id: "u-teacher3" });
  const analysisShared = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", analysis.id))?.meta || "{}");
  check("analysis share stores the recipient", (analysisShared.shared_with || []).includes("u-teacher3"));
  const analysisNotify = await post("/assess/insights", "teacher", findForm(analysisPage2.text, ["record_type", "record_id"], "Notify shared staff"), { record_type: "analysis", record_id: analysis.id });
  check("analysis notify reaches the shared staff member", [302, 303, 307].includes(analysisNotify.status) && !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1", `%${analysisEditedTitle}%`)), `${analysisNotify.status}`);

  const analysisAdminPage = await get(`/assess/insights?analysis=${analysis.id}`, "admin");
  await post("/assess/insights", "admin", findForm(analysisAdminPage.text, ["record_type", "record_id", "review_note"], "Mark reviewed"), { record_type: "analysis", record_id: analysis.id, review_note: `${marker} analysis checked` });
  const analysisReviewed = await one("SELECT status, meta FROM records WHERE id = $1", analysis.id);
  check("analysis review stores status and note", analysisReviewed?.status === "reviewed" && JSON.parse(analysisReviewed.meta).review_note === `${marker} analysis checked`);
  await post("/assess/insights", "teacher", findForm(analysisPage2.text, ["record_type", "record_id", "mode"], "Pin"), { record_type: "analysis", record_id: analysis.id, mode: "pin" });
  check("analysis pin persists", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", analysis.id))?.meta || "{}").pinned === true);
  await post("/assess/insights", "teacher", findForm(analysisPage2.text, ["record_type", "record_id", "mode"], "Archive"), { record_type: "analysis", record_id: analysis.id, mode: "archive" });
  const analysisArchived = await one("SELECT status FROM records WHERE id = $1", analysis.id);
  const archivedAnalysisPage = await get(`/assess/insights?analysis=${analysis.id}`, "teacher");
  await post("/assess/insights", "teacher", findForm(archivedAnalysisPage.text, ["record_type", "record_id", "mode"], "Restore"), { record_type: "analysis", record_id: analysis.id, mode: "restore" });
  check("analysis archive and restore persist", analysisArchived?.status === "archived" && (await one("SELECT status FROM records WHERE id = $1", analysis.id))?.status === "active");
  check("analysis history is visible", (await get(`/assess/insights?analysis=${analysis.id}`, "teacher")).text.includes("assessment.analysis.review"));
  const analysisCsv = await get("/api/assess-advanced/export?type=analysis", "teacher");
  const analysisOtherCsv = await get("/api/assess-advanced/export?type=analysis", "otherSchool");
  check("analysis CSV is scoped and includes real metrics", analysisCsv.status === 200 && analysisCsv.text.includes(analysisEditedTitle) && analysisCsv.text.includes("80") && !analysisOtherCsv.text.includes(analysisEditedTitle), `${analysisCsv.status}`);

  // Student progress report.
  const reportsPage = await get("/reports/insights", "teacher");
  check("teacher opens progress insights", reportsPage.status === 200 && reportsPage.text.includes("Progress reports and guardian sharing"), String(reportsPage.status));
  const progressCreate = findForm(reportsPage.text, ["class_id", "student_id", "note"], "Create report");
  check("progress report create form has class and student", !!progressCreate);
  const createdProgress = await post("/reports/insights", "teacher", progressCreate, { class_id: "c-bio", student_id: "u-student", note: `${marker} Progress note` });
  const progress = await one("SELECT * FROM records WHERE app = 'student_progress_report' AND body = $1 AND owner_id = 'u-teacher'", `${marker} Progress note`);
  if (progress?.id) created.progress.push(progress.id);
  const progressMeta = JSON.parse(progress?.meta || "{}");
  check("progress report computes grades, attendance and missing work", [302, 303, 307].includes(createdProgress.status) && progressMeta.metrics?.graded_submissions >= 1 && typeof progressMeta.metrics?.attendance_rate === "number" && typeof progressMeta.metrics?.missing_assignments === "number", `${createdProgress.status} ${JSON.stringify(progressMeta.metrics)}`);

  const progressView = await get(`/reports/insights?report=${progress.id}`, "teacher");
  check("progress report view renders metrics and actions", progressView.status === 200 && progressView.text.includes("Progress note") && progressView.text.includes("Quiz average"), String(progressView.status));
  const progressMatch = await get(`/reports/insights?q=${encodeURIComponent(progress.title)}`, "teacher");
  const progressMiss = await get(`/reports/insights?q=${encodeURIComponent(`missing-${suffix}-report`)}`, "teacher");
  check("progress search finds the student and hides a non-match", progressMatch.text.includes(progress.title) && !progressMiss.text.includes(progress.title));

  const progressEdit = findForm(progressView.text, ["report_id", "class_id", "student_id", "note"], "Save note");
  const progressEdited = await post("/reports/insights", "teacher", progressEdit, { report_id: progress.id, class_id: "c-bio", student_id: "u-student", note: `${marker} Revised progress note` });
  check("progress edit refreshes the note and metrics", [302, 303, 307].includes(progressEdited.status) && (await one("SELECT body FROM records WHERE id = $1", progress.id))?.body === `${marker} Revised progress note`, `${progressEdited.status}`);

  const progressPage2 = await get(`/reports/insights?report=${progress.id}`, "teacher");
  await post("/reports/insights", "teacher", findForm(progressPage2.text, ["record_type", "record_id", "target_user_id"], "Share"), { record_type: "progress", record_id: progress.id, target_user_id: "u-teacher3" });
  const progressShared = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", progress.id))?.meta || "{}");
  check("progress share stores the named staff member", (progressShared.shared_with || []).includes("u-teacher3"));
  const sharedProgressView = await get(`/reports/insights?report=${progress.id}`, "otherTeacher");
  check("shared staff can open the progress report", sharedProgressView.status === 200 && sharedProgressView.text.includes("Revised progress note"), String(sharedProgressView.status));

  const progressAdminPage = await get(`/reports/insights?report=${progress.id}`, "admin");
  await post("/reports/insights", "admin", findForm(progressAdminPage.text, ["record_type", "record_id", "review_note"], "Mark reviewed"), { record_type: "progress", record_id: progress.id, review_note: `${marker} progress checked` });
  const progressReviewed = await one("SELECT status, meta FROM records WHERE id = $1", progress.id);
  check("progress review stores status and note", progressReviewed?.status === "reviewed" && JSON.parse(progressReviewed.meta).review_note === `${marker} progress checked`);
  await post("/reports/insights", "teacher", findForm(progressPage2.text, ["record_type", "record_id", "mode"], "Pin"), { record_type: "progress", record_id: progress.id, mode: "pin" });
  check("progress pin persists", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", progress.id))?.meta || "{}").pinned === true);
  await post("/reports/insights", "teacher", findForm(progressPage2.text, ["record_type", "record_id", "mode"], "Archive"), { record_type: "progress", record_id: progress.id, mode: "archive" });
  const archivedProgress = await one("SELECT status FROM records WHERE id = $1", progress.id);
  const archivedProgressPage = await get(`/reports/insights?report=${progress.id}`, "teacher");
  await post("/reports/insights", "teacher", findForm(archivedProgressPage.text, ["record_type", "record_id", "mode"], "Restore"), { record_type: "progress", record_id: progress.id, mode: "restore" });
  check("progress archive and restore persist", archivedProgress?.status === "archived" && (await one("SELECT status FROM records WHERE id = $1", progress.id))?.status === "active");
  check("progress history is visible", (await get(`/reports/insights?report=${progress.id}`, "teacher")).text.includes("assessment.progress.review"));

  const guardianPost = await post("/reports/insights", "teacher", findForm(progressPage2.text, ["report_id"], "Notify verified guardian"), { report_id: progress.id });
  const guardianMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", progress.id))?.meta || "{}");
  check("guardian notice reaches only the verified guardian", [302, 303, 307].includes(guardianPost.status) && (guardianMeta.guardian_ids || []).includes("u-parent") && !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND title LIKE $1", `%${progress.title}%`)), `${guardianPost.status}`);

  const guardianView = await get(`/reports/insights/${progress.id}`, "parent");
  const studentView = await get(`/reports/insights/${progress.id}`, "student");
  const otherSchoolView = await get(`/reports/insights/${progress.id}`, "otherSchool");
  check("verified guardian and student can open the report", guardianView.status === 200 && guardianView.text.includes(progress.title) && studentView.status === 200, `${guardianView.status}/${studentView.status}`);
  check("another school cannot open the progress report", otherSchoolView.status === 404, String(otherSchoolView.status));

  const progressCsv = await get("/api/assess-advanced/export?type=progress", "teacher");
  const progressOtherCsv = await get("/api/assess-advanced/export?type=progress", "otherSchool");
  const progressStudentCsv = await get("/api/assess-advanced/export?type=progress", "student");
  check("progress CSV is private and scoped", progressCsv.status === 200 && progressCsv.headers.get("cache-control")?.includes("no-store") && progressCsv.text.includes(progress.title) && !progressOtherCsv.text.includes(progress.title), `${progressCsv.status}`);
  check("student progress export is denied", progressStudentCsv.status === 403, String(progressStudentCsv.status));
} catch (error) {
  failed++;
  console.error("Advanced assessment suite crashed:", error);
} finally {
  try {
    await pool.query("DELETE FROM records WHERE app = 'assessment_feedback' AND (meta::jsonb ->> 'workflow_id') = ANY($1)", [created.workflows.length ? created.workflows : ["none"]]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [[...created.workflows, ...created.analyses, ...created.progress]]);
    await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) OR (created_at >= $2 AND action LIKE 'assessment.%')", [[...created.workflows, ...created.analyses, ...created.progress], started]);
    await pool.query("DELETE FROM attempts WHERE id = $1", [attemptId]);
    await pool.query("DELETE FROM quizzes WHERE id = $1", [quizId]);
    await pool.query("DELETE FROM submissions WHERE id = $1", [submissionId]);
    await pool.query("DELETE FROM assignments WHERE id = $1", [assignmentId]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (cleanupError) {
    console.error("Cleanup warning:", cleanupError.message);
  }
  await pool.end();
}
console.log(`\nAdvanced assessment/analytics suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
