"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { canAccessClass, isDistrictAdmin, isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  canManageAnalyticsRecord,
  parseJsonObject,
  rangeValue,
  stringList,
  topicByKey,
  type AnalyticsRecord,
  type TopicDef,
} from "@/lib/analytics-tools";

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function bool(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

function workspacePath(topic: string, extra = ""): string {
  return `/analytics/workspace?topic=${encodeURIComponent(topic)}${extra}`;
}

function fail(topic: string, message: string): never {
  redirect(workspacePath(topic, `&error=${encodeURIComponent(message)}`));
}

function requireAnalyticsUser(user: SessionUser): void {
  if (!isStaff(user) && !isDistrictAdmin(user)) {
    throw new Error("Analytics workspace access requires a staff or district account.");
  }
}

async function classAllowed(user: SessionUser, classId: string): Promise<boolean> {
  if (!classId || !user.school_id) return false;
  const cls = await one<{ id: string; school_id: string }>("SELECT id, school_id FROM classes WHERE id = ? AND archived = 0", classId);
  if (!cls || cls.school_id !== user.school_id) return false;
  if (user.role === "admin" || user.role === "principal") return true;
  return canAccessClass(user, classId);
}

function readFields(topic: TopicDef, formData: FormData): Record<string, unknown> {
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
    if (field.type === "class") {
      meta[field.name] = clean(raw, 80);
      continue;
    }
    meta[field.name] = clean(raw, field.type === "textarea" ? 4000 : 400);
  }
  if (topic.key === "classroom" || topic.key === "dashboard" || topic.key === "assessment" || topic.key === "engagement" || topic.key === "export") {
    meta.range = rangeValue(meta.range);
  }
  return meta;
}

async function recordFor(user: SessionUser, id: string, topic: TopicDef): Promise<AnalyticsRecord> {
  const record = await one<AnalyticsRecord>(
    "SELECT id, school_id, owner_id, app, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ?",
    id,
    topic.app
  );
  if (!record) fail(topic.key, "That saved analytics record was not found.");
  if (record.app !== topic.app) fail(topic.key, "That record is not part of this analytics area.");
  if (record.school_id !== null) {
    if (!user.school_id || record.school_id !== user.school_id) fail(topic.key, "That record belongs to another school.");
  } else {
    const meta = parseJsonObject(record.meta);
    if (!isDistrictAdmin(user) || String(meta.district_id || "") !== user.district_id) {
      fail(topic.key, "That district record is outside your district.");
    }
  }
  return record;
}

