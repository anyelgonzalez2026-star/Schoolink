"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { canUseStudent, metaOf, verifiedGuardianIds, type FamilyApp, type FamilyRow } from "@/app/(app)/(member)/connect/families/family-data";


const RECORD_TYPES = ["call", "email", "meeting", "note"];
const CHANNELS = ["phone", "email", "in_app", "in_person"];
const DIRECTIONS = ["outgoing", "incoming", "internal"];
const ENGAGEMENT_TYPES = ["workshop", "volunteer", "meeting", "event", "support"];
const FREQUENCIES = ["immediate", "daily", "weekly"];
const LANGUAGES = ["English", "Spanish", "French", "Arabic", "Chinese", "Other"];

function text(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

async function requireStaffSchool() {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can manage family communication.");
  return user as SessionUser & { school_id: string };
}

async function loadRow(app: FamilyApp, id: string, schoolId: string): Promise<FamilyRow | undefined> {
  return one<FamilyRow>(
    "SELECT id, school_id, app, owner_id, title, subtitle, body, status, meta FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, app, schoolId
  );
}

function canManage(user: SessionUser & { school_id: string }, row: FamilyRow): boolean {
  return isSchoolAdmin(user) || row.owner_id === user.id;
}

function tabFor(app: FamilyApp): string {
  return app === "comm_record" ? "records" : app === "family_engagement" ? "engagement" : "preferences";
}

function labelFor(app: FamilyApp): string {
  return app === "comm_record" ? "communication record" : app === "family_engagement" ? "family engagement" : "message preference";
}

function auditPrefix(app: FamilyApp): string {
  return app === "comm_record" ? "comm_record" : app === "family_engagement" ? "family_engagement" : "message_preference";
}

async function insertRecord(app: FamilyApp, user: SessionUser & { school_id: string }, values: {
  title: string; subtitle: string; body: string; meta: Record<string, unknown>; status: string;
}): Promise<string> {
  const id = uid(app === "comm_record" ? "comm_" : app === "family_engagement" ? "engage_" : "pref_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, app, user.id, values.title, values.subtitle, values.body, values.status, "private", JSON.stringify(values.meta), now(), now());
  return id;
}

async function updateRecord(app: FamilyApp, row: FamilyRow, values: {
  title: string; subtitle: string; body: string; meta: Record<string, unknown>; status?: string;
}): Promise<void> {
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, status = COALESCE(?, status), meta = ?, updated_at = ? WHERE id = ? AND app = ?")
    .run(values.title, values.subtitle, values.body, values.status || null, JSON.stringify(values.meta), now(), row.id, app);
}

// ---------------------------------------------------------------- Communication records

export async function saveCommRecord(formData: FormData) {
  const user = await requireStaffSchool();
  const recordId = text(formData.get("record_id"), 120);
  const studentId = text(formData.get("student_id"), 120);
  const title = text(formData.get("title"), 160);
  const body = text(formData.get("body"), 6000);
  const type = RECORD_TYPES.includes(text(formData.get("type"), 20)) ? text(formData.get("type"), 20) : "note";
  const channel = CHANNELS.includes(text(formData.get("channel"), 20)) ? text(formData.get("channel"), 20) : "in_app";
  const direction = DIRECTIONS.includes(text(formData.get("direction"), 20)) ? text(formData.get("direction"), 20) : "outgoing";
  if (!studentId || !title || !body) redirect("/connect/families?tab=records&error=A+student%2C+subject+and+summary+are+required");
  if (!await canUseStudent(user, studentId)) throw new Error("You can only record communication for a student you teach.");
  const guardianId = text(formData.get("guardian_id"), 120);
  const guardians = await verifiedGuardianIds(studentId, user.school_id);
  const guardian = guardians.includes(guardianId) ? guardianId : guardians[0] || "";
  const occurredAt = text(formData.get("occurred_at"), 30) || now();
  const followUpAt = text(formData.get("follow_up_at"), 30);
  const sharedWithFamily = formData.get("shared_with_family") === "on" || formData.get("shared_with_family") === "1";
  if (recordId) {
    const row = await loadRow("comm_record", recordId, user.school_id);
    if (!row) throw new Error("Communication record not found.");
    if (!canManage(user, row)) throw new Error("You can only edit your own communication record.");
    const meta = { ...metaOf(row), student_id: studentId, guardian_id: guardian, channel, direction, occurred_at: occurredAt, follow_up_at: followUpAt || null, shared_with_family: sharedWithFamily };
    await updateRecord("comm_record", row, { title, subtitle: type, body, meta });
    await logAudit(user.id, user.school_id, "comm_record.edit", row.id, { type, channel });
    revalidatePath("/connect/families");
    redirect(`/connect/families?tab=records&record=${row.id}&saved=edited`);
  }
  const id = await insertRecord("comm_record", user, {
    title, subtitle: type, body, status: "logged",
    meta: { student_id: studentId, guardian_id: guardian, channel, direction, occurred_at: occurredAt, follow_up_at: followUpAt || null, shared_with_family: sharedWithFamily, pinned: false, shared_with: [], notified_at: null },
  });
  await logAudit(user.id, user.school_id, "comm_record.create", id, { studentId, type, channel });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=records&record=${id}&saved=created`);
}

// ---------------------------------------------------------------- Family engagement

export async function saveFamilyEngagement(formData: FormData) {
  const user = await requireStaffSchool();
  const recordId = text(formData.get("record_id"), 120);
  const studentId = text(formData.get("student_id"), 120);
  const title = text(formData.get("title"), 160);
  const body = text(formData.get("body"), 6000);
  const type = ENGAGEMENT_TYPES.includes(text(formData.get("type"), 20)) ? text(formData.get("type"), 20) : "event";
  const eventDate = text(formData.get("event_date"), 30) || now();
  const hours = Math.max(0, Math.min(999, Number(formData.get("hours") || 0)));
  const outcome = text(formData.get("outcome"), 600);
  if (!studentId || !title || !body) redirect("/connect/families?tab=engagement&error=A+student%2C+title+and+description+are+required");
  if (!await canUseStudent(user, studentId)) throw new Error("You can only record engagement for a student you teach.");
  const guardianId = text(formData.get("guardian_id"), 120);
  const guardians = await verifiedGuardianIds(studentId, user.school_id);
  const guardian = guardians.includes(guardianId) ? guardianId : guardians[0] || "";
  const sharedWithFamily = formData.get("shared_with_family") === "on" || formData.get("shared_with_family") === "1";
  if (recordId) {
    const row = await loadRow("family_engagement", recordId, user.school_id);
    if (!row) throw new Error("Family engagement record not found.");
    if (!canManage(user, row)) throw new Error("You can only edit your own engagement record.");
    const meta = { ...metaOf(row), student_id: studentId, guardian_id: guardian, event_date: eventDate, hours, outcome, shared_with_family: sharedWithFamily };
    await updateRecord("family_engagement", row, { title, subtitle: type, body, meta });
    await logAudit(user.id, user.school_id, "family_engagement.edit", row.id, { type, eventDate });
    revalidatePath("/connect/families");
    redirect(`/connect/families?tab=engagement&record=${row.id}&saved=edited`);
  }
  const id = await insertRecord("family_engagement", user, {
    title, subtitle: type, body, status: "planned",
    meta: { student_id: studentId, guardian_id: guardian, event_date: eventDate, hours, outcome, shared_with_family: sharedWithFamily, pinned: false, shared_with: [], notified_at: null },
  });
  await logAudit(user.id, user.school_id, "family_engagement.create", id, { studentId, type });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=engagement&record=${id}&saved=created`);
}

// ---------------------------------------------------------------- Message preferences

export async function saveMessagePreference(formData: FormData) {
  const user = await requireStaffSchool();
  const recordId = text(formData.get("record_id"), 120);
  const studentId = text(formData.get("student_id"), 120);
  const channel = CHANNELS.includes(text(formData.get("channel"), 20)) ? text(formData.get("channel"), 20) : "in_app";
  const frequency = FREQUENCIES.includes(text(formData.get("frequency"), 20)) ? text(formData.get("frequency"), 20) : "immediate";
  const language = LANGUAGES.includes(text(formData.get("language"), 30)) ? text(formData.get("language"), 30) : "English";
  const quietHours = text(formData.get("quiet_hours"), 60);
  const notes = text(formData.get("notes"), 1200);
  if (!studentId) redirect("/connect/families?tab=preferences&error=Choose+a+student");
  if (!await canUseStudent(user, studentId)) throw new Error("You can only set preferences for a student you teach.");
  const guardianId = text(formData.get("guardian_id"), 120);
  const guardians = await verifiedGuardianIds(studentId, user.school_id);
  const guardian = guardians.includes(guardianId) ? guardianId : guardians[0] || "";
  const sharedWithFamily = formData.get("shared_with_family") === "on" || formData.get("shared_with_family") === "1";
  const student = await one<{ name: string }>("SELECT name FROM users WHERE id = ? AND school_id = ?", studentId, user.school_id);
  const title = `${student?.name || "Student"} family preferences`;
  let row = recordId ? await loadRow("message_preference", recordId, user.school_id) : undefined;
  if (!row) {
    row = await one<FamilyRow>(
      "SELECT id, school_id, app, owner_id, title, subtitle, body, status, meta FROM records WHERE app = 'message_preference' AND school_id = ? AND meta::jsonb->>'student_id' = ? AND status <> 'archived' ORDER BY updated_at DESC LIMIT 1",
      user.school_id, studentId
    );
  }
  if (row && !canManage(user, row)) throw new Error("You can only edit your own preference record.");
  const meta = { ...(row ? metaOf(row) : {}), student_id: studentId, guardian_id: guardian, preferred_channel: channel, frequency, language, quiet_hours: quietHours, notes, shared_with_family: sharedWithFamily };
  if (row) {
    await updateRecord("message_preference", row, { title, subtitle: channel, body: notes, meta });
    await logAudit(user.id, user.school_id, "message_preference.edit", row.id, { channel, frequency, language });
    revalidatePath("/connect/families");
    redirect(`/connect/families?tab=preferences&record=${row.id}&saved=edited`);
  }
  const id = await insertRecord("message_preference", user, {
    title, subtitle: channel, body: notes, status: "active",
    meta: { ...meta, pinned: false, shared_with: [], notified_at: null },
  });
  await logAudit(user.id, user.school_id, "message_preference.create", id, { studentId, channel, frequency });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=preferences&record=${id}&saved=created`);
}

// ---------------------------------------------------------------- Shared operations

async function requireManagedRow(app: FamilyApp, formData: FormData) {
  const user = await requireStaffSchool();
  const recordId = text(formData.get("record_id"), 120);
  const row = await loadRow(app, recordId, user.school_id);
  if (!row) throw new Error(`This ${labelFor(app)} was not found in your school.`);
  if (!canManage(user, row)) throw new Error(`You can only change your own ${labelFor(app)}.`);
  return { user, row };
}

async function shareRow(app: FamilyApp, formData: FormData) {
  const { user, row } = await requireManagedRow(app, formData);
  const targetId = text(formData.get("target_user_id"), 120);
  if (!targetId || targetId === user.id) redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&error=Choose+another+staff+member`);
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent'",
    targetId, user.school_id
  );
  if (!target) throw new Error("That staff member is not active in your school.");
  const meta = metaOf(row);
  const shared = unique([...(Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : []), target.id]);
  meta.shared_with = shared;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?")
    .run(JSON.stringify(meta), now(), row.id, app, user.school_id);
  await notify([target.id], {
    category: "family",
    title: `Shared ${labelFor(app)}`,
    body: `${user.name}: ${row.title}`,
    link: `/connect/families?tab=${tabFor(app)}&record=${row.id}`,
  });
  await logAudit(user.id, user.school_id, `${auditPrefix(app)}.share`, row.id, { target: target.id });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&saved=shared`);
}

async function notifyRow(app: FamilyApp, formData: FormData) {
  const { user, row } = await requireManagedRow(app, formData);
  const meta = metaOf(row);
  const studentId = String(meta.student_id || "");
  if (!studentId) throw new Error("This record has no linked student.");
  const guardians = await verifiedGuardianIds(studentId, user.school_id);
  if (!guardians.length) redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&error=No+verified+guardian+is+linked`);
  const delivered = guardians.length;
  await notify(guardians, {
    category: "family",
    title: `${labelFor(app) === "message preference" ? "Message preferences" : labelFor(app) === "family engagement" ? "Family engagement" : "Family communication"}: ${row.title}`,
    body: app === "comm_record" ? String(row.body || "").slice(0, 220) : app === "family_engagement" ? `Planned ${row.subtitle || "activity"} for your child.` : `Your family contact preferences were recorded.`,
    link: "/connect/families",
    priority: app === "comm_record" ? "high" : "normal",
  });
  meta.notified_at = now();
  meta.notified_count = delivered;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?")
    .run(JSON.stringify(meta), now(), row.id, app, user.school_id);
  await logAudit(user.id, user.school_id, `${auditPrefix(app)}.notify`, row.id, { guardians: delivered });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&saved=notified`);
}

async function reviewRow(app: FamilyApp, formData: FormData) {
  const { user, row } = await requireManagedRow(app, formData);
  const note = text(formData.get("review_note"), 1200);
  const meta = metaOf(row);
  meta.reviewed_by = user.id;
  meta.reviewed_at = now();
  meta.review_note = note;
  const nextStatus = app === "message_preference" ? "confirmed" : "reviewed";
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?")
    .run(nextStatus, JSON.stringify(meta), now(), row.id, app, user.school_id);
  await logAudit(user.id, user.school_id, `${auditPrefix(app)}.review`, row.id, { status: nextStatus });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&saved=reviewed`);
}

