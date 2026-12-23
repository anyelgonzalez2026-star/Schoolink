"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, run, uid, now } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  FAMILY_UPDATE_CATEGORIES,
  familyCategory,
  familyPriority,
  parseFamilyMeta,
  type FamilyUpdateRow,
} from "@/lib/family-updates";

type ClassRow = { id: string; school_id: string; teacher_id: string; name: string };

function text(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function back(message: string, kind: "saved" | "error" = "saved", updateId = ""): never {
  const params = new URLSearchParams({ tab: "family", [`family_${kind}`]: message });
  if (updateId) params.set("family_update", updateId);
  redirect(`/connect?${params.toString()}`);
}

async function classForStaff(user: SessionUser, classId: string): Promise<ClassRow> {
  const cls = await one<ClassRow>("SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?", classId);
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  if (isSchoolAdmin(user) || cls.teacher_id === user.id) return cls;
  const co = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'",
    classId, user.id
  );
  if (co) return cls;
  throw new Error("You can only post to a class you teach or co-teach.");
}

async function recordFor(user: SessionUser, id: string): Promise<FamilyUpdateRow> {
  const rec = await one<FamilyUpdateRow>(
    "SELECT * FROM records WHERE id = ? AND app = 'family_update' AND school_id = ?",
    id, user.school_id
  );
  if (!rec) throw new Error("Family update not found.");
  return rec;
}

function canManage(user: SessionUser, rec: FamilyUpdateRow): boolean {
  return rec.owner_id === user.id || isSchoolAdmin(user);
}

async function audienceGuard(user: SessionUser, audience: string, classId: string): Promise<ClassRow | null> {
  if (!isStaff(user)) throw new Error("Only school staff can publish family updates.");
  if (audience === "school") {
    if (!isSchoolAdmin(user)) throw new Error("Only a principal or administrator can post to the whole school.");
    return null;
  }
  if (!classId) throw new Error("Choose a class.");
  return classForStaff(user, classId);
}

