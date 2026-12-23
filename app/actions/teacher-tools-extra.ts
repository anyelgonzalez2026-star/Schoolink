"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { batch, one, uid, now } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";

type TeacherRecord = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

function clean(value: unknown, max = 200): string {
  return String(value ?? "").trim().slice(0, max);
}

function parseMeta(value: string | null): Record<string, unknown> {
  try { return JSON.parse(value || "{}") as Record<string, unknown>; } catch { return {}; }
}

function titleCopy(title: string): string {
  return `${title} (copy)`.slice(0, 160);
}

async function canReadRecord(user: SessionUser, rec: TeacherRecord): Promise<boolean> {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = parseMeta(rec.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  if (shared.includes(user.id)) return true;
  if (rec.visibility === "school") return true;
  if (rec.visibility === "class" && typeof meta.class_id === "string" && meta.class_id) {
    return canAccessClass(user, meta.class_id);
  }
  return false;
}

async function duplicate(formData: FormData, app: "lesson_plan" | "teaching_material") {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const sourceId = clean(formData.get(app === "lesson_plan" ? "lesson_id" : "material_id"), 80);
  const source = await one<TeacherRecord>(
    "SELECT id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ?",
    sourceId, app
  );
  if (!source || !(await canReadRecord(user, source))) throw new Error("You do not have access to this record.");
  const sourceMeta = parseMeta(source.meta);
  const id = uid(app === "lesson_plan" ? "lesson_" : "material_");
  const stamp = now();
  const copyMeta = app === "lesson_plan"
    ? { ...sourceMeta, class_id: null, shared_with: [], version: 1, copied_from: source.id }
    : { ...sourceMeta, class_id: null, copied_from: source.id };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        id, user.school_id, app, user.id, titleCopy(source.title), source.subtitle, source.body,
        app === "lesson_plan" ? "draft" : "active", "private", JSON.stringify(copyMeta), stamp, stamp,
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), user.school_id, user.id, `${app}.duplicate`, id, JSON.stringify({ source: source.id }), stamp],
    },
  ]);
  await logAudit(user.id, user.school_id, `${app}.duplicate.source`, source.id, { copy: id });
  revalidatePath("/teacher-tools");
  redirect(app === "lesson_plan" ? `/teacher-tools/plans/${id}?saved=duplicated` : `/teacher-tools/materials/${id}?saved=duplicated`);
}

/** Copy a readable lesson plan into a private draft owned by the current user. */
export async function duplicateLessonPlanAction(formData: FormData) {
  await duplicate(formData, "lesson_plan");
}

/** Copy a readable teaching material into a private owner copy. */
export async function duplicateMaterialAction(formData: FormData) {
  await duplicate(formData, "teaching_material");
}
