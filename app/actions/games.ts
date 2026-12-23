"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, one, run, uid, now } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import {
  accessibilityFrom,
  clampNumber,
  clean,
  GAME_MODES,
  GAME_STATUSES,
  parseGameMeta,
  TOURNAMENT_FORMATS,
  type GameMeta,
  type GameRecord,
  type PuzzleMeta,
  type PuzzlePair,
  type TournamentMeta,
} from "@/lib/games";

const GAME_APP = "game_config";
const PUZZLE_APP = "game_puzzle";
const TOURNAMENT_APP = "game_tournament";
const MODERATION_APP = "game_moderation";

function requireSchoolStaff(user: SessionUser): string {
  if (!isStaff(user)) throw new Error("Only school staff can manage games.");
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators cannot manage school games.");
  return user.school_id;
}

function canManage(record: GameRecord, user: SessionUser): boolean {
  return record.school_id === user.school_id && (record.owner_id === user.id || isSchoolAdmin(user));
}

async function getRecord(id: string, app: string): Promise<GameRecord | undefined> {
  return one<GameRecord>("SELECT * FROM records WHERE id = ? AND app = ?", id, app);
}

async function canUseQuiz(user: SessionUser, quizId: string) {
  const quiz = await one<{ id: string; school_id: string; class_id: string | null; owner_id: string; title: string; subject?: string }>(
    "SELECT id, school_id, class_id, owner_id, title FROM quizzes WHERE id = ?", quizId
  );
  if (!quiz || !user.school_id || quiz.school_id !== user.school_id) return null;
  if (quiz.owner_id === user.id || isSchoolAdmin(user)) return quiz;
  if (quiz.class_id) return (await canAccessClass(user, quiz.class_id)) ? quiz : null;
  return isStaff(user) ? quiz : null;
}

async function visibleStudySet(user: SessionUser, setId: string) {
  const set = await one<{ id: string; school_id: string; owner_id: string; title: string; subject: string | null; visibility: string }>(
    "SELECT id, school_id, owner_id, title, subject, visibility FROM study_sets WHERE id = ?", setId
  );
  if (!set || !user.school_id || set.school_id !== user.school_id) return null;
  if (!isStaff(user)) return null;
  if (set.owner_id === user.id || set.visibility !== "private" || isSchoolAdmin(user)) return set;
  return null;
}

async function canSeePublishedGame(user: SessionUser, record: GameRecord): Promise<boolean> {
  if (!user.school_id || record.school_id !== user.school_id) return false;
  if (record.owner_id === user.id || isSchoolAdmin(user)) return true;
  if (user.role === "parent" || user.role === "district_admin") return false;
  if (record.status !== "published") return false;
  const meta = parseGameMeta<GameMeta>(record.meta, {});
  if (meta.class_id) return canAccessClass(user, meta.class_id);
  return record.visibility === "school";
}

async function requireGameView(user: SessionUser, id: string): Promise<GameRecord> {
  const record = await getRecord(id, GAME_APP);
  if (!record || !(await canSeePublishedGame(user, record))) throw new Error("Game not found or not available to you.");
  return record;
}

function gameMetaFromForm(formData: FormData, classId: string | null): GameMeta {
  const mode = GAME_MODES.includes(String(formData.get("mode")) as (typeof GAME_MODES)[number])
    ? (String(formData.get("mode")) as (typeof GAME_MODES)[number])
    : "individual";
  return {
    quiz_id: clean(formData.get("quiz_id"), 80),
    class_id: classId,
    subject: clean(formData.get("subject"), 80) || "General",
    mode,
    seconds_per_question: clampNumber(formData.get("seconds_per_question"), 10, 120, 20),
    question_limit: clampNumber(formData.get("question_limit"), 1, 30, 10),
    instructions: clean(formData.get("instructions"), 3000),
    accessibility: accessibilityFrom(formData),
  };
}

/* ------------------------------- Game library ------------------------------ */