async function familyRecipients(schoolId: string, classId: string | null): Promise<string[]> {
  if (!classId) {
    const rows = await all<{ id: string }>(
      `SELECT DISTINCT pl.parent_id AS id
         FROM parent_links pl JOIN users u ON u.id = pl.parent_id
        WHERE u.school_id = ? AND u.role = 'parent' AND u.status = 'active' AND pl.status = 'verified'`,
      schoolId
    );
    return rows.map((r) => r.id);
  }
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id
       FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
      WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     UNION
     SELECT c.teacher_id AS id FROM classes c WHERE c.id = ?
     UNION
     SELECT e.user_id AS id FROM enrollments e WHERE e.class_id = ? AND e.role = 'co_teacher'`,
    classId, classId, classId
  );
  return rows.map((r) => r.id);
}

export async function createFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const title = text(formData.get("title"), 180);
  const body = text(formData.get("body"), 8000);
  const category = familyCategory(formData.get("category"));
  const audience = String(formData.get("audience") || "class") === "school" ? "school" : "class";
  const classId = text(formData.get("class_id"), 80);
  const priority = familyPriority(formData.get("priority"));
  const requireAck = formData.get("require_ack") ? 1 : 0;
  if (!title || !body) back("Add a title and message", "error");
  const cls = await audienceGuard(user, audience, classId);
  if (!(FAMILY_UPDATE_CATEGORIES as readonly string[]).includes(category)) back("Choose a valid category", "error");
  const id = uid("rec_");
  const stamp = now();
  const meta = {
    class_id: cls?.id || null,
    class_name: cls?.name || null,
    category,
    priority,
    pinned: false,
    require_ack: !!requireAck,
    published_at: null,
    notified_at: null,
    updated_by: user.id,
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.school_id, "family_update", user.id, title, category, body, "draft",
    audience, JSON.stringify(meta), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "family_update.create", id, { category, audience, classId: cls?.id || null });
  revalidatePath("/connect");
  back("draft", "saved", id);
}

export async function editFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can edit this update", "error", id);
  const current = parseFamilyMeta(rec.meta);
  const title = text(formData.get("title"), 180) || rec.title;
  const body = text(formData.get("body"), 8000);
  const category = familyCategory(formData.get("category"));
  const priority = familyPriority(formData.get("priority"));
  const requireAck = formData.get("require_ack") ? 1 : 0;
  if (!body) back("Write the family update", "error", id);
  const needsReview = rec.status === "published";
  const meta = {
    ...current, category, priority, require_ack: !!requireAck, updated_by: user.id,
    ...(needsReview ? { published_at: null, notified_at: null } : {}),
  };
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?",
    title, category, body, needsReview ? "draft" : rec.status, JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, user.school_id, "family_update.update", id, { title: title !== rec.title, returned_to_draft: needsReview });
  revalidatePath("/connect");
  back("updated", "saved", id);
}

export async function publishFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const confirmed = String(formData.get("confirmed") || "") === "1";
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can publish this update", "error", id);
  if (!confirmed) back("Confirm that you reviewed this update before publishing", "error", id);
  if (rec.status === "archived") back("Restore the update before publishing it", "error", id);
  const meta = { ...parseFamilyMeta(rec.meta), published_at: now(), updated_by: user.id };
  await run("UPDATE records SET status = 'published', meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "family_update.review.publish", id, { audience: rec.visibility });
  revalidatePath("/connect");
  back("published", "saved", id);
}

export async function pinFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can organize this update", "error", id);
  const meta = parseFamilyMeta(rec.meta);
  const pinned = !meta.pinned;
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...meta, pinned }), now(), id);
  await logAudit(user.id, user.school_id, pinned ? "family_update.organize.pin" : "family_update.organize.unpin", id, {});
  revalidatePath("/connect");
  back(pinned ? "pinned" : "unpinned", "saved", id);
}

export async function archiveFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can archive this update", "error", id);
  const restore = rec.status === "archived";
  const meta = { ...parseFamilyMeta(rec.meta), pinned: restore ? parseFamilyMeta(rec.meta).pinned : false, updated_by: user.id };
  await run(
    "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?",
    restore ? "draft" : "archived", JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, user.school_id, restore ? "family_update.organize.restore" : "family_update.organize.archive", id, {});
  revalidatePath("/connect");
  back(restore ? "restored" : "archived", "saved", id);
}

export async function shareFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const audience = String(formData.get("audience") || "class") === "school" ? "school" : "class";
  const classId = text(formData.get("class_id"), 80);
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can share this update", "error", id);
  const cls = await audienceGuard(user, audience, classId);
  const needsReview = rec.status === "published";
  const meta = {
    ...parseFamilyMeta(rec.meta),
    class_id: cls?.id || null,
    class_name: cls?.name || null,
    notified_at: null,
    ...(needsReview ? { published_at: null } : {}),
    updated_by: user.id,
  };
  await run(
    "UPDATE records SET visibility = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?",
    audience, needsReview ? "draft" : rec.status, JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, user.school_id, "family_update.share", id, { audience, classId: cls?.id || null, returned_to_draft: needsReview });
  revalidatePath("/connect");
  back("shared", "saved", id);
}

export async function notifyFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const rec = await recordFor(user, id);
  if (!canManage(user, rec)) back("Only the author or a school administrator can send this update", "error", id);
  if (rec.status !== "published") back("Publish the update before notifying families", "error", id);
  const meta = parseFamilyMeta(rec.meta);
  const recipients = (await familyRecipients(user.school_id, meta.class_id || null)).filter((id) => id !== user.id);
  if (!recipients.length) back("No verified guardians are linked to this audience yet", "error", id);
  await notify(recipients, {
    category: "announcements",
    title: `Family update: ${rec.title}`,
    body: (rec.body || "").slice(0, 160),
    link: `/connect?tab=family&family_update=${encodeURIComponent(id)}`,
    priority: familyPriority(meta.priority),
  });
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ ...meta, notified_at: now(), updated_by: user.id }), now(), id
  );
  await logAudit(user.id, user.school_id, "family_update.notify", id, { recipients: recipients.length });
  revalidatePath("/connect");
  back(`notification sent to ${recipients.length} recipient${recipients.length === 1 ? "" : "s"}`, "saved", id);
}

export async function acknowledgeFamilyUpdate(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const id = text(formData.get("update_id"), 80);
  const rec = await recordFor(user, id);
  const meta = parseFamilyMeta(rec.meta);
  if (!meta.require_ack) back("This update does not ask for acknowledgement", "error", id);
  if (rec.status !== "published") back("This update is not published", "error", id);
  const allowed = await one(
    `SELECT 1 FROM parent_links pl WHERE pl.parent_id = ? AND pl.status = 'verified'
     AND (? = '' OR pl.student_id IN (SELECT user_id FROM enrollments WHERE class_id = ? AND role = 'student'))`,
    user.id, meta.class_id || "", meta.class_id || ""
  );
  if (!allowed) throw new Error("Only a verified guardian for this audience can acknowledge the update.");
  const existing = await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = ?", id, user.id);
  if (!existing) {
    await run(
      "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)",
      uid("resp_"), id, user.id, JSON.stringify({ name: user.name, acknowledged_at: now() }), now()
    );
    await logAudit(user.id, user.school_id, "family_update.acknowledge", id, {});
  }
  revalidatePath("/connect");
  back("acknowledged", "saved", id);
}

