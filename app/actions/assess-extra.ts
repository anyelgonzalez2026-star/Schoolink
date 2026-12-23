"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";

type QuizRow = {
  id: string; school_id: string; owner_id: string; class_id: string | null;
  title: string; mode: string; settings: string | null;
};

type QuestionRow = {
  id: string; quiz_id: string; position: number; type: string; prompt: string;
  options: string | null; answer: string; points: number; explanation: string | null;
};

type Section = { id: string; title: string; position: number };

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function parseSettings(raw: string | null | undefined): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function sectionsOf(settings: Record<string, unknown>): Section[] {
  if (!Array.isArray(settings.sections)) return [];
  return settings.sections
    .map((raw, index) => {
      const row = (raw || {}) as Partial<Section>;
      return {
        id: String(row.id || ""),
        title: String(row.title || "").slice(0, 120),
        position: Math.max(1, Number(row.position) || index + 1),
      };
    })
    .filter((section) => section.id && section.title)
    .sort((a, b) => a.position - b.position || a.title.localeCompare(b.title));
}

async function managedQuiz(user: SessionUser, quizId: string): Promise<QuizRow> {
  const quiz = await one<QuizRow>(
    "SELECT id, school_id, owner_id, class_id, title, mode, settings FROM quizzes WHERE id = ?",
    quizId
  );
  if (!quiz || !user.school_id || quiz.school_id !== user.school_id) {
    throw new Error("Assessment not found in your school.");
  }
  if (quiz.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the assessment owner or a school administrator can change this assessment.");
  }
  return quiz;
}

async function questionForQuiz(quizId: string, questionId: string): Promise<QuestionRow> {
  const question = await one<QuestionRow>(
    "SELECT id, quiz_id, position, type, prompt, options, answer, points, explanation FROM questions WHERE id = ? AND quiz_id = ?",
    questionId, quizId
  );
  if (!question) throw new Error("Question not found in this assessment.");
  return question;
}

function questionOptions(type: string, raw: FormDataEntryValue | null): string[] {
  if (type === "short") return [];
  return String(raw || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function validateQuestion(type: string, prompt: string, options: string[], answer: string): string | null {
  if (!prompt) return "Question text is required";
  if (!answer) return "Correct or expected answer is required";
  if (type !== "short" && options.length < 2) return "Add at least two answer options";
  if (type !== "short" && !options.some((option) => option.toLowerCase() === answer.toLowerCase())) {
    return "The correct answer must match one option exactly";
  }
  return null;
}

/** Edit a question in place. Its position and existing attempts stay unchanged. */
export async function updateAssessmentQuestionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  await managedQuiz(user, quizId);
  const question = await questionForQuiz(quizId, clean(formData.get("question_id"), 100));
  const prompt = clean(formData.get("prompt"), 2000);
  const type = clean(formData.get("type"), 10) === "short" ? "short" : "mcq";
  const options = questionOptions(type, formData.get("options"));
  const answer = clean(formData.get("answer"), 500);
  const invalid = validateQuestion(type, prompt, options, answer);
  if (invalid) redirect(`/assess/${quizId}?error=${encodeURIComponent(invalid)}#questions`);
  const points = Math.max(1, Math.min(100, Math.round(Number(formData.get("points") || 1))));
  const explanation = clean(formData.get("explanation"), 1500);
  await db.prepare(
    "UPDATE questions SET type = ?, prompt = ?, options = ?, answer = ?, points = ?, explanation = ? WHERE id = ? AND quiz_id = ?"
  ).run(type, prompt, JSON.stringify(options), answer, points, explanation || null, question.id, quizId);
  await logAudit(user.id, user.school_id, "quiz.question.update", quizId, {
    questionId: question.id, type, points,
  });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=question#questions`);
}

/** Move one question up or down and keep both affected positions unique. */
export async function moveAssessmentQuestionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  await managedQuiz(user, quizId);
  const question = await questionForQuiz(quizId, clean(formData.get("question_id"), 100));
  const direction = clean(formData.get("direction"), 10) === "up" ? "up" : "down";
  const questions = await all<{ id: string; position: number }>(
    "SELECT id, position FROM questions WHERE quiz_id = ? ORDER BY position, id",
    quizId
  );
  const index = questions.findIndex((row) => row.id === question.id);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= questions.length) {
    redirect(`/assess/${quizId}?error=That+question+is+already+at+the+${direction === "up" ? "top" : "bottom"}`);
  }
  const other = questions[target];
  await db.prepare("UPDATE questions SET position = ? WHERE id = ?").run(other.position, question.id);
  await db.prepare("UPDATE questions SET position = ? WHERE id = ?").run(question.position, other.id);
  await logAudit(user.id, user.school_id, "quiz.question.reorder", quizId, {
    questionId: question.id, direction,
  });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=order#questions`);
}