export async function createGameConfigAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchoolStaff(user);
  const title = clean(formData.get("title"), 160);
  const quizId = clean(formData.get("quiz_id"), 80);
  if (!title) redirect("/play/games?error=Add+a+game+title");
  const quiz = await canUseQuiz(user, quizId);
  if (!quiz) redirect("/play/games?error=Choose+a+quiz+you+can+access");
  const requestedClass = clean(formData.get("class_id"), 80) || null;
  const classId = quiz.class_id || requestedClass;
  if (classId && !(await canAccessClass(user, classId))) redirect("/play/games?error=Choose+a+class+you+can+access");
  const status = clean(formData.get("status"), 20);
  const publish = status === "published";
  const meta = gameMetaFromForm(formData, classId);
  meta.quiz_id = quizId;
  meta.version = 1;
  meta.created_by = user.id;
  const id = uid("game_");
  const stamp = now();
  const visibility = classId ? "class" : clean(formData.get("visibility"), 20) === "school" ? "school" : "private";
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        id, schoolId, GAME_APP, user.id, title, quiz.title,
        clean(formData.get("description"), 3000) || null, publish ? "published" : "draft",
        visibility, JSON.stringify(meta), stamp, stamp,
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "game.config.create", id, JSON.stringify({ quizId, classId, mode: meta.mode }) , stamp],
    },
  ]);
  if (publish && classId) {
    await notifyClass(classId, {
      category: "games",
      title: `New classroom game: ${title}`,
      body: meta.instructions || "A new game is ready in Play.",
      link: `/play/games/${id}`,
      priority: "normal",
    }, user.id);
  }
  revalidatePath("/play");
  revalidatePath("/play/games");
  redirect(`/play/games/${id}?created=1`);
}

export async function updateGameConfigAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("game_id"), 80);
  const record = await getRecord(id, GAME_APP);
  if (!record || !canManage(record, user)) throw new Error("Only the game owner or a school administrator can edit this game.");
  const oldMeta = parseGameMeta<GameMeta>(record.meta, {});
  const quizId = clean(formData.get("quiz_id"), 80) || oldMeta.quiz_id || "";
  const quiz = await canUseQuiz(user, quizId);
  if (!quiz) throw new Error("Quiz not found or not available.");
  const classId = quiz.class_id || clean(formData.get("class_id"), 80) || null;
  if (classId && !(await canAccessClass(user, classId))) throw new Error("Class access denied.");
  const meta = { ...gameMetaFromForm(formData, classId), quiz_id: quizId, version: (oldMeta.version || 1) + 1, created_by: oldMeta.created_by || user.id };
  const title = clean(formData.get("title"), 160) || record.title;
  const visibility = classId ? "class" : clean(formData.get("visibility"), 20) === "school" ? "school" : "private";
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, visibility = ?, updated_at = ? WHERE id = ?",
    title, quiz.title, clean(formData.get("description"), 3000) || null, JSON.stringify(meta), visibility, now(), id
  );
  await logAudit(user.id, record.school_id, "game.config.update", id, { quizId, version: meta.version });
  revalidatePath("/play/games");
  revalidatePath(`/play/games/${id}`);
  redirect(`/play/games/${id}?saved=1`);
}

export async function setGameStatusAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("game_id"), 80);
  const status = clean(formData.get("status"), 20);
  if (!GAME_STATUSES.includes(status as (typeof GAME_STATUSES)[number])) throw new Error("Invalid game status.");
  const record = await getRecord(id, GAME_APP);
  if (!record || !canManage(record, user)) throw new Error("Only the game owner or a school administrator can change this game.");
  const meta = parseGameMeta<GameMeta>(record.meta, {});
  if (status === "published") {
    if (!meta.quiz_id) throw new Error("Choose a quiz first.");
    if (meta.class_id && !(await canAccessClass(user, meta.class_id))) throw new Error("Class access denied.");
  }
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", status, now(), id);
  await logAudit(user.id, record.school_id, "game.config.status", id, { status });
  if (status === "published" && meta.class_id) {
    await notifyClass(meta.class_id, {
      category: "games", title: `Game available: ${record.title}`,
      body: "Open Play to join the game.", link: `/play/games/${id}`,
    }, user.id);
  }
  revalidatePath("/play");
  revalidatePath("/play/games");
  revalidatePath(`/play/games/${id}`);
  redirect(`/play/games/${id}?status=${status}`);
}

