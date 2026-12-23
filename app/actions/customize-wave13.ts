"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { CUSTOMIZE_KINDS, CUSTOMIZE_KIND_KEYS, type CustomizeKind } from "@/lib/customize-wave13";

type Rec = {
  id: string; school_id: string | null; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null;
};
type Meta = {
  audience?: string; scope?: string; labels?: string[]; pinned?: boolean; shared_with?: string[];
  review?: { status?: string; note?: string; by?: string; at?: string };
  version?: number; notified?: number;
};

const KIND_KEYS = CUSTOMIZE_KIND_KEYS;

function text(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}
function textList(value: unknown, max = 12): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(",");
  return Array.from(new Set(raw.map((v) => text(v, 40)).filter(Boolean))).slice(0, max);
}
function metaOf(rec: Rec): Meta {
  try {
    const parsed = JSON.parse(rec.meta || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Meta) : {};
  } catch { return {}; }
}
function requireKind(value: unknown): CustomizeKind {
  const kind = text(value, 40) as CustomizeKind;
  if (!KIND_KEYS.includes(kind)) throw new Error("Unknown customization type.");
  return kind;
}
function requireSchool(user: SessionUser): string {
  if (!user.school_id || user.role === "district_admin") throw new Error("A school account is required.");
  return user.school_id;
}
function authorizeWrite(user: SessionUser, kind: CustomizeKind): string {
  const schoolId = requireSchool(user);
  if (!isStaff(user) || user.role === "parent" || user.role === "student") throw new Error("Staff access is required.");
  if (CUSTOMIZE_KINDS[kind].adminOnly && !isSchoolAdmin(user)) throw new Error("Only a school administrator can change this resource.");
  return schoolId;
}
async function record(id: string): Promise<Rec | undefined> {
  if (!id) return undefined;
  return await one<Rec>("SELECT * FROM records WHERE id = ?", id);
}
async function scopedRecord(user: SessionUser, id: string): Promise<Rec> {
  const rec = await record(id);
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Record not found in your school.");
  return rec;
}
async function staffMember(schoolId: string, userId: string) {
  if (!userId) return undefined;
  return await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    userId, schoolId
  );
}
async function notifyStaff(schoolId: string, input: { title: string; body: string; link: string }, except?: string) {
  const staff = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal','teacher','counselor')", schoolId
  );
  const ids = staff.map((row) => row.id).filter((id) => id !== except);
  if (ids.length) await notify(ids, { category: "customize", priority: "normal", ...input });
}

/* --------------------------------- Save --------------------------------- */

export async function saveCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  const id = text(formData.get("id"), 80);
  const title = text(formData.get("title"), 160);
  const summary = text(formData.get("summary"), 300);
  const body = text(formData.get("body"), 4000);
  const audience = text(formData.get("audience"), 80) || "school";
  const visibility = ["private", "school", "inter_school", "public"].includes(text(formData.get("visibility"), 20))
    ? text(formData.get("visibility"), 20) : "school";
  if (title.length < 3) redirect(`${CUSTOMIZE_KINDS[kind].link}&error=Enter+a+title`);

  if (id) {
    const rec = await scopedRecord(user, id);
    if (rec.app !== kind) throw new Error("Record type mismatch.");
    if (!isSchoolAdmin(user) && rec.owner_id !== user.id) throw new Error("You can only edit your own records.");
    const meta = metaOf(rec);
    await run(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      title, summary, body, visibility,
      JSON.stringify({ ...meta, audience, version: (meta.version || 0) + 1, updated_by_name: user.name }),
      now(), rec.id, schoolId
    );
    await logAudit(user.id, schoolId, "customize.wave13.edit", rec.id, { kind, title });
    revalidatePath("/customize/management");
    redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=edit`);
  }

  const newId = uid("cz13_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, kind, user.id, title, summary, body, "draft", visibility,
    JSON.stringify({ audience, scope: "school", labels: [], pinned: false, shared_with: [], version: 1 }),
    now(), now()
  );
  await logAudit(user.id, schoolId, "customize.wave13.create", newId, { kind, title });
  revalidatePath("/customize/management");
  redirect(`/customize/management/${newId}?saved=create`);
}

/* ------------------------------- Organize -------------------------------- */

export async function organizeCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  const rec = await scopedRecord(user, text(formData.get("id"), 80));
  if (rec.app !== kind) throw new Error("Record type mismatch.");
  const meta = metaOf(rec);
  const labels = textList(formData.get("labels"));
  const pinned = formData.get("pinned") === "on";
  const audience = text(formData.get("audience"), 80) || meta.audience || "school";
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, labels, pinned, audience }), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.wave13.organize", rec.id, { kind, labels, pinned });
  revalidatePath(`/customize/management/${rec.id}`);
  redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=organize`);
}

