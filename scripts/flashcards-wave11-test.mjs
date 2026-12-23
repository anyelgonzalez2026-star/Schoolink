/**
 * Study toolkit wave-11 audit. Real forms, real rows, role and school checks.
 * Usage: SMOKE_BASE=http://127.0.0.1:3001 node --env-file=.env.local scripts/flashcards-wave11-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W11 Study ${suffix}`;
const tokens = {
  teacher: `w11s-teacher-${suffix}`,
  teacher3: `w11s-teacher3-${suffix}`,
  other: `w11s-other-${suffix}`,
  student: `w11s-student-${suffix}`,
  parent: `w11s-parent-${suffix}`,
  admin: `w11s-admin-${suffix}`,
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
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "", matchValue = null) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain)) &&
    (!matchValue || Object.entries(matchValue).every(([key, value]) => form.inputs[key] === value))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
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
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const setId = `set_w11_${suffix}`;
const cardA = `card_w11a_${suffix}`;
const cardB = `card_w11b_${suffix}`;
const cardC = `card_w11c_${suffix}`;
let planId = "";
let formatId = "";
let generationId = "";
let quizId = "";
let sessionId = "";
let noteId = "";
let shelfId = "";
let goalId = "";
let viewId = "";
const cleanupTargets = [];

async function cleanup() {
  const targets = [...cleanupTargets, setId, planId, formatId, generationId, sessionId, noteId, shelfId, goalId, viewId, quizId].filter(Boolean);
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [targets]).catch(() => {});
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [targets]).catch(() => {});
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  if (quizId) {
    await pool.query("DELETE FROM questions WHERE quiz_id = $1", [quizId]).catch(() => {});
    await pool.query("DELETE FROM quizzes WHERE id = $1", [quizId]).catch(() => {});
  }
  await pool.query("DELETE FROM card_reviews WHERE card_id = ANY($1)", [[cardA, cardB, cardC]]).catch(() => {});
  await pool.query("DELETE FROM cards WHERE set_id = $1", [setId]).catch(() => {});
  await pool.query("DELETE FROM study_sets WHERE id = $1", [setId]).catch(() => {});
}

try {
  const teacher = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher'");
  const teacher3 = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher3'");
  const other = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher2'");
  const student = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student'");
  const parent = await one("SELECT id, name, school_id FROM users WHERE id = 'u-parent'");
  const admin = await one("SELECT id, name, school_id FROM users WHERE id = 'u-admin'");
  if (!teacher || !teacher3 || !other || !student || !parent || !admin) throw new Error("Study fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.student, student.id], [tokens.parent, parent.id], [tokens.admin, admin.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '3 hours')", [token, userId]);
  }

  // Fixture set with three cards. One failed review places a card in the mistake queue.
  const stamp = new Date().toISOString();
  await pool.query(
    `INSERT INTO study_sets (id, school_id, owner_id, title, subject, description, visibility, created_at)
     VALUES ($1,$2,$3,$4,'Biology',$5,'class',$6)`,
    [setId, "s-northfield", teacher.id, `${marker} Cell Set`, `Created for the wave 11 study audit ${suffix}`, stamp]
  );
  const cards = [
    [cardA, `${marker} Mitochondrion`, "Makes ATP for the cell", 1],
    [cardB, `${marker} Nucleus`, "Stores genetic material", 2],
    [cardC, `${marker} Ribosome`, "Builds proteins", 3],
  ];
  for (const [id, front, back, position] of cards) {
    await pool.query(
      `INSERT INTO cards (id, set_id, front, back, position, ease, interval_days, reps, lapses, due_at, created_at)
       VALUES ($1,$2,$3,$4,$5,2.5,1,1,0,now(),$6)`,
      [id, setId, front, back, position, stamp]
    );
  }
  await pool.query(
    "INSERT INTO card_reviews (id, card_id, user_id, rating, created_at) VALUES ($1,$2,$3,1,$4)",
    [`cr_w11_${suffix}`, cardA, student.id, stamp]
  );

  /* ------------------------------ SK-1005 ------------------------------ */
  {
    const page = await get("/study", "teacher");
    const form = findForm(page.text, ["set_id", "flag"], "Organize", { set_id: setId });
    const res = await post("/study", "teacher", form, { set_id: setId, flag: "pin" });
    const flag = await one("SELECT meta FROM records WHERE app = 'study_set_flag' AND (meta::jsonb ->> 'set_id') = $1 AND owner_id = $2", setId, teacher.id);
    const pinned = flag ? JSON.parse(flag.meta || "{}").pinned === true : false;
    const shown = (await get("/study", "teacher")).text.includes(`${marker} Cell Set`);
    check("SK-1005 organize flashcard sets", [200, 302, 303, 307].includes(res.status) && pinned && shown, `${res.status} pinned=${pinned}`);
  }

  /* --------------------------- SK-1017..1020 --------------------------- */
  const setPage = await get(`/study/${setId}`, "teacher");
  {
    const form = findForm(setPage.text, ["class_id", "set_id"], "Notify class", { set_id: setId });
    const res = await post(`/study/${setId}`, "teacher", form, { set_id: setId, class_id: "c-bio" });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Study cards updated: ${marker} Cell Set`);
    const audit = await one("SELECT id FROM audit_logs WHERE action = 'study.cards.notify' AND target = $1", setId);
    check("SK-1017 notify card authoring", [200, 302, 303, 307].includes(res.status) && !!note && !!audit, `${res.status} note=${!!note}`);
  }
  {
    const page = await get(`/study/${setId}`, "teacher3");
    const form = findForm(page.text, ["card_id", "decision"], "Save card review", { card_id: cardA });
    const res = await post(`/study/${setId}`, "teacher3", form, { set_id: setId, card_id: cardA, decision: "approved", review_note: `${marker} clear definition` });
    const review = await one("SELECT status, body FROM records WHERE app = 'study_card_review' AND (meta::jsonb ->> 'card_id') = $1", cardA);
    const ownerNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher.id, "Card review:%");
    const rendered = /Card review:\s*(<!-- -->)?\s*approved/.test((await get(`/study/${setId}`, "teacher")).text);
    if (review) cleanupTargets.push((await one("SELECT id FROM records WHERE app = 'study_card_review' AND (meta::jsonb ->> 'card_id') = $1", cardA))?.id);
    check("SK-1018 review card authoring", [200, 302, 303, 307].includes(res.status) && review?.status === "approved" && !!ownerNote && rendered, `${res.status} ${review?.status || ""} note=${!!ownerNote} rendered=${rendered}`);
  }
  {
    const html = (await get(`/study/${setId}`, "teacher")).text;
    check("SK-1019 card authoring history", html.includes("study · card · review") && html.includes("study · cards · notify"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=cards&set=${setId}`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherRes = await fetch(`${BASE}/api/study/tools/export?type=cards&set=${setId}`, { headers: { Cookie: cookie("other") } });
    check(
      "SK-1020 card authoring report",
      csv.status === 200 && text.includes("Mitochondrion") && /private, no-store/.test(csv.headers.get("cache-control") || "") && [403, 200].includes(otherRes.status) && (otherRes.status === 403 || !(await otherRes.text()).includes("Mitochondrion")),
      `${csv.status} other=${otherRes.status}`
    );
  }

  /* --------------------------- SK-1022..1030 --------------------------- */
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["plan_title"], "Create repetition plan");
    const res = await post("/study/toolkit", "teacher", form, {
      plan_title: `${marker} Exam Plan`, plan_set_id: setId, plan_strategy: "balanced", plan_limit: "40",
      plan_start: new Date().toISOString().slice(0, 10), plan_visibility: "private", plan_note: `${marker} plan note`,
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_repetition_plan' AND title = $1", `${marker} Exam Plan`);
    planId = row?.id || "";
    check("SK-1022 edit spaced repetition plan exists", [200, 302, 303, 307].includes(res.status) && !!planId, `${res.status}`);
    if (planId) cleanupTargets.push(planId);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["plan_id", "plan_limit"], "Save plan", { plan_id: planId });
    const res = await post("/study/toolkit", "teacher", form, { plan_id: planId, plan_strategy: "intense", plan_limit: "80", plan_note: `${marker} edited plan` });
    const row = await one("SELECT meta FROM records WHERE id = $1", planId);
    const meta = row ? JSON.parse(row.meta || "{}") : {};
    check("SK-1022 edit spaced repetition", [200, 302, 303, 307].includes(res.status) && meta.strategy === "intense" && Number(meta.daily_limit) === 80, `${res.status} ${meta.strategy}`);
  }
  {
    const hit = await get(`/study/toolkit?q=${encodeURIComponent(`${marker} Exam`)}`, "teacher");
    const miss = await get("/study/toolkit?q=no-such-plan-zzz", "teacher");
    check("SK-1024 search spaced repetition", hit.text.includes(`${marker} Exam Plan`) && !miss.text.includes(`${marker} Exam Plan`));
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["plan_flag", "plan_id"], "Organize plan", { plan_id: planId });
    const res = await post("/study/toolkit", "teacher", form, { plan_id: planId, plan_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", planId))?.meta || "{}");
    check("SK-1025 organize spaced repetition", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["plan_id", "share_teacher"], "Share plan", { plan_id: planId });
    const res = await post("/study/toolkit", "teacher", form, { plan_id: planId, share_teacher: teacher3.id, share_class: "" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", planId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Study plan shared: ${marker} Exam Plan`);
    check("SK-1026 share spaced repetition", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher3.id) && !!note, `${res.status} shared=${(meta.shared_with || []).length}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["plan_id"], "Notify plan readers", { plan_id: planId });
    const res = await post("/study/toolkit", "teacher", form, { plan_id: planId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Study plan reminder: ${marker} Exam Plan`);
    check("SK-1027 notify spaced repetition", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const html = (await get("/study/toolkit", "teacher")).text;
    check("SK-1029 spaced repetition history", html.includes("study · repetition · update") && html.includes("study · repetition · share"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=repetition`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherCsv = await fetch(`${BASE}/api/study/tools/export?type=repetition`, { headers: { Cookie: cookie("other") } });
    const otherText = await otherCsv.text();
    check("SK-1030 spaced repetition report", csv.status === 200 && text.includes(`${marker} Exam Plan`) && /private, no-store/.test(csv.headers.get("cache-control") || "") && !otherText.includes(`${marker} Exam Plan`), `${csv.status}`);
  }

  /* --------------------------- SK-1032..1040 --------------------------- */
  {
    const page = await get(`/study/${setId}`, "teacher");
    const form = findForm(page.text, ["format", "count"], "Generate quiz");
    const res = await post(`/study/${setId}`, "teacher", form, {
      set_id: setId, title: `${marker} Generated Quiz`, format: "mcq", count: "2", class_id: "",
    });
    quizId = String(res.location || "").split("/assess/")[1]?.split("?")[0] || "";
    const gen = quizId ? await one("SELECT id FROM records WHERE app = 'study_generation' AND (meta::jsonb ->> 'quiz_id') = $1", quizId) : null;
    generationId = gen?.id || "";
    if (generationId) cleanupTargets.push(generationId);
    check("SK-1032 edit quiz generation exists", [200, 302, 303, 307].includes(res.status) && !!quizId && !!generationId, `${res.status} quiz=${!!quizId} gen=${!!generationId}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["generation_id", "generation_title"], "Save generation", { generation_id: generationId });
    const res = await post("/study/toolkit", "teacher", form, { generation_id: generationId, generation_title: `${marker} Generated Quiz Edited`, generation_minutes: "15", generation_note: `${marker} generation note` });
    const gen = await one("SELECT meta FROM records WHERE id = $1", generationId);
    const quiz = quizId ? await one("SELECT title, time_limit_min FROM quizzes WHERE id = $1", quizId) : null;
    const meta = gen ? JSON.parse(gen.meta || "{}") : {};
    check("SK-1032 edit quiz generation", [200, 302, 303, 307].includes(res.status) && quiz?.title === `${marker} Generated Quiz Edited` && Number(quiz?.time_limit_min) === 15 && meta.note === `${marker} generation note`, `${res.status} ${quiz?.title || ""}`);
  }
  {
    const hit = await get(`/study/toolkit?q=${encodeURIComponent(`${marker} Generated`)}`, "teacher");
    const miss = await get("/study/toolkit?q=no-such-generation-zzz", "teacher");
    check("SK-1034 search quiz generation", hit.text.includes(`${marker} Generated Quiz Edited`) && !miss.text.includes(`${marker} Generated Quiz Edited`));
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["generation_id", "generation_flag"], "Organize generation", { generation_id: generationId });
    const res = await post("/study/toolkit", "teacher", form, { generation_id: generationId, generation_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", generationId))?.meta || "{}");
    check("SK-1035 organize quiz generation", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["generation_id", "share_class"], "Share quiz", { generation_id: generationId });
    const res = await post("/study/toolkit", "teacher", form, { generation_id: generationId, share_class: "c-bio" });
    const quiz = quizId ? await one("SELECT class_id FROM quizzes WHERE id = $1", quizId) : null;
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Quiz shared: ${marker} Generated Quiz Edited`);
    check("SK-1036 share quiz generation", [200, 302, 303, 307].includes(res.status) && quiz?.class_id === "c-bio" && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["generation_id"], "Notify quiz class", { generation_id: generationId });
    const res = await post("/study/toolkit", "teacher", form, { generation_id: generationId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Quiz reminder: ${marker} Generated Quiz Edited`);
    check("SK-1037 notify quiz generation", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "admin");
    const form = findForm(page.text, ["generation_id", "generation_review"], "Save generation review", { generation_id: generationId });
    const res = await post("/study/toolkit", "admin", form, { generation_id: generationId, generation_review: "approved", generation_review_note: `${marker} generation approved` });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", generationId))?.meta || "{}");
    const quiz = quizId ? await one("SELECT status FROM quizzes WHERE id = $1", quizId) : null;
    check("SK-1038 review quiz generation", [200, 302, 303, 307].includes(res.status) && meta.review_status === "approved" && quiz?.status === "published", `${res.status} ${meta.review_status || ""}`);
  }
  {
    const html = (await get("/study/toolkit", "teacher")).text;
    check("SK-1039 quiz generation history", html.includes("study · generation · review"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=generations`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherText = await (await fetch(`${BASE}/api/study/tools/export?type=generations`, { headers: { Cookie: cookie("other") } })).text();
    check("SK-1040 quiz generation report", csv.status === 200 && text.includes(`${marker} Generated Quiz Edited`) && !otherText.includes(`${marker} Generated Quiz Edited`), `${csv.status}`);
  }

  /* --------------------------- SK-1042..1050 --------------------------- */
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["format_name"], "Create question format");
    const res = await post("/study/toolkit", "teacher", form, {
      format_name: `${marker} Cloze Format`, format_kind: "cloze", format_instructions: `${marker} instructions`,
      format_example: `${marker} example`, format_points: "2",
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_question_format' AND title = $1", `${marker} Cloze Format`);
    formatId = row?.id || "";
    if (formatId) cleanupTargets.push(formatId);
    check("SK-1042 edit question format exists", [200, 302, 303, 307].includes(res.status) && !!formatId, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["format_id", "format_name"], "Save format", { format_id: formatId });
    const res = await post("/study/toolkit", "teacher", form, {
      format_id: formatId, format_name: `${marker} Cloze Format Edited`, format_kind: "matching",
      format_instructions: `${marker} edited instructions`, format_example: `${marker} edited example`, format_points: "3",
    });
    const row = await one("SELECT title, meta FROM records WHERE id = $1", formatId);
    const meta = row ? JSON.parse(row.meta || "{}") : {};
    check("SK-1042 edit question format", [200, 302, 303, 307].includes(res.status) && row?.title === `${marker} Cloze Format Edited` && meta.kind === "matching" && Number(meta.default_points) === 3, `${res.status}`);
  }
  {
    const hit = await get(`/study/toolkit?q=${encodeURIComponent(`${marker} Cloze`)}`, "teacher");
    const miss = await get("/study/toolkit?q=no-such-format-zzz", "teacher");
    check("SK-1044 search question formats", hit.text.includes(`${marker} Cloze Format Edited`) && !miss.text.includes(`${marker} Cloze Format Edited`));
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["format_flag", "format_id"], "Organize format", { format_id: formatId });
    const res = await post("/study/toolkit", "teacher", form, { format_id: formatId, format_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", formatId))?.meta || "{}");
    check("SK-1045 organize question formats", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["format_id", "share_teacher"], "Share format", { format_id: formatId });
    const res = await post("/study/toolkit", "teacher", form, { format_id: formatId, share_teacher: teacher3.id });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", formatId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Question format shared: ${marker} Cloze Format Edited`);
    check("SK-1046 share question formats", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher3.id) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher");
    const form = findForm(page.text, ["format_id"], "Notify format readers", { format_id: formatId });
    const res = await post("/study/toolkit", "teacher", form, { format_id: formatId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Question format reminder: ${marker} Cloze Format Edited`);
    check("SK-1047 notify question formats", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/toolkit", "teacher3");
    const form = findForm(page.text, ["format_id", "format_review"], "Save format review", { format_id: formatId });
    const res = await post("/study/toolkit", "teacher3", form, { format_id: formatId, format_review: "approved", format_review_note: `${marker} format approved` });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", formatId))?.meta || "{}");
    check("SK-1048 review question formats", [200, 302, 303, 307].includes(res.status) && meta.review_status === "approved", `${res.status} ${meta.review_status || ""}`);
  }
  {
    const html = (await get("/study/toolkit", "teacher")).text;
    check("SK-1049 question format history", html.includes("study · format · review"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=formats`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherText = await (await fetch(`${BASE}/api/study/tools/export?type=formats`, { headers: { Cookie: cookie("other") } })).text();
    check("SK-1050 question format report", csv.status === 200 && text.includes(`${marker} Cloze Format Edited`) && !otherText.includes(`${marker} Cloze Format Edited`), `${csv.status}`);
  }

  /* --------------------------- SK-1055..1058 --------------------------- */
  {
    const page = await get("/study/sessions", "student");
    const form = findForm(page.text, ["title", "scheduled_at"], "Save session");
    const res = await post("/study/sessions", "student", form, {
      title: `${marker} Study Session`, scheduled_at: new Date(Date.now() + 3600000).toISOString().slice(0, 16),
      minutes: "25", set_id: setId, note: `${marker} session note`,
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_session' AND owner_id = $1 AND title = $2", student.id, `${marker} Study Session`);
    sessionId = row?.id || "";
    if (sessionId) cleanupTargets.push(sessionId);
    check("SK-1055 organize study sessions exists", [200, 302, 303, 307].includes(res.status) && !!sessionId, `${res.status}`);
  }
  {
    const page = await get("/study/sessions", "student");
    const form = findForm(page.text, ["session_id", "session_flag"], "Organize session", { session_id: sessionId });
    const res = await post("/study/sessions", "student", form, { session_id: sessionId, session_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", sessionId))?.meta || "{}");
    check("SK-1055 organize study sessions", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/sessions", "student");
    const form = findForm(page.text, ["session_id", "share_teacher"], "Share session", { session_id: sessionId });
    const res = await post("/study/sessions", "student", form, { session_id: sessionId, share_teacher: teacher.id, share_class: "" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", sessionId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Study session shared: ${marker} Study Session`);
    check("SK-1056 share study sessions", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher.id) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/sessions", "student");
    const form = findForm(page.text, ["session_id"], "Notify session readers", { session_id: sessionId });
    const res = await post("/study/sessions", "student", form, { session_id: sessionId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Study reminder: ${marker} Study Session`);
    check("SK-1057 notify study sessions", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/sessions", "student");
    const done = findForm(page.text, ["session_id", "status"], "Mark complete", { session_id: sessionId });
    await post("/study/sessions", "student", done, { session_id: sessionId, status: "complete" });
    const teacherPage = await get("/study/sessions", "teacher");
    const form = findForm(teacherPage.text, ["session_id", "session_review"], "Save session review", { session_id: sessionId });
    const res = await post("/study/sessions", "teacher", form, { session_id: sessionId, session_review: "approved", session_review_note: `${marker} session approved` });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", sessionId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Study session reviewed`);
    check("SK-1058 review study sessions", [200, 302, 303, 307].includes(res.status) && meta.review_status === "approved" && !!note, `${res.status} ${meta.review_status || ""}`);
  }

  /* --------------------------- SK-1062..1070 --------------------------- */
  {
    const page = await get("/study/mistakes", "student");
    const form = findForm(page.text, ["card_id", "mistake_note"], "Save mistake note", { card_id: cardA });
    const res = await post("/study/mistakes", "student", form, {
      set_id: setId, card_id: cardA, mistake_note: `${marker} first note`, mistake_tags: "membrane, energy",
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_mistake_note' AND (meta::jsonb ->> 'card_id') = $1 AND owner_id = $2", cardA, student.id);
    noteId = row?.id || "";
    if (noteId) cleanupTargets.push(noteId);
    check("SK-1062 edit mistake review exists", [200, 302, 303, 307].includes(res.status) && !!noteId, `${res.status}`);
  }
  {
    const page = await get("/study/mistakes", "student");
    const form = findForm(page.text, ["note_id", "mistake_note"], "Save mistake note", { note_id: noteId });
    const res = await post("/study/mistakes", "student", form, {
      note_id: noteId, set_id: setId, card_id: cardA, mistake_note: `${marker} edited note`, mistake_tags: "membrane",
    });
    const row = await one("SELECT body FROM records WHERE id = $1", noteId);
    check("SK-1062 edit mistake review", [200, 302, 303, 307].includes(res.status) && row?.body === `${marker} edited note`, `${res.status}`);
  }
  {
    const hit = await get(`/study/mistakes?q=${encodeURIComponent(`${marker} Mitochondrion`)}`, "student");
    const miss = await get("/study/mistakes?q=no-such-card-zzz", "student");
    check("SK-1064 search mistake review", hit.text.includes(`${marker} Mitochondrion`) && !miss.text.includes(`${marker} Mitochondrion`));
  }
  {
    const page = await get("/study/mistakes", "student");
    const form = findForm(page.text, ["note_id", "note_flag"], "Organize note", { note_id: noteId });
    const res = await post("/study/mistakes", "student", form, { note_id: noteId, note_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", noteId))?.meta || "{}");
    check("SK-1065 organize mistake review", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/mistakes", "student");
    const form = findForm(page.text, ["note_id", "share_teacher"], "Share note", { note_id: noteId });
    const res = await post("/study/mistakes", "student", form, { note_id: noteId, share_teacher: teacher.id });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", noteId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Mistake note shared: ${marker} Mitochondrion`);
    check("SK-1066 share mistake review", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher.id) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/mistakes", "student");
    const form = findForm(page.text, ["note_id"], "Notify teacher", { note_id: noteId });
    const res = await post("/study/mistakes", "student", form, { note_id: noteId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Mistake review reminder: ${marker} Mitochondrion`);
    check("SK-1067 notify mistake review", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/mistakes", "teacher");
    const form = findForm(page.text, ["note_id", "mistake_feedback"], "Save note review", { note_id: noteId });
    const res = await post("/study/mistakes", "teacher", form, { note_id: noteId, mistake_review: "reviewed", mistake_feedback: `${marker} teacher feedback` });
    const row = await one("SELECT status, meta FROM records WHERE id = $1", noteId);
    const meta = row ? JSON.parse(row.meta || "{}") : {};
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Mistake note reviewed: ${marker} Mitochondrion`);
    const rendered = (await get("/study/mistakes", "student")).text.includes(`${marker} teacher feedback`);
    check("SK-1068 review mistake review", [200, 302, 303, 307].includes(res.status) && row?.status === "reviewed" && meta.feedback === `${marker} teacher feedback` && !!note && rendered, `${res.status} ${row?.status || ""}`);
  }
  {
    const html = (await get("/study/mistakes", "teacher")).text;
    check("SK-1069 mistake review history", html.includes("study · mistake · review") && html.includes("study · mistake · share"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=mistakes`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const parentRes = await fetch(`${BASE}/api/study/tools/export?type=mistakes`, { headers: { Cookie: cookie("parent") } });
    check("SK-1070 mistake review report", csv.status === 200 && text.includes(`${marker} Mitochondrion`) && parentRes.status === 403, `${csv.status} parent=${parentRes.status}`);
  }

  /* --------------------------- SK-1072..1080 --------------------------- */
  {
    const page = await get("/study/library", "teacher");
    const form = findForm(page.text, ["shelf_title"], "Create shared shelf");
    const res = await post("/study/library", "teacher", form, { shelf_title: `${marker} Revision Shelf`, shelf_subject: "Biology", shelf_note: `${marker} shelf note` });
    const row = await one("SELECT id FROM records WHERE app = 'study_library_shelf' AND title = $1", `${marker} Revision Shelf`);
    shelfId = row?.id || "";
    if (shelfId) cleanupTargets.push(shelfId);
    check("SK-1072 edit shared study library exists", [200, 302, 303, 307].includes(res.status) && !!shelfId, `${res.status}`);
  }
  {
    const page = await get("/study/library", "teacher");
    const form = findForm(page.text, ["shelf_id", "shelf_title"], "Save shelf", { shelf_id: shelfId });
    const res = await post("/study/library", "teacher", form, { shelf_id: shelfId, shelf_title: `${marker} Revision Shelf Edited`, shelf_subject: "Biology", shelf_note: `${marker} edited shelf note` });
    const row = await one("SELECT title, body FROM records WHERE id = $1", shelfId);
    check("SK-1072 edit shared study library", [200, 302, 303, 307].includes(res.status) && row?.title === `${marker} Revision Shelf Edited` && row?.body === `${marker} edited shelf note`, `${res.status}`);
  }
  {
    const page = await get("/study/library", "teacher");
    const form = findForm(page.text, ["shelf_id", "shelf_flag"], "Organize shelf", { shelf_id: shelfId });
    const res = await post("/study/library", "teacher", form, { shelf_id: shelfId, shelf_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", shelfId))?.meta || "{}");
    check("SK-1075 organize shared study library", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const submitPage = await get("/study/library", "teacher");
    const submit = findForm(submitPage.text, ["shelf_id", "shelf_set"], "Submit shelf", { shelf_id: shelfId });
    await post("/study/library", "teacher", submit, { shelf_id: shelfId, shelf_set: setId });
    const before = await one("SELECT status FROM records WHERE id = $1", shelfId);
    const page = await get("/study/library", "admin");
    const form = findForm(page.text, ["shelf_id", "shelf_review"], "Save shelf review", { shelf_id: shelfId });
    const res = await post("/study/library", "admin", form, { shelf_id: shelfId, shelf_review: "published", shelf_review_note: `${marker} shelf approved` });
    const row = await one("SELECT status, meta FROM records WHERE id = $1", shelfId);
    const meta = row ? JSON.parse(row.meta || "{}") : {};
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, "Shared shelf published");
    check("SK-1078 review shared study library", [200, 302, 303, 307].includes(res.status) && before?.status === "pending_review" && row?.status === "published" && meta.review_status === "published" && !!note, `${res.status} before=${before?.status || ""}`);
  }
  {
    const html = (await get("/study/library", "admin")).text;
    check("SK-1079 shared study library history", html.includes("study · shelf · review") && html.includes("study · shelf · submit"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=shelves`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherText = await (await fetch(`${BASE}/api/study/tools/export?type=shelves`, { headers: { Cookie: cookie("other") } })).text();
    check("SK-1080 shared study library report", csv.status === 200 && text.includes(`${marker} Revision Shelf Edited`) && !otherText.includes(`${marker} Revision Shelf Edited`), `${csv.status}`);
  }

  /* --------------------------- SK-1084..1090 --------------------------- */
  {
    const page = await get("/study/goals", "student");
    const form = findForm(page.text, ["title", "target_reviews"], "Save goal");
    const res = await post("/study/goals", "student", form, {
      title: `${marker} Goal`, target_reviews: "60", target_cards: "10", due_date: "", note: `${marker} goal note`,
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_goal' AND owner_id = $1 AND title = $2", student.id, `${marker} Goal`);
    goalId = row?.id || "";
    if (goalId) cleanupTargets.push(goalId);
    const hit = await get(`/study/goals?q=${encodeURIComponent(`${marker} Goal`)}`, "student");
    const miss = await get("/study/goals?q=no-such-goal-zzz", "student");
    check("SK-1084 search study goals", [200, 302, 303, 307].includes(res.status) && !!goalId && hit.text.includes(`${marker} Goal`) && !miss.text.includes(`${marker} Goal`), `${res.status}`);
  }
  {
    const page = await get("/study/goals", "student");
    const form = findForm(page.text, ["goal_id", "goal_flag"], "Organize goal", { goal_id: goalId });
    const res = await post("/study/goals", "student", form, { goal_id: goalId, goal_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", goalId))?.meta || "{}");
    check("SK-1085 organize study goals", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/goals", "student");
    const form = findForm(page.text, ["goal_id", "share_teacher"], "Share goal", { goal_id: goalId });
    const res = await post("/study/goals", "student", form, { goal_id: goalId, share_teacher: teacher.id });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", goalId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Study goal shared: ${marker} Goal`);
    check("SK-1086 share study goals", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher.id) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/goals", "student");
    const form = findForm(page.text, ["goal_id"], "Notify teacher", { goal_id: goalId });
    const res = await post("/study/goals", "student", form, { goal_id: goalId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Study goal update: ${marker} Goal`);
    check("SK-1087 notify study goals", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/goals", "teacher");
    const form = findForm(page.text, ["goal_id", "goal_review"], "Save goal review", { goal_id: goalId });
    const res = await post("/study/goals", "teacher", form, { goal_id: goalId, goal_review: "approved", goal_review_note: `${marker} goal feedback` });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", goalId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", student.id, `Study goal feedback: ${marker} Goal`);
    const rendered = (await get("/study/goals", "student")).text.includes(`${marker} goal feedback`);
    check("SK-1088 review study goals", [200, 302, 303, 307].includes(res.status) && meta.review_status === "approved" && !!note && rendered, `${res.status}`);
  }
  {
    const html = (await get("/study/goals", "student")).text;
    check("SK-1089 study goal history", html.includes("study · goal · review") && html.includes("study · goal · share"));
  }
  {
    const csv = await fetch(`${BASE}/api/study/tools/export?type=goals`, { headers: { Cookie: cookie("teacher") } });
    const text = await csv.text();
    const otherText = await (await fetch(`${BASE}/api/study/tools/export?type=goals`, { headers: { Cookie: cookie("other") } })).text();
    check("SK-1090 study goal report", csv.status === 200 && text.includes(`${marker} Goal`) && !otherText.includes(`${marker} Goal`), `${csv.status}`);
  }

  /* --------------------------- SK-1091..1099 --------------------------- */
  {
    const page = await get("/study/analytics", "teacher");
    const form = findForm(page.text, ["view_name"], "Save analytics view");
    const res = await post("/study/analytics", "teacher", form, {
      view_name: `${marker} Exam View`, view_metric: "reviews", view_scope: "self", view_range: "14", view_note: `${marker} view note`, view_class: "",
    });
    const row = await one("SELECT id FROM records WHERE app = 'study_analytics_view' AND title = $1", `${marker} Exam View`);
    viewId = row?.id || "";
    if (viewId) cleanupTargets.push(viewId);
    check("SK-1091 create study analytics", [200, 302, 303, 307].includes(res.status) && !!viewId, `${res.status}`);
  }
  {
    const page = await get("/study/analytics", "teacher");
    const form = findForm(page.text, ["view_id", "view_metric"], "Save view", { view_id: viewId });
    const res = await post("/study/analytics", "teacher", form, { view_id: viewId, view_name: `${marker} Exam View Edited`, view_metric: "accuracy", view_range: "30", view_note: `${marker} edited view note` });
    const row = await one("SELECT title, meta FROM records WHERE id = $1", viewId);
    const meta = row ? JSON.parse(row.meta || "{}") : {};
    check("SK-1092 edit study analytics", [200, 302, 303, 307].includes(res.status) && row?.title === `${marker} Exam View Edited` && meta.metric === "accuracy" && Number(meta.range_days) === 30, `${res.status}`);
  }
  {
    const hit = await get(`/study/analytics?q=${encodeURIComponent(`${marker} Exam View`)}`, "teacher");
    const miss = await get("/study/analytics?q=no-such-view-zzz", "teacher");
    check("SK-1094 search study analytics", hit.text.includes(`${marker} Exam View Edited`) && !miss.text.includes(`${marker} Exam View Edited`));
  }
  {
    const page = await get("/study/analytics", "teacher");
    const form = findForm(page.text, ["view_id", "view_flag"], "Organize view", { view_id: viewId });
    const res = await post("/study/analytics", "teacher", form, { view_id: viewId, view_flag: "pin" });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", viewId))?.meta || "{}");
    check("SK-1095 organize study analytics", [200, 302, 303, 307].includes(res.status) && meta.pinned === true, `${res.status}`);
  }
  {
    const page = await get("/study/analytics", "teacher");
    const form = findForm(page.text, ["view_id", "share_teacher"], "Share view", { view_id: viewId });
    const res = await post("/study/analytics", "teacher", form, { view_id: viewId, share_teacher: teacher3.id });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", viewId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Study analytics view shared: ${marker} Exam View Edited`);
    check("SK-1096 share study analytics", [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher3.id) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/analytics", "teacher");
    const form = findForm(page.text, ["view_id"], "Notify view readers", { view_id: viewId });
    const res = await post("/study/analytics", "teacher", form, { view_id: viewId });
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Study analytics update: ${marker} Exam View Edited`);
    check("SK-1097 notify study analytics", [200, 302, 303, 307].includes(res.status) && !!note, `${res.status}`);
  }
  {
    const page = await get("/study/analytics", "teacher3");
    const form = findForm(page.text, ["view_id", "view_review"], "Save view review", { view_id: viewId });
    const res = await post("/study/analytics", "teacher3", form, { view_id: viewId, view_review: "approved", view_review_note: `${marker} view approved` });
    const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", viewId))?.meta || "{}");
    const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Analytics view approved`);
    check("SK-1098 review study analytics", [200, 302, 303, 307].includes(res.status) && meta.review_status === "approved" && !!note, `${res.status}`);
  }
  {
    const html = (await get("/study/analytics", "teacher")).text;
    check("SK-1099 study analytics history", html.includes("study · analytics · review") && html.includes("study · analytics · share"));
  }

  /* ------------------------------ isolation ------------------------------ */
  {
    const denied = await get(`/study/${setId}`, "other");
    const parentDenied = await get("/study/toolkit", "parent");
    check("isolation cross-school set and parent write controls", denied.status === 404 && parentDenied.status === 200 && !parentDenied.text.includes("Create a repetition plan"));
  }
} catch (error) {
  failed += 1;
  console.log(`FAIL  suite error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanup();
  await pool.end();
}

console.log(`\nStudy toolkit wave 11: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