export async function deleteGameConfigAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("game_id"), 80);
  const record = await getRecord(id, GAME_APP);
  if (!record || !canManage(record, user)) throw new Error("Only the owner or a school administrator can delete this game.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, "game.config.delete", id, JSON.stringify({ title: record.title }), now()],
    },
  ]);
  revalidatePath("/play/games");
  redirect("/play/games?deleted=1");
}

/* -------------------------------- Challenge ------------------------------- */

export async function submitChallengeAction(
  gameId: string,
  answers: Array<{ questionId: string; answer: string }>,
  durationSeconds: number
): Promise<{ ok: boolean; score?: number; total?: number; correct?: number; error?: string }> {
  try {
    const user = await requireUser();
    if (user.role !== "student") return { ok: false, error: "Sign in with a student account to play this challenge." };
    const record = await requireGameView(user, gameId);
    if (record.status !== "published") return { ok: false, error: "This challenge is not open." };
    const meta = parseGameMeta<GameMeta>(record.meta, {});
    if (!meta.quiz_id) return { ok: false, error: "This challenge has no quiz." };
    const questions = await all<{ id: string; answer: string; points: number }>(
      "SELECT id, answer, points FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position LIMIT ?",
      meta.quiz_id, meta.question_limit || 10
    );
    if (!questions.length) return { ok: false, error: "This challenge has no questions." };
    const answerMap = new Map(answers.slice(0, questions.length).map((a) => [String(a.questionId), String(a.answer).slice(0, 300)]));
    let score = 0;
    let total = 0;
    let correct = 0;
    for (const question of questions) {
      total += Number(question.points) || 1;
      const answer = answerMap.get(question.id) || "";
      if (answer && answer.trim().toLowerCase() === String(question.answer || "").trim().toLowerCase()) {
        score += Number(question.points) || 1;
        correct += 1;
      }
    }
    const duration = clampNumber(durationSeconds, 0, 7200, 0);
    await batch([
      {
        sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)",
        params: [uid("resp_"), gameId, user.id, JSON.stringify({ kind: "challenge_result", score, total, correct, questions: questions.length, duration_seconds: duration, answers: [...answerMap.entries()] }), now()],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), record.school_id, user.id, "game.challenge.complete", gameId, JSON.stringify({ score, total, correct, duration }), now()],
      },
    ]);
    revalidatePath(`/play/games/${gameId}`);
    return { ok: true, score, total, correct };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not submit the challenge." };
  }
}

/* --------------------------------- Puzzles -------------------------------- */

