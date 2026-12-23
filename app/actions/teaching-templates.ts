"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, run, uid, now } from "@/lib/db";
import { isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  TEACHING_TEMPLATE_APP,
  canManageTemplate,
  templateCategory,
  templateKind,
  templateMeta,
  templateStatus,
  templateTags,
  type TeachingTemplateRow,
} from "@/lib/teaching-templates";

function text(value: FormDataEntryValue | null, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function lines(value: FormDataEntryValue | null): string[] {
  return text(value, 8000).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 40);
}

function requireStaff(user: SessionUser): string {
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") {
    throw new Error("Teaching templates are available to school staff only.");
  }
  return user.school_id;
}

async function templateFor(user: SessionUser, id: string): Promise<TeachingTemplateRow> {
  const row = await one<TeachingTemplateRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, TEACHING_TEMPLATE_APP, user.school_id
  );
  if (!row) throw new Error("Teaching template not found in your school.");
  return row;
}

async function validStaffIds(user: SessionUser, values: FormDataEntryValue[]): Promise<string[]> {
  const ids = [...new Set(values.map(String).filter(Boolean))].slice(0, 40);
  if (!ids.length || !user.school_id) return [];
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin')
       AND id IN (${ids.map(() => "?").join(",")})`,
    user.school_id, ...ids
  );
  return rows.map((row) => row.id);
}

function back(message: string, kind: "saved" | "error" = "saved", id = ""): never {
  const params = new URLSearchParams({ [`template_${kind}`]: message });
  if (id) params.set("template", id);
  redirect(`/teacher-tools/templates?${params.toString()}`);
}

function canPublish(status: string): boolean {
  return status === "published" || status === "active";
}

export async function createTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = text(formData.get("title"), 160);
  const body = text(formData.get("description"), 5000);
  if (!title) back("Add a template title", "error");
  if (!body) back("Add a template description", "error");
  const kind = templateKind(formData.get("kind"));
  const category = templateCategory(formData.get("category"));
  const tags = templateTags(formData.get("tags"));
  const id = uid("template_");
  const stamp = now();
  const meta = {
    kind,
    category,
    tags,
    pinned: false,
    shared_with: [],
    objectives: text(formData.get("objectives"), 4000),
    standards: text(formData.get("standards"), 2000),
    materials: text(formData.get("materials"), 3000),
    differentiation: text(formData.get("differentiation"), 3000),
    assessment: text(formData.get("assessment"), 3000),
    feedback_text: text(formData.get("feedback_text"), 3000),
    items: lines(formData.get("items")),
    review_note: "",
    updated_by: user.id,
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, TEACHING_TEMPLATE_APP, user.id, title, kind, body,
    "draft", "private", JSON.stringify(meta), stamp, stamp
  );
  await logAudit(user.id, schoolId, "teacher_template.library.create", id, { kind, category, tags });
  revalidatePath("/teacher-tools/templates");
  revalidatePath("/teacher-tools");
  back("draft created", "saved", id);
}

export async function updateTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = text(formData.get("template_id"), 80);
  const rec = await templateFor(user, id);
  if (!canManageTemplate(user, rec)) back("Only the owner or a school administrator can edit this template", "error", id);
  const previous = templateMeta(rec.meta);
  const title = text(formData.get("title"), 160);
  const body = text(formData.get("description"), 5000);
  if (!title) back("Add a template title", "error", id);
  if (!body) back("Add a template description", "error", id);
  const category = templateCategory(formData.get("category"));
  const tags = templateTags(formData.get("tags"));
  const returning = canPublish(rec.status);
  const meta = {
    ...previous,
    category,
    tags,
    ...(returning ? { shared_with: [] } : {}),
    objectives: text(formData.get("objectives"), 4000),
    standards: text(formData.get("standards"), 2000),
    materials: text(formData.get("materials"), 3000),
    differentiation: text(formData.get("differentiation"), 3000),
    assessment: text(formData.get("assessment"), 3000),
    feedback_text: text(formData.get("feedback_text"), 3000),
    items: lines(formData.get("items")),
    updated_by: user.id,
    ...(returning ? { published_at: null, review_note: "" } : {}),
  };
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
    title, templateKind(previous.kind), body, returning ? "draft" : rec.status,
    returning ? "private" : rec.visibility, JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, rec.school_id, "teacher_template.library.update", id, {
    previous_title: rec.title,
    category,
    tags,
    returned_to_draft: returning,
  });
  revalidatePath("/teacher-tools/templates");
  revalidatePath("/teacher-tools");
  back(returning ? "updated and returned to draft for review" : "updated", "saved", id);
}

export async function organizeTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = text(formData.get("template_id"), 80);
  const rec = await templateFor(user, id);
  if (!canManageTemplate(user, rec)) back("Only the owner or a school administrator can organize this template", "error", id);
  const meta = templateMeta(rec.meta);
  const pinned = !meta.pinned;
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ ...meta, pinned, updated_by: user.id }), now(), id
  );
  await logAudit(user.id, rec.school_id, pinned ? "teacher_template.library.pin" : "teacher_template.library.unpin", id, {});
  revalidatePath("/teacher-tools/templates");
  back(pinned ? "pinned" : "unpinned", "saved", id);
}

export async function shareTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = text(formData.get("template_id"), 80);
  const rec = await templateFor(user, id);
  if (!canManageTemplate(user, rec)) back("Only the owner or a school administrator can share this template", "error", id);
  if (!canPublish(rec.status)) back("Publish the template before sharing it", "error", id);
  const audience = String(formData.get("audience") || "private") === "school" ? "school" : "private";
  const shared = audience === "school" ? [] : await validStaffIds(user, formData.getAll("shared_with"));
  const meta = { ...templateMeta(rec.meta), shared_with: shared, updated_by: user.id };
  await run(
    "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
    audience, JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, rec.school_id, "teacher_template.library.share", id, {
    audience,
    shared_with: shared.length,
  });
  revalidatePath("/teacher-tools/templates");
  back(audience === "school" ? "shared with all school staff" : `shared with ${shared.length} staff member${shared.length === 1 ? "" : "s"}`, "saved", id);
}

export async function reviewTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = text(formData.get("template_id"), 80);
  const rec = await templateFor(user, id);
  if (!canManageTemplate(user, rec)) back("Only the owner or a school administrator can review this template", "error", id);
  const status = templateStatus(formData.get("status"));
  const note = text(formData.get("review_note"), 2000);
  if (status === "active") back("Choose draft, reviewed, published or archived", "error", id);
  const keepShared = canPublish(status);
  const meta = {
    ...templateMeta(rec.meta),
    shared_with: keepShared ? templateMeta(rec.meta).shared_with || [] : [],
    review_note: note,
    reviewed_by: user.id,
    reviewed_at: now(),
    published_at: keepShared ? now() : null,
    updated_by: user.id,
  };
  await run(
    "UPDATE records SET status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
    status, keepShared ? rec.visibility : "private", JSON.stringify(meta), now(), id
  );
  await logAudit(user.id, rec.school_id, "teacher_template.library.review", id, {
    previous_status: rec.status,
    status,
    note: note.slice(0, 300),
  });
  revalidatePath("/teacher-tools/templates");
  revalidatePath("/teacher-tools");
  back(`review saved as ${status}`, "saved", id);
}

export async function notifyTeachingTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = text(formData.get("template_id"), 80);
  const rec = await templateFor(user, id);
  if (!canManageTemplate(user, rec)) back("Only the owner or a school administrator can notify staff", "error", id);
  if (!canPublish(rec.status)) back("Publish the template before notifying staff", "error", id);
  const meta = templateMeta(rec.meta);
  let recipients: string[] = [];
  if (rec.visibility === "school") {
    const rows = await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active'
         AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin')`,
      rec.school_id
    );
    recipients = rows.map((row) => row.id);
  } else {
    recipients = meta.shared_with || [];
  }
  recipients = [...new Set(recipients.filter((recipient) => recipient !== user.id))];
  if (!recipients.length) back("Share the template with staff before notifying them", "error", id);
  await notify(recipients, {
    category: "teacher_tools",
    title: `Teaching template: ${rec.title}`,
    body: `${templateCategory(meta.category)} · ${text(rec.body, 160)}`,
    link: `/teacher-tools/templates?template=${encodeURIComponent(rec.id)}`,
    priority: "normal",
  });
  await logAudit(user.id, rec.school_id, "teacher_template.library.notify", id, {
    audience: rec.visibility,
    recipients: recipients.length,
  });
  revalidatePath("/teacher-tools/templates");
  back(`notification sent to ${recipients.length} staff member${recipients.length === 1 ? "" : "s"}`, "saved", id);
}
