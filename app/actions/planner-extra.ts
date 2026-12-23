"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

export async function updatePlannerTaskAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("task_id"), 80);
  const title = clean(formData.get("title"), 140);
  if (!title) redirect("/planner?error=Task+title+is+required");
  const due = clean(formData.get("due"), 10);
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) redirect("/planner?error=Choose+a+valid+due+date");
  const priority = ["low", "normal", "high"].includes(clean(formData.get("priority"), 10))
    ? clean(formData.get("priority"), 10)
    : "normal";
  const notes = clean(formData.get("notes"), 4000);
  const task = await one<{ id: string; meta: string; status: string }>(
    "SELECT id, meta, status FROM records WHERE id = ? AND owner_id = ? AND app = 'task'",
    id, user.id
  );
  if (!task) throw new Error("Task not found.");
  let meta: { done?: boolean; due?: string | null; priority?: string; notes?: string } = {};
  try { meta = JSON.parse(task.meta || "{}"); } catch {}
  meta = { ...meta, due: due || null, priority, notes };
  await db.prepare(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND app = 'task'"
  ).run(title, due ? `Due ${due}` : "No due date", notes || null, JSON.stringify(meta), now(), id, user.id);
  await logAudit(user.id, user.school_id, "planner.task.update", id, { priority, due: due || null });
  revalidatePath("/planner");
  redirect("/planner?saved=edit");
}