export async function createPuzzleAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchoolStaff(user);
  const title = clean(formData.get("title"), 160);
  const sourceType = clean(formData.get("source_type"), 20) === "study" ? "study" : "quiz";
  const sourceId = clean(formData.get("source_id"), 80);
  if (!title) redirect("/play/puzzles?error=Add+a+puzzle+title");
  let sourceTitle = "";
  let subject = clean(formData.get("subject"), 80);
  const pairs: PuzzlePair[] = [];
  if (sourceType === "quiz") {
    const quiz = await canUseQuiz(user, sourceId);
    if (!quiz) redirect("/play/puzzles?error=Choose+a+quiz+you+can+access");
    sourceTitle = quiz.title;
    const questions = await all<{ prompt: string; answer: string }>(
      "SELECT prompt, answer FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position LIMIT 12", sourceId
    );
    for (const question of questions) {
      const right = String(question.answer || "").trim();
      if (question.prompt && right && !pairs.some((pair) => pair.left === question.prompt || pair.right === right)) {
        pairs.push({ id: uid("pair_"), left: question.prompt.slice(0, 500), right: right.slice(0, 500) });
      }
    }
  } else {
    const set = await visibleStudySet(user, sourceId);
    if (!set) redirect("/play/puzzles?error=Choose+a+study+set+you+can+access");
    sourceTitle = set.title;
    subject = subject || set.subject || "General";
    const cards = await all<{ front: string; back: string }>(
      "SELECT front, back FROM cards WHERE set_id = ? ORDER BY position LIMIT 12", sourceId
    );
    for (const card of cards) {
      const left = String(card.front || "").trim();
      const right = String(card.back || "").trim();
      if (left && right && !pairs.some((pair) => pair.left === left || pair.right === right)) {
        pairs.push({ id: uid("pair_"), left: left.slice(0, 500), right: right.slice(0, 500) });
      }
    }
  }
  if (pairs.length < 3) redirect("/play/puzzles?error=The+source+needs+at+least+three+complete+pairs");
  const requestedClass = clean(formData.get("class_id"), 80) || null;
  if (requestedClass && !(await canAccessClass(user, requestedClass))) redirect("/play/puzzles?error=Class+access+denied");
  const meta: PuzzleMeta = {
    source_type: sourceType,
    source_id: sourceId,
    source_title: sourceTitle,
    class_id: requestedClass,
    subject: subject || "General",
    pairs: pairs.slice(0, 10),
    time_limit_sec: clampNumber(formData.get("time_limit_sec"), 60, 900, 240),
    accessibility: accessibilityFrom(formData),
    version: 1,
    created_by: user.id,
  };
  const id = uid("puzzle_");
  const visibility = requestedClass ? "class" : "school";
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, PUZZLE_APP, user.id, title, sourceTitle, clean(formData.get("description"), 3000) || null, "published", visibility, JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "game.puzzle.create", id, JSON.stringify({ sourceType, sourceId, pairs: pairs.length }), now()],
    },
  ]);
  if (requestedClass) {
    await notifyClass(requestedClass, {
      category: "games", title: `New matching puzzle: ${title}`,
      body: "Open Play to try it.", link: `/play/puzzles/${id}`,
    }, user.id);
  }
  revalidatePath("/play/puzzles");
  redirect(`/play/puzzles/${id}?created=1`);
}

export async function submitPuzzleResultAction(
  puzzleId: string,
  selections: Array<{ leftId: string; rightId: string }>,
  durationSeconds: number
): Promise<{ ok: boolean; score?: number; total?: number; matched?: number; error?: string }> {
  try {
    const user = await requireUser();
    if (user.role !== "student") return { ok: false, error: "Only a student account can submit a puzzle result." };
    const record = await getRecord(puzzleId, PUZZLE_APP);
    if (!record || !user.school_id || record.school_id !== user.school_id || record.status !== "published") {
      return { ok: false, error: "Puzzle not available." };
    }
    const meta = parseGameMeta<PuzzleMeta>(record.meta, {});
    if (meta.class_id && !(await canAccessClass(user, meta.class_id))) return { ok: false, error: "Puzzle not available to your class." };
    const pairs = Array.isArray(meta.pairs) ? meta.pairs : [];
    if (!pairs.length) return { ok: false, error: "Puzzle has no pairs." };
    const pairIds = new Set(pairs.map((pair) => pair.id));
    const seenLeft = new Set<string>();
    const seenRight = new Set<string>();
    let matched = 0;
    const detail: Array<{ leftId: string; rightId: string; correct: boolean }> = [];
    for (const selection of selections.slice(0, pairs.length * 2)) {
      const leftId = String(selection.leftId || "");
      const rightId = String(selection.rightId || "");
      if (!pairIds.has(leftId) || !pairIds.has(rightId) || seenLeft.has(leftId) || seenRight.has(rightId)) continue;
      seenLeft.add(leftId);
      seenRight.add(rightId);
      const correct = leftId === rightId;
      if (correct) matched += 1;
      detail.push({ leftId, rightId, correct });
    }
    const total = pairs.length;
    const score = Math.round((matched / total) * 100);
    const duration = clampNumber(durationSeconds, 0, 7200, 0);
    await batch([
      {
        sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)",
        params: [uid("resp_"), puzzleId, user.id, JSON.stringify({ kind: "puzzle_result", score, total, matched, attempts: selections.length, duration_seconds: duration, detail }), now()],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), record.school_id, user.id, "game.puzzle.complete", puzzleId, JSON.stringify({ score, matched, total, duration }), now()],
      },
    ]);
    revalidatePath(`/play/puzzles/${puzzleId}`);
    return { ok: true, score, total, matched };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not submit the puzzle." };
  }
}

