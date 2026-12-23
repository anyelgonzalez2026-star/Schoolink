"use server";

import { checkbox, cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import {
  canManageAssessRecord,
  canReviewAssess,
  isAssessStaff,
  parseAssessMeta,
  assessStringList,
  assessTopicByKey,
  type AssessRecord,
  type AssessTopic,
} from "@/lib/assess-wave13";

const clean = (value: unknown, max = 2000) => cleanText(value, max);

const bool = checkbox;

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function workspacePath(topic: string, extra = ""): string {
  return `/assess/testing?topic=${encodeURIComponent(topic)}${extra}`;
}

function fail(topic: string, message: string): never {
  redirect(workspacePath(topic, `&error=${encodeURIComponent(message)}`));
}

function requireStaff(user: SessionUser): string {
  if (!isAssessStaff(user) || !user.school_id) {
    throw new Error("The assessment workspace requires a staff account in a school.");
  }
  return user.school_id;
}

async function classAllowed(user: SessionUser, classId: string, schoolId: string): Promise<boolean> {
  if (!classId) return true;
  const cls = await one<{ id: string; school_id: string }>("SELECT id, school_id FROM classes WHERE id = ? AND archived = 0", classId);
  if (!cls || cls.school_id !== schoolId) return false;
  if (isSchoolAdmin(user)) return true;
  return canAccessClass(user, classId);
}

function readFields(topic: AssessTopic, formData: FormData): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  for (const field of topic.fields) {
    const raw = formData.get(field.name);
    if (field.type === "checkbox") {
      meta[field.name] = bool(raw);
      continue;
    }
    if (field.type === "select") {
      const value = clean(raw, 60);
      const allowed = field.options?.some((option) => option.value === value);
      meta[field.name] = allowed ? value : field.options?.[0]?.value ?? "";
      continue;
    }
    if (field.type === "number") {
      meta[field.name] = numberIn(raw, 0, 100000, 0);
      continue;
    }
    meta[field.name] = clean(raw, field.type === "textarea" ? 4000 : 400);
  }
  return meta;
}

async function recordFor(user: SessionUser, topic: AssessTopic, id: string): Promise<AssessRecord> {
  const record = await one<AssessRecord>(
    "SELECT id, school_id, owner_id, app, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ?",
    id,
    topic.app
  );
  if (!record) fail(topic.key, "That assessment record was not found.");
  if (!user.school_id || record.school_id !== user.school_id) fail(topic.key, "That record belongs to another school.");
  return record;
}

async function staffRecipients(user: SessionUser, value: unknown): Promise<string[]> {
  const schoolId = requireStaff(user);
  const ids = String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, 40);
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin')
       AND id IN (${placeholders})`,
    schoolId,
    ...ids
  );
  return rows.map((row) => row.id);
}

async function verifiedShared(user: SessionUser, record: AssessRecord): Promise<string[]> {
  const ids = assessStringList(parseAssessMeta(record.meta).shared_with).slice(0, 60);
  if (!ids.length || !user.school_id) return [];
  const marks = ids.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${marks})`,
    user.school_id,
    ...ids
  );
  return rows.map((row) => row.id);
}

