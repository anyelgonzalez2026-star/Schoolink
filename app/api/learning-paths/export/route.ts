import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { learningContext } from "@/app/actions/learning-paths";
import {
  canViewGoal,
  canViewPath,
  canViewReflection,
  goalMeta,
  pathMeta,
  stepMeta,
  type LearningGoalRow,
  type LearningPathRow,
  type LearningReflectionRow,
  type LearningStepRow,
} from "@/components/learning-paths/access";

function csv(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!user.school_id) return new Response("No school membership.", { status: 403 });
  const type = new URL(request.url).searchParams.get("type");
  const context = await learningContext(user);

  if (type === "goals") {
    const rows = await all<LearningGoalRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_goal' AND r.school_id = ? ORDER BY r.updated_at DESC`, user.school_id
    );
    const visible = rows.filter((goal) => canViewGoal(user, goal, context));
    const csvRows = [["Goal", "Skill", "Student", "Audience", "Current %", "Target %", "Status", "Updated"]];
    for (const goal of visible) {
      const meta = goalMeta(goal.meta);
      csvRows.push([
        goal.title,
        meta.skill || goal.subtitle || "",
        goal.owner_name || "",
        goal.visibility,
        String(meta.current ?? 0),
        String(meta.target ?? 100),
        goal.status,
        goal.updated_at,
      ]);
    }
    return csvResponse(csvRows, "learning-goals");
  }

  if (type === "reflections") {
    const rows = await all<LearningReflectionRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_reflection' AND r.school_id = ? ORDER BY r.updated_at DESC`, user.school_id
    );
    const visible = rows.filter((reflection) => canViewReflection(user, reflection, context));
    const csvRows = [["Reflection", "Skill", "Mood", "Student", "Audience", "Reflection text", "Updated"]];
    for (const reflection of visible) {
      let meta: { mood?: string; skill?: string } = {};
      try { meta = JSON.parse(reflection.meta || "{}"); } catch {}
      csvRows.push([
        reflection.title,
        meta.skill || reflection.subtitle || "",
        meta.mood || "",
        reflection.owner_name || "",
        reflection.visibility,
        reflection.body || "",
        reflection.updated_at,
      ]);
    }
    return csvResponse(csvRows, "learning-reflections");
  }
  const [paths, steps, responses] = await Promise.all([
    all<LearningPathRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_path' AND r.school_id = ? ORDER BY r.updated_at DESC`, user.school_id
    ),
    all<LearningStepRow>("SELECT * FROM records WHERE app = 'learning_step' AND school_id = ?", user.school_id),
    all<{ record_id: string; data: string | null }>(
      `SELECT rr.record_id, rr.data FROM record_responses rr JOIN records s ON s.id = rr.record_id
       WHERE s.app = 'learning_step' AND rr.user_id = ?`, user.id
    ),
  ]);
  const completed = new Set(responses.filter((row) => {
    try { return JSON.parse(row.data || "{}").status === "complete"; } catch { return false; }
  }).map((row) => row.record_id));
  const visible = paths.filter((path) => canViewPath(user, path, context));
  const rows = [["Path", "Subject", "Owner", "Audience", "Steps", "Completed", "Status", "Updated"]];
  for (const path of visible) {
    const meta = pathMeta(path.meta);
    const ownSteps = steps.filter((step) => stepMeta(step.meta).path_id === path.id);
    const done = ownSteps.filter((step) => completed.has(step.id)).length;
    rows.push([
      path.title,
      meta.subject || path.subtitle || "",
      path.owner_name || "",
      meta.student_id || meta.class_id || path.visibility,
      String(ownSteps.length),
      String(done),
      path.status,
      path.updated_at,
    ]);
  }
  return csvResponse(rows, "learning-paths");
}

function csvResponse(rows: string[][], name: string): Response {
  const body = rows.map((row) => row.map(csv).join(",")).join("\n");
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