/* -------------------------------- Tournaments ----------------------------- */

export async function createTournamentAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchoolStaff(user);
  const title = clean(formData.get("title"), 160);
  const quizId = clean(formData.get("quiz_id"), 80);
  if (!title) redirect("/play/tournaments?error=Add+a+tournament+title");
  const quiz = await canUseQuiz(user, quizId);
  if (!quiz) redirect("/play/tournaments?error=Choose+a+quiz+you+can+access");
  const classId = quiz.class_id || clean(formData.get("class_id"), 80) || null;
  if (classId && !(await canAccessClass(user, classId))) redirect("/play/tournaments?error=Class+access+denied");
  const format = TOURNAMENT_FORMATS.includes(String(formData.get("format")) as (typeof TOURNAMENT_FORMATS)[number])
    ? (String(formData.get("format")) as (typeof TOURNAMENT_FORMATS)[number])
    : "individual";
  const meta: TournamentMeta = {
    quiz_id: quizId,
    class_id: classId,
    format,
    rounds: clampNumber(formData.get("rounds"), 1, 10, 3),
    starts_at: clean(formData.get("starts_at"), 40) || undefined,
    participants: [],
    room_ids: [],
    results: [],
    created_by: user.id,
  };
  const id = uid("tourney_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, TOURNAMENT_APP, user.id, title, quiz.title, clean(formData.get("description"), 3000) || null, "open", classId ? "class" : "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "game.tournament.create", id, JSON.stringify({ quizId, classId, format }), now()],
    },
  ]);
  if (classId) {
    await notifyClass(classId, {
      category: "games", title: `Tournament open: ${title}`,
      body: `${format === "team" ? "Team" : "Individual"} competition · ${meta.rounds} round${meta.rounds === 1 ? "" : "s"}.`,
      link: `/play/tournaments/${id}`,
    }, user.id);
  }
  revalidatePath("/play/tournaments");
  redirect(`/play/tournaments/${id}?created=1`);
}

export async function joinTournamentAction(formData: FormData) {
  const user = await requireUser();
  if (user.role !== "student") throw new Error("Only students can join a tournament.");
  const id = clean(formData.get("tournament_id"), 80);
  const tournament = await getRecord(id, TOURNAMENT_APP);
  if (!tournament || !user.school_id || tournament.school_id !== user.school_id || tournament.status !== "open") {
    throw new Error("Tournament is not open.");
  }
  const meta = parseGameMeta<TournamentMeta>(tournament.meta, {});
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) throw new Error("This tournament is for another class.");
  const existing = await one("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ?", id, user.id);
  if (!existing) {
    meta.participants = [...new Set([...(meta.participants || []), user.id])];
    await batch([
      { sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)", params: [uid("resp_"), id, user.id, JSON.stringify({ kind: "tournament_join", name: user.name, joined_at: now() }), now()] },
      { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), id] },
      { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), tournament.school_id, user.id, "game.tournament.join", id, {}, now()] },
    ]);
    if (tournament.owner_id !== user.id) await notify([tournament.owner_id], { category: "games", title: `${user.name} joined ${tournament.title}`, body: "A student joined the tournament.", link: `/play/tournaments/${id}` });
  }
  revalidatePath(`/play/tournaments/${id}`);
  redirect(`/play/tournaments/${id}?joined=1`);
}