/** Copy a question to the end of the same assessment for editing. */
export async function duplicateAssessmentQuestionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  await managedQuiz(user, quizId);
  const question = await questionForQuiz(quizId, clean(formData.get("question_id"), 100));
  const position = (await one<{ p: number }>(
    "SELECT COALESCE(MAX(position),0)+1 AS p FROM questions WHERE quiz_id = ?", quizId
  ))?.p ?? 1;
  const id = uid("q_");
  await db.prepare(
    "INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES (?,?,?,?,?,?,?,?,?)"
  ).run(id, quizId, position, question.type, question.prompt, question.options || "[]", question.answer, question.points, question.explanation);
  await logAudit(user.id, user.school_id, "quiz.question.duplicate", quizId, {
    sourceQuestionId: question.id, questionId: id,
  });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=duplicate#questions`);
}

/** Create or rename a section. Sections belong only to this assessment. */
export async function saveAssessmentSectionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  const quiz = await managedQuiz(user, quizId);
  const title = clean(formData.get("title"), 120);
  if (!title) redirect(`/assess/${quizId}?error=Write+a+section+title`);
  const settings = parseSettings(quiz.settings);
  const sections = sectionsOf(settings);
  const sectionId = clean(formData.get("section_id"), 100);
  let savedId = sectionId;
  if (sectionId) {
    const index = sections.findIndex((section) => section.id === sectionId);
    if (index < 0) throw new Error("Section not found in this assessment.");
    sections[index] = { ...sections[index], title };
  } else {
    if (sections.length >= 12) redirect(`/assess/${quizId}?error=Use+at+most+12+sections`);
    savedId = uid("sec_");
    sections.push({ id: savedId, title, position: sections.length + 1 });
  }
  settings.sections = sections;
  await db.prepare("UPDATE quizzes SET settings = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify(settings), quizId, quiz.school_id);
  await logAudit(user.id, user.school_id, sectionId ? "quiz.section.rename" : "quiz.section.create", quizId, {
    sectionId: savedId, title,
  });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=section#structure`);
}

/** Remove a section, returning its questions to the ungrouped section. */
export async function deleteAssessmentSectionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  const quiz = await managedQuiz(user, quizId);
  const sectionId = clean(formData.get("section_id"), 100);
  const settings = parseSettings(quiz.settings);
  const sections = sectionsOf(settings);
  if (!sections.some((section) => section.id === sectionId)) throw new Error("Section not found in this assessment.");
  settings.sections = sections.filter((section) => section.id !== sectionId).map((section, index) => ({ ...section, position: index + 1 }));
  await db.prepare("UPDATE quizzes SET settings = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify(settings), quizId, quiz.school_id);
  await db.prepare(
    `DELETE FROM records WHERE app = 'assessment_question_section' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND (meta::jsonb ->> 'section_id') = ?`
  ).run(quiz.school_id, quizId, sectionId);
  await logAudit(user.id, user.school_id, "quiz.section.delete", quizId, { sectionId });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=section#structure`);
}

