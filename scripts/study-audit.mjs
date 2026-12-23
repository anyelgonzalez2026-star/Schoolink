/**
 * Study domain audit. Exercises real forms and routes against a running app.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/study-audit.mjs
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
  const token = `study-audit-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await run("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)", token, userId, stamp, expires, "schoolink-study-audit");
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

const created = { sets: [], quizzes: [], records: [] };
let classId = "";
try {
  const cls = await one("SELECT id FROM classes WHERE teacher_id = 'u-teacher' AND archived = 0 LIMIT 1")
    || await one("SELECT id FROM classes WHERE school_id = 's-northfield' AND archived = 0 LIMIT 1");
  classId = cls?.id || "";

  // 1. Create a set.
  const setPage = await get("/study", "teacher");
  const createForm = findForm(setPage.text, ["title", "subject", "description", "visibility"]);
  const createRes = await post("/study", "teacher", createForm, {
    title: "AUDIT Study Set",
    subject: "Audit Biology",
    description: "Lifecycle check for the study audit.",
    visibility: "private",
  });
  const createdSet = await one("SELECT id, title, visibility FROM study_sets WHERE title = 'AUDIT Study Set' AND owner_id = 'u-teacher'");
  check("create study set", !!createdSet && [200, 303, 307].includes(createRes.status), `status ${createRes.status}`);
  if (!createdSet) throw new Error("Set creation failed; later checks need it.");
  created.sets.push(createdSet.id);
  const setId = createdSet.id;

  // 2. Edit set details.
  const setDetail = await get(`/study/${setId}`, "teacher");
  const editForm = findForm(setDetail.text, ["set_id", "title", "subject", "description", "visibility"]);
  const editRes = await post(`/study/${setId}`, "teacher", editForm, {
    set_id: setId,
    title: "AUDIT Study Set Edited",
    subject: "Audit Biology 2",
    description: "Edited by the study audit.",
    visibility: "private",
  });
  const edited = await one("SELECT title, subject, description FROM study_sets WHERE id = ?", setId);
  check("edit study set", edited?.title === "AUDIT Study Set Edited" && edited?.subject === "Audit Biology 2" && [200, 303, 307].includes(editRes.status), JSON.stringify(edited));

  // 3. Bulk add cards.
  const afterEdit = await get(`/study/${setId}`, "teacher");
  const bulkForm = findForm(afterEdit.text, ["set_id", "cards"]);
  const bulkRes = await post(`/study/${setId}`, "teacher", bulkForm, {
    set_id: setId,
    cards: "AUDIT Front 1 | Back 1\nAUDIT Front 2 | Back 2\nAUDIT Front 3 | Back 3",
  });
  const cards = await all("SELECT id, front, position FROM cards WHERE set_id = ? ORDER BY position, id", setId);
  check("bulk add cards", cards.length === 3 && cards[0].position === 1 && [200, 303, 307].includes(bulkRes.status), `${cards.length} cards`);

  // 4. In-set card search.
  const searchPage = await get(`/study/${setId}?q=Front+2`, "teacher");
  check("search cards in a set", searchPage.status === 200 && searchPage.text.includes("AUDIT Front 2") && !searchPage.text.includes("AUDIT Front 1"));

  // 5. Reorder cards.
  const beforeMove = await get(`/study/${setId}`, "teacher");
  const cardIds = cards.map((card) => card.id);
  const moveForm = findForm(beforeMove.text, ["set_id", "card_id", "direction"], (form) => form.inputs.card_id === cardIds[1] && form.inputs.direction === "up");
  const moveRes = await post(`/study/${setId}`, "teacher", moveForm, { set_id: setId, card_id: cardIds[1], direction: "up" });
  const moved = await all("SELECT id FROM cards WHERE set_id = ? ORDER BY position, id", setId);
  check("reorder cards", moved[0]?.id === cardIds[1] && [200, 303, 307].includes(moveRes.status));

  // 5b. Edit a card.
  const beforeCardEdit = await get(`/study/${setId}`, "teacher");
  const cardEditForm = findForm(beforeCardEdit.text, ["card_id", "front", "back"], (form) => form.inputs.card_id === cardIds[0]);
  const cardEditRes = await post(`/study/${setId}`, "teacher", cardEditForm, { card_id: cardIds[0], front: "AUDIT Front 1 edited", back: "Back 1 edited" });
  const cardEdited = await one("SELECT front, back FROM cards WHERE id = ?", cardIds[0]);
  check("edit a card", cardEdited?.front === "AUDIT Front 1 edited" && cardEdited?.back === "Back 1 edited" && [200, 303, 307].includes(cardEditRes.status), JSON.stringify(cardEdited));

  // 6. Student search on the study page.
  const studySearch = await get("/study?q=AUDIT", "teacher");
  check("search study sets", studySearch.status === 200 && studySearch.text.includes("AUDIT Study Set Edited"));

  // 7. Share with a class.
  const ownerPage = await get(`/study/${setId}`, "teacher");
  const shareForm = findForm(ownerPage.text, ["set_id", "class_id"]);
  const shareRes = await post(`/study/${setId}`, "teacher", shareForm, { set_id: setId, class_id: classId });
  const share = await one("SELECT id FROM records WHERE app = 'study_share' AND school_id = 's-northfield' AND status = 'active' AND meta::jsonb ->> 'set_id' = ?", setId);
  const notification = await one("SELECT id FROM notifications WHERE title LIKE 'Study set shared: AUDIT%' LIMIT 1");
  check("share set with class", !!share && [200, 303, 307].includes(shareRes.status));
  check("share notifies class", !!notification);

  // 8. Enrolled student can open the shared set; another school cannot.
  const studentView = await get(`/study/${setId}`, "student");
  check("student opens shared set", studentView.status === 200 && studentView.text.includes("AUDIT Front"));
  const otherView = await get(`/study/${setId}`, "other");
  check("another school is denied", otherView.status === 404);

  // 9. Library search finds the set.
  const library = await get("/study/library?q=AUDIT+Study+Set+Edited", "student");
  check("library search finds the set", library.status === 200 && library.text.includes("AUDIT Study Set Edited"));

  // 10. Student cannot edit the teacher's set.
  const studentSetPage = await get(`/study/${setId}`, "student");
  const studentEdit = findForm(studentSetPage.text, ["set_id", "title", "subject", "description", "visibility"]);
  let studentEditStatus = 0;
  if (studentEdit) {
    const res = await post(`/study/${setId}`, "student", studentEdit, {
      set_id: setId,
      title: "AUDIT HIJACKED",
      subject: "x",
      description: "x",
      visibility: "school",
    });
    studentEditStatus = res.status;
  }
  const afterHijack = await one("SELECT title FROM study_sets WHERE id = ?", setId);
  check("student cannot edit another owner's set", !studentEdit && afterHijack?.title === "AUDIT Study Set Edited", `form=${!!studentEdit} status=${studentEditStatus}`);

  // 11. Generate a quiz from the set.
  const quizPage = await get(`/study/${setId}`, "teacher");
  const quizForm = findForm(quizPage.text, ["set_id", "title", "format", "count", "class_id"]);
  const quizRes = await post(`/study/${setId}`, "teacher", quizForm, {
    set_id: setId,
    title: "AUDIT Generated Quiz",
    format: "mcq",
    count: "2",
    class_id: "",
  });
  const quiz = await one("SELECT id FROM quizzes WHERE title = 'AUDIT Generated Quiz' AND owner_id = 'u-teacher'");
  if (quiz) created.quizzes.push(quiz.id);
  const questions = quiz ? await all("SELECT id, type, options, answer FROM questions WHERE quiz_id = ? ORDER BY position", quiz.id) : [];
  check("generate a quiz from a set", !!quiz && questions.length === 2 && questions.every((q) => q.type === "mcq" && JSON.parse(q.options).length >= 2) && [200, 303, 307].includes(quizRes.status), `${questions.length} questions`);
  const quizView = quiz ? await get(`/assess/${quiz.id}`, "teacher") : { status: 0, text: "" };
  check("open the generated quiz", quizView.status === 200 && quizView.text.includes("AUDIT Front"), `status ${quizView.status}`);

  // 11b. True/false and written-answer generation.
  const tfPage = await get(`/study/${setId}`, "teacher");
  const tfForm = findForm(tfPage.text, ["set_id", "title", "format", "count", "class_id"]);
  const tfRes = await post(`/study/${setId}`, "teacher", tfForm, { set_id: setId, title: "AUDIT Generated TF Quiz", format: "tf", count: "2", class_id: "" });
  const tfQuiz = await one("SELECT id FROM quizzes WHERE title = 'AUDIT Generated TF Quiz' AND owner_id = 'u-teacher'");
  if (tfQuiz) created.quizzes.push(tfQuiz.id);
  const tfQuestions = tfQuiz ? await all("SELECT type, options FROM questions WHERE quiz_id = ?", tfQuiz.id) : [];
  check("generate true/false questions", !!tfQuiz && tfQuestions.length === 2 && tfQuestions.every((q) => q.type === "tf" && JSON.parse(q.options).length === 2) && [200, 303, 307].includes(tfRes.status), `${tfQuestions.length} questions`);

  const shortPage = await get(`/study/${setId}`, "teacher");
  const shortForm = findForm(shortPage.text, ["set_id", "title", "format", "count", "class_id"]);
  const shortRes = await post(`/study/${setId}`, "teacher", shortForm, { set_id: setId, title: "AUDIT Generated Written Quiz", format: "short", count: "2", class_id: "" });
  const shortQuiz = await one("SELECT id FROM quizzes WHERE title = 'AUDIT Generated Written Quiz' AND owner_id = 'u-teacher'");
  if (shortQuiz) created.quizzes.push(shortQuiz.id);
  const shortQuestions = shortQuiz ? await all("SELECT type FROM questions WHERE quiz_id = ?", shortQuiz.id) : [];
  check("generate written-answer questions", !!shortQuiz && shortQuestions.length === 2 && shortQuestions.every((q) => q.type === "short") && [200, 303, 307].includes(shortRes.status), `${shortQuestions.length} questions`);

  // 12. Create and complete a study session.
  const sessionsPage = await get("/study/sessions", "student");
  const sessionForm = findForm(sessionsPage.text, ["title", "scheduled_at", "minutes", "set_id", "note"]);
  const sessionRes = await post("/study/sessions", "student", sessionForm, {
    title: "AUDIT Study Session",
    scheduled_at: "2026-12-20T18:00",
    minutes: "25",
    set_id: setId,
    note: "Audit session",
  });
  const session = await one("SELECT id, status FROM records WHERE app = 'study_session' AND owner_id = 'u-student' AND title = 'AUDIT Study Session'");
  if (session) created.records.push(session.id);
  const afterSession = await get("/study/sessions", "student");
  const completeForm = findForm(afterSession.text, ["session_id", "status"], (form) => form.inputs.session_id === session?.id && form.inputs.status === "complete");
  const completeRes = session ? await post("/study/sessions", "student", completeForm, { session_id: session.id, status: "complete" }) : { status: 0 };
  const completed = session ? await one("SELECT status FROM records WHERE id = ?", session.id) : null;
  check("create and complete a study session", !!session && completed?.status === "complete" && [200, 303, 307].includes(sessionRes.status) && [200, 303, 307].includes(completeRes.status), JSON.stringify({ session: session?.status, complete: completed?.status }));
  check("view a planned study session", afterSession.status === 200 && afterSession.text.includes("AUDIT Study Session"));
  const afterComplete = await get("/study/sessions", "student");
  check("completed study sessions appear in history", afterComplete.status === 200 && afterComplete.text.includes("AUDIT Study Session") && afterComplete.text.includes("Completed history"));

  // 13. Create a study goal.
  const goalsPage = await get("/study/goals", "student");
  const goalForm = findForm(goalsPage.text, ["title", "target_reviews", "target_cards", "due_date", "note"]);
  const goalRes = await post("/study/goals", "student", goalForm, {
    title: "AUDIT Study Goal",
    target_reviews: "40",
    target_cards: "10",
    due_date: "2026-12-31",
    note: "Audit goal",
  });
  const goal = await one("SELECT id, meta FROM records WHERE app = 'study_goal' AND owner_id = 'u-student' AND title = 'AUDIT Study Goal'");
  if (goal) created.records.push(goal.id);
  check("create a study goal", !!goal && JSON.parse(goal.meta || "{}").target_reviews === 40 && [200, 303, 307].includes(goalRes.status));
  const goalsAfter = await get("/study/goals", "student");
  check("view a study goal", goalsAfter.status === 200 && goalsAfter.text.includes("AUDIT Study Goal"));
  const goalEditForm = goal ? findForm(goalsAfter.text, ["goal_id", "target_reviews", "target_cards", "due_date", "status", "note"], (form) => form.inputs.goal_id === goal.id) : null;
  const goalEditRes = goal ? await post("/study/goals", "student", goalEditForm, { goal_id: goal.id, target_reviews: "60", target_cards: "15", due_date: "2026-12-31", status: "active", note: "Audit goal edited" }) : { status: 0 };
  const goalEdited = goal ? await one("SELECT meta FROM records WHERE id = ?", goal.id) : null;
  check("edit a study goal", !!goalEdited && JSON.parse(goalEdited.meta || "{}").target_reviews === 60 && [200, 303, 307].includes(goalEditRes.status));
  const analyticsView = await get("/study/analytics", "student");
  check("view study analytics", analyticsView.status === 200 && analyticsView.text.includes("Study analytics"));

  // 14. Scoped CSV report.
  const teacherCsv = await get("/api/study/export", "teacher");
  const studentCsv = await get("/api/study/export", "student");
  check("teacher exports a study report", teacherCsv.status === 200 && teacherCsv.text.split("\r\n")[0].includes("Learner or owner") && teacherCsv.text.split("\r\n")[0].includes("Study set"));
  check("student exports their own study report", studentCsv.status === 200 && studentCsv.text.split("\r\n")[0].includes("Accuracy %"));

  // 15. Private set stays private.
  const privatePage = await get("/study", "teacher");
  const privateForm = findForm(privatePage.text, ["title", "subject", "description", "visibility"]);
  await post("/study", "teacher", privateForm, {
    title: "AUDIT Private Set",
    subject: "Private",
    description: "Must not be visible to students.",
    visibility: "private",
  });
  const privateSet = await one("SELECT id FROM study_sets WHERE title = 'AUDIT Private Set' AND owner_id = 'u-teacher'");
  if (privateSet) created.sets.push(privateSet.id);
  const studentPrivate = privateSet ? await get(`/study/${privateSet.id}`, "student") : { status: 0 };
  const gesPrivate = privateSet ? await get(`/study/${privateSet.id}`, "teacher") : { status: 0 };
  check("private set is hidden from students", studentPrivate.status === 404 && gesPrivate.status === 200, `student=${studentPrivate.status} owner=${gesPrivate.status}`);
} catch (error) {
  check("audit completed without an exception", false, error instanceof Error ? error.message : String(error));
} finally {
  // Remove every artifact created by this audit.
  if (created.quizzes.length) {
    await run(`DELETE FROM questions WHERE quiz_id IN (${created.quizzes.map(() => "?").join(",")})`, ...created.quizzes);
    await run(`DELETE FROM quizzes WHERE id IN (${created.quizzes.map(() => "?").join(",")})`, ...created.quizzes);
  }
  if (created.sets.length) {
    await run(`DELETE FROM records WHERE app = 'study_share' AND meta::jsonb ->> 'set_id' IN (${created.sets.map(() => "?").join(",")})`, ...created.sets);
    await run(`DELETE FROM cards WHERE set_id IN (${created.sets.map(() => "?").join(",")})`, ...created.sets);
    await run(`DELETE FROM study_sets WHERE id IN (${created.sets.map(() => "?").join(",")})`, ...created.sets);
  }
  await run("DELETE FROM records WHERE owner_id = 'u-student' AND app IN ('study_session','study_goal') AND title LIKE 'AUDIT %'");
  await run("DELETE FROM notifications WHERE title LIKE 'Study set shared: AUDIT%' OR link IN (SELECT '/study/' || id FROM study_sets WHERE title LIKE 'AUDIT %')");
  await run("DELETE FROM audit_logs WHERE (target = ANY($1) OR meta LIKE '%AUDIT%') AND action LIKE 'study.%'", [created.sets]);
  await run("DELETE FROM sessions WHERE token LIKE 'study-audit-%'");
  await pool.end();

  console.log(lines.join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
