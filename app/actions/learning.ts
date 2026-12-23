"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now, addDays } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { asJson } from "@/lib/utils";

/* ------------------------------- Study sets ------------------------------- */

type StudySet = { id: string; school_id: string; owner_id: string; title: string; visibility: string; subject: string | null };

async function viewableSet(user: SessionUser, setId: string): Promise<StudySet | null> {
  const set = await one<StudySet>("SELECT id, school_id, owner_id, title, visibility, subject FROM study_sets WHERE id = ?", setId);
  if (!set) return null;
  if (set.owner_id === user.id) return set;
  if (!user.school_id || set.school_id !== user.school_id) return null;
  if (set.visibility === "private") return null;
  if (set.visibility === "school") return set;
  if (set.visibility === "class" && (isStaff(user) || user.role === "student")) return set;
  return null;
}

export async function createStudySet(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("Join a school before creating study sets.");
  const title = String(formData.get("title") || "").trim();
  if (!title) redirect("/study?error=Give+your+study+set+a+title");
  const visibility = ["private", "school", "class"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const id = uid("set_");
  await db.prepare("INSERT INTO study_sets (id, school_id, owner_id, title, subject, description, visibility, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, title, String(formData.get("subject") || "") || null, String(formData.get("description") || "") || null, visibility, now());
  await logAudit(user.id, user.school_id, "study.set.create", id, { title });
  revalidatePath("/study");
  redirect(`/study/${id}`);
}

export async function addCard(formData: FormData) {
  const user = await requireUser();
  const setId = String(formData.get("set_id") || "");
  const set = await viewableSet(user, setId);
  if (!set) throw new Error("Study set not found or not accessible.");
  if (set.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can add cards.");
  const front = String(formData.get("front") || "").trim();
  const back = String(formData.get("back") || "").trim();
  if (!front || !back) redirect(`/study/${setId}?error=Both+sides+of+the+card+are+required`);
  const position = (await one<{ p: number }>("SELECT COALESCE(MAX(position),0)+1 as p FROM cards WHERE set_id = ?", setId))?.p ?? 1;
  await db.prepare("INSERT INTO cards (id, set_id, front, back, position, due_at, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("card_"), setId, front, back, position, now(), now());
  revalidatePath(`/study/${setId}`);
}

export async function updateCard(formData: FormData) {
  const user = await requireUser();
  const cardId = String(formData.get("card_id") || "");
  const card = await one<{ id: string; set_id: string }>("SELECT id, set_id FROM cards WHERE id = ?", cardId);
  if (!card) throw new Error("Card not found.");
  const set = await viewableSet(user, card.set_id);
  if (!set || (set.owner_id !== user.id && !isSchoolAdmin(user))) throw new Error("Only the owner can edit cards.");
  await db.prepare("UPDATE cards SET front = ?, back = ? WHERE id = ?")
    .run(String(formData.get("front") || "").trim(), String(formData.get("back") || "").trim(), cardId);
  revalidatePath(`/study/${card.set_id}`);
}

export async function deleteCard(formData: FormData) {
  const user = await requireUser();
  const cardId = String(formData.get("card_id") || "");
  const card = await one<{ id: string; set_id: string }>("SELECT id, set_id FROM cards WHERE id = ?", cardId);
  if (!card) return;
  const set = await viewableSet(user, card.set_id);
  if (!set || (set.owner_id !== user.id && !isSchoolAdmin(user))) throw new Error("Only the owner can delete cards.");
  await db.prepare("DELETE FROM cards WHERE id = ?").run(cardId);
  revalidatePath(`/study/${card.set_id}`);
}

export async function deleteStudySet(formData: FormData) {
  const user = await requireUser();
  const setId = String(formData.get("set_id") || "");
  const set = await viewableSet(user, setId);
  if (!set || (set.owner_id !== user.id && !isSchoolAdmin(user))) throw new Error("Only the owner can delete this set.");
  await db.prepare("DELETE FROM cards WHERE set_id = ?").run(setId);
  await db.prepare("DELETE FROM study_sets WHERE id = ?").run(setId);
  await logAudit(user.id, user.school_id, "study.set.delete", setId, {});
  revalidatePath("/study");
  redirect("/study");
}

export async function copyStudySetAction(formData: FormData) {
  const user = await requireUser();
  const setId = String(formData.get("set_id") || "");
  const set = await viewableSet(user, setId);
  if (!set) throw new Error("Study set not found or not accessible.");
  if (!user.school_id) throw new Error("School membership required.");
  const title = String(formData.get("title") || `${set.title} (copy)`).trim().slice(0, 180) || "Untitled study set";
  const cards = await all<{ front: string; back: string; position: number }>(
    "SELECT front, back, position FROM cards WHERE set_id = ? ORDER BY position", setId
  );
  const newId = uid("set_");
  const stamp = now();
  await db.prepare(
    "INSERT INTO study_sets (id, school_id, owner_id, title, subject, description, visibility, created_at) VALUES (?,?,?,?,?,?,?,?)"
  ).run(newId, user.school_id, user.id, title, set.subject, `Copied from ${set.title}`, "private", stamp);
  if (cards.length) {
    const values = cards.map(() => "(?,?,?,?,?,?,?,?,?,?,?)").join(",");
    const params: unknown[] = [];
    for (const card of cards) {
      params.push(uid("card_"), newId, card.front, card.back, card.position, 2.5, 0, 0, 0, stamp, stamp);
    }
    await db.prepare(
      `INSERT INTO cards (id, set_id, front, back, position, ease, interval_days, reps, lapses, due_at, created_at) VALUES ${values}`
    ).run(...params);
  }
  await logAudit(user.id, user.school_id, "study.set.copy", newId, { sourceSetId: setId, cards: cards.length });
  revalidatePath("/study");
  redirect(`/study/${newId}`);
}

/** SM-2 style scheduling used by the flashcard client. */
export async function reviewCardAction(cardId: string, rating: number): Promise<{ ok: boolean; interval: number; due_at: string }> {
  const user = await requireUser();
  const safeRating = Math.max(1, Math.min(4, Math.round(rating)));
  const card = await one<{ id: string; set_id: string; ease: number; interval_days: number; reps: number; lapses: number }>(
    "SELECT id, set_id, ease, interval_days, reps, lapses FROM cards WHERE id = ?", cardId
  );
  if (!card) return { ok: false, interval: 0, due_at: now() };
  if (!(await viewableSet(user, card.set_id))) return { ok: false, interval: 0, due_at: now() };
  let ease = card.ease || 2.5;
  let interval = card.interval_days || 0;
  let lapses = card.lapses || 0;
  const q = safeRating;
  ease = Math.max(1.3, ease + (0.1 - (4 - q) * (0.08 + (4 - q) * 0.02)));
  if (q < 3) {
    interval = 1;
    lapses += 1;
  } else if (card.reps === 0) {
    interval = 1;
  } else if (card.reps === 1) {
    interval = 3;
  } else {
    interval = Math.round(Math.max(1, interval) * ease);
  }
  const due = addDays(interval);
  await db.prepare("UPDATE cards SET ease = ?, interval_days = ?, reps = reps + 1, lapses = ?, due_at = ? WHERE id = ?")
    .run(ease, interval, lapses, due, cardId);
  await db.prepare("INSERT INTO card_reviews (id, card_id, user_id, rating, created_at) VALUES (?,?,?,?,?)")
    .run(uid("cr_"), cardId, user.id, safeRating, now());
  return { ok: true, interval, due_at: due };
}

/* --------------------------------- Academy -------------------------------- */

export async function createCourseAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) throw new Error("Only teachers can create courses.");
  if (!user.school_id) throw new Error("School membership required.");
  const title = String(formData.get("title") || "").trim();
  if (!title) redirect("/academy?error=Course+title+is+required");
  const id = uid("course_");
  await db.prepare("INSERT INTO courses (id, school_id, owner_id, title, description, subject, level, published, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, title, String(formData.get("description") || "") || null, String(formData.get("subject") || "") || null, String(formData.get("level") || "High school"), 1, now());
  await logAudit(user.id, user.school_id, "course.create", id, { title });
  revalidatePath("/academy");
  redirect(`/academy/${id}`);
}

export async function addLessonAction(formData: FormData) {
  const user = await requireUser();
  const courseId = String(formData.get("course_id") || "");
  const course = await one<{ id: string; owner_id: string; school_id: string }>("SELECT id, owner_id, school_id FROM courses WHERE id = ?", courseId);
  if (!course || course.school_id !== user.school_id) throw new Error("Course not found.");
  if (course.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the course owner can add lessons.");
  const title = String(formData.get("title") || "").trim();
  const content = String(formData.get("content") || "").trim();
  if (!title || !content) redirect(`/academy/${courseId}?error=Lesson+title+and+content+are+required`);
  const position = (await one<{ p: number }>("SELECT COALESCE(MAX(position),0)+1 as p FROM lessons WHERE course_id = ?", courseId))?.p ?? 1;
  await db.prepare("INSERT INTO lessons (id, course_id, position, title, content, points, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("les_"), courseId, position, title, content, Number(formData.get("points") || 10), now());
  revalidatePath(`/academy/${courseId}`);
}

export async function completeLessonAction(formData: FormData) {
  const user = await requireUser();
  const lessonId = String(formData.get("lesson_id") || "");
  const lesson = await one<{ id: string; course_id: string; points: number }>("SELECT id, course_id, points FROM lessons WHERE id = ?", lessonId);
  if (!lesson) throw new Error("Lesson not found.");
  const course = await one<{ id: string; school_id: string }>("SELECT id, school_id FROM courses WHERE id = ?", lesson.course_id);
  if (!course || course.school_id !== user.school_id) throw new Error("Course access denied.");
  await db.prepare(
    `INSERT INTO lesson_progress (id, lesson_id, user_id, status, score, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(lesson_id, user_id) DO UPDATE SET status = 'completed', score = excluded.score, updated_at = excluded.updated_at`
  ).run(uid("lp_"), lessonId, user.id, "completed", lesson.points, now());
  revalidatePath(`/academy/${lesson.course_id}`);
  redirect(`/academy/${lesson.course_id}?lesson=${lessonId}&done=1`);
}

export async function issueCourseCertificateAction(formData: FormData) {
  const user = await requireUser();
  if (user.role !== "student") throw new Error("Course completion certificates are issued to student accounts.");
  const courseId = String(formData.get("course_id") || "");
  const course = await one<{ id: string; school_id: string; owner_id: string; title: string; description: string | null; owner_name: string }>(
    `SELECT c.id, c.school_id, c.owner_id, c.title, c.description, u.name AS owner_name
     FROM courses c JOIN users u ON u.id = c.owner_id WHERE c.id = ?`, courseId
  );
  if (!course || course.school_id !== user.school_id) throw new Error("Course not found in your school.");
  const progress = await one<{ total: number; done: number }>(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN EXISTS (
         SELECT 1 FROM lesson_progress lp WHERE lp.lesson_id = l.id AND lp.user_id = ? AND lp.status = 'completed'
       ) THEN 1 ELSE 0 END) AS done
     FROM lessons l WHERE l.course_id = ?`, user.id, courseId
  );
  const total = Number(progress?.total ?? 0);
  const done = Number(progress?.done ?? 0);
  if (!total || done < total) redirect(`/academy/${courseId}?error=Complete+every+lesson+before+requesting+the+certificate`);
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'certificates' AND school_id = ?
       AND (meta::jsonb ->> 'course_id') = ? AND (meta::jsonb ->> 'student_id') = ? LIMIT 1`,
    user.school_id, courseId, user.id
  );
  if (existing) redirect(`/certificates/${existing.id}`);
  const issued = new Date().toISOString().slice(0, 10);
  const meta = {
    student_id: user.id,
    student_name: user.name,
    course_id: course.id,
    course_title: course.title,
    issued,
    signer: course.owner_name,
  };
  const id = uid("cert_");
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(
    id, user.school_id, "certificates", course.owner_id, `${course.title} — Completion`, user.name,
    `For completing all ${total} lessons in ${course.title}.`, "issued", "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, user.school_id, "course.certificate.issue", id, { courseId, lessons: total });
  revalidatePath(`/academy/${courseId}`);
  revalidatePath("/certificates");
  redirect(`/certificates/${id}`);
}

/* --------------------------------- Library -------------------------------- */

export async function addBookAction(formData: FormData) {
  const user = await requireUser();
  if (!["librarian", "admin", "principal"].includes(user.role)) throw new Error("Only library staff can add books.");
  if (!user.school_id) throw new Error("School membership required.");
  const title = String(formData.get("title") || "").trim();
  if (!title) redirect("/library?error=Book+title+is+required");
  await db.prepare("INSERT INTO books (id, school_id, title, author, isbn, genre, description, copies, cover, digital, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(uid("bk_"), user.school_id, title, String(formData.get("author") || "") || null, String(formData.get("isbn") || "") || null, String(formData.get("genre") || "") || null, String(formData.get("description") || "") || null, Math.max(1, Number(formData.get("copies") || 1)), String(formData.get("cover") || "#2563eb"), formData.get("digital") ? 1 : 0, now());
  await logAudit(user.id, user.school_id, "library.book.add", title, {});
  revalidatePath("/library");
}

export async function borrowBookAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("School membership required.");
  if (user.role === "parent") throw new Error("Student and staff accounts can borrow library books.");
  const bookId = String(formData.get("book_id") || "");
  const book = await one<{ id: string; title: string; copies: number; school_id: string; owner_note?: string }>("SELECT id, title, copies, school_id FROM books WHERE id = ?", bookId);
  if (!book || book.school_id !== user.school_id) redirect("/library?error=Book+not+found");
  const active = (await one<{ c: number }>("SELECT COUNT(*) as c FROM loans WHERE book_id = ? AND returned_at IS NULL", bookId))?.c ?? 0;
  if (active >= book.copies) redirect("/library?error=All+copies+are+currently+borrowed");
  const mine = await one<{ id: string }>("SELECT id FROM loans WHERE book_id = ? AND user_id = ? AND returned_at IS NULL", bookId, user.id);
  if (mine) redirect("/library?error=You+already+have+this+book");
  await db.prepare("INSERT INTO loans (id, book_id, user_id, borrowed_at, due_at, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("loan_"), bookId, user.id, now(), addDays(14), now());
  await logAudit(user.id, user.school_id, "library.borrow", bookId, { title: book.title });
  revalidatePath("/library");
  redirect("/library?view=loans&borrowed=1");
}

export async function returnBookAction(formData: FormData) {
  const user = await requireUser();
  const loanId = String(formData.get("loan_id") || "");
  const loan = await one<{ id: string; user_id: string; book_id: string }>("SELECT id, user_id, book_id FROM loans WHERE id = ?", loanId);
  if (!loan) redirect("/library?view=loans");
  if (loan.user_id !== user.id && !["librarian", "admin", "principal"].includes(user.role)) throw new Error("You cannot return another person's loan.");
  await db.prepare("UPDATE loans SET returned_at = ? WHERE id = ?").run(now(), loanId);
  await logAudit(user.id, user.school_id, "library.return", loan.book_id, {});
  revalidatePath("/library");
  redirect("/library?view=loans&returned=1");
}

export async function updateReadingProgressAction(formData: FormData) {
  const user = await requireUser();
  const bookId = String(formData.get("book_id") || "");
  const book = await one<{ school_id: string }>("SELECT school_id FROM books WHERE id = ?", bookId);
  if (!book || book.school_id !== user.school_id) throw new Error("Book not found in your school.");
  const page = Math.max(0, Number(formData.get("page") || 0));
  const total = Math.max(1, Number(formData.get("total") || 1));
  await db.prepare(
    `INSERT INTO reading_progress (id, book_id, user_id, page, total, updated_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(book_id, user_id) DO UPDATE SET page = excluded.page, total = excluded.total, updated_at = excluded.updated_at`
  ).run(uid("rp_"), bookId, user.id, Math.min(page, total), total, now());
  revalidatePath("/library");
  redirect("/library?view=loans&saved=1");
}

/* ---------------------------------- Read ---------------------------------- */

export async function saveReadingNoteAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("School membership required.");
  const passageId = String(formData.get("passage_id") || "");
  const title = String(formData.get("title") || "Reading notes").slice(0, 160);
  const body = String(formData.get("notes") || "").trim();
  const score = Number(formData.get("score") || 0);
  const total = Number(formData.get("total") || 0);
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE owner_id = ? AND app = 'read' AND title = ?", user.id, title);
  const meta = JSON.stringify({ passage_id: passageId, score, total, type: "reading_note" });
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ?").run(body, meta, now(), existing.id);
  } else {
    await db.prepare("INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(uid("rec_"), user.school_id, "read", user.id, title, "Reading annotation", body, "completed", "private", meta, now(), now());
  }
  await logAudit(user.id, user.school_id, "read.note.save", passageId, { score, total });
  revalidatePath("/read");
  redirect("/read?saved=1");
}

/* --------------------------------- Science -------------------------------- */

export async function saveScienceLabAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("School membership required.");
  const title = String(formData.get("title") || "Science lab").slice(0, 160);
  const body = String(formData.get("body") || "").trim();
  const simulation = String(formData.get("simulation") || "");
  const score = Number(formData.get("score") || 0);
  const total = Number(formData.get("total") || 0);
  await db.prepare("INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(uid("rec_"), user.school_id, "science", user.id, title, "Virtual lab record", body, "completed", "private", JSON.stringify({ simulation, score, total }), now(), now());
  await logAudit(user.id, user.school_id, "science.lab.save", title, { simulation });
  revalidatePath("/science");
  redirect("/science?saved=1");
}

/* ----------------------------------- Play --------------------------------- */

function roomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
  return code;
}

async function viewableQuiz(user: SessionUser, quizId: string) {
  const quiz = await one<{ id: string; school_id: string; class_id: string | null; owner_id: string; title: string; status: string; mode: string }>(
    "SELECT id, school_id, class_id, owner_id, title, status, mode FROM quizzes WHERE id = ?", quizId
  );
  if (!quiz || !user.school_id || quiz.school_id !== user.school_id) return null;
  if (quiz.owner_id === user.id || isSchoolAdmin(user)) return quiz;
  if (quiz.class_id) {
    const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ?", quiz.class_id, user.id);
    if (enrolled) return quiz;
    if (isStaff(user)) return quiz;
  }
  return quiz;
}

export async function hostPlayRoomAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) throw new Error("Only teachers can host a live classroom game.");
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await viewableQuiz(user, quizId);
  if (!quiz) redirect("/play?error=Quiz+not+found");
  if (!(await one("SELECT 1 FROM questions WHERE quiz_id = ? AND type = 'mcq'", quizId))) redirect("/play?error=Add+multiple-choice+questions+to+the+quiz+first");
  let code = roomCode();
  while (await one("SELECT 1 FROM play_rooms WHERE code = ? AND status != 'finished'", code)) code = roomCode();
  const id = uid("room_");
  await db.prepare("INSERT INTO play_rooms (id, quiz_id, host_id, code, status, created_at) VALUES (?,?,?,?,?,?)")
    .run(id, quizId, user.id, code, "lobby", now());
  await logAudit(user.id, user.school_id, "play.room.create", id, { code, quizId });
  redirect(`/play/room/${code}`);
}

export async function joinPlayRoomAction(formData: FormData) {
  const user = await requireUser();
  const code = String(formData.get("code") || "").trim().toUpperCase();
  const room = await one<{ id: string; quiz_id: string; status: string }>("SELECT id, quiz_id, status FROM play_rooms WHERE code = ?", code);
  if (!room) redirect("/play?error=No+live+room+matches+that+code");
  const quiz = await viewableQuiz(user, room.quiz_id);
  if (!quiz) redirect("/play?error=Your+account+cannot+join+this+quiz");
  if (room.status === "finished") redirect("/play?error=That+game+has+ended");
  await db.prepare("INSERT INTO play_players (id, room_id, user_id, score, joined_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING")
    .run(uid("pp_"), room.id, user.id, 0, now());
  redirect(`/play/room/${code}`);
}

export async function startPlayRoomAction(formData: FormData) {
  const user = await requireUser();
  const roomId = String(formData.get("room_id") || "");
  const room = await one<{ id: string; host_id: string; quiz_id: string; status: string }>("SELECT id, host_id, quiz_id, status FROM play_rooms WHERE id = ?", roomId);
  if (!room) throw new Error("Room not found.");
  if (room.host_id !== user.id) throw new Error("Only the host can start this game.");
  const first = (await one<{ c: number }>("SELECT COUNT(*) as c FROM questions WHERE quiz_id = ?", room.quiz_id))?.c ?? 0;
  if (!first) redirect(`/play/room/${String(formData.get("code") || "")}?error=Quiz+has+no+questions`);
  await db.prepare("UPDATE play_rooms SET status = 'active', started_at = ? WHERE id = ?").run(now(), roomId);
  const code = (await one<{ code: string }>("SELECT code FROM play_rooms WHERE id = ?", roomId))?.code;
  redirect(`/play/room/${code}`);
}

export async function endPlayRoomAction(formData: FormData) {
  const user = await requireUser();
  const roomId = String(formData.get("room_id") || "");
  const room = await one<{ host_id: string; code: string }>("SELECT host_id, code FROM play_rooms WHERE id = ?", roomId);
  if (!room || room.host_id !== user.id) throw new Error("Only the host can end this game.");
  await db.prepare("UPDATE play_rooms SET status = 'finished' WHERE id = ?").run(roomId);
  revalidatePath(`/play/room/${room.code}`);
}

export async function rematchPlayRoomAction(formData: FormData) {
  const user = await requireUser();
  const roomId = String(formData.get("room_id") || "");
  const room = await one<{ id: string; quiz_id: string; host_id: string; status: string }>(
    "SELECT id, quiz_id, host_id, status FROM play_rooms WHERE id = ?", roomId
  );
  if (!room) throw new Error("Room not found.");
  if (room.host_id !== user.id) throw new Error("Only the host can start a rematch.");
  if (room.status !== "finished") throw new Error("Finish the current game before starting a rematch.");
  const quiz = await viewableQuiz(user, room.quiz_id);
  if (!quiz) throw new Error("Quiz access denied.");
  if (!(await one("SELECT 1 FROM questions WHERE quiz_id = ? AND type = 'mcq'", room.quiz_id))) {
    redirect("/play?error=Add+multiple-choice+questions+to+the+quiz+first");
  }
  let code = roomCode();
  while (await one("SELECT 1 FROM play_rooms WHERE code = ? AND status != 'finished'", code)) code = roomCode();
  const id = uid("room_");
  await db.prepare("INSERT INTO play_rooms (id, quiz_id, host_id, code, status, created_at) VALUES (?,?,?,?,?,?)")
    .run(id, room.quiz_id, user.id, code, "lobby", now());
  await logAudit(user.id, user.school_id, "play.room.rematch", id, { code, quizId: room.quiz_id, previousRoomId: room.id });
  redirect(`/play/room/${code}`);
}

export async function submitPlayAnswerAction(roomId: string, questionId: string, answer: string): Promise<{ ok: boolean; correct?: boolean; error?: string }> {
  const user = await requireUser();
  const room = await one<{ id: string; quiz_id: string; status: string; started_at: string | null; code: string }>(
    "SELECT id, quiz_id, status, started_at, code FROM play_rooms WHERE id = ?", roomId
  );
  if (!room) return { ok: false, error: "Room not found." };
  if (room.status !== "active" || !room.started_at) return { ok: false, error: "The game is not active." };
  const player = await one<{ id: string }>("SELECT id FROM play_players WHERE room_id = ? AND user_id = ?", roomId, user.id);
  if (!player) return { ok: false, error: "Join the room before answering." };
  const questions = await all<{ id: string; answer: string; points: number; position: number }>(
    "SELECT id, answer, points, position FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position", room.quiz_id
  );
  const elapsed = (Date.now() - new Date(room.started_at).getTime()) / 1000;
  const index = Math.floor(elapsed / 20);
  if (index >= questions.length) return { ok: false, error: "The game has finished." };
  const current = questions[index];
  if (current.id !== questionId) return { ok: false, error: "That question is no longer active." };
  const existing = await one<{ id: string }>("SELECT id FROM play_answers WHERE room_id = ? AND question_id = ? AND user_id = ?", roomId, questionId, user.id);
  if (existing) return { ok: false, error: "You already answered this question." };
  const correct = String(answer).trim().toLowerCase() === String(current.answer || "").trim().toLowerCase();
  await db.prepare("INSERT INTO play_answers (id, room_id, question_id, user_id, answer, correct, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("pa_"), roomId, questionId, user.id, String(answer).slice(0, 400), correct ? 1 : 0, now());
  if (correct) {
    await db.prepare("UPDATE play_players SET score = score + ? WHERE room_id = ? AND user_id = ?").run(current.points || 10, roomId, user.id);
  }
  return { ok: true, correct };
}

/* --------------------------------- Assess --------------------------------- */

export async function createQuizAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) throw new Error("Only teachers can create quizzes.");
  if (!user.school_id) throw new Error("School membership required.");
  const title = String(formData.get("title") || "").trim().slice(0, 180);
  if (!title) redirect("/assess?error=Quiz+title+is+required");
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    if (!cls || cls.school_id !== user.school_id) throw new Error("That class is not in your school.");
  }
  const mode = ["assess", "practice", "diagnostic", "live"].includes(String(formData.get("mode"))) ? String(formData.get("mode")) : "assess";
  const timeLimit = Math.max(0, Math.min(600, Math.round(Number(formData.get("time_limit") || 0))));
  const id = uid("quiz_");
  await db.prepare("INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, classId, user.id, title, String(formData.get("description") || "").slice(0, 2000) || null, mode, timeLimit || null, "published", JSON.stringify({ show_answers: true, access_code: "", max_attempts: 0, randomize: false }), now());
  await logAudit(user.id, user.school_id, "quiz.create", id, { title });
  revalidatePath("/assess");
  redirect(`/assess/${id}`);
}

async function ownedQuiz(user: SessionUser, quizId: string) {
  const quiz = await one<{ id: string; school_id: string; owner_id: string; class_id: string | null; title: string }>(
    "SELECT id, school_id, owner_id, class_id, title FROM quizzes WHERE id = ?", quizId
  );
  if (!quiz || quiz.school_id !== user.school_id) return null;
  if (quiz.owner_id !== user.id && !isSchoolAdmin(user)) return null;
  return quiz;
}

/* --------------------------- Assessment security --------------------------- */

type QuizSettings = { access_code?: string; max_attempts?: number; randomize?: boolean; show_answers?: boolean };
type AttemptQuiz = { id: string; school_id: string; class_id: string | null; owner_id: string; title: string; mode: string; status: string; time_limit_min: number | null; settings: string | null };

function parseQuizSettings(raw: string | null | undefined): QuizSettings {
  try {
    const value = JSON.parse(raw || "{}") as QuizSettings;
    return {
      access_code: typeof value.access_code === "string" ? value.access_code : "",
      max_attempts: Math.max(0, Number(value.max_attempts) || 0),
      randomize: !!value.randomize,
      show_answers: value.show_answers !== false,
    };
  } catch {
    return { access_code: "", max_attempts: 0, randomize: false, show_answers: true };
  }
}

async function quizForAttempt(user: SessionUser, quizId: string): Promise<AttemptQuiz | null> {
  if (user.role !== "student" || !user.school_id) return null;
  const quiz = await one<AttemptQuiz>(
    "SELECT id, school_id, class_id, owner_id, title, mode, status, time_limit_min, settings FROM quizzes WHERE id = ?", quizId
  );
  if (!quiz || quiz.school_id !== user.school_id || quiz.status !== "published") return null;
  if (quiz.class_id) {
    const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", quiz.class_id, user.id);
    if (!enrolled) return null;
  }
  return quiz;
}

async function extraMinutesFor(userId: string, quizId: string, schoolId: string): Promise<number> {
  const rows = await all<{ meta: string | null }>(
    `SELECT meta FROM records WHERE app = 'accommodation' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'student_id') = ?
       AND ((meta::jsonb ->> 'quiz_id') = ? OR COALESCE(meta::jsonb ->> 'quiz_id', '') = '')`,
    schoolId, userId, quizId
  );
  let extra = 0;
  for (const row of rows) {
    try {
      const meta = JSON.parse(row.meta || "{}") as { extra_minutes?: number };
      extra = Math.max(extra, Math.max(0, Math.min(120, Number(meta.extra_minutes) || 0)));
    } catch {}
  }
  return extra;
}

function totalSecondsFor(quiz: AttemptQuiz, extraMinutes: number): number {
  if (!quiz.time_limit_min) return 0;
  return Math.max(0, quiz.time_limit_min + extraMinutes) * 60;
}

async function completedAttempts(quizId: string, userId: string): Promise<number> {
  return (await one<{ c: number }>(
    "SELECT COUNT(*) as c FROM attempts WHERE quiz_id = ? AND user_id = ? AND status IN ('submitted','graded','expired')",
    quizId, userId
  ))?.c ?? 0;
}

export async function updateQuizSettingsAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await ownedQuiz(user, quizId);
  if (!quiz) throw new Error("Only the quiz owner or a school administrator can change assessment settings.");
  const current = await one<{ settings: string | null }>("SELECT settings FROM quizzes WHERE id = ?", quizId);
  const accessCode = String(formData.get("access_code") || "").trim().toUpperCase().slice(0, 24);
  if (accessCode && !/^[A-Za-z0-9_-]{3,24}$/.test(accessCode)) {
    redirect(`/assess/${quizId}?error=Use+3-24+letters%2C+numbers%2C+underscores+or+hyphens+for+the+access+code`);
  }
  const maxAttempts = Math.max(0, Math.min(10, Math.round(Number(formData.get("max_attempts") || 0))));
  const randomize = !!formData.get("randomize");
  const mode = ["assess", "practice", "diagnostic", "live"].includes(String(formData.get("mode"))) ? String(formData.get("mode")) : "assess";
  const timeLimit = Math.max(0, Math.min(600, Math.round(Number(formData.get("time_limit") || 0))));
  const settings: QuizSettings = { ...parseQuizSettings(current?.settings), access_code: accessCode, max_attempts: maxAttempts, randomize, show_answers: mode !== "assess" };
  await db.prepare("UPDATE quizzes SET settings = ?, mode = ?, time_limit_min = ? WHERE id = ?")
    .run(JSON.stringify(settings), mode, timeLimit || null, quizId);
  await logAudit(user.id, user.school_id, "quiz.settings.update", quizId, { access_code: !!accessCode, max_attempts: maxAttempts, randomize, mode, timeLimit });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=settings`);
}

export async function saveAssessmentAccommodationAction(formData: FormData) {
  const user = await requireUser();
  if (!["teacher", "assistant", "substitute", "counselor", "admin", "principal"].includes(user.role)) {
    throw new Error("Only authorized staff can save assessment accommodations.");
  }
  if (!user.school_id) throw new Error("School membership required.");
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await one<{ id: string; school_id: string; class_id: string | null; title: string }>(
    "SELECT id, school_id, class_id, title FROM quizzes WHERE id = ?", quizId
  );
  if (!quiz || quiz.school_id !== user.school_id) throw new Error("Quiz not found in your school.");
  const studentId = String(formData.get("student_id") || "");
  const student = await one<{ id: string; name: string; school_id: string }>("SELECT id, name, school_id FROM users WHERE id = ? AND role = 'student'", studentId);
  if (!student || student.school_id !== user.school_id) throw new Error("Student not found in your school.");
  if (quiz.class_id) {
    const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'", quiz.class_id, studentId);
    if (!enrolled) throw new Error("That student is not enrolled in this quiz's class.");
  }
  const extraMinutes = Math.max(0, Math.min(120, Math.round(Number(formData.get("extra_minutes") || 0))));
  if (extraMinutes < 1) redirect(`/assess/${quizId}?error=Extra+time+must+be+at+least+one+minute`);
  const note = String(formData.get("note") || "").trim().slice(0, 500);
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'accommodation' AND school_id = ?
       AND (meta::jsonb ->> 'student_id') = ? AND (meta::jsonb ->> 'quiz_id') = ? LIMIT 1`,
    user.school_id, studentId, quizId
  );
  const meta = JSON.stringify({ student_id: studentId, student_name: student.name, quiz_id: quizId, extra_minutes: extraMinutes });
  if (existing) {
    await db.prepare("UPDATE records SET owner_id = ?, body = ?, meta = ?, status = 'active', updated_at = ? WHERE id = ?")
      .run(user.id, note || null, meta, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), user.school_id, "accommodation", user.id, `Assessment accommodation · ${student.name}`, quiz.title, note || null, "active", "private", meta, now(), now());
  }
  await logAudit(user.id, user.school_id, "quiz.accommodation.save", quizId, { studentId, extraMinutes });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=accommodation`);
}

export async function deleteAssessmentAccommodationAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("accommodation_id") || "");
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await ownedQuiz(user, quizId);
  if (!quiz) throw new Error("Only the quiz owner or a school administrator can remove accommodations.");
  await db.prepare("DELETE FROM records WHERE id = ? AND app = 'accommodation' AND school_id = ?").run(id, user.school_id);
  await logAudit(user.id, user.school_id, "quiz.accommodation.delete", quizId, { accommodationId: id });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=accommodation`);
}