async function staffRecipients(user: SessionUser, value: unknown): Promise<string[]> {
  if (!user.school_id) return [];
  const ids = String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean).slice(0, 40);
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin')
     AND id IN (${placeholders})`,
    user.school_id,
    ...ids
  );
  return rows.map((row) => row.id);
}

async function classRecipients(user: SessionUser, classId: string): Promise<string[]> {
  if (!user.school_id || !(await classAllowed(user, classId))) return [];
  const rows = await all<{ id: string }>(
    `SELECT u.id FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?
     UNION
     SELECT pl.parent_id AS id FROM enrollments e
     JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
     JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
     WHERE e.class_id = ? AND e.role = 'student'
     UNION
     SELECT c.teacher_id AS id FROM classes c WHERE c.id = ? AND c.school_id = ?
     UNION
     SELECT e2.user_id AS id FROM enrollments e2 WHERE e2.class_id = ? AND e2.role IN ('co_teacher','teacher')`,
    classId, user.school_id, user.school_id, classId, classId, user.school_id, classId
  );
  return [...new Set(rows.map((row) => row.id))];
}

async function districtRecipients(user: SessionUser): Promise<string[]> {
  if (!user.district_id) return [];
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE role = 'district_admin' AND district_id = ? AND status = 'active'",
    user.district_id
  );
  return rows.map((row) => row.id);
}

async function recipientsFor(user: SessionUser, topic: TopicDef, record: AnalyticsRecord, audience: string): Promise<string[]> {
  const meta = parseJsonObject(record.meta);
  if (audience === "self") return [record.owner_id];
  if (audience === "shared") {
    const ids = stringList(meta.shared_with);
    return ids.length ? ids : [record.owner_id];
  }
  if (record.school_id === null) return districtRecipients(user);
  if (audience === "class") {
    const classId = String(meta.class_id || "");
    if (!classId) fail(topic.key, "This record has no class to notify.");
    const recipients = await classRecipients(user, classId);
    if (!recipients.length) fail(topic.key, "That class has no active recipients.");
    return recipients;
  }
  if (audience === "school") {
    if (!isSchoolAdmin(user) && record.owner_id !== user.id) fail(topic.key, "Only a school administrator can notify the whole school.");
    const rows = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", user.school_id);
    return rows.map((row) => row.id);
  }
  return [record.owner_id];
}

function audit(schoolId: string | null, actorId: string, action: string, target: string, meta: Record<string, unknown>) {
  return {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, actorId, action, target, JSON.stringify(meta), now()],
  };
}

export async function createAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic.canCreate) fail(topic.key, "This analytics area does not create records here.");
  if (topic.adminOnly && !isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can create a school dashboard.");
  if (topic.districtOnly && !isDistrictAdmin(user)) fail(topic.key, "Only a district administrator can create district analytics.");
  if (!topic.districtOnly && !isStaff(user)) fail(topic.key, "Only school staff can create this analytics record.");
  if (!topic.districtOnly && !user.school_id) fail(topic.key, "A school membership is required.");

  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title for the saved analytics record.");
  const meta = readFields(topic, formData);

  if (meta.class_id && !(await classAllowed(user, String(meta.class_id)))) {
    fail(topic.key, "Choose a class you are assigned to teach.");
  }
  if ((topic.key === "classroom" || topic.key === "assessment" || topic.key === "engagement") && !meta.class_id) {
    fail(topic.key, "Choose a class for this analytics record.");
  }

  if (topic.districtOnly) meta.district_id = user.district_id;
  meta.created_by_name = user.name;
  meta.pinned = false;
  meta.archived = false;
  meta.shared_with = [];
  meta.share_audience = "private";
  meta.review = null;

  const id = uid(`an_${topic.key}_`);
  const stamp = now();
  const schoolId = topic.districtOnly ? null : user.school_id;
  const body = clean(formData.get("notes") ?? formData.get("note"), 4000);
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, topic.app, user.id, title, topic.label, body || null, "active", "private", JSON.stringify(meta), stamp, stamp],
    },
    audit(schoolId, user.id, `analytics.${topic.key}.create`, id, { class_id: meta.class_id || null, range: meta.range || null }),
  ]);
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=created`));
}

export async function editAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  const id = clean(formData.get("record_id"), 80);
  if (!topic.canCreate) fail(topic.key, "This analytics area is edited from its own form.");
  const record = await recordFor(user, id, topic);
  if (!canManageAnalyticsRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can edit this record.");
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title for the saved analytics record.");
  const nextMeta = readFields(topic, formData);
  if (nextMeta.class_id && !(await classAllowed(user, String(nextMeta.class_id)))) {
    fail(topic.key, "Choose a class you are assigned to teach.");
  }
  const oldMeta = parseJsonObject(record.meta);
  const meta = { ...oldMeta, ...nextMeta, updated_at: now(), updated_by: user.id };
  const stamp = now();
  const body = clean(formData.get("notes") ?? formData.get("note"), 4000);
  await batch([
    {
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND app = ?",
      params: [title, topic.label, body || null, JSON.stringify(meta), stamp, id, topic.app],
    },
    audit(record.school_id, user.id, `analytics.${topic.key}.update`, id, { title }),
  ]);
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=updated`));
}

export async function organizeAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  const id = clean(formData.get("record_id"), 80);
  const mode = clean(formData.get("mode"), 20);
  const record = await recordFor(user, id, topic);
  if (!canManageAnalyticsRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can organize this record.");
  if (!["pin", "unpin", "archive", "restore", "favorite", "unfavorite"].includes(mode)) fail(topic.key, "Choose a valid organize action.");
  const meta = parseJsonObject(record.meta);
  if (mode === "pin") meta.pinned = true;
  if (mode === "unpin") meta.pinned = false;
  if (mode === "favorite") meta.favorite = true;
  if (mode === "unfavorite") meta.favorite = false;
  if (mode === "archive") meta.archived = true;
  if (mode === "restore") meta.archived = false;
  meta.organized_at = now();
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ?", params: [JSON.stringify(meta), now(), id, topic.app] },
    audit(record.school_id, user.id, `analytics.${topic.key}.organize`, id, { mode }),
  ]);
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=organized`));
}

