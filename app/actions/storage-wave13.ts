"use server";

import { cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, audit, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  parseStorageMeta,
  storageStrings,
  storageTopic,
  type StorageTopic,
} from "@/lib/storage-wave13";

type RecordRow = {
  id: string;
  school_id: string | null;
  owner_id: string;
  app: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

const clean = (value: unknown, max = 2000) => cleanText(value, max);

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function dateValue(value: unknown): string {
  const raw = clean(value, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function pathFor(topic: StorageTopic, recordId: string, key: "saved" | "error", message: string): string {
  return `/drive/storage?topic=${topic.key}&record=${recordId}&${key}=${encodeURIComponent(message.slice(0, 160))}`;
}

function fail(topic: StorageTopic, recordId: string, message: string): never {
  redirect(pathFor(topic, recordId, "error", message));
}

function requireStorageUser(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (!STAFF_ROLES.includes(user.role)) throw new Error("Only school staff can manage storage.");
  if (user.role === "district_admin") throw new Error("District administrators do not manage school storage.");
  return user.school_id;
}

function requireVerb(topic: StorageTopic, verb: string, recordId: string) {
  if (!topic.verbs.includes(verb as StorageTopic["verbs"][number])) {
    throw new Error(`This storage area does not support ${verb}.`);
  }
  return recordId;
}

async function recordFor(user: SessionUser, rawId: unknown, topic: StorageTopic, manage: boolean): Promise<RecordRow> {
  const schoolId = requireStorageUser(user);
  const id = clean(rawId, 80);
  if (!id) fail(topic, "", "Choose a storage record.");
  const record = await one<RecordRow>(
    "SELECT id, school_id, owner_id, app, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ?",
    id,
    topic.app
  );
  if (!record) fail(topic, "", "That storage record was not found.");
  if (record.school_id !== schoolId) fail(topic, "", "That record belongs to another school.");
  if (manage && record.owner_id !== user.id && !isSchoolAdmin(user)) {
    fail(topic, id, "Only the owner or a school administrator can change this record.");
  }
  if (!manage && record.owner_id !== user.id && !isSchoolAdmin(user)) {
    const meta = parseStorageMeta(record.meta);
    if (!storageStrings(meta.shared_with).includes(user.id)) {
      fail(topic, "", "That record is not shared with you.");
    }
  }
  return record;
}

function fieldsFrom(topic: StorageTopic, formData: FormData, existing: Record<string, unknown>): Record<string, unknown> {
  const meta: Record<string, unknown> = { ...existing };
  for (const field of topic.fields) {
    const raw = formData.get(field.name);
    if (field.type === "number") {
      meta[field.name] = numberIn(raw, 0, 1000000, Number(field.fallback || 0));
    } else if (field.type === "date") {
      meta[field.name] = dateValue(raw);
    } else {
      const value = clean(raw, field.type === "textarea" ? 4000 : 300);
      meta[field.name] = value || field.fallback || "";
    }
  }
  return meta;
}

async function staffRecipients(user: SessionUser, value: unknown): Promise<string[]> {
  const ids = String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, 40);
  if (!ids.length || !user.school_id) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${placeholders})`,
    user.school_id,
    ...ids
  );
  return rows.map((row) => row.id);
}

export async function storageCreate(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStorageUser(user);
  const topic = storageTopic(formData.get("topic"));
  if (!topic.verbs.includes("create")) fail(topic, "", "This storage area does not create records.");
  if (topic.adminOnly && !isSchoolAdmin(user)) fail(topic, "", "Only a school administrator can create this record.");
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic, "", "Add a title for the storage record.");
  const body = clean(formData.get("body"), 4000);
  const meta = fieldsFrom(topic, formData, {});
  const id = uid(`st13_${topic.key}_`);
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    schoolId,
    topic.app,
    user.id,
    title,
    topic.label,
    body || null,
    "active",
    "school",
    JSON.stringify(meta),
    now(),
    now()
  );
  await audit(user.id, schoolId, `${topic.audit}.create`, id, { title, school_id: schoolId });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, id, "saved", "Record created."));
}

export async function storageEdit(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "edit", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic, record.id, "The title cannot be empty.");
  const body = clean(formData.get("body"), 4000);
  const meta = fieldsFrom(topic, formData, parseStorageMeta(record.meta));
  await run(
    "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND app = ?",
    title,
    body || null,
    JSON.stringify(meta),
    now(),
    record.id,
    topic.app
  );
  await audit(user.id, record.school_id, `${topic.audit}.edit`, record.id, { title });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Changes saved."));
}

export async function storageOrganize(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "organize", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const meta = parseStorageMeta(record.meta);
  const pinned = formData.get("pinned") === "on" || formData.get("pinned") === "1";
  const labels = clean(formData.get("labels"), 300)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);
  meta.pinned = pinned;
  meta.labels = labels;
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), record.id);
  await audit(user.id, record.school_id, `${topic.audit}.organize`, record.id, { pinned, labels });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Record organized."));
}

export async function storageShare(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "share", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const recipients = await staffRecipients(user, formData.get("staff_ids"));
  const classId = clean(formData.get("class_id"), 80);
  let classMembers: string[] = [];
  if (classId) {
    const cls = await one<{ id: string }>("SELECT id FROM classes WHERE id = ? AND school_id = ?", classId, record.school_id);
    if (!cls) fail(topic, record.id, "That class is not in your school.");
    const rows = await all<{ id: string }>(
      `SELECT u.id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?
       UNION SELECT c.teacher_id FROM classes c WHERE c.id = ? AND c.school_id = ?`,
      classId, record.school_id, classId, record.school_id
    );
    classMembers = rows.map((row) => row.id);
  }
  const shared = [...new Set([...recipients, ...classMembers])];
  if (!shared.length) fail(topic, record.id, "Choose at least one person or a class.");
  const meta = parseStorageMeta(record.meta);
  meta.shared_with = shared;
  meta.shared_class = classId || null;
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), record.id);
  await audit(user.id, record.school_id, `${topic.audit}.share`, record.id, { shared_with: shared, class_id: classId });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Sharing saved."));
}

export async function storageNotify(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "notify", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const meta = parseStorageMeta(record.meta);
  const audience = clean(formData.get("audience"), 20) || "shared";
  let recipients: string[] = [];
  if (audience === "self") recipients = [user.id];
  else if (audience === "shared") recipients = storageStrings(meta.shared_with);
  else if (audience === "school" && isSchoolAdmin(user) && record.school_id) {
    const rows = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", record.school_id);
    recipients = rows.map((row) => row.id);
  }
  if (!recipients.length) fail(topic, record.id, "This record has no recipients yet. Share it first.");
  const message = clean(formData.get("message"), 300) || `Storage record ${record.title} was updated.`;
  await notify(recipients, {
    category: "storage",
    title: `Storage update: ${record.title}`,
    body: message,
    link: `/drive/storage?topic=${topic.key}&record=${record.id}`,
  });
  await audit(user.id, record.school_id, `${topic.audit}.notify`, record.id, { audience, recipients: recipients.length });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Notice sent."));
}

export async function storageReview(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "review", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const decision = clean(formData.get("decision"), 30);
  if (decision !== "approved" && decision !== "changes_requested") {
    fail(topic, record.id, "Choose a valid review decision.");
  }
  const note = clean(formData.get("note"), 500);
  const meta = parseStorageMeta(record.meta);
  meta.review = {
    status: decision,
    note,
    reviewer_id: user.id,
    reviewer_name: user.name,
    at: now(),
  };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), record.id);
  await audit(user.id, record.school_id, `${topic.audit}.review`, record.id, { decision, note });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Review saved."));
}

export async function storageClearError(formData: FormData) {
  await requireUser();
  const topic = storageTopic(formData.get("topic"));
  const recordId = clean(formData.get("record_id"), 80);
  redirect(`/drive/storage?topic=${topic.key}${recordId ? `&record=${recordId}` : ""}`);
}

export async function storageHistoryNote(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "history", "");
  const record = await recordFor(user, formData.get("record_id"), topic, true);
  const note = clean(formData.get("note"), 500) || "History checkpoint";
  await audit(user.id, record.school_id, `${topic.audit}.history`, record.id, { note, at: now() });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "History entry added."));
}

export async function storageReportNote(formData: FormData) {
  const user = await requireUser();
  const topic = storageTopic(formData.get("topic"));
  requireVerb(topic, "report", "");
  const record = await recordFor(user, formData.get("record_id"), topic, false);
  const note = clean(formData.get("note"), 500) || "Report generated";
  await audit(user.id, record.school_id, `${topic.audit}.report`, record.id, { note });
  revalidatePath("/drive/storage");
  redirect(pathFor(topic, record.id, "saved", "Report recorded."));
}