export async function setTournamentStatusAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("tournament_id"), 80);
  const status = clean(formData.get("status"), 20);
  if (!["open", "active", "finished"].includes(status)) throw new Error("Invalid tournament status.");
  const tournament = await getRecord(id, TOURNAMENT_APP);
  if (!tournament || !canManage(tournament, user)) throw new Error("Only the host or a school administrator can change this tournament.");
  const meta = parseGameMeta<TournamentMeta>(tournament.meta, {});
  if (status === "finished") {
    const roomIds = meta.room_ids || [];
    if (roomIds.length) {
      const rooms = await all<{ user_id: string; name: string; score: number; room_id: string }>(
        `SELECT p.user_id, u.name, p.score, p.room_id FROM play_players p JOIN users u ON u.id = p.user_id
         WHERE p.room_id IN (${roomIds.map(() => "?").join(",")}) ORDER BY p.score DESC`,
        ...roomIds
      );
      const totals = new Map<string, { user_id: string; name: string; score: number; rooms: Set<string> }>();
      for (const row of rooms) {
        const entry = totals.get(row.user_id) || { user_id: row.user_id, name: row.name, score: 0, rooms: new Set<string>() };
        entry.score += Number(row.score) || 0;
        entry.rooms.add(row.room_id);
        totals.set(row.user_id, entry);
      }
      meta.results = [...totals.values()].map((row) => ({ user_id: row.user_id, name: row.name, score: row.score, rooms: row.rooms.size })).sort((a, b) => b.score - a.score);
    }
  }
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [status, JSON.stringify(meta), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), tournament.school_id, user.id, `game.tournament.${status}`, id, JSON.stringify({ results: meta.results?.length || 0 }), now()] },
  ]);
  revalidatePath(`/play/tournaments/${id}`);
  redirect(`/play/tournaments/${id}?status=${status}`);
}

export async function linkTournamentRoomAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("tournament_id"), 80);
  const roomId = clean(formData.get("room_id"), 80);
  const tournament = await getRecord(id, TOURNAMENT_APP);
  if (!tournament || !canManage(tournament, user)) throw new Error("Only the host or a school administrator can link a room.");
  const meta = parseGameMeta<TournamentMeta>(tournament.meta, {});
  if (!meta.quiz_id) throw new Error("Tournament has no quiz.");
  const room = await one<{ id: string; quiz_id: string; status: string }>("SELECT id, quiz_id, status FROM play_rooms WHERE id = ?", roomId);
  if (!room || room.quiz_id !== meta.quiz_id || room.status !== "finished") throw new Error("Choose a finished room for this tournament's quiz.");
  meta.room_ids = [...new Set([...(meta.room_ids || []), roomId])];
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), id);
  await logAudit(user.id, tournament.school_id, "game.tournament.room", id, { roomId });
  revalidatePath(`/play/tournaments/${id}`);
  redirect(`/play/tournaments/${id}?linked=1`);
}

export async function deleteTournamentAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("tournament_id"), 80);
  const tournament = await getRecord(id, TOURNAMENT_APP);
  if (!tournament || !canManage(tournament, user)) throw new Error("Only the host or a school administrator can delete this tournament.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), tournament.school_id, user.id, "game.tournament.delete", id, {}, now()] },
  ]);
  revalidatePath("/play/tournaments");
  redirect("/play/tournaments?deleted=1");
}

/* -------------------------------- Moderation ------------------------------ */