export async function shareAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  const id = clean(formData.get("record_id"), 80);
  const audience = clean(formData.get("audience"), 20) || "staff";
  const message = clean(formData.get("message"), 500);
  const record = await recordFor(user, id, topic);
  if (!canManageAnalyticsRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can share this record.");

  let recipients: string[] = [];
  let visibility = "private";
  const meta = parseJsonObject(record.meta);
  if (audience === "staff") {
    recipients = await staffRecipients(user, formData.get("staff_ids"));
    if (!recipients.length) fail(topic.key, "Choose at least one school staff member to share with.");
    visibility = "staff";
  } else if (audience === "class") {
    const classId = clean(formData.get("class_id") || meta.class_id, 80);
    if (!classId || !(await classAllowed(user, classId))) fail(topic.key, "Choose a class you are assigned to teach.");
    recipients = await classRecipients(user, classId);
    if (!recipients.length) fail(topic.key, "That class has no active recipients.");
    visibility = "class";
    meta.class_id = classId;
  } else if (audience === "school") {
    if (!isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can share with the whole school.");
    const rows = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", user.school_id);
    recipients = rows.map((row) => row.id);
    visibility = "school";
  } else if (audience === "district") {
    if (!isDistrictAdmin(user)) fail(topic.key, "Only a district administrator can share across the district.");
    recipients = await districtRecipients(user);
    visibility = "district";
  } else {
    recipients = [record.owner_id];
    visibility = "private";
  }

  const nextMeta = {
    ...meta,
    shared_with: [...new Set([...stringList(meta.shared_with), ...recipients])],
    share_audience: audience,
    shared_at: now(),
    shared_by: user.id,
  };
  await notify(recipients.filter((recipient) => recipient !== user.id), {
    category: "reports",
    title: `Analytics shared: ${record.title}`,
    body: message || `${user.name} shared a saved analytics record with you.`,
    link: workspacePath(topic.key, `&record=${id}`),
    priority: "normal",
  });
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND app = ?", params: [visibility, JSON.stringify(nextMeta), now(), id, topic.app] },
    audit(record.school_id, user.id, `analytics.${topic.key}.share`, id, { audience, recipients: recipients.length }),
  ]);
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=shared`));
}

export async function notifyAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  const id = clean(formData.get("record_id"), 80);
  const audience = clean(formData.get("audience"), 20) || "shared";
  const message = clean(formData.get("message"), 800);
  const record = await recordFor(user, id, topic);
  if (!canManageAnalyticsRecord(user, record)) fail(topic.key, "Only the owner or a school administrator can notify about this record.");
  const recipients = await recipientsFor(user, topic, record, audience);
  if (!recipients.length) fail(topic.key, "No eligible recipients for that audience.");
  await notify(recipients.filter((recipient) => recipient !== user.id), {
    category: "reports",
    title: `Analytics update: ${record.title}`,
    body: message || `${user.name} shared an update on a saved analytics record.`,
    link: workspacePath(topic.key, `&record=${id}`),
    priority: "normal",
  });
  await batch([audit(record.school_id, user.id, `analytics.${topic.key}.notify`, id, { audience, recipients: recipients.length })]);
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=notified`));
}

export async function reviewAnalyticsRecord(formData: FormData) {
  const user = await requireUser();
  requireAnalyticsUser(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  const id = clean(formData.get("record_id"), 80);
  const decision = clean(formData.get("decision"), 20);
  const note = clean(formData.get("note"), 1000);
  const record = await recordFor(user, id, topic);
  if (record.school_id === null) {
    if (!isDistrictAdmin(user)) fail(topic.key, "Only a district administrator can review district analytics.");
  } else if (!isSchoolAdmin(user)) {
    fail(topic.key, "Only a school administrator can review this analytics record.");
  }
  if (!["approved", "needs_work"].includes(decision)) fail(topic.key, "Choose approved or needs work.");
  const meta = parseJsonObject(record.meta);
  const nextMeta = {
    ...meta,
    review: {
      status: decision,
      note,
      reviewer_id: user.id,
      reviewer_name: user.name,
      at: now(),
    },
  };
  await batch([
    { sql: "UPDATE records SET meta = ?, status = ?, updated_at = ? WHERE id = ? AND app = ?", params: [JSON.stringify(nextMeta), decision === "approved" ? "approved" : "active", now(), id, topic.app] },
    audit(record.school_id, user.id, `analytics.${topic.key}.review`, id, { decision, note }),
  ]);
  if (record.owner_id !== user.id) {
    await notify([record.owner_id], {
      category: "reports",
      title: `Analytics reviewed: ${record.title}`,
      body: `${user.name} marked the record ${decision === "approved" ? "approved" : "needs work"}.${note ? ` ${note}` : ""}`,
      link: workspacePath(topic.key, `&record=${id}`),
      priority: "normal",
    });
  }
  revalidatePath("/analytics/workspace");
  redirect(workspacePath(topic.key, `&record=${id}&saved=reviewed`));
}
