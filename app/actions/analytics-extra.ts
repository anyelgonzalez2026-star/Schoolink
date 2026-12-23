"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser } from "@/lib/auth";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function range(value: string): "30" | "90" | "term" {
  return value === "30" || value === "term" ? value : "90";
}

/** Save the current Analytics filter set as a private staff view. */
export async function createAnalyticsView(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) throw new Error("Only school staff can save analytics views.");
  const title = clean(formData.get("title"), 120);
  if (!title) redirect("/analytics?error=Add+a+name+for+the+saved+view");
  const classId = clean(formData.get("class_id"), 80);
  const term = clean(formData.get("term"), 80);
  if (classId) {
    const cls = await one<{ id: string; school_id: string; teacher_id: string }>(
      "SELECT id, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0",
      classId
    );
    const co = cls
      ? await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role IN ('co_teacher','teacher')", classId, user.id)
      : null;
    if (!cls || cls.school_id !== user.school_id || (!isSchoolAdmin(user) && cls.teacher_id !== user.id && !co)) {
      throw new Error("Choose a class you can access.");
    }
  }
  const id = uid("aview_");
  const stamp = now();
  const meta = {
    filters: { range: range(clean(formData.get("range"), 10)), class_id: classId, term },
    created_by_name: user.name,
  };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, user.school_id, "analytics_view", user.id, title, "Saved analytics filter view", null, "active", "private", JSON.stringify(meta), stamp, stamp);
  await logAudit(user.id, user.school_id, "analytics.view.create", id, { filters: meta.filters });
  revalidatePath("/analytics");
  redirect("/analytics?saved_view=1");
}

/** Remove a saved view. Only its owner or a school administrator can remove it. */
export async function deleteAnalyticsView(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const id = clean(formData.get("view_id"), 100);
  const row = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM records WHERE id = ? AND app = 'analytics_view'",
    id
  );
  if (!row || row.school_id !== user.school_id) throw new Error("Saved view not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this view.");
  await db.prepare("DELETE FROM records WHERE id = ? AND app = 'analytics_view'").run(id);
  await logAudit(user.id, user.school_id, "analytics.view.delete", id, {});
  revalidatePath("/analytics");
  redirect("/analytics?saved_view=deleted");
}
