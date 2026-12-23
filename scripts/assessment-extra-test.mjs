/**
 * Assessment authoring, sections, diagnostic bands and analytics audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assessment-extra-test.mjs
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
const marker = `Assessment Extra ${suffix}`;
const quizId = `quiz_extra_${suffix}`;
const q1 = `q_extra_a_${suffix}`;
const q2 = `q_extra_b_${suffix}`;
const q3 = `q_extra_c_${suffix}`;
const attemptId = `att_extra_${suffix}`;
const tokens = {
  teacher: `ax-teacher-${suffix}`,
  student: `ax-student-${suffix}`,
  other: `ax-other-${suffix}`,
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
  return { status: res.status, text: await res.text(), location: res.headers.get("location") };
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
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

let created = false;
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    cls: await one("SELECT id, teacher_id FROM classes WHERE id = 'c-bio' AND school_id = 's-northfield'"),
    enrolled: await one("SELECT 1 FROM enrollments WHERE class_id = 'c-bio' AND user_id = 'u-student' AND status = 'enrolled'"),
  };
  if (Object.values(fixtures).some((row) => !row) || fixtures.cls.teacher_id !== fixtures.teacher.id) {
    throw new Error("Assessment extra fixtures are missing.");
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["student", "u-student"], ["other", "u-teacher3"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  await pool.query(
    `INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at)
     VALUES ($1,'s-northfield','c-bio',$2,$3,'Assessment extra fixture','diagnostic',30,'published',$4,now())`,
    [quizId, fixtures.teacher.id, `${marker} Diagnostic`, JSON.stringify({ show_answers: true, max_attempts: 0, randomize: false, sections: [], diagnostic_bands: { developing_min: 50, secure_min: 70 } })]
  );
  created = true;
  await pool.query(
    `INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES
     ($1,$4,1,'mcq',$5,$6,'Mitochondrion',1,'Energy production'),
     ($2,$4,2,'mcq',$7,$8,'Nucleus',1,'Stores DNA'),
     ($3,$4,3,'short',$9,'[]','Selective permeability',2,'Membrane transport')`,
    [q1, q2, q3, quizId, `${marker} Which organelle makes ATP?`, JSON.stringify(["Nucleus", "Mitochondrion", "Ribosome"]), `${marker} Which organelle stores DNA?`, JSON.stringify(["Nucleus", "Mitochondrion"]), `${marker} Explain one membrane function.`]
  );
  await pool.query(
    `INSERT INTO attempts (id, quiz_id, user_id, answers, score, max_score, status, started_at, submitted_at)
     VALUES ($1,$2,'u-student',$3,1,4,'submitted',now()-interval '10 minutes',now()-interval '2 minutes')`,
    [attemptId, quizId, JSON.stringify({ [q1]: "Mitochondrion", [q2]: "Ribosome", [q3]: "It controls entry." })]
  );

  const page = await get(`/assess/${quizId}`, "teacher");
  check("owner opens the assessment structure", page.status === 200 && page.text.includes("Sections and order") && page.text.includes("Diagnostic bands"), String(page.status));
  check("owner sees question edit, move and duplicate controls", page.text.includes("Edit question") && page.text.includes("Move question down") && page.text.includes("Duplicate question"));
  check("owner sees the question analytics export", page.text.includes(`/api/assess/${quizId}/analytics`));

  const sectionForm = findForm(page.text, ["quiz_id", "title"], "Add section");
  check("section create form has real fields", !!sectionForm, "missing section form");
  const sectionTitle = `${marker} Cell structure`;
  const sectionPost = await post(`/assess/${quizId}`, "teacher", sectionForm, { title: sectionTitle });
  const quizAfterSection = await one("SELECT settings FROM quizzes WHERE id = $1", quizId);
  const settingsAfterSection = JSON.parse(quizAfterSection?.settings || "{}");
  const section = settingsAfterSection.sections?.[0];
  check("section persists in assessment settings", [200, 302, 303, 307].includes(sectionPost.status) && section?.title === sectionTitle && !!section?.id, `${sectionPost.status}`);

  const pageWithSection = await get(`/assess/${quizId}`, "teacher");
  const assignForm = findForm(pageWithSection.text, ["quiz_id", "question_id", "section_id"], "Save section");
  check("question section assignment form is present", !!assignForm);
  const assigned = await post(`/assess/${quizId}`, "teacher", assignForm, { question_id: q1, section_id: section.id });
  const mapping = await one(
    "SELECT meta FROM records WHERE app = 'assessment_question_section' AND title = $1 AND (meta::jsonb ->> 'quiz_id') = $2",
    q1, quizId
  );
  check("question section assignment persists", [200, 302, 303, 307].includes(assigned.status) && JSON.parse(mapping?.meta || "{}").section_id === section.id, `${assigned.status}`);

  const renameForm = findForm(pageWithSection.text, ["quiz_id", "section_id", "title"], "Rename");
  check("section rename form is present", !!renameForm);
  const renamedTitle = `${marker} Cell structure revised`;
  const renamed = await post(`/assess/${quizId}`, "teacher", renameForm, { section_id: section.id, title: renamedTitle });
  const renamedSettings = JSON.parse((await one("SELECT settings FROM quizzes WHERE id = $1", quizId))?.settings || "{}");
  check("section rename updates the same section", [200, 302, 303, 307].includes(renamed.status) && renamedSettings.sections?.[0]?.id === section.id && renamedSettings.sections?.[0]?.title === renamedTitle, `${renamed.status}`);

  const editForm = findForm(pageWithSection.text, ["quiz_id", "question_id", "prompt", "type", "points", "options", "answer", "explanation"], "Save question");
  check("question edit form has real fields", !!editForm);
  const editedPrompt = `${marker} Which organelle makes ATP after edit?`;
  const edited = await post(`/assess/${quizId}`, "teacher", editForm, {
    question_id: q1, prompt: editedPrompt, type: "mcq", points: 3,
    options: "Nucleus\nMitochondrion\nRibosome", answer: "Mitochondrion", explanation: "Energy production revised",
  });
  const editedQuestion = await one("SELECT prompt, points, explanation FROM questions WHERE id = $1", q1);
  check("question edit persists prompt and points", [200, 302, 303, 307].includes(edited.status) && editedQuestion?.prompt === editedPrompt && editedQuestion?.points === 3, `${edited.status}`);

  const moveForm = findForm(pageWithSection.text, ["quiz_id", "question_id", "direction"], "Move question down");
  check("question move form is present", !!moveForm);
  const moved = await post(`/assess/${quizId}`, "teacher", moveForm, { question_id: q1, direction: "down" });
  const positions = await all("SELECT id, position FROM questions WHERE quiz_id = $1 ORDER BY position", quizId);
  check("question move swaps adjacent positions", [200, 302, 303, 307].includes(moved.status) && positions[0]?.id === q2 && positions[1]?.id === q1, `${moved.status}`);

  const duplicateForm = findForm(pageWithSection.text, ["quiz_id", "question_id"], "Duplicate question");
  check("question duplicate form is present", !!duplicateForm);
  const duplicated = await post(`/assess/${quizId}`, "teacher", duplicateForm, { question_id: q2 });
  const count = await one("SELECT COUNT(*)::int AS n FROM questions WHERE quiz_id = $1", quizId);
  check("question duplicate creates a fourth question", [200, 302, 303, 307].includes(duplicated.status) && count?.n === 4, `${duplicated.status} ${count?.n}`);

  const diagnosticForm = findForm(pageWithSection.text, ["quiz_id", "developing_min", "secure_min"], "Save diagnostic bands");
  check("diagnostic band form is present", !!diagnosticForm);
  const bandsPost = await post(`/assess/${quizId}`, "teacher", diagnosticForm, { developing_min: 40, secure_min: 80 });
  const bandsSettings = JSON.parse((await one("SELECT settings FROM quizzes WHERE id = $1", quizId))?.settings || "{}");
  check("diagnostic bands persist", [200, 302, 303, 307].includes(bandsPost.status) && bandsSettings.diagnostic_bands?.developing_min === 40 && bandsSettings.diagnostic_bands?.secure_min === 80, `${bandsPost.status}`);

  const accessibilityForm = findForm(pageWithSection.text, ["quiz_id", "student_id", "read_aloud", "large_text", "reduced_distraction"], "Save preferences");
  check("accessible-assessment form is present", !!accessibilityForm);
  const accessibilityPost = await post(`/assess/${quizId}`, "teacher", accessibilityForm, { student_id: "u-student", read_aloud: "on", large_text: "on" });
  const accessibilityRow = await one(
    "SELECT meta FROM records WHERE app = 'assessment_accessibility' AND (meta::jsonb ->> 'quiz_id') = $1 AND (meta::jsonb ->> 'student_id') = 'u-student'",
    quizId
  );
  const accessibilityMeta = JSON.parse(accessibilityRow?.meta || "{}");
  check("accessible-assessment preferences persist", [200, 302, 303, 307].includes(accessibilityPost.status) && accessibilityMeta.read_aloud === true && accessibilityMeta.large_text === true, `${accessibilityPost.status}`);
  const studentAccessPage = await get(`/assess/${quizId}`, "student");
  const studentAccessText = studentAccessPage.text.replace(/<!--[\s\S]*?-->/g, "");
  check("student sees their saved access preferences", studentAccessText.includes("Your access preferences: read aloud, larger text"), String(studentAccessPage.status));

  const analytics = await get(`/api/assess/${quizId}/analytics`, "teacher");
  check("owner exports question analytics", analytics.status === 200 && analytics.text.includes("Cell structure revised") && analytics.text.includes("Which organelle makes ATP after edit?"), String(analytics.status));
  const studentAnalytics = await get(`/api/assess/${quizId}/analytics`, "student");
  check("student is denied question analytics", studentAnalytics.status === 403, String(studentAnalytics.status));
  const otherAnalytics = await get(`/api/assess/${quizId}/analytics`, "other");
  check("unrelated teacher is denied question analytics", otherAnalytics.status === 403, String(otherAnalytics.status));
  const anonAnalytics = await fetch(`${BASE}/api/assess/${quizId}/analytics`, { redirect: "manual" });
  check("signed-out analytics is denied", anonAnalytics.status === 401, String(anonAnalytics.status));

  const studentPage = await get(`/assess/${quizId}`, "student");
  check("student cannot see authoring controls", studentPage.status === 200 && !studentPage.text.includes("Sections and order") && !studentPage.text.includes("Edit question"));
  const forgedEdit = await post(`/assess/${quizId}`, "student", editForm, { question_id: q1, prompt: "forged", type: "mcq", points: 1, options: "A\nB", answer: "A", explanation: "" });
  const afterForged = await one("SELECT prompt FROM questions WHERE id = $1", q1);
  check("student cannot edit a question", [302, 303, 307, 500].includes(forgedEdit.status) && afterForged?.prompt === editedPrompt, `${forgedEdit.status}`);
  const forgedMove = await post(`/assess/${quizId}`, "student", moveForm, { question_id: q1, direction: "up" });
  const afterForgedMove = await one("SELECT position FROM questions WHERE id = $1", q1);
  check("student cannot reorder questions", [302, 303, 307, 500].includes(forgedMove.status) && afterForgedMove?.position === 2, `${forgedMove.status}`);
} catch (error) {
  failed++;
  console.error("Assessment extra audit crashed:", error);
} finally {
  if (created) {
    await pool.query("DELETE FROM records WHERE app IN ('assessment_question_section','assessment_accessibility') AND (meta::jsonb ->> 'quiz_id') = $1", [quizId]);
    await pool.query("DELETE FROM attempts WHERE quiz_id = $1", [quizId]);
    await pool.query("DELETE FROM questions WHERE quiz_id = $1", [quizId]);
    await pool.query("DELETE FROM quizzes WHERE id = $1", [quizId]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at > now()-interval '1 day'", [quizId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAssessment extra suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
