import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function asObject(raw: string | null): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function asAnswers(raw: string | null): Record<string, string> {
  const value = asObject(raw);
  const answers: Record<string, string> = {};
  for (const [key, answer] of Object.entries(value)) answers[key] = String(answer ?? "");
  return answers;
}

type QuizRow = { id: string; school_id: string; owner_id: string; title: string; settings: string | null };
type QuestionRow = { id: string; position: number; type: string; prompt: string; answer: string; points: number };
type AttemptRow = { answers: string | null; score: number; max_score: number; status: string };

/** Question-level analytics for the assessment owner or a school administrator. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const quiz = await one<QuizRow>(
    "SELECT id, school_id, owner_id, title, settings FROM quizzes WHERE id = ?", id
  );
  if (!quiz) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!user.school_id || quiz.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (quiz.owner_id !== user.id && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only the assessment owner or a school administrator can export analytics." }, { status: 403 });
  }

  const questions = await all<QuestionRow>(
    "SELECT id, position, type, prompt, answer, points FROM questions WHERE quiz_id = ? ORDER BY position, id",
    quiz.id
  );
  const attempts = await all<AttemptRow>(
    "SELECT answers, score, max_score, status FROM attempts WHERE quiz_id = ? AND status != 'in_progress'",
    quiz.id
  );
  const settings = asObject(quiz.settings);
  const sections = Array.isArray(settings.sections)
    ? settings.sections.map((raw) => (raw || {}) as { id?: string; title?: string })
    : [];
  const sectionNames = new Map<string, string>(sections.map((section) => [String(section.id || ""), String(section.title || "")] as [string, string]));
  const mappings = await all<{ title: string; meta: string | null }>(
    `SELECT title, meta FROM records WHERE app = 'assessment_question_section' AND school_id = ?
       AND (meta::jsonb ->> 'quiz_id') = ? AND status = 'active'`,
    quiz.school_id, quiz.id
  );
  const questionSection = new Map<string, string>();
  for (const mapping of mappings) {
    const sectionId = String(asObject(mapping.meta).section_id || "");
    questionSection.set(mapping.title, sectionNames.get(sectionId) || "Ungrouped");
  }

  const rows = questions.map((question) => {
    let answered = 0;
    let correct = 0;
    for (const attempt of attempts) {
      const given = String(asAnswers(attempt.answers)[question.id] || "").trim();
      if (!given) continue;
      answered += 1;
      if (question.type !== "short" && given.toLowerCase() === question.answer.trim().toLowerCase()) correct += 1;
    }
    return {
      position: question.position,
      section: questionSection.get(question.id) || "Ungrouped",
      prompt: question.prompt,
      type: question.type === "short" ? "Written answer" : "Multiple choice",
      points: question.points,
      answered,
      correct: question.type === "short" ? "" : correct,
      accuracy: question.type === "short" || !answered ? "" : Math.round((correct / answered) * 100),
    };
  });
  const totalScore = attempts.reduce((sum, attempt) => sum + Number(attempt.score || 0), 0);
  const totalMax = attempts.reduce((sum, attempt) => sum + Number(attempt.max_score || 0), 0);
  const header = ["Question", "Section", "Prompt", "Type", "Points", "Answered", "Correct", "Accuracy percent"];
  const summary = [
    ["Assessment", quiz.title],
    ["Completed attempts", attempts.length],
    ["Average percent", totalMax ? Math.round((totalScore / totalMax) * 100) : ""],
  ];
  const csv = [
    ...summary.map((line) => line.map(csvEscape).join(",")),
    "",
    header.map(csvEscape).join(","),
    ...rows.map((row) => [row.position, row.section, row.prompt, row.type, row.points, row.answered, row.correct, row.accuracy].map(csvEscape).join(",")),
  ].join("\r\n") + "\r\n";
  await logAudit(user.id, quiz.school_id, "quiz.analytics.export", quiz.id, {
    rows: rows.length, attempts: attempts.length,
  });
  const safeTitle = quiz.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) || "assessment";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${safeTitle}-analytics.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
