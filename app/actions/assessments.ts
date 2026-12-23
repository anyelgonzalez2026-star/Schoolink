"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { notify } from "@/lib/notify";

type QuizRow = {
  id: string; school_id: string; owner_id: string; class_id: string | null;
  title: string; status: string;
};

async function ownedQuiz(userId: string, schoolId: string | null, isAdmin: boolean, quizId: string): Promise<QuizRow | null> {
  const quiz = await one<QuizRow>(
    "SELECT id, school_id, owner_id, class_id, title, status FROM quizzes WHERE id = ?",
    quizId
  );
  if (!quiz || !schoolId || quiz.school_id !== schoolId) return null;
  if (quiz.owner_id !== userId && !isAdmin) return null;
  return quiz;
}

async function classAudience(classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT e.user_id AS id FROM enrollments e
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     UNION
     SELECT pl.parent_id AS id FROM parent_links pl
     JOIN enrollments e2 ON e2.user_id = pl.student_id AND e2.class_id = ? AND e2.role = 'student' AND e2.status = 'enrolled'
     WHERE pl.status = 'verified'`,
    classId, classId
  );
  return rows.map((row) => row.id).filter(Boolean);
}

/** Publish, reopen or close an assessment. Only the owner or a school administrator can change it. */
export async function setAssessmentStatusAction(formData: FormData) {
  const user = await requireUser();
  const quizId = String(formData.get("quiz_id") || "");
  const status = String(formData.get("status") || "");
  if (!["published", "closed"].includes(status)) {
    redirect(`/assess/${quizId}?error=Choose+a+valid+assessment+status`);
  }
  const quiz = await ownedQuiz(user.id, user.school_id, isSchoolAdmin(user), quizId);
  if (!quiz) throw new Error("Only the assessment owner or a school administrator can change its status.");
  if (status === "published") {
    const count = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM questions WHERE quiz_id = ?", quizId);
    if (!count?.c) redirect(`/assess/${quizId}?error=Add+at+least+one+question+before+opening+the+assessment`);
  }
  await db.prepare("UPDATE quizzes SET status = ? WHERE id = ? AND school_id = ?").run(status, quizId, quiz.school_id);
  await logAudit(user.id, user.school_id, `quiz.status.${status}`, quizId, { title: quiz.title, previousStatus: quiz.status });
  if (quiz.class_id) {
    const title = status === "closed" ? "Assessment closed" : quiz.status === "draft" ? "Assessment published" : "Assessment reopened";
    await notify(await classAudience(quiz.class_id), {
      category: "assessments",
      title,
      body: `${quiz.title} is now ${status === "closed" ? "closed" : "open"} for class work.`,
      link: `/assess/${quizId}`,
      priority: "normal",
    });
  }
  revalidatePath(`/assess/${quizId}`);
  revalidatePath("/assess");
  redirect(`/assess/${quizId}?saved=status`);
}

/** Save one private written comment for an attempt. The student and verified guardians can read it. */
export async function saveAttemptFeedbackAction(formData: FormData) {
  const user = await requireUser();
  const attemptId = String(formData.get("attempt_id") || "");
  const quizId = String(formData.get("quiz_id") || "");
  const feedback = String(formData.get("feedback") || "").trim().slice(0, 2000);
  if (!feedback) redirect(`/assess/${quizId}?attempt=${attemptId}&error=Write+feedback+before+saving`);
  const quiz = await ownedQuiz(user.id, user.school_id, isSchoolAdmin(user), quizId);
  if (!quiz) throw new Error("Only the assessment owner or a school administrator can save feedback.");
  const attempt = await one<{ id: string; user_id: string }>(
    "SELECT id, user_id FROM attempts WHERE id = ? AND quiz_id = ? AND status != 'in_progress'",
    attemptId, quizId
  );
  if (!attempt) throw new Error("Attempt not found for this assessment.");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'assessment_feedback' AND school_id = ? AND title = ? LIMIT 1",
    quiz.school_id, attemptId
  );
  const meta = JSON.stringify({ quiz_id: quizId, student_id: attempt.user_id });
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, meta = ?, owner_id = ?, updated_at = ? WHERE id = ?")
      .run(feedback, meta, user.id, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), quiz.school_id, "assessment_feedback", user.id, attemptId, quiz.title, feedback, "active", "private", meta, now(), now());
  }
  await notify([attempt.user_id], {
    category: "grades",
    title: "Assessment feedback",
    body: `New feedback on ${quiz.title}.`,
    link: `/assess/${quizId}?attempt=${attemptId}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "quiz.attempt.feedback", attemptId, { quizId, length: feedback.length });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?attempt=${attemptId}&saved=feedback`);
}
