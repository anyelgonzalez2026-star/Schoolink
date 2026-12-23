/**
 * Learning Games management: game/puzzle/tournament sharing, review,
 * archive, history and CSV, subject libraries, and moderation search/report.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/play-extra-test.mjs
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
const marker = `Play Extra ${suffix}`;
const gameTitle = `${marker} game`;
const gameEdited = `${marker} game edited`;
const puzzleTitle = `${marker} puzzle`;
const puzzleEdited = `${marker} puzzle edited`;
const tournamentTitle = `${marker} tournament`;
const tournamentEdited = `${marker} tournament edited`;
const libraryTitle = `${marker} library`;
const libraryEdited = `${marker} library edited`;
const reportTitle = `${marker} report`;
const gameId = `game_pe_${suffix}`;
const puzzleId = `puzzle_pe_${suffix}`;
const tournamentId = `tourney_pe_${suffix}`;
const reportId = `report_pe_${suffix}`;
const tokens = {
  teacher: `pe-teacher-${suffix}`,
  teacher3: `pe-teacher3-${suffix}`,
  other: `pe-other-${suffix}`,
  admin: `pe-admin-${suffix}`,
  student: `pe-student-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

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
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}
async function csv(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
function metaOf(row) {
  try { return JSON.parse(row?.meta || "{}"); } catch { return {}; }
}

const started = new Date().toISOString();
let libraryId = "";
try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["admin", "u-admin"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  const quiz = await one("SELECT id, title FROM quizzes WHERE id = 'quiz-cell'");
  if (!quiz) throw new Error("quiz-cell fixture is missing.");
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [[gameId, puzzleId, tournamentId, reportId]]);
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','game_config','u-teacher',$2,$3,'Server-scored classroom game.','published','private',$4,now(),now())`,
    [gameId, gameTitle, quiz.title, JSON.stringify({ quiz_id: "quiz-cell", class_id: null, subject: "Science", mode: "individual", seconds_per_question: 20, question_limit: 5, instructions: "Play the challenge.", accessibility: { large_text: true }, version: 1 })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','game_puzzle','u-teacher',$2,'Science','Match the cell parts.','published','school',$3,now(),now())`,
    [puzzleId, puzzleTitle, JSON.stringify({ source_type: "quiz", source_id: "quiz-cell", source_title: quiz.title, subject: "Science", pairs: [{ id: "p1", left: "Mitochondrion", right: "Energy" }, { id: "p2", left: "Nucleus", right: "DNA" }, { id: "p3", left: "Ribosome", right: "Protein" }], time_limit_sec: 240, accessibility: {}, version: 1 })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','game_tournament','u-teacher',$2,$3,'Classroom competition.','open','school',$4,now(),now())`,
    [tournamentId, tournamentTitle, quiz.title, JSON.stringify({ quiz_id: "quiz-cell", class_id: null, format: "individual", rounds: 3, participants: [], room_ids: [], results: [] })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','game_moderation','u-student',$2,'Student game report','Needs review.','open','school',$3,now(),now())`,
    [reportId, reportTitle, JSON.stringify({ target_id: gameId, target_title: gameTitle, reporter_id: "u-student", reporter_name: "Ava Chen", reason: `Reported ${suffix}` })]
  );

  // ------------------------------------------------------------ Quiz game management
  const shelf = await get(`/play/games?q=${encodeURIComponent(marker)}`, "teacher");
  check("game search finds the marker game", shelf.status === 200 && shelf.text.includes(gameTitle), String(shelf.status));
  const emptyShelf = await get(`/play/games?q=${encodeURIComponent(`zz-no-${suffix}`)}`, "teacher");
  check("game search hides a non-match", !emptyShelf.text.includes(gameTitle));
  const gameDetail = await get(`/play/games/${gameId}`, "teacher");
  check("owner views the game detail with management controls", gameDetail.status === 200 && gameDetail.text.includes("Share, review and history") && gameDetail.text.includes(gameTitle), String(gameDetail.status));

  const archiveGame = await post(`/play/games/${gameId}`, "teacher", findForm(gameDetail.text, ["app", "item_id"], "Archive game"), { app: "game_config", item_id: gameId });
  check("game organize archives the game", [200, 302, 303, 307].includes(archiveGame.status) && (await one("SELECT status FROM records WHERE id = $1", [gameId])).status === "archived", String(archiveGame.status));
  const archivedDetail = await get(`/play/games/${gameId}`, "teacher");
  await post(`/play/games/${gameId}`, "teacher", findForm(archivedDetail.text, ["app", "item_id"], "Restore game"), { app: "game_config", item_id: gameId });
  check("game organize restores the game", (await one("SELECT status FROM records WHERE id = $1", [gameId])).status === "published");

  const shareGame = await post(`/play/games/${gameId}`, "teacher", findForm(gameDetail.text, ["app", "item_id", "target_user_id"], "Share"), { app: "game_config", item_id: gameId, target_user_id: "u-teacher3", note: `Shared for ${suffix}` });
  const gameMeta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [gameId]));
  check("game share stores the staff recipient", [200, 302, 303, 307].includes(shareGame.status) && gameMeta.shared_with?.includes("u-teacher3"), String(shareGame.status));
  check("game share notifies the staff recipient", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`Shared game: ${gameTitle}`])).n > 0);
  const sharedGame = await get(`/play/games/${gameId}`, "teacher3");
  check("shared staff can open a private game", sharedGame.status === 200 && sharedGame.text.includes(gameTitle), String(sharedGame.status));

  const notified = await post(`/play/games/${gameId}`, "teacher", findForm(gameDetail.text, ["app", "item_id"], "Notify"), { app: "game_config", item_id: gameId });
  check("game notify writes in-app school notifications", [200, 302, 303, 307].includes(notified.status) && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`New in Play: ${gameTitle}`])).n > 0, String(notified.status));

  const reviewed = await post(`/play/games/${gameId}`, "teacher", findForm(gameDetail.text, ["app", "item_id", "review_note"], "Mark reviewed"), { app: "game_config", item_id: gameId, review_note: "Checked answer key." });
  check("game review persists the reviewer note", [200, 302, 303, 307].includes(reviewed.status) && metaOf(await one("SELECT meta FROM records WHERE id = $1", [gameId])).review_note === "Checked answer key.", String(reviewed.status));
  const gameHistory = await get(`/play/games/${gameId}`, "teacher");
  check("game history lists share and review audit entries", gameHistory.text.includes("game.config.share") && gameHistory.text.includes("game.config.review"));
  const gameCsv = await csv("/play/reports/export?type=challenges", "teacher");
  check("game report CSV includes the game and is private", gameCsv.status === 200 && (gameCsv.headers.get("content-type") || "").includes("text/csv") && (gameCsv.headers.get("cache-control") || "").includes("no-store") && gameCsv.text.includes(gameTitle));
  check("game report CSV denies signed-out access", (await csv("/api/play/reports/export?type=challenges")).status === 401);

  // --------------------------------------------------------------- Puzzle management
  const puzzleDetail = await get(`/play/puzzles/${puzzleId}`, "teacher");
  check("owner views the puzzle detail with management controls", puzzleDetail.status === 200 && puzzleDetail.text.includes("Manage puzzle"), String(puzzleDetail.status));
  const puzzleEdit = await post(`/play/puzzles/${puzzleId}`, "teacher", findForm(puzzleDetail.text, ["puzzle_id", "title"], "Save puzzle"), {
    puzzle_id: puzzleId, title: puzzleEdited, subject: "Biology", description: "Edited matching activity.", time_limit_sec: "300", class_id: "", large_text: "on",
  });
  const puzzleRow = await one("SELECT title, meta FROM records WHERE id = $1", [puzzleId]);
  check("puzzle edit persists title, subject, time limit and accessibility", [200, 302, 303, 307].includes(puzzleEdit.status) && puzzleRow.title === puzzleEdited && metaOf(puzzleRow).subject === "Biology" && metaOf(puzzleRow).time_limit_sec === 300 && metaOf(puzzleRow).accessibility?.large_text === true, String(puzzleEdit.status));
  check("puzzle view renders the edited title", (await get(`/play/puzzles/${puzzleId}`, "teacher")).text.includes(puzzleEdited));

  const puzzleArchive = await post(`/play/puzzles/${puzzleId}`, "teacher", findForm(puzzleDetail.text, ["app", "item_id"], "Archive puzzle"), { app: "game_puzzle", item_id: puzzleId });
  check("puzzle organize archives it", [200, 302, 303, 307].includes(puzzleArchive.status) && (await one("SELECT status FROM records WHERE id = $1", [puzzleId])).status === "archived");
  await post(`/play/puzzles/${puzzleId}`, "teacher", findForm((await get(`/play/puzzles/${puzzleId}`, "teacher")).text, ["app", "item_id"], "Restore puzzle"), { app: "game_puzzle", item_id: puzzleId });
  check("puzzle organize restores it", (await one("SELECT status FROM records WHERE id = $1", [puzzleId])).status === "published");

  const puzzleShare = await post(`/play/puzzles/${puzzleId}`, "teacher", findForm(puzzleDetail.text, ["app", "item_id", "target_user_id"], "Share"), { app: "game_puzzle", item_id: puzzleId, target_user_id: "u-teacher3" });
  check("puzzle share stores the recipient and notifies", [200, 302, 303, 307].includes(puzzleShare.status) && metaOf(await one("SELECT meta FROM records WHERE id = $1", [puzzleId])).shared_with?.includes("u-teacher3") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`Shared puzzle: ${puzzleEdited}`])).n > 0);
  await post(`/play/puzzles/${puzzleId}`, "teacher", findForm(puzzleDetail.text, ["app", "item_id"], "Notify"), { app: "game_puzzle", item_id: puzzleId });
  check("puzzle notify reaches school staff", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`New in Play: ${puzzleEdited}`])).n > 0);
  await post(`/play/puzzles/${puzzleId}`, "teacher", findForm(puzzleDetail.text, ["app", "item_id", "review_note"], "Mark reviewed"), { app: "game_puzzle", item_id: puzzleId, review_note: "Pairs checked." });
  check("puzzle review persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", [puzzleId])).review_note === "Pairs checked.");
  const puzzleHistory = await get(`/play/puzzles/${puzzleId}`, "teacher");
  check("puzzle history lists edit/share/review audit entries", puzzleHistory.text.includes("game.puzzle.update") && puzzleHistory.text.includes("game.puzzle.share") && puzzleHistory.text.includes("game.puzzle.review"));
  const puzzleCsv = await csv("/play/reports/export?type=puzzles", "teacher");
  check("puzzle report CSV includes the edited puzzle", puzzleCsv.status === 200 && puzzleCsv.text.includes(puzzleEdited) && puzzleCsv.text.includes("Biology"));
  check("puzzle report CSV denies signed-out access", (await csv("/api/play/reports/export?type=puzzles")).status === 401);

  // ----------------------------------------------------------- Tournament management
  const tournamentDetail = await get(`/play/tournaments/${tournamentId}`, "teacher");
  check("host views the tournament with edit controls", tournamentDetail.status === 200 && tournamentDetail.text.includes("Edit tournament"), String(tournamentDetail.status));
  const tournamentEdit = await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(tournamentDetail.text, ["tournament_id", "title"], "Save tournament"), {
    tournament_id: tournamentId, title: tournamentEdited, format: "team", rounds: "4", starts_at: "2026-12-20T10:00", description: "Edited competition.",
  });
  const tournamentRow = await one("SELECT title, meta FROM records WHERE id = $1", [tournamentId]);
  check("tournament edit persists title, format and rounds", [200, 302, 303, 307].includes(tournamentEdit.status) && tournamentRow.title === tournamentEdited && metaOf(tournamentRow).format === "team" && metaOf(tournamentRow).rounds === 4, String(tournamentEdit.status));
  check("tournament view renders the edited title", (await get(`/play/tournaments/${tournamentId}`, "teacher")).text.includes(tournamentEdited));

  const tournamentArchive = await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(tournamentDetail.text, ["app", "item_id"], "Archive tournament"), { app: "game_tournament", item_id: tournamentId });
  check("tournament organize archives it", [200, 302, 303, 307].includes(tournamentArchive.status) && (await one("SELECT status FROM records WHERE id = $1", [tournamentId])).status === "archived");
  const archivedTournament = await get(`/play/tournaments/${tournamentId}`, "teacher");
  await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(archivedTournament.text, ["app", "item_id"], "Restore tournament"), { app: "game_tournament", item_id: tournamentId });
  check("tournament organize restores it to open", (await one("SELECT status FROM records WHERE id = $1", [tournamentId])).status === "open");

  await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(tournamentDetail.text, ["app", "item_id", "target_user_id"], "Share"), { app: "game_tournament", item_id: tournamentId, target_user_id: "u-teacher3" });
  check("tournament share stores the recipient and notifies", metaOf(await one("SELECT meta FROM records WHERE id = $1", [tournamentId])).shared_with?.includes("u-teacher3") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`Shared tournament: ${tournamentEdited}`])).n > 0);
  await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(tournamentDetail.text, ["app", "item_id"], "Notify"), { app: "game_tournament", item_id: tournamentId });
  check("tournament notify reaches school staff", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`New in Play: ${tournamentEdited}`])).n > 0);
  await post(`/play/tournaments/${tournamentId}`, "teacher", findForm(tournamentDetail.text, ["app", "item_id", "review_note"], "Mark reviewed"), { app: "game_tournament", item_id: tournamentId, review_note: "Rounds checked." });
  check("tournament review persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", [tournamentId])).review_note === "Rounds checked.");
  const tournamentHistory = await get(`/play/tournaments/${tournamentId}`, "teacher");
  check("tournament history lists edit, share and review entries", tournamentHistory.text.includes("game.tournament.update") && tournamentHistory.text.includes("game.tournament.share") && tournamentHistory.text.includes("game.tournament.review"));
  const tournamentCsv = await csv("/play/reports/export?type=tournaments", "teacher");
  check("tournament report CSV includes the edited tournament", tournamentCsv.status === 200 && tournamentCsv.text.includes(tournamentEdited) && tournamentCsv.text.includes("team"));
  check("tournament report CSV denies signed-out access", (await csv("/api/play/reports/export?type=tournaments")).status === 401);

  // ------------------------------------------------------------ Subject libraries
  const librariesPage = await get("/play/libraries", "teacher");
  check("staff open the subject game libraries page", librariesPage.status === 200 && librariesPage.text.includes("Subject game libraries"), String(librariesPage.status));
  const studentLibraries = await get("/play/libraries", "student");
  check("student is redirected from subject libraries", [302, 303, 307].includes(studentLibraries.status), String(studentLibraries.status));
  const createLibraryForm = findForm(librariesPage.text, ["title", "game_ids"], "Create library");
  const createdLibrary = await post("/play/libraries", "teacher", createLibraryForm, { title: libraryTitle, subject: "Science", grade_band: "Grades 6-8", description: `Shelf ${suffix}`, game_ids: [gameId], status: "published" });
  const libraryRow = await one("SELECT * FROM records WHERE app = 'game_library' AND school_id = 's-northfield' AND title = $1", [libraryTitle]);
  libraryId = libraryRow?.id || "";
  check("library create persists the shelf and selected games", [200, 302, 303, 307].includes(createdLibrary.status) && !!libraryRow && libraryRow.status === "published" && metaOf(libraryRow).game_ids?.includes(gameId), String(createdLibrary.status));

  const libraryDetail = await get(`/play/libraries?library=${libraryId}`, "teacher");
  check("library detail renders the shelf and its games", libraryDetail.status === 200 && libraryDetail.text.includes(libraryTitle) && libraryDetail.text.includes(gameTitle));
  const librarySearch = await get(`/play/libraries?q=${encodeURIComponent(marker)}`, "teacher");
  check("library search finds the shelf", librarySearch.text.includes(libraryTitle));
  const libraryEmpty = await get(`/play/libraries?q=${encodeURIComponent(`zz-${suffix}`)}`, "teacher");
  check("library search hides a non-match", !libraryEmpty.text.includes(libraryTitle));

  const editLibrary = await post("/play/libraries", "teacher", findForm(libraryDetail.text, ["library_id", "title", "game_ids"], "Save library"), { library_id: libraryId, title: libraryEdited, subject: "Biology", grade_band: "Grades 6-8", description: "Edited shelf.", game_ids: [gameId], status: "published" });
  check("library edit updates the same shelf", [200, 302, 303, 307].includes(editLibrary.status) && (await one("SELECT title FROM records WHERE id = $1", [libraryId])).title === libraryEdited, String(editLibrary.status));

  const archiveLibrary = await post(`/play/libraries?library=${libraryId}`, "teacher", findForm(libraryDetail.text, ["app", "item_id"], "Archive library"), { app: "game_library", item_id: libraryId });
  check("library organize archives it", [200, 302, 303, 307].includes(archiveLibrary.status) && (await one("SELECT status FROM records WHERE id = $1", [libraryId])).status === "archived");
  const archivedLibrary = await get(`/play/libraries?library=${libraryId}`, "teacher");
  await post(`/play/libraries?library=${libraryId}`, "teacher", findForm(archivedLibrary.text, ["app", "item_id"], "Restore library"), { app: "game_library", item_id: libraryId });
  check("library organize restores it to published", (await one("SELECT status FROM records WHERE id = $1", [libraryId])).status === "published");

  await post("/play/libraries", "teacher", findForm(libraryDetail.text, ["app", "item_id", "target_user_id"], "Share"), { app: "game_library", item_id: libraryId, target_user_id: "u-teacher3" });
  check("library share stores the recipient and notifies", metaOf(await one("SELECT meta FROM records WHERE id = $1", [libraryId])).shared_with?.includes("u-teacher3") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`Shared game library: ${libraryEdited}`])).n > 0);
  await post("/play/libraries", "teacher", findForm(libraryDetail.text, ["app", "item_id"], "Notify"), { app: "game_library", item_id: libraryId });
  check("library notify reaches school staff", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", [`New in Play: ${libraryEdited}`])).n > 0);
  await post("/play/libraries", "teacher", findForm(libraryDetail.text, ["app", "item_id", "review_note"], "Mark reviewed"), { app: "game_library", item_id: libraryId, review_note: "Shelf checked." });
  check("library review persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", [libraryId])).review_note === "Shelf checked.");
  const libraryHistory = await get(`/play/libraries?library=${libraryId}`, "teacher");
  check("library history lists edit, share and review entries", libraryHistory.text.includes("game.library.update") && libraryHistory.text.includes("game.library.share") && libraryHistory.text.includes("game.library.review"));
  const libraryCsv = await csv("/api/play/libraries/export", "teacher");
  check("library report CSV includes the shelf and is private", libraryCsv.status === 200 && (libraryCsv.headers.get("cache-control") || "").includes("no-store") && libraryCsv.text.includes(libraryEdited) && libraryCsv.text.includes("Biology"));
  check("library report CSV denies signed-out access", [401, 403, 307].includes((await csv("/api/play/libraries/export")).status));

  // ---------------------------------------------------------------- Moderation
  const moderation = await get(`/play/reports?tab=moderation&q=${encodeURIComponent(marker)}`, "admin");
  check("administrator searches the moderation queue", moderation.status === 200 && moderation.text.includes(gameTitle) && moderation.text.includes(`Reported ${suffix}`), String(moderation.status));
  const moderationEmpty = await get(`/play/reports?tab=moderation&q=${encodeURIComponent(`zz-${suffix}`)}`, "admin");
  check("moderation search hides a non-match", !moderationEmpty.text.includes(reportTitle));
  const teacherModeration = await get("/play/reports?tab=moderation", "teacher");
  check("teacher cannot open the moderation queue", !teacherModeration.text.includes("Moderation queue"), String(teacherModeration.status));
  const resolveForm = findForm(moderation.text, ["report_id"], "Dismiss");
  await post("/play/reports?tab=moderation", "admin", resolveForm, { report_id: reportId, decision: "dismissed" });
  check("moderation review records the decision", (await one("SELECT status FROM records WHERE id = $1", [reportId])).status === "dismissed");
  check("moderation history writes an audit entry", (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'game.report.dismissed' AND target = $1", [reportId])).n > 0);
  const moderationCsv = await csv("/play/reports/export?type=moderation", "admin");
  check("moderation report CSV includes the report", moderationCsv.status === 200 && moderationCsv.text.includes(reportTitle) && moderationCsv.text.includes("dismissed"));
  check("moderation report CSV denies a teacher", (await csv("/play/reports/export?type=moderation", "teacher")).status === 403);

  // ------------------------------------------------------------ Denial checks
  const otherGame = await get(`/play/games/${gameId}`, "other");
  check("another school cannot open the private game", [404, 200].includes(otherGame.status) && !otherGame.text.includes("Share, review and history"), String(otherGame.status));
  const studentManage = await get(`/play/games/${gameId}`, "student");
  check("student cannot open a private game", studentManage.status === 404, String(studentManage.status));
} catch (error) {
  failed++;
  console.error("Play extra suite crashed:", error);
} finally {
  const ids = [gameId, puzzleId, tournamentId, reportId, libraryId].filter(Boolean);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]);
  await pool.query("DELETE FROM record_responses WHERE record_id = ANY($1)", [ids]);
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nPlay extra suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
