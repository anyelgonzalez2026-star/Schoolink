"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

type CareerRecord = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null;
};

async function resourceForManager(id: string, userId: string, schoolId: string, admin: boolean): Promise<CareerRecord> {
  const resource = await one<CareerRecord>(
    "SELECT id, school_id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = 'career'",
    id
  );
  if (!resource || resource.school_id !== schoolId) throw new Error("Career resource not found in your school.");
  if (resource.owner_id !== userId && !admin) throw new Error("Only the resource owner or a school administrator can change it.");
  let kind = "";
  try { kind = String(JSON.parse(resource.meta || "{}").kind || ""); } catch {}
  if (kind !== "resource") throw new Error("This career record is not a shared resource.");
  return resource;
}

/** Share a private career plan with one authorized staff member. */
export async function shareCareerPlanAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const targetId = clean(formData.get("target_id"), 80);
  const target = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    targetId, user.school_id
  );
  if (!target || !["counselor", "teacher", "admin", "principal"].includes(target.role)) {
    throw new Error("Choose an active counselor, teacher or administrator in your school.");
  }
  if (target.id === user.id) throw new Error("Choose another staff member.");
  const plan = await one<{ id: string; title: string; subtitle: string | null }>(
    "SELECT id, title, subtitle FROM records WHERE app = 'career' AND owner_id = ? AND school_id = ? AND meta::jsonb ->> 'kind' = 'plan' ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  if (!plan) redirect("/career?error=Save+your+career+plan+before+sharing");
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'career_share' AND owner_id = ? AND school_id = ?
       AND status = 'active' AND meta::jsonb ->> 'plan_id' = ? AND meta::jsonb ->> 'target_id' = ?`,
    user.id, user.school_id, plan.id, target.id
  );
  if (!existing) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("cshare_"), user.school_id, "career_share", user.id, plan.id, target.id, null,
      "active", "private", JSON.stringify({ plan_id: plan.id, target_id: target.id, shared_by: user.name }), now(), now()
    );
  }
  await notify([target.id], {
    category: "classroom",
    title: `${user.name} shared a career plan`,
    body: plan.subtitle || "Open Career to read the plan.",
    link: "/career",
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "career.plan.share", plan.id, { targetId: target.id });
  revalidatePath("/career");
  redirect("/career?saved=shared");
}

/** Owner or school administrator edits a shared career resource. */
export async function updateCareerResourceAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const id = clean(formData.get("resource_id"), 80);
  const resource = await resourceForManager(id, user.id, user.school_id, isSchoolAdmin(user));
  const title = clean(formData.get("title"), 160);
  const url = clean(formData.get("url"), 500);
  if (!title) redirect("/career?error=Resource+title+is+required");
  if (url && !/^https?:\/\//i.test(url)) redirect("/career?error=Resource+URL+must+start+with+http+or+https");
  const meta = { ...(JSON.parse(resource.meta || "{}") as Record<string, unknown>), url, pathway: clean(formData.get("pathway"), 80) };
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(title, clean(formData.get("pathway"), 80) || "Career resource", clean(formData.get("description"), 3000), JSON.stringify(meta), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "career.resource.update", id, { title });
  revalidatePath("/career");
  redirect("/career?saved=resource");
}

/** Hides a resource from the school feed without deleting its record. */
export async function archiveCareerResourceAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const id = clean(formData.get("resource_id"), 80);
  const resource = await resourceForManager(id, user.id, user.school_id, isSchoolAdmin(user));
  const meta = { ...(JSON.parse(resource.meta || "{}") as Record<string, unknown>), archived: true, archived_at: now() };
  await db.prepare("UPDATE records SET status = 'archived', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify(meta), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "career.resource.archive", id, { title: resource.title });
  revalidatePath("/career");
  redirect("/career?saved=archived");
}
