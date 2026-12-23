"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, one, uid, now } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, canAccessClass, type SessionUser } from "@/lib/auth";
import { notifyClass } from "@/lib/notify";
import {
  cleanText, getViewableStudySet, isStudySetOwner, parseBulkCards, parseJson,
  type StudyGoalMeta, type StudySessionMeta,
} from "@/lib/flashcards";

const GOAL_STATUSES = ["active", "complete", "paused"] as const;
const SESSION_STATUSES = ["planned", "complete"] as const;

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for study tools.");
  if (user.role === "district_admin") throw new Error("District accounts do not edit school study records.");
  return user.school_id;
}

function num(value: unknown, min: number, max: number, fallback = 0): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

async function ownedSet(user: SessionUser, setId: string) {
  const set = await getViewableStudySet(user, setId);
  if (!set) throw new Error("Study set not found or not accessible.");
  if (!isStudySetOwner(user, set)) throw new Error("Only the set owner or a school administrator can change this set.");
  return set;
}

/* ------------------------------- Card authoring ---------------------------- */

export async function bulkAddCardsAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const set = await ownedSet(user, cleanText(formData.get("set_id"), 80));
  const cards = parseBulkCards(formData.get("cards"));
  if (!cards.length) {
    redirect(`/study/${set.id}?error=${encodeURIComponent("Add at least one line in Front | Back format")}`);
  }
  const start = (await one<{ p: number }>("SELECT COALESCE(MAX(position),0)+1 AS p FROM cards WHERE set_id = ?", set.id))?.p ?? 1;
  const stamp = now();
  const statements = cards.map((card, index) => ({
    sql: `INSERT INTO cards (id, set_id, front, back, position, ease, interval_days, reps, lapses, due_at, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    params: [uid("card_"), set.id, card.front, card.back, start + index, 2.5, 0, 0, 0, stamp, stamp],
  }));
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.cards.bulk", set.id, JSON.stringify({ count: cards.length }), stamp],
  });
  await batch(statements);
  revalidatePath(`/study/${set.id}`);
  revalidatePath("/study");
  redirect(`/study/${set.id}?bulk=${cards.length}`);
}

export async function updateStudySetAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const set = await ownedSet(user, cleanText(formData.get("set_id"), 80));
  const title = cleanText(formData.get("title"), 160);
  if (!title) redirect(`/study/${set.id}?error=${encodeURIComponent("A set title is required")}`);
  const subject = cleanText(formData.get("subject"), 80) || null;
  const description = cleanText(formData.get("description"), 2000) || null;
  const requested = String(formData.get("visibility"));
  const visibility = ["private", "class", "school"].includes(requested) ? requested : set.visibility;
  const stamp = now();
  await batch([
    {
      sql: "UPDATE study_sets SET title = ?, subject = ?, description = ?, visibility = ? WHERE id = ? AND school_id = ?",
      params: [title, subject, description, visibility, set.id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.set.update", set.id, JSON.stringify({ title, visibility }), stamp],
    },
  ]);
  revalidatePath(`/study/${set.id}`);
  revalidatePath("/study");
  revalidatePath("/study/library");
  redirect(`/study/${set.id}?saved=set`);
}

export async function moveCardAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const set = await ownedSet(user, cleanText(formData.get("set_id"), 80));
  const cardId = cleanText(formData.get("card_id"), 80);
  const direction = String(formData.get("direction")) === "up" ? "up" : "down";
  const cards = await all<{ id: string; position: number }>(
    "SELECT id, position FROM cards WHERE set_id = ? ORDER BY position, id", set.id
  );
  const index = cards.findIndex((card) => card.id === cardId);
  if (index < 0) throw new Error("Card not found in this set.");
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= cards.length) redirect(`/study/${set.id}?saved=order`);
  const next = [...cards];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  const statements: Array<{ sql: string; params: unknown[] }> = next.map((card, position) => ({
    sql: "UPDATE cards SET position = ? WHERE id = ?",
    params: [position + 1, card.id],
  }));
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.card.move", set.id, JSON.stringify({ cardId, direction }), now()],
  });
  await batch(statements);
  revalidatePath(`/study/${set.id}`);
  redirect(`/study/${set.id}?saved=order`);
}

/* ------------------------------ Class sharing ------------------------------ */

export async function shareStudySetAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can share a study set with a class.");
  const set = await ownedSet(user, cleanText(formData.get("set_id"), 80));
  const classId = cleanText(formData.get("class_id"), 80);
  if (!classId) redirect(`/study/${set.id}?error=${encodeURIComponent("Choose a class to share with")}`);
  if (!(await canAccessClass(user, classId))) throw new Error("That class is not available to your account.");
  const cls = await one<{ id: string; name: string; school_id: string }>("SELECT id, name, school_id FROM classes WHERE id = ?", classId);
  if (!cls || cls.school_id !== schoolId) throw new Error("Class not found in your school.");

  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'study_share' AND school_id = ? AND status = 'active'
       AND meta::jsonb ->> 'set_id' = ? AND meta::jsonb ->> 'class_id' = ? LIMIT 1`,
    schoolId, set.id, classId
  );
  if (existing) redirect(`/study/${set.id}?error=${encodeURIComponent("This set is already shared with that class")}`);
  const otherShares = await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'study_share' AND school_id = ? AND status = 'active' AND meta::jsonb ->> 'set_id' = ?",
    schoolId, set.id
  );

  const id = uid("share_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "study_share", user.id, set.title, cls.name, null, "active", "class", JSON.stringify({ set_id: set.id, class_id: classId, class_name: cls.name, shared_by: user.id, previous_visibility: otherShares?.c ? undefined : set.visibility }), stamp, stamp],
    },
    { sql: "UPDATE study_sets SET visibility = 'class' WHERE id = ? AND school_id = ?", params: [set.id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.set.share", set.id, JSON.stringify({ classId }), stamp],
    },
  ]);
  await notifyClass(classId, {
    category: "classroom",
    title: `Study set shared: ${set.title}`,
    body: `${user.name} shared a flashcard set with ${cls.name}.`,
    link: `/study/${set.id}`,
  }, user.id);
  revalidatePath(`/study/${set.id}`);
  revalidatePath("/study");
  revalidatePath("/study/library");
  redirect(`/study/${set.id}?shared=${encodeURIComponent(cls.name)}`);
}