/* ------------------------------- Sharing --------------------------------- */

export async function shareCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  const rec = await scopedRecord(user, text(formData.get("id"), 80));
  if (rec.app !== kind) throw new Error("Record type mismatch.");
  const recipient = await staffMember(schoolId, text(formData.get("recipient_id"), 80));
  if (!recipient) redirect(`/customize/management/${rec.id}?error=Choose+an+active+staff+member`);
  const meta = metaOf(rec);
  const shared = Array.from(new Set([...(meta.shared_with || []), recipient.id])).slice(0, 100);
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, shared_with: shared }), now(), rec.id, schoolId);
  await notify([recipient.id], {
    category: "customize", priority: "normal",
    title: `Shared: ${rec.title}`, body: `${user.name} shared a ${CUSTOMIZE_KINDS[kind].label} record with you.`,
    link: `/customize/management/${rec.id}`,
  });
  await logAudit(user.id, schoolId, "customize.wave13.share", rec.id, { kind, recipient: recipient.id });
  revalidatePath(`/customize/management/${rec.id}`);
  redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=share`);
}

/* ------------------------------ Notify ----------------------------------- */

export async function notifyCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  const rec = await scopedRecord(user, text(formData.get("id"), 80));
  if (rec.app !== kind) throw new Error("Record type mismatch.");
  const recipientId = text(formData.get("recipient_id"), 80);
  const note = text(formData.get("note"), 300);
  const meta = metaOf(rec);
  if (recipientId) {
    const recipient = await staffMember(schoolId, recipientId);
    if (!recipient) redirect(`/customize/management/${rec.id}?error=Choose+an+active+staff+member`);
    await notify([recipient.id], {
      category: "customize", priority: "normal",
      title: `Update: ${rec.title}`, body: note || `${user.name} sent an update about ${CUSTOMIZE_KINDS[kind].label}.`,
      link: `/customize/management/${rec.id}`,
    });
  } else {
    await notifyStaff(schoolId, {
      title: `Update: ${rec.title}`, body: note || `${user.name} sent an update about ${CUSTOMIZE_KINDS[kind].label}.`,
      link: `/customize/management/${rec.id}`,
    }, user.id);
  }
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, notified: (meta.notified || 0) + 1 }), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.wave13.notify", rec.id, { kind, recipient: recipientId || "school" });
  revalidatePath(`/customize/management/${rec.id}`);
  redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=notify`);
}

/* ------------------------------- Review ---------------------------------- */

export async function reviewCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can review.");
  const rec = await scopedRecord(user, text(formData.get("id"), 80));
  if (rec.app !== kind) throw new Error("Record type mismatch.");
  const status = text(formData.get("review_status"), 20) === "approved" ? "approved" : "changes_requested";
  const note = text(formData.get("review_note"), 300);
  const meta = metaOf(rec);
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    status, JSON.stringify({ ...meta, review: { status, note, by: user.name, at: now() } }), now(), rec.id, schoolId);
  await notify([rec.owner_id], {
    category: "customize", priority: "normal",
    title: `Review: ${rec.title}`, body: `${user.name} marked this record ${status.replace("_", " ")}.`,
    link: `/customize/management/${rec.id}`,
  });
  await logAudit(user.id, schoolId, "customize.wave13.review", rec.id, { kind, status });
  revalidatePath(`/customize/management/${rec.id}`);
  redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=review`);
}

/* ------------------------------- Archive --------------------------------- */

export async function archiveCustomizeRecord(formData: FormData) {
  const user = await requireUser();
  const kind = requireKind(formData.get("kind"));
  const schoolId = authorizeWrite(user, kind);
  const rec = await scopedRecord(user, text(formData.get("id"), 80));
  if (!isSchoolAdmin(user) && rec.owner_id !== user.id) throw new Error("You can only archive your own records.");
  await run("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ? AND school_id = ?", now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.wave13.archive", rec.id, { kind });
  revalidatePath("/customize/management");
  redirect(`${CUSTOMIZE_KINDS[kind].link}&saved=archive`);
}