export async function createAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title.");
  const meta = readFields(topic, formData);
  const missing = topic.fields.find((field) => field.required && field.name !== "class_id" && !String(meta[field.name] ?? "").trim());
  if (missing) fail(topic.key, `Add ${missing.label.toLowerCase()}.`);
  if (topic.fields.some((field) => field.name === "class_id" && field.required)) {
    const classId = String(meta.class_id || "");
    if (!classId) fail(topic.key, "Choose a class.");
    if (!(await classAllowed(user, classId, schoolId))) fail(topic.key, "That class is outside your access.");
  }
  const stamp = now();
  const id = uid("asr_");
  const recordMeta = {
    ...meta,
    pinned: false,
    favorite: false,
    archived: false,
    labels: [],
    shared_with: [],
    review: null,
    created_by: user.id,
    created_at: stamp,
    updated_at: stamp,
  };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, topic.app, user.id, title, topic.label, clean(meta.notes, 4000) || null, "active", "private", JSON.stringify(recordMeta), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `assess.${topic.key}.create`, id, JSON.stringify({ topic: topic.key }), stamp],
    },
  ]);
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=created&record=${id}`));
}

export async function editAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  const schoolId = requireStaff(user);
  const recordId = clean(formData.get("record_id"), 80);
  const record = await recordFor(user, topic, recordId);
  if (!canManageAssessRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can edit this record.");
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title.");
  const next = readFields(topic, formData);
  const missing = topic.fields.find((field) => field.required && field.name !== "class_id" && !String(next[field.name] ?? "").trim());
  if (missing) fail(topic.key, `Add ${missing.label.toLowerCase()}.`);
  if (topic.fields.some((field) => field.name === "class_id" && field.required)) {
    const classId = String(next.class_id || "");
    if (!(await classAllowed(user, classId, schoolId))) fail(topic.key, "That class is outside your access.");
  }
  const meta = { ...parseAssessMeta(record.meta), ...next, updated_by: user.id, updated_at: now() };
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, clean(next.notes, 4000) || record.body, JSON.stringify(meta), stamp, recordId, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `assess.${topic.key}.update`, recordId, JSON.stringify({ topic: topic.key }), stamp],
    },
  ]);
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=updated&record=${recordId}`));
}

export async function organizeAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  requireStaff(user);
  const recordId = clean(formData.get("record_id"), 80);
  const record = await recordFor(user, topic, recordId);
  if (!canManageAssessRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can organize this record.");
  const mode = clean(formData.get("mode"), 20);
  const meta = { ...parseAssessMeta(record.meta) };
  if (mode === "pin") meta.pinned = true;
  else if (mode === "unpin") meta.pinned = false;
  else if (mode === "favorite") meta.favorite = true;
  else if (mode === "unfavorite") meta.favorite = false;
  else if (mode === "archive") meta.archived = true;
  else if (mode === "restore") meta.archived = false;
  else fail(topic.key, "Choose a valid organize action.");
  const stamp = now();
  meta.updated_at = stamp;
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(meta), stamp, recordId, record.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `assess.${topic.key}.organize`, recordId, JSON.stringify({ mode }), stamp],
    },
  ]);
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=organized&record=${recordId}`));
}

export async function shareAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  const schoolId = requireStaff(user);
  const recordId = clean(formData.get("record_id"), 80);
  const record = await recordFor(user, topic, recordId);
  if (!canManageAssessRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can share this record.");
  const audience = clean(formData.get("audience"), 20);
  if (!["staff", "class", "school", "self"].includes(audience)) fail(topic.key, "Choose a valid audience.");
  if (audience === "school" && !isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can share with the whole school.");
  const requestedIds = audience === "staff" ? await staffRecipients(user, formData.get("staff_ids")) : [];
  if (audience === "staff" && !requestedIds.length) fail(topic.key, "Choose at least one valid staff member from your school.");
  let classId = "";
  if (audience === "class") {
    classId = clean(formData.get("class_id"), 80);
    if (!classId) fail(topic.key, "Choose a class to share with.");
    if (!(await classAllowed(user, classId, schoolId))) fail(topic.key, "That class is outside your access.");
  }
  const meta = { ...parseAssessMeta(record.meta) };
  const shared = new Set(assessStringList(meta.shared_with));
  for (const id of requestedIds) shared.add(id);
  meta.shared_with = [...shared];
  if (audience === "class") meta.shared_class = classId;
  meta.updated_at = now();
  const visibility = audience === "staff" ? "staff" : audience === "class" ? "class" : audience === "school" ? "school" : "private";
  await batch([
    {
      sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [visibility, JSON.stringify(meta), now(), recordId, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `assess.${topic.key}.share`, recordId, JSON.stringify({ audience, recipients: requestedIds.length }), now()],
    },
  ]);
  const recipients = audience === "staff" ? requestedIds : audience === "school" ? [] : [];
  if (recipients.length) {
    await notify(recipients, {
      category: "assessment",
      title: `Assessment shared: ${record.title}`,
      body: clean(formData.get("message"), 300) || `${user.name} shared an assessment record with you.`,
      link: `/assess/testing?topic=${topic.key}&record=${recordId}`,
    });
  }
  if (audience === "class") {
    await notifyClass(classId, {
      category: "assessment",
      title: `Assessment shared: ${record.title}`,
      body: clean(formData.get("message"), 300) || `${user.name} shared an assessment record with your class.`,
      link: `/assess/testing?topic=${topic.key}`,
    }, user.id);
  }
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=shared&record=${recordId}`));
}