/* ------------------------------ Question bank ------------------------------ */

const BANK_TYPES = ["mcq", "tf", "short"] as const;

function cleanBankOptions(type: string, raw: unknown): string[] {
  if (type === "tf") return ["True", "False"];
  if (type === "short") return [];
  return String(raw || "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 8);
}

function validBankQuestion(type: string, prompt: string, options: string[], answer: string): string | null {
  if (!prompt) return "Question text is required";
  if (!answer) return "Answer is required";
  if (type !== "short" && options.length < 2) return "Add at least two answer options";
  if (type !== "short" && !options.some((option) => option.toLowerCase() === answer.toLowerCase())) return "The answer must match one option exactly";
  return null;
}

export async function createBankQuestionAction(formData: FormData) {
  const user = await requireUser();
  if (!["teacher", "assistant", "substitute", "admin", "principal"].includes(user.role)) throw new Error("Only teaching staff can use the question bank.");
  if (!user.school_id) throw new Error("School membership required.");
  const prompt = String(formData.get("prompt") || "").trim().slice(0, 2000);
  const type = BANK_TYPES.includes(String(formData.get("type")) as (typeof BANK_TYPES)[number]) ? String(formData.get("type")) : "mcq";
  const options = cleanBankOptions(type, formData.get("options"));
  const answer = String(formData.get("answer") || "").trim().slice(0, 500);
  const invalid = validBankQuestion(type, prompt, options, answer);
  if (invalid) redirect(`/assess?error=${encodeURIComponent(invalid)}#question-bank`);
  const subject = String(formData.get("subject") || "").trim().slice(0, 80);
  const explanation = String(formData.get("explanation") || "").trim().slice(0, 1500);
  const points = Math.max(1, Math.min(100, Math.round(Number(formData.get("points") || 1))));
  const id = uid("bank_");
  const meta = JSON.stringify({ type, options, answer, points });
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "question_bank", user.id, prompt, subject || "General", explanation || null, "active", "school", meta, now(), now());
  await logAudit(user.id, user.school_id, "question_bank.create", id, { type, subject });
  revalidatePath("/assess");
  redirect("/assess?bank_saved=1#question-bank");
}

