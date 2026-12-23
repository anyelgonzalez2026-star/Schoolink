"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, uid } from "@/lib/db";
import { logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  SCHOOL_RESOURCE_APP,
  isResourceAdmin,
  resourceAudience,
  resourceMeta,
  resourceStatus,
  resourceTags,
  type SchoolResource,
} from "@/lib/school-resources";

async function requireResourceAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A verified school is required.");
  if (!isResourceAdmin(user)) throw new Error("Only a school administrator can manage school resources.");
  return user;
}

async function resourceFor(user: SessionUser, id: string): Promise<SchoolResource> {
  const row = await db.prepare(
    `SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?`
  ).get(id, SCHOOL_RESOURCE_APP, user.school_id) as SchoolResource | undefined;
  if (!row) throw new Error("School resource not found.");
  return row;
}

function cleanText(value: unknown, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function fail(message: string): never {
  redirect(`/admin?tab=resources&error=${encodeURIComponent(message)}`);
}

export async function createSchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const title = cleanText(formData.get("title"), 160);
  const body = cleanText(formData.get("body"), 12000);
  const category = cleanText(formData.get("category"), 80) || "Other";
  const audience = resourceAudience(formData.get("audience"));
  const tags = resourceTags(formData.get("tags"));
  const pinned = formData.get("pinned") ? 1 : 0;
  if (!title) fail("Add a resource title.");
  if (!body) fail("Add resource content.");
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, SCHOOL_RESOURCE_APP, user.id, title, category, body, "draft", audience,
    JSON.stringify({ category, audience, tags, pinned: !!pinned, review_note: "" }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "school_resource.create", id, { category, audience, tags });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(id)}&created=1`);
}

export async function updateSchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const id = cleanText(formData.get("resource_id"), 80);
  const row = await resourceFor(user, id);
  const title = cleanText(formData.get("title"), 160);
  const body = cleanText(formData.get("body"), 12000);
  const category = cleanText(formData.get("category"), 80) || "Other";
  const audience = resourceAudience(formData.get("audience"));
  const tags = resourceTags(formData.get("tags"));
  const pinned = formData.get("pinned") ? 1 : 0;
  if (!title) fail("Add a resource title.");
  if (!body) fail("Add resource content.");
  const returning = row.status === "published";
  const previousMeta = resourceMeta(row.meta);
  const meta = {
    ...previousMeta,
    category,
    audience,
    tags,
    pinned: !!pinned,
    ...(returning ? { review_note: "", reviewed_by: "", reviewed_at: "", published_at: null } : {}),
  };
  await db.prepare(
    `UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?`
  ).run(title, category, body, returning ? "draft" : row.status, audience, JSON.stringify(meta), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "school_resource.update", id, {
    previous_title: row.title,
    previous_audience: row.visibility,
    audience,
    category,
    tags,
    returned_to_draft: returning,
  });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(id)}&updated=1`);
}

export async function organizeSchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const id = cleanText(formData.get("resource_id"), 80);
  const row = await resourceFor(user, id);
  const meta = resourceMeta(row.meta);
  const pinned = !meta.pinned;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, pinned }), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "school_resource.organize", id, { pinned });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(id)}&organized=1`);
}

export async function shareSchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const id = cleanText(formData.get("resource_id"), 80);
  const row = await resourceFor(user, id);
  const audience = resourceAudience(formData.get("audience"));
  const meta = { ...resourceMeta(row.meta), audience };
  await db.prepare("UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(audience, JSON.stringify(meta), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "school_resource.share", id, {
    previous_audience: row.visibility,
    audience,
  });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(id)}&shared=1`);
}

export async function reviewSchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const id = cleanText(formData.get("resource_id"), 80);
  const row = await resourceFor(user, id);
  const status = resourceStatus(formData.get("status"));
  const note = cleanText(formData.get("review_note"), 2000);
  const meta = {
    ...resourceMeta(row.meta),
    review_note: note,
    reviewed_by: user.id,
    reviewed_at: now(),
  };
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(status, JSON.stringify(meta), now(), id, user.school_id);
  await logAudit(user.id, user.school_id, "school_resource.review", id, {
    previous_status: row.status,
    status,
    note: note.slice(0, 300),
  });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(id)}&reviewed=1`);
}

export async function notifySchoolResource(formData: FormData) {
  const user = await requireResourceAdmin();
  const id = cleanText(formData.get("resource_id"), 80);
  const row = await resourceFor(user, id);
  if (row.status !== "published") fail("Publish the resource before you notify its audience.");
  const audience = resourceAudience(row.visibility);
  let recipients: Array<{ id: string }> = [];
  if (audience === "staff") {
    recipients = await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active'
       AND role NOT IN ('student','parent','district_admin')`, user.school_id
    );
  } else if (audience === "students") {
    recipients = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role = 'student'", user.school_id
    );
  } else if (audience === "families") {
    recipients = await all<{ id: string }>(
      `SELECT DISTINCT pl.parent_id AS id
         FROM parent_links pl JOIN users u ON u.id = pl.parent_id
        WHERE u.school_id = ? AND u.status = 'active' AND u.role = 'parent' AND pl.status = 'verified'`,
      user.school_id
    );
  } else {
    recipients = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND status = 'active'", user.school_id
    );
  }
  await notify(recipients.map((row) => row.id).filter((id) => id !== user.id), {
    category: "operations",
    title: `School resource: ${row.title}`,
    body: `${row.subtitle || "Resource"} · ${row.body?.slice(0, 180) || "Open for details"}`,
    link: `/admin?tab=resources&resource=${encodeURIComponent(row.id)}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "school_resource.notify", row.id, {
    audience,
    recipients: recipients.length,
  });
  revalidatePath("/admin");
  redirect(`/admin?tab=resources&resource=${encodeURIComponent(row.id)}&notified=${recipients.length}`);
}