export async function revokeStudyShareAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const shareId = cleanText(formData.get("share_id"), 80);
  const share = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'study_share' AND school_id = ?",
    shareId, schoolId
  );
  if (!share) throw new Error("Share not found in your school.");
  const meta = parseJson<{ set_id?: string; class_id?: string; previous_visibility?: string }>(share.meta, {});
  if (!meta.set_id) throw new Error("Share is missing its set reference.");
  const set = await ownedSet(user, meta.set_id);
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [shareId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.set.unshare", set.id, JSON.stringify({ classId: meta.class_id }), now()],
    },
  ]);
  const remaining = await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'study_share' AND school_id = ? AND status = 'active' AND meta::jsonb ->> 'set_id' = ?",
    schoolId, set.id
  );
  if (!remaining?.c) {
    const restore = ["private", "class", "school"].includes(String(meta.previous_visibility))
      ? String(meta.previous_visibility)
      : "private";
    await batch([{ sql: "UPDATE study_sets SET visibility = ? WHERE id = ?", params: [restore, set.id] }]);
  }
  revalidatePath(`/study/${set.id}`);
  revalidatePath("/study/library");
  redirect(`/study/${set.id}?unshared=1`);
}

/* ------------------------------ Quiz generation ---------------------------- */

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export async function generateQuizFromSetAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can generate a quiz from a study set.");
  const set = await ownedSet(user, cleanText(formData.get("set_id"), 80));
  const cards = await all<{ front: string; back: string }>(
    "SELECT front, back FROM cards WHERE set_id = ? ORDER BY position", set.id
  );
  if (cards.length < 2) redirect(`/study/${set.id}?error=${encodeURIComponent("Add at least two cards before generating a quiz")}`);
  const format = ["mcq", "tf", "short"].includes(String(formData.get("format"))) ? String(formData.get("format")) : "mcq";
  if (format !== "short" && cards.length < 2) redirect(`/study/${set.id}?error=${encodeURIComponent("This format needs at least two cards")}`);
  const count = num(formData.get("count"), 1, Math.min(50, cards.length), Math.min(10, cards.length));
  const classId = cleanText(formData.get("class_id"), 80) || null;
  if (classId && !(await canAccessClass(user, classId))) throw new Error("You cannot assign a quiz to that class.");
  const title = cleanText(formData.get("title"), 180) || `${set.title} — generated quiz`;
  const selected = shuffle(cards).slice(0, count);
  const uniqueBacks = [...new Set(cards.map((c) => cleanText(c.back, 500)).filter(Boolean))];
  const quizId = uid("quiz_");
  const stamp = now();
  const rows: Array<{ prompt: string; type: string; options: string[]; answer: string; explanation: string }> = [];

  for (const card of selected) {
    const front = cleanText(card.front, 2000);
    const back = cleanText(card.back, 500);
    if (!front || !back) continue;
    if (format === "short") {
      rows.push({ prompt: front, type: "short", options: [], answer: back, explanation: `Study set: ${set.title}` });
      continue;
    }
    if (format === "tf") {
      const other = uniqueBacks.find((candidate) => candidate.toLowerCase() !== back.toLowerCase());
      const makeTrue = Math.random() >= 0.5 || !other;
      const shown = makeTrue ? back : String(other);
      rows.push({
        prompt: `True or false: ${front} means “${shown}”.`,
        type: "tf",
        options: ["True", "False"],
        answer: makeTrue ? "True" : "False",
        explanation: `Study set: ${set.title}`,
      });
      continue;
    }
    const distractors = shuffle(uniqueBacks.filter((candidate) => candidate.toLowerCase() !== back.toLowerCase())).slice(0, 3);
    const options = shuffle([back, ...distractors]);
    if (options.length < 2) continue;
    rows.push({ prompt: front, type: "mcq", options, answer: back, explanation: `Study set: ${set.title}` });
  }
  if (!rows.length) redirect(`/study/${set.id}?error=${encodeURIComponent("That format could not create questions from this set. Add more distinct cards.")}`);

  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: `INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      quizId, schoolId, classId, user.id, title,
      `Generated from the study set “${set.title}”.`, "practice", null, "published",
      JSON.stringify({ show_answers: true, access_code: "", max_attempts: 0, randomize: true, generated_from_set: set.id }),
      stamp,
    ],
  }];
  rows.forEach((row, index) => {
    statements.push({
      sql: "INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES (?,?,?,?,?,?,?,?,?)",
      params: [uid("q_"), quizId, index + 1, row.type, row.prompt, JSON.stringify(row.options), row.answer, 1, row.explanation],
    });
  });
  statements.push({
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      uid("gen_"), schoolId, "study_generation", user.id, title, `${rows.length} questions · ${format}`,
      `Generated from ${set.title}.`, "published", classId ? "class" : "private",
      JSON.stringify({
        quiz_id: quizId, set_id: set.id, set_title: set.title, format, count: rows.length,
        class_id: classId, note: "", pinned: false, archived: false, review_status: null,
      }), stamp, stamp,
    ],
  });
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.quiz.generate", quizId, JSON.stringify({ setId: set.id, format, count: rows.length, classId }), stamp],
  });
  await batch(statements);
  revalidatePath("/assess");
  revalidatePath(`/study/${set.id}`);
  redirect(`/assess/${quizId}?from_set=${set.id}`);
}

/* --------------------------------- Goals ----------------------------------- */

export async function createStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (user.role !== "student") throw new Error("Study goals belong to student accounts.");
  const title = cleanText(formData.get("title"), 160);
  if (!title) redirect("/study/goals?error=Add+a+goal+title");
  const targetReviews = num(formData.get("target_reviews"), 1, 1000, 50);
  const targetCards = num(formData.get("target_cards"), 0, 500, 0);
  const dueDate = cleanText(formData.get("due_date"), 20);
  const note = cleanText(formData.get("note"), 1000);
  const id = uid("goal_");
  const stamp = now();
  const meta: StudyGoalMeta = { target_reviews: targetReviews, target_cards: targetCards, due_date: dueDate || null, note };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "study_goal", user.id, title, `${targetReviews} reviews`, note || null, "active", "private", JSON.stringify(meta), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.goal.create", id, JSON.stringify({ targetReviews, targetCards }), stamp],
    },
  ]);
  revalidatePath("/study/goals");
  redirect("/study/goals?created=1");
}

export async function updateStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = cleanText(formData.get("goal_id"), 80);
  const goal = await one<{ id: string; owner_id: string; meta: string | null }>(
    "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId
  );
  if (!goal) throw new Error("Study goal not found in your school.");
  if (goal.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the learner or a school administrator can edit this goal.");
  const meta = parseJson<StudyGoalMeta>(goal.meta, {});
  const targetReviews = num(formData.get("target_reviews"), 1, 1000, meta.target_reviews || 50);
  const targetCards = num(formData.get("target_cards"), 0, 500, meta.target_cards || 0);
  const status = GOAL_STATUSES.includes(String(formData.get("status")) as (typeof GOAL_STATUSES)[number])
    ? String(formData.get("status"))
    : "active";
  const next: StudyGoalMeta = {
    ...meta,
    target_reviews: targetReviews,
    target_cards: targetCards,
    due_date: cleanText(formData.get("due_date"), 20) || null,
    note: cleanText(formData.get("note"), 1000),
  };
  await batch([
    { sql: "UPDATE records SET subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [`${targetReviews} reviews`, next.note || null, status, JSON.stringify(next), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study.goal.update", id, JSON.stringify({ status, targetReviews, targetCards }), now()] },
  ]);
  revalidatePath("/study/goals");
  redirect("/study/goals?saved=1");
}

export async function deleteStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = cleanText(formData.get("goal_id"), 80);
  const goal = await one<{ owner_id: string }>("SELECT owner_id FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId);
  if (!goal) return;
  if (goal.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the learner or a school administrator can delete this goal.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study.goal.delete", id, {}, now()] },
  ]);
  revalidatePath("/study/goals");
  redirect("/study/goals?deleted=1");
}

/* ------------------------------ Study sessions ----------------------------- */

export async function createStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (user.role === "parent") throw new Error("Parents can view study plans but do not schedule study sessions.");
  const title = cleanText(formData.get("title"), 160);
  const scheduledAt = cleanText(formData.get("scheduled_at"), 40);
  if (!title) redirect("/study/sessions?error=Add+a+session+title");
  if (!scheduledAt || Number.isNaN(new Date(scheduledAt).getTime())) redirect("/study/sessions?error=Choose+a+valid+date+and+time");
  const setId = cleanText(formData.get("set_id"), 80) || null;
  let setTitle: string | null = null;
  if (setId) {
    const set = await getViewableStudySet(user, setId);
    if (!set) throw new Error("Study set not found or not accessible.");
    setTitle = set.title;
  }
  const minutes = num(formData.get("minutes"), 5, 240, 25);
  const id = uid("study_session_");
  const meta: StudySessionMeta = {
    set_id: setId,
    set_title: setTitle,
    scheduled_at: new Date(scheduledAt).toISOString(),
    minutes,
    note: cleanText(formData.get("note"), 1000),
  };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "study_session", user.id, title, setTitle || `${minutes} minute session`, meta.note || null, "planned", "private", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.session.create", id, JSON.stringify({ setId, minutes }), now()],
    },
  ]);
  revalidatePath("/study/sessions");
  redirect("/study/sessions?created=1");
}

export async function completeStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = cleanText(formData.get("session_id"), 80);
  const row = await one<{ owner_id: string; status: string }>("SELECT owner_id, status FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId);
  if (!row) throw new Error("Study session not found in your school.");
  if (row.owner_id !== user.id) throw new Error("Only the session owner can complete it.");
  await batch([
    { sql: "UPDATE records SET status = 'complete', updated_at = ? WHERE id = ?", params: [now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study.session.complete", id, {}, now()] },
  ]);
  revalidatePath("/study/sessions");
  redirect("/study/sessions?completed=1");
}

export async function deleteStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = cleanText(formData.get("session_id"), 80);
  const row = await one<{ owner_id: string }>("SELECT owner_id FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId);
  if (!row) return;
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this session.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study.session.delete", id, {}, now()] },
  ]);
  revalidatePath("/study/sessions");
  redirect("/study/sessions?deleted=1");
}

export async function updateStudySessionStatusAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = cleanText(formData.get("session_id"), 80);
  const status = SESSION_STATUSES.includes(String(formData.get("status")) as (typeof SESSION_STATUSES)[number])
    ? String(formData.get("status"))
    : "planned";
  const row = await one<{ owner_id: string }>("SELECT owner_id FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId);
  if (!row) throw new Error("Study session not found in your school.");
  if (row.owner_id !== user.id) throw new Error("Only the session owner can change its status.");
  await batch([
    { sql: "UPDATE records SET status = ?, updated_at = ? WHERE id = ?", params: [status, now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study.session.status", id, JSON.stringify({ status }), now()] },
  ]);
  revalidatePath("/study/sessions");
  redirect("/study/sessions?saved=1");
}
