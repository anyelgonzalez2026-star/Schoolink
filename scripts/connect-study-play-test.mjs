/**
 * Connect search/edit/report, Study set history/search/report, and Play
 * live-room/tournament/puzzle search plus scoped report export.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/connect-study-play-test.mjs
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
const marker = `Connect Study Play ${suffix}`;
const threadSubject = `${marker} conversation`;
const editedSubject = `${marker} edited conversation`;
const sessionTitle = `${marker} session`;
const roomCode = `CSP${suffix.slice(0, 4).toUpperCase()}`;
const quizId = `quiz_csp_${suffix}`;
const roomId = `room_csp_${suffix}`;
const threadId = `thread_csp_${suffix}`;
const puzzleId = `puzzle_csp_${suffix}`;
const tournamentId = `tournament_csp_${suffix}`;
const tokens = {
  teacher: `csp-teacher-${suffix}`,
  student: `csp-student-${suffix}`,
  parent: `csp-parent-${suffix}`,
  other: `csp-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });
let setTitle = `${marker} set`;
let setId = "";
let sessionId = "";
const started = new Date().toISOString();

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
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { ...headers(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

try {
  const fixtures = {
    teacher: await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'"),
    student: await one("SELECT id, school_id FROM users WHERE id = 'u-student'"),
    parent: await one("SELECT id, school_id FROM users WHERE id = 'u-parent'"),
    other: await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'"),
    cls: await one("SELECT id, school_id, teacher_id FROM classes WHERE id = 'c-bio'"),
    link: await one("SELECT 1 FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student' AND status = 'verified'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Connect/Study/Play fixtures are missing.");
  for (const [role, userId] of [["teacher", fixtures.teacher.id], ["student", fixtures.student.id], ["parent", fixtures.parent.id], ["other", fixtures.other.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [tokens[role], userId]);
  }

  // Connect fixture: a real teacher-created conversation with one student message.
  await pool.query(
    "INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES ($1,$2,$3,'class',$4,$5,now())",
    [threadId, fixtures.teacher.school_id, threadSubject, fixtures.cls.id, fixtures.teacher.id]
  );
  await pool.query("INSERT INTO thread_members (thread_id, user_id) VALUES ($1,$2),($1,$3)", [threadId, fixtures.teacher.id, fixtures.student.id]);
  await pool.query("INSERT INTO messages (id, thread_id, sender_id, body, flagged, created_at) VALUES ($1,$2,$3,$4,0,now())", [`msg_csp_${suffix}`, threadId, fixtures.student.id, `${marker} body search`]);

  const connectSearch = await get(`/connect?q=${encodeURIComponent(marker)}`);
  check("conversation search finds a matching subject or message", connectSearch.status === 200 && connectSearch.text.includes(threadSubject), String(connectSearch.status));
  const connectMiss = await get(`/connect?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("conversation search excludes a non-matching thread", connectMiss.status === 200 && !connectMiss.text.includes(threadSubject));
  const threadPage = await get(`/connect/${threadId}`);
  check("conversation detail renders its messages", threadPage.status === 200 && threadPage.text.includes(`${marker} body search`), String(threadPage.status));
  const subjectForm = findForm(threadPage.text, ["thread_id", "subject"], "Save subject");
  const edited = await post(`/connect/${threadId}`, "teacher", subjectForm, { subject: editedSubject });
  const storedThread = await one("SELECT subject FROM threads WHERE id = $1", threadId);
  check("authorized staff edit the conversation subject", [302, 303, 307].includes(edited.status) && storedThread?.subject === editedSubject, `${edited.status}/${storedThread?.subject || "none"}`);
  check("conversation edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'connect.thread.subject' AND target = $1 AND created_at >= $2", threadId, started)));
  const connectCsv = await get("/api/connect/export");
  check("staff download a scoped communication CSV", connectCsv.status === 200 && /private, no-store/i.test(connectCsv.headers.get("cache-control") || "") && connectCsv.text.includes(editedSubject));
  const studentConnectCsv = await get("/api/connect/export", "student");
  check("student cannot download the communication report", studentConnectCsv.status === 403, String(studentConnectCsv.status));
  const anonymousConnect = await fetch(`${BASE}/api/connect/export`, { redirect: "manual" });
  check("signed-out communication report is denied", anonymousConnect.status === 401, String(anonymousConnect.status));

  // Study set creation through the real form, then its audit history and scoped CSV.
  const studyPage = await get("/study");
  const createSetForm = findForm(studyPage.text, ["title", "subject", "description", "visibility"], "Create study set");
  const createdSet = await post("/study", "teacher", createSetForm, { title: setTitle, subject: "Biology", description: `${marker} description`, visibility: "private" });
  const setRow = await one("SELECT id FROM study_sets WHERE title = $1 AND owner_id = $2 ORDER BY created_at DESC LIMIT 1", setTitle, fixtures.teacher.id);
  setId = setRow?.id || "";
  check("study set create persists a private set", [302, 303, 307].includes(createdSet.status) && !!setId, `${createdSet.status}`);
  check("study set create writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'study.set.create' AND target = $1 AND created_at >= $2", setId, started)));
  const setPage = await get(`/study/${setId}`);
  check("set history renders the create action", setPage.status === 200 && setPage.text.includes("Set history") && setPage.text.includes("study · set · create"), String(setPage.status));
  const setsCsv = await get("/api/study/sets/export");
  check("study-set CSV includes the owner set", setsCsv.status === 200 && /private, no-store/i.test(setsCsv.headers.get("cache-control") || "") && setsCsv.text.includes(setTitle));
  const studentSetsCsv = await get("/api/study/sets/export", "student");
  check("study-set CSV excludes a private set from another user", studentSetsCsv.status === 200 && !studentSetsCsv.text.includes(setTitle));

  // Student study session through the real form; search, export and parent scope.
  const sessionsPage = await get("/study/sessions", "student");
  const createSessionForm = findForm(sessionsPage.text, ["title", "scheduled_at", "minutes"], "Save session");
  const createdSession = await post("/study/sessions", "student", createSessionForm, {
    title: sessionTitle, scheduled_at: "2026-12-20T10:00", minutes: "20", set_id: "", note: `${marker} session note`,
  });
  const sessionRow = await one("SELECT id FROM records WHERE app = 'study_session' AND owner_id = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1", fixtures.student.id, sessionTitle);
  sessionId = sessionRow?.id || "";
  check("student creates a study session", [302, 303, 307].includes(createdSession.status) && !!sessionId, `${createdSession.status}`);
  const searchSession = await get(`/study/sessions?q=${encodeURIComponent(marker)}`, "student");
  check("study session search finds the saved session", searchSession.status === 200 && searchSession.text.includes(sessionTitle));
  const missingSession = await get(`/study/sessions?q=${encodeURIComponent(`no-match-${suffix}`)}`, "student");
  check("study session search excludes a non-matching session", missingSession.status === 200 && !missingSession.text.includes(sessionTitle));
  const studentSessionsCsv = await get("/api/study/sessions/export", "student");
  check("student exports their own session CSV", studentSessionsCsv.status === 200 && studentSessionsCsv.text.includes(sessionTitle));
  const parentSessionsCsv = await get("/api/study/sessions/export", "parent");
  check("verified parent exports the child session CSV", parentSessionsCsv.status === 200 && parentSessionsCsv.text.includes(sessionTitle));
  const otherSessionsCsv = await get("/api/study/sessions/export", "other");
  check("another teacher cannot export the student session", otherSessionsCsv.status === 200 && !otherSessionsCsv.text.includes(sessionTitle));

  // Play fixtures: a real quiz room plus a puzzle and tournament in class c-bio.
  await pool.query(
    `INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at)
     VALUES ($1,$2,$3,$4,$5,'Play audit quiz','assess',20,'published','{}',now())`,
    [quizId, fixtures.teacher.school_id, fixtures.cls.id, fixtures.teacher.id, `${marker} quiz`]
  );
  await pool.query(
    "INSERT INTO play_rooms (id, quiz_id, host_id, code, status, created_at) VALUES ($1,$2,$3,$4,'lobby',now())",
    [roomId, quizId, fixtures.teacher.id, roomCode]
  );
  await pool.query(
    "INSERT INTO play_players (id, room_id, user_id, score, joined_at) VALUES ($1,$2,$3,80,now())",
    [`player_csp_${suffix}`, roomId, fixtures.student.id]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,$2,'game_puzzle',$3,$4,'Biology',$5,'published','school',$6,now(),now())`,
    [puzzleId, fixtures.teacher.school_id, fixtures.teacher.id, `${marker} puzzle`, "Match the terms.", JSON.stringify({ class_id: fixtures.cls.id, subject: "Biology", pairs: [] })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,$2,'game_tournament',$3,$4,'Biology',$5,'open','school',$6,now(),now())`,
    [tournamentId, fixtures.teacher.school_id, fixtures.teacher.id, `${marker} tournament`, "Class competition.", JSON.stringify({ class_id: fixtures.cls.id, participants: [], rounds: 2 })]
  );

  const roomSearch = await get(`/play?q=${encodeURIComponent(roomCode)}`);
  check("live-room search finds the room code", roomSearch.status === 200 && roomSearch.text.includes(roomCode), String(roomSearch.status));
  const roomMiss = await get(`/play?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("live-room search excludes a non-matching room", roomMiss.status === 200 && !roomMiss.text.includes(roomCode));
  const roomHistory = await get("/play/reports");
  check("Play reports render saved room history", roomHistory.status === 200 && roomHistory.text.includes(roomCode), String(roomHistory.status));
  const tournamentSearch = await get(`/play/tournaments?q=${encodeURIComponent(marker)}`);
  check("tournament search finds the matching competition", tournamentSearch.status === 200 && tournamentSearch.text.includes(`${marker} tournament`));
  const tournamentMiss = await get(`/play/tournaments?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("tournament search excludes a non-matching competition", tournamentMiss.status === 200 && !tournamentMiss.text.includes(`${marker} tournament`));
  const puzzleSearch = await get(`/play/puzzles?q=${encodeURIComponent(marker)}`);
  check("puzzle search finds the matching puzzle", puzzleSearch.status === 200 && puzzleSearch.text.includes(`${marker} puzzle`));
  const puzzleMiss = await get(`/play/puzzles?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("puzzle search excludes a non-matching puzzle", puzzleMiss.status === 200 && !puzzleMiss.text.includes(`${marker} puzzle`));

  const roomCsv = await get("/api/play/reports/export?type=rooms");
  check("Play room report is scoped and downloadable", roomCsv.status === 200 && /private, no-store/i.test(roomCsv.headers.get("cache-control") || "") && roomCsv.text.includes(roomCode));
  const puzzleCsv = await get("/api/play/reports/export?type=puzzles");
  check("Play puzzle report includes the owned puzzle", puzzleCsv.status === 200 && puzzleCsv.text.includes(`${marker} puzzle`));
  const tournamentCsv = await get("/api/play/reports/export?type=tournaments");
  check("Play tournament report includes the owned tournament", tournamentCsv.status === 200 && tournamentCsv.text.includes(`${marker} tournament`));
  const studentPlayCsv = await get("/api/play/reports/export?type=rooms", "student");
  check("student cannot download the Play report", studentPlayCsv.status === 403, String(studentPlayCsv.status));
  const otherPlayCsv = await get("/api/play/reports/export?type=rooms", "other");
  check("another school cannot see the room in its report", otherPlayCsv.status === 200 && !otherPlayCsv.text.includes(roomCode));
  const anonymousPlay = await fetch(`${BASE}/api/play/reports/export?type=rooms`, { redirect: "manual" });
  check("signed-out Play report is denied", anonymousPlay.status === 401, String(anonymousPlay.status));
} catch (error) {
  failed++;
  console.error("Connect/Study/Play audit crashed:", error);
} finally {
  try {
    await pool.query("DELETE FROM messages WHERE thread_id = $1", [threadId]);
    await pool.query("DELETE FROM thread_members WHERE thread_id = $1", [threadId]);
    await pool.query("DELETE FROM threads WHERE id = $1", [threadId]);
    if (setId) {
      await pool.query("DELETE FROM card_reviews WHERE card_id IN (SELECT id FROM cards WHERE set_id = $1)", [setId]);
      await pool.query("DELETE FROM cards WHERE set_id = $1", [setId]);
      await pool.query("DELETE FROM study_sets WHERE id = $1", [setId]);
    }
    if (sessionId) await pool.query("DELETE FROM records WHERE id = $1", [sessionId]);
    await pool.query("DELETE FROM play_answers WHERE room_id = $1", [roomId]);
    await pool.query("DELETE FROM play_players WHERE room_id = $1", [roomId]);
    await pool.query("DELETE FROM play_rooms WHERE id = $1", [roomId]);
    await pool.query("DELETE FROM quizzes WHERE id = $1", [quizId]);
    await pool.query("DELETE FROM records WHERE id IN ($1,$2)", [puzzleId, tournamentId]);
    await pool.query("DELETE FROM notifications WHERE title LIKE $1 AND created_at >= $2", [`%${marker}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND target = ANY($2)", [started, [threadId, setId, sessionId, roomId, puzzleId, tournamentId, quizId].filter(Boolean)]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nConnect/Study/Play suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