export async function updateBankQuestionAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("question_id") || "");
  const row = await one<{ id: string; owner_id: string; school_id: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, meta FROM records WHERE id = ? AND app = 'question_bank'", id
  );
  if (!row) throw new Error("Question not found.");
  if (!user.school_id || row.school_id !== user.school_id) throw new Error("School access denied.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only edit your own bank questions.");
  const prompt = String(formData.get("prompt") || "").trim().slice(0, 2000);
  const type = BANK_TYPES.includes(String(formData.get("type")) as (typeof BANK_TYPES)[number]) ? String(formData.get("type")) : "mcq";
  const options = cleanBankOptions(type, formData.get("options"));
  const answer = String(formData.get("answer") || "").trim().slice(0, 500);
  const invalid = validBankQuestion(type, prompt, options, answer);
  if (invalid) redirect(`/assess?error=${encodeURIComponent(invalid)}#question-bank`);
  const subject = String(formData.get("subject") || "").trim().slice(0, 80);
  const explanation = String(formData.get("explanation") || "").trim().slice(0, 1500);
  const points = Math.max(1, Math.min(100, Math.round(Number(formData.get("points") || 1))));
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(prompt, subject || "General", explanation || null, JSON.stringify({ type, options, answer, points }), now(), id);
  await logAudit(user.id, user.school_id, "question_bank.update", id, { type, subject });
  revalidatePath("/assess");
  redirect("/assess?bank_saved=1#question-bank");
}