async function organizeRow(app: FamilyApp, formData: FormData) {
  const { user, row } = await requireManagedRow(app, formData);
  const meta = metaOf(row);
  meta.pinned = !meta.pinned;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?")
    .run(JSON.stringify(meta), now(), row.id, app, user.school_id);
  await logAudit(user.id, user.school_id, `${auditPrefix(app)}.organize`, row.id, { pinned: meta.pinned === true });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&saved=organized`);
}

async function archiveRow(app: FamilyApp, formData: FormData) {
  const { user, row } = await requireManagedRow(app, formData);
  const restore = String(formData.get("restore") || "") === "1";
  const next = restore ? (app === "message_preference" ? "active" : app === "family_engagement" ? "planned" : "logged") : "archived";
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?")
    .run(next, now(), row.id, app, user.school_id);
  await logAudit(user.id, user.school_id, `${auditPrefix(app)}.${restore ? "restore" : "archive"}`, row.id, { status: next });
  revalidatePath("/connect/families");
  redirect(`/connect/families?tab=${tabFor(app)}&record=${row.id}&saved=${restore ? "restored" : "archived"}`);
}

export async function shareCommRecord(formData: FormData) { return shareRow("comm_record", formData); }
export async function notifyCommRecord(formData: FormData) { return notifyRow("comm_record", formData); }
export async function reviewCommRecord(formData: FormData) { return reviewRow("comm_record", formData); }
export async function organizeCommRecord(formData: FormData) { return organizeRow("comm_record", formData); }
export async function archiveCommRecord(formData: FormData) { return archiveRow("comm_record", formData); }

export async function shareFamilyEngagement(formData: FormData) { return shareRow("family_engagement", formData); }
export async function notifyFamilyEngagement(formData: FormData) { return notifyRow("family_engagement", formData); }
export async function reviewFamilyEngagement(formData: FormData) { return reviewRow("family_engagement", formData); }
export async function organizeFamilyEngagement(formData: FormData) { return organizeRow("family_engagement", formData); }
export async function archiveFamilyEngagement(formData: FormData) { return archiveRow("family_engagement", formData); }

export async function shareMessagePreference(formData: FormData) { return shareRow("message_preference", formData); }
export async function notifyMessagePreference(formData: FormData) { return notifyRow("message_preference", formData); }
export async function reviewMessagePreference(formData: FormData) { return reviewRow("message_preference", formData); }
export async function organizeMessagePreference(formData: FormData) { return organizeRow("message_preference", formData); }
export async function archiveMessagePreference(formData: FormData) { return archiveRow("message_preference", formData); }