export async function reportGameAction(formData: FormData) {
  const user = await requireUser();
  const gameId = clean(formData.get("game_id"), 80);
  const reason = clean(formData.get("reason"), 1000);
  if (!reason) throw new Error("Add a reason for the report.");
  const game = await getRecord(gameId, GAME_APP);
  if (!game || !user.school_id || game.school_id !== user.school_id || game.owner_id === user.id) throw new Error("Game not found.");
  const existing = await one(
    "SELECT 1 FROM records WHERE app = ? AND school_id = ? AND owner_id = ? AND status = 'open' AND (meta::jsonb ->> 'target_id') = ?",
    MODERATION_APP, user.school_id, user.id, gameId
  );
  if (existing) redirect(`/play/games/${gameId}?reported=1`);
  const id = uid("report_");
  const meta = { target_id: gameId, target_title: game.title, reporter_id: user.id, reporter_name: user.name, reason };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, user.school_id, MODERATION_APP, user.id, `Report: ${game.title}`, "Student game report", reason, "open", "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), user.school_id, user.id, "game.report", id, JSON.stringify({ gameId }), now()],
    },
  ]);
  const admins = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal','it_admin')", user.school_id);
  await notify(admins.map((row) => row.id), {
    category: "games", title: "Game report needs review",
    body: `${user.name} reported “${game.title}”.`, link: "/play/reports#moderation", priority: "high",
  });
  revalidatePath(`/play/games/${gameId}`);
  redirect(`/play/games/${gameId}?reported=1`);
}

export async function hideGameAction(formData: FormData) {
  const user = await requireUser();
  const gameId = clean(formData.get("game_id"), 80);
  const reason = clean(formData.get("reason"), 1000);
  const game = await getRecord(gameId, GAME_APP);
  if (!game || !canManage(game, user)) throw new Error("Only the owner or a school administrator can hide this game.");
  await batch([
    { sql: "UPDATE records SET status = 'hidden', meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...parseGameMeta<GameMeta>(game.meta, {}), hidden_reason: reason || "Hidden by staff" }), now(), gameId] },
    { sql: "UPDATE records SET status = 'resolved', updated_at = ? WHERE app = ? AND (meta::jsonb ->> 'target_id') = ?", params: [now(), MODERATION_APP, gameId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), game.school_id, user.id, "game.hide", gameId, JSON.stringify({ reason }), now()] },
  ]);
  revalidatePath("/play/games");
  revalidatePath(`/play/games/${gameId}`);
  redirect(`/play/games/${gameId}?hidden=1`);
}

export async function resolveGameReportAction(formData: FormData) {
  const user = await requireUser();
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can decide a game report.");
  const reportId = clean(formData.get("report_id"), 80);
  const decision = clean(formData.get("decision"), 20);
  if (!["dismissed", "actioned"].includes(decision)) throw new Error("Invalid decision.");
  const report = await getRecord(reportId, MODERATION_APP);
  if (!report || report.school_id !== user.school_id) throw new Error("Report not found in your school.");
  const meta = parseGameMeta<{ target_id?: string; target_title?: string }>(report.meta, {});
  if (decision === "actioned" && meta.target_id) {
    const game = await getRecord(meta.target_id, GAME_APP);
    if (game) {
      await run("UPDATE records SET status = 'hidden', meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...parseGameMeta<GameMeta>(game.meta, {}), hidden_reason: "Hidden after a moderation report" }), now(), game.id);
    }
  }
  await batch([
    { sql: "UPDATE records SET status = ?, updated_at = ? WHERE id = ?", params: [decision, now(), reportId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), report.school_id, user.id, `game.report.${decision}`, reportId, JSON.stringify({ target: meta.target_id }), now()] },
  ]);
  if (decision === "actioned" && meta.target_id) {
    await notify([report.owner_id], {
      category: "games", title: "Game report resolved",
      body: `“${meta.target_title || "A game"}” was hidden after review.`, link: `/play/games/${meta.target_id}`,
    });
  }
  revalidatePath("/play/reports");
  redirect("/play/reports?tab=moderation&decided=1");
}
