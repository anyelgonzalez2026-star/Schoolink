"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import {
  canManagePath,
  canViewPath,
  pathMeta,
  stepMeta,
  type LearningPathRow,
  type LearningStepRow,
} from "@/components/learning-paths/access";
import { learningContext } from "@/app/actions/learning-paths";

function clean(value: unknown, max = 200): string {
  return String(value ?? "").trim().slice(0, max);
}

async function getPath(id: string): Promise<LearningPathRow | undefined> {
  return one<LearningPathRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_path'", id);
}

/** Copy a readable path into a private draft owned by the current user. */
export async function duplicateLearningPathAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const sourceId = clean(formData.get("path_id"), 80);
  const source = await getPath(sourceId);
  if (!source) throw new Error("Learning path not found.");
  const context = await learningContext(user);
  if (!canViewPath(user, source, context)) throw new Error("You do not have access to this learning path.");

  const sourceSteps = await all<LearningStepRow>(
    `SELECT * FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?
     ORDER BY (meta::jsonb ->> 'position')::int, created_at`,
    source.id
  );
  const sourceMeta = pathMeta(source.meta);
  const id = uid("lp_");
  const stamp = now();
  const title = `${source.title} (copy)`.slice(0, 160);
  const meta = {
    ...sourceMeta,
    class_id: null,
    student_id: null,
    assigned_by: null,
    kind: sourceMeta.kind === "independent" ? "independent" : "path",
    forked_from: source.id,
    copied_at: stamp,
  };
  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [id, user.school_id, "learning_path", user.id, title, source.subtitle, source.body, "active", "private", JSON.stringify(meta), stamp, stamp],
  }];
  for (const [index, step] of sourceSteps.entries()) {
    const stepData = stepMeta(step.meta);
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("ls_"), user.school_id, "learning_step", user.id, step.title, step.subtitle, step.body, "active", "private",
        JSON.stringify({ ...stepData, path_id: id, position: index + 1 }), stamp, stamp,
      ],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), user.school_id, user.id, "learning_path.duplicate", id, JSON.stringify({ source: source.id, steps: sourceSteps.length }), stamp],
  });
  await batch(statements);
  await logAudit(user.id, user.school_id, "learning_path.duplicate.source", source.id, { copy: id });
  revalidatePath("/learning-paths");
  redirect(`/learning-paths/${id}?saved=duplicated`);
}

/** Move one step up or down inside its path. */
export async function moveLearningStepAction(formData: FormData) {
  const user = await requireUser();
  const stepId = clean(formData.get("step_id"), 80);
  const direction = clean(formData.get("direction"), 10);
  if (!["up", "down"].includes(direction)) throw new Error("Choose up or down.");
  const step = await one<LearningStepRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_step'", stepId);
  if (!step) throw new Error("Learning step not found.");
  const stepData = stepMeta(step.meta);
  const path = stepData.path_id ? await getPath(stepData.path_id) : undefined;
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can reorder steps.");
  const steps = await all<LearningStepRow>(
    `SELECT * FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?
     ORDER BY (meta::jsonb ->> 'position')::int, created_at`,
    path.id
  );
  const index = steps.findIndex((row) => row.id === step.id);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || targetIndex < 0 || targetIndex >= steps.length) {
    redirect(`/learning-paths/${path.id}?error=That+step+is+already+at+the+${direction === "up" ? "top" : "bottom"}`);
  }
  const target = steps[targetIndex];
  const stepPosition = Number(stepData.position || index + 1);
  const targetPosition = Number(stepMeta(target.meta).position || targetIndex + 1);
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET meta = jsonb_set(meta::jsonb, '{position}', ?::jsonb)::text, updated_at = ? WHERE id = ?", params: [String(targetPosition), stamp, step.id] },
    { sql: "UPDATE records SET meta = jsonb_set(meta::jsonb, '{position}', ?::jsonb)::text, updated_at = ? WHERE id = ?", params: [String(stepPosition), stamp, target.id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), path.school_id, user.id, "learning_step.reorder", step.id, JSON.stringify({ pathId: path.id, direction }), stamp] },
  ]);
  revalidatePath(`/learning-paths/${path.id}`);
  revalidatePath("/learning-paths");
  redirect(`/learning-paths/${path.id}?saved=reordered`);
}