/** Put a question in one section, or remove it from a section with an empty value. */
export async function assignAssessmentSectionAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  const quiz = await managedQuiz(user, quizId);
  const question = await questionForQuiz(quizId, clean(formData.get("question_id"), 100));
  const sectionId = clean(formData.get("section_id"), 100);
  const settings = parseSettings(quiz.settings);
  const sections = sectionsOf(settings);
  if (sectionId && !sections.some((section) => section.id === sectionId)) {
    throw new Error("Section not found in this assessment.");
  }
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'assessment_question_section' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND title = ? LIMIT 1`,
    quiz.school_id, quizId, question.id
  );
  if (!sectionId) {
    if (existing) await db.prepare("DELETE FROM records WHERE id = ?").run(existing.id);
  } else {
    const meta = JSON.stringify({ quiz_id: quizId, question_id: question.id, section_id: sectionId });
    if (existing) {
      await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(meta, now(), existing.id);
    } else {
      await db.prepare(
        `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(uid("rec_"), quiz.school_id, "assessment_question_section", user.id, question.id, quiz.title, null, "active", "private", meta, now(), now());
    }
  }
  await logAudit(user.id, user.school_id, "quiz.question.section", quizId, {
    questionId: question.id, sectionId: sectionId || null,
  });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=section#questions`);
}

/** Save accessible-assessment preferences for one student in this assessment. */
export async function saveAssessmentAccessibilityAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  const quiz = await managedQuiz(user, quizId);
  const studentId = clean(formData.get("student_id"), 100);
  const student = await one<{ id: string; name: string; school_id: string }>(
    "SELECT id, name, school_id FROM users WHERE id = ? AND role = 'student' AND status = 'active'",
    studentId
  );
  if (!student || student.school_id !== quiz.school_id) throw new Error("Student not found in your school.");
  if (quiz.class_id) {
    const enrolled = await one(
      "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'enrolled'",
      quiz.class_id, studentId
    );
    if (!enrolled) throw new Error("That student is not enrolled in this assessment's class.");
  }
  const flags = {
    read_aloud: !!formData.get("read_aloud"),
    large_text: !!formData.get("large_text"),
    reduced_distraction: !!formData.get("reduced_distraction"),
  };
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'assessment_accessibility' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND (meta::jsonb ->> 'student_id') = ? LIMIT 1`,
    quiz.school_id, quizId, studentId
  );
  if (!flags.read_aloud && !flags.large_text && !flags.reduced_distraction) {
    if (existing) await db.prepare("DELETE FROM records WHERE id = ?").run(existing.id);
  } else {
    const meta = JSON.stringify({ quiz_id: quizId, student_id: studentId, student_name: student.name, ...flags });
    if (existing) {
      await db.prepare("UPDATE records SET meta = ?, owner_id = ?, updated_at = ? WHERE id = ?")
        .run(meta, user.id, now(), existing.id);
    } else {
      await db.prepare(
        `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(uid("rec_"), quiz.school_id, "assessment_accessibility", user.id, studentId, quiz.title, null, "active", "private", meta, now(), now());
    }
  }
  await logAudit(user.id, user.school_id, "quiz.accessibility.save", quizId, { studentId, ...flags });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=accessibility`);
}

/** Configure diagnostic bands. Scores are percentages and the secure band must be above developing. */
export async function saveDiagnosticBandsAction(formData: FormData) {
  const user = await requireUser();
  const quizId = clean(formData.get("quiz_id"), 100);
  const quiz = await managedQuiz(user, quizId);
  const developing = Math.max(1, Math.min(99, Math.round(Number(formData.get("developing_min") || 50))));
  const secure = Math.max(1, Math.min(100, Math.round(Number(formData.get("secure_min") || 70))));
  if (secure <= developing) {
    redirect(`/assess/${quizId}?error=The+secure+band+must+start+above+the+developing+band`);
  }
  const settings = parseSettings(quiz.settings);
  settings.diagnostic_bands = { developing_min: developing, secure_min: secure };
  await db.prepare("UPDATE quizzes SET settings = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify(settings), quizId, quiz.school_id);
  await logAudit(user.id, user.school_id, "quiz.diagnostic.bands", quizId, { developing, secure });
  revalidatePath(`/assess/${quizId}`);
  redirect(`/assess/${quizId}?saved=diagnostic#diagnostic`);
}