export async function notifyAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  requireStaff(user);
  const recordId = clean(formData.get("record_id"), 80);
  const record = await recordFor(user, topic, recordId);
  if (!canManageAssessRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can notify about this record.");
  const audience = clean(formData.get("audience"), 20);
  const message = clean(formData.get("message"), 300) || "Assessment record updated.";
  let recipients: string[] = [];
  if (audience === "shared") {
    recipients = await verifiedShared(user, record);
    if (!recipients.length) fail(topic.key, "This record is not shared with anyone yet.");
  } else if (audience === "class") {
    const classId = clean(formData.get("class_id"), 80) || String(parseAssessMeta(record.meta).class_id || "");
    if (!classId) fail(topic.key, "Choose a class to notify.");
    if (!(await classAllowed(user, classId, record.school_id || ""))) fail(topic.key, "That class is outside your access.");
    await notifyClass(classId, { category: "assessment", title: `Assessment update: ${record.title}`, body: message, link: `/assess/testing?topic=${topic.key}&record=${recordId}` }, user.id);
    recipients = [];
  } else if (audience === "school") {
    if (!isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can notify the whole school.");
    recipients = (await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent'",
      record.school_id
    )).map((row) => row.id).filter((id) => id !== user.id);
  } else if (audience === "self") {
    recipients = [user.id];
  } else {
    fail(topic.key, "Choose a valid notify audience.");
  }
  if (recipients.length) {
    await notify(recipients, {
      category: "assessment",
      title: `Assessment update: ${record.title}`,
      body: message,
      link: `/assess/testing?topic=${topic.key}&record=${recordId}`,
    });
  }
  await batch([{
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), record.school_id, user.id, `assess.${topic.key}.notify`, recordId, JSON.stringify({ audience, recipients: recipients.length }), now()],
  }]);
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=notified&record=${recordId}`));
}

export async function reviewAssessRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = assessTopicByKey(clean(formData.get("topic"), 30));
  requireStaff(user);
  if (!canReviewAssess(user)) fail(topic.key, "Only a school administrator can review assessment records.");
  const recordId = clean(formData.get("record_id"), 80);
  const record = await recordFor(user, topic, recordId);
  const decision = clean(formData.get("decision"), 20);
  if (!["approved", "needs_work", "rejected"].includes(decision)) fail(topic.key, "Choose a valid review decision.");
  const note = clean(formData.get("note"), 1000);
  const meta = { ...parseAssessMeta(record.meta), review: { status: decision, note, by: user.id, at: now() }, updated_at: now() };
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(meta), stamp, recordId, record.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `assess.${topic.key}.review`, recordId, JSON.stringify({ decision, note }), stamp],
    },
  ]);
  if (record.owner_id !== user.id) {
    await notify([record.owner_id], {
      category: "assessment",
      title: `Assessment review: ${record.title}`,
      body: `${decision === "approved" ? "Approved" : "Changes requested"}${note ? ` — ${note}` : ""}`,
      link: `/assess/testing?topic=${topic.key}&record=${recordId}`,
    });
  }
  revalidatePath("/assess/testing");
  redirect(workspacePath(topic.key, `&saved=reviewed&record=${recordId}`));
}