export async function deleteBankQuestionAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("question_id") || "");
  const row = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM records WHERE id = ? AND app = 'question_bank'", id);
  if (!row) return;
  if (!user.school_id || row.school_id !== user.school_id) throw new Error("School access denied.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only delete your own bank questions.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "question_bank.delete", id, {});
  revalidatePath("/assess");
}

export async function addBankQuestionToQuizAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await ownedQuiz(user, quizId);
  if (!quiz) throw new Error("Only the quiz owner can add bank questions.");
  const bankId = String(formData.get("question_id") || "");
  const bank = await one<{ id: string; school_id: string; title: string; body: string | null; meta: string | null }>(
    "SELECT id, school_id, title, body, meta FROM records WHERE id = ? AND app = 'question_bank' AND status = 'active'", bankId
  );
  if (!bank || bank.school_id !== user.school_id) throw new Error("Bank question not found in your school.");
  let meta: { type?: string; options?: string[]; answer?: string; points?: number } = {};
  try { meta = JSON.parse(bank.meta || "{}"); } catch {}
  const type = meta.type === "short" ? "short" : "mcq";
  const options = type === "short" ? [] : Array.isArray(meta.options) ? meta.options : [];
  if (type === "mcq" && (!options.length || !meta.answer)) throw new Error("That bank question is incomplete.");
  const position = (await one<{ p: number }>("SELECT COALESCE(MAX(position),0)+1 as p FROM questions WHERE quiz_id = ?", quizId))?.p ?? 1;
  await db.prepare("INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(uid("q_"), quizId, position, type, bank.title, JSON.stringify(options), String(meta.answer || ""), Math.max(1, Number(meta.points) || 1), bank.body || null);
  await logAudit(user.id, user.school_id, "question_bank.copy", quizId, { bankId });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?bank_added=1`);
}

export async function startAttemptAction(quizId: string, accessCode: string): Promise<{ ok: boolean; error?: string; seconds?: number }> {
  const user = await requireUser();
  const quiz = await quizForAttempt(user, quizId);
  if (!quiz) return { ok: false, error: "You cannot take this assessment." };
  const settings = parseQuizSettings(quiz.settings);
  if (settings.access_code && String(accessCode || "").toUpperCase() !== settings.access_code.toUpperCase()) return { ok: false, error: "The access code is not correct." };
  const completed = await completedAttempts(quizId, user.id);
  const maxAttempts = Number(settings.max_attempts) || 0;
  if (maxAttempts > 0 && completed >= maxAttempts) return { ok: false, error: "You have used all attempts for this assessment." };
  const extra = await extraMinutesFor(user.id, quizId, user.school_id || "");
  const total = totalSecondsFor(quiz, extra);
  const existing = await one<{ id: string; started_at: string }>(
    "SELECT id, started_at FROM attempts WHERE quiz_id = ? AND user_id = ? AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1",
    quizId, user.id
  );
  if (existing) {
    const elapsed = Math.max(0, Math.floor((Date.now() - new Date(existing.started_at).getTime()) / 1000));
    if (!total || elapsed <= total + 5) return { ok: true, seconds: total ? Math.max(1, total - elapsed) : 0 };
    await db.prepare("UPDATE attempts SET status = 'expired' WHERE id = ?").run(existing.id);
    if (maxAttempts > 0 && await completedAttempts(quizId, user.id) >= maxAttempts) {
      return { ok: false, error: "Time is up. You have used all attempts for this assessment." };
    }
  }
  const maxScore = (await one<{ total: number }>("SELECT COALESCE(SUM(points),0) as total FROM questions WHERE quiz_id = ?", quizId))?.total ?? 0;
  await db.prepare("INSERT INTO attempts (id, quiz_id, user_id, answers, score, max_score, status, started_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(uid("att_"), quizId, user.id, "{}", 0, maxScore, "in_progress", now());
  await logAudit(user.id, user.school_id, "quiz.attempt.start", quizId, { extraMinutes: extra, seconds: total });
  return { ok: true, seconds: total };
}

export async function addQuestionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await ownedQuiz(user, quizId);
  if (!quiz) throw new Error("Only the quiz owner can add questions.");
  const prompt = String(formData.get("prompt") || "").trim().slice(0, 2000);
  const type = String(formData.get("type") || "mcq") === "short" ? "short" : "mcq";
  const optionsRaw = String(formData.get("options") || "");
  const options = optionsRaw.split("\n").map((o) => o.trim()).filter(Boolean).slice(0, 8);
  if (type === "mcq" && options.length < 2) redirect(`/assess/${quizId}?error=Add+at+least+two+answer+options`);
  const answer = String(formData.get("answer") || "").trim().slice(0, 500);
  if (!prompt || !answer) redirect(`/assess/${quizId}?error=Question+and+answer+are+required`);
  if (type === "mcq" && !options.some((option) => option.toLowerCase() === answer.toLowerCase())) {
    redirect(`/assess/${quizId}?error=The+correct+answer+must+match+one+option`);
  }
  const position = (await one<{ p: number }>("SELECT COALESCE(MAX(position),0)+1 as p FROM questions WHERE quiz_id = ?", quizId))?.p ?? 1;
  await db.prepare("INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(uid("q_"), quizId, position, type, prompt, JSON.stringify(options), answer, Math.max(1, Math.min(100, Math.round(Number(formData.get("points") || 1)))), String(formData.get("explanation") || "").slice(0, 1500) || null);
  revalidatePath(`/assess/${quizId}`);
}

export async function deleteQuestionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await ownedQuiz(user, quizId);
  if (!quiz) throw new Error("Only the quiz owner can remove questions.");
  await db.prepare("DELETE FROM questions WHERE id = ? AND quiz_id = ?").run(String(formData.get("question_id") || ""), quizId);
  revalidatePath(`/assess/${quizId}`);
}

export async function submitAttemptAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const quiz = await quizForAttempt(user, quizId);
  if (!quiz) throw new Error("Quiz not found or you are not enrolled in its class.");
  if (user.role === "parent") throw new Error("Parents view results in Progress, not by taking assessments.");
  const settings = parseQuizSettings(quiz.settings);
  if (settings.access_code && String(formData.get("access_code") || "").toUpperCase() !== settings.access_code.toUpperCase()) {
    redirect(`/assess/${quizId}?error=The+access+code+is+not+correct`);
  }
  const completed = await completedAttempts(quizId, user.id);
  const maxAttempts = Number(settings.max_attempts) || 0;
  if (maxAttempts > 0 && completed >= maxAttempts) {
    redirect(`/assess/${quizId}?error=You+have+used+all+attempts+for+this+assessment`);
  }
  const extra = await extraMinutesFor(user.id, quizId, user.school_id || "");
  const total = totalSecondsFor(quiz, extra);
  const open = await one<{ id: string; started_at: string }>(
    "SELECT id, started_at FROM attempts WHERE quiz_id = ? AND user_id = ? AND status = 'in_progress' ORDER BY started_at DESC LIMIT 1",
    quizId, user.id
  );
  if (total) {
    if (!open) redirect(`/assess/${quizId}?error=Start+the+assessment+before+submitting`);
    const elapsed = Math.max(0, Math.floor((Date.now() - new Date(open.started_at).getTime()) / 1000));
    if (elapsed > total + 10) {
      await db.prepare("UPDATE attempts SET status = 'expired' WHERE id = ?").run(open.id);
      redirect(`/assess/${quizId}?error=Time+is+up.+Your+attempt+was+not+submitted`);
    }
  }
  const questions = await all<{ id: string; type: string; answer: string; points: number }>("SELECT id, type, answer, points FROM questions WHERE quiz_id = ?", quizId);
  const answers: Record<string, string> = {};
  let score = 0;
  let maxScore = 0;
  let needsReview = false;
  for (const q of questions) {
    const value = String(formData.get(`answer_${q.id}`) || "").trim();
    answers[q.id] = value;
    maxScore += q.points;
    if (q.type === "short") {
      needsReview = true;
      continue;
    }
    if (value.toLowerCase() === String(q.answer).trim().toLowerCase()) score += q.points;
  }
  const id = open?.id || uid("att_");
  if (open) {
    await db.prepare("UPDATE attempts SET answers = ?, score = ?, max_score = ?, status = ?, submitted_at = ? WHERE id = ?")
      .run(JSON.stringify(answers), score, maxScore, needsReview ? "submitted" : "graded", now(), id);
  } else {
    await db.prepare("INSERT INTO attempts (id, quiz_id, user_id, answers, score, max_score, status, started_at, submitted_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, quizId, user.id, JSON.stringify(answers), score, maxScore, needsReview ? "submitted" : "graded", now(), now());
  }
  await notify([quiz.owner_id], {
    category: "assessments", title: "Assessment submitted",
    body: `${user.name} submitted ${quiz.title}.${needsReview ? " Written answers need review." : ""}`,
    link: `/assess/${quizId}`, priority: needsReview ? "high" : "normal",
  });
  await logAudit(user.id, user.school_id, "quiz.attempt.submit", quizId, { attemptId: id, score, maxScore, extraMinutes: extra });
  redirect(`/assess/${quizId}?attempt=${id}`);
}

export async function reviewAttemptAction(formData: FormData) {
  const user = await requireUser();
  const attemptId = String(formData.get("attempt_id") || "");
  const attempt = await one<{ id: string; quiz_id: string; answers: string; user_id: string }>("SELECT id, quiz_id, answers, user_id FROM attempts WHERE id = ?", attemptId);
  if (!attempt) throw new Error("Attempt not found.");
  const quiz = await ownedQuiz(user, attempt.quiz_id);
  if (!quiz) throw new Error("Only the quiz owner can review attempts.");
  const questions = await all<{ id: string; type: string; answer: string; points: number }>("SELECT id, type, answer, points FROM questions WHERE quiz_id = ?", attempt.quiz_id);
  const answers = asJson<Record<string, string>>(attempt.answers, {});
  let score = 0;
  let maxScore = 0;
  for (const q of questions) {
    maxScore += q.points;
    if (q.type === "short") {
      const given = Math.max(0, Math.min(q.points, Number(formData.get(`points_${q.id}`) || 0)));
      score += given;
    } else if (String(answers[q.id] || "").toLowerCase() === String(q.answer).toLowerCase()) {
      score += q.points;
    }
  }
  await db.prepare("UPDATE attempts SET score = ?, max_score = ?, status = 'graded' WHERE id = ?").run(score, maxScore, attemptId);
  await notify([attempt.user_id], {
    category: "grades", title: "Assessment reviewed",
    body: `${quiz.title}: ${score}/${maxScore}.`,
    link: `/assess/${attempt.quiz_id}?attempt=${attemptId}`, priority: "normal",
  });
  await logAudit(user.id, user.school_id, "quiz.attempt.review", attemptId, { score, maxScore });
  revalidatePath(`/assess/${attempt.quiz_id}`);
}

/* ------------------------------ Special Learning --------------------------- */

export async function saveAccommodationNoteAction(formData: FormData) {
  const user = await requireUser();
  if (!["teacher", "assistant", "counselor", "admin", "principal"].includes(user.role)) throw new Error("Only authorized staff can save accommodation notes.");
  if (!user.school_id) throw new Error("School membership required.");
  const studentId = String(formData.get("student_id") || "");
  const student = await one<{ id: string; name: string; school_id: string }>("SELECT id, name, school_id FROM users WHERE id = ? AND role = 'student'", studentId);
  if (!student || student.school_id !== user.school_id) throw new Error("Student not found in your school.");
  const category = String(formData.get("category") || "general").slice(0, 60);
  const detail = String(formData.get("detail") || "").trim();
  if (!detail) redirect("/special-learning?error=Describe+the+support+that+is+needed");
  await db.prepare("INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(uid("rec_"), user.school_id, "special", user.id, `Support plan · ${student.name}`, category, detail, "active", "private", JSON.stringify({ student_id: student.id, category, staff_only: true }), now(), now());
  await logAudit(user.id, user.school_id, "special.note.create", student.id, { category });
  revalidatePath("/special-learning");
  redirect("/special-learning?saved=1");
}
