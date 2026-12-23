"use server";

import { checkbox, cleanText } from "@/lib/wave13-form";

import { redirect } from "next/navigation";
import { all, audit, batch, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  LEARNING_TOPICS,
  learningAudience,
  parseJsonObject,
  stringList,
  topicByKey,
  type LearningRecord,
} from "@/lib/student-learning-tools";

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

const clean = (value: unknown, max = 4000) => cleanText(value, max);

const bool = checkbox;

function rethrowRedirect(error: unknown): void {
  const digest = (error as { digest?: string } | null)?.digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) throw error;
}

function back(topicKey: string, params: Record<string, string> = {}): never {
  const query = new URLSearchParams({ topic: topicKey, ...params });
  redirect(`/learning-hub?${query.toString()}`);
}

function topicFrom(formData: FormData) {
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!LEARNING_TOPICS.some((item) => item.key === topic.key)) throw new Error("Unknown learning topic.");
  return topic;
}

async function classFor(user: SessionUser, classId: string) {
  if (!classId) return null;
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0",
    classId
  );
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  const membership = await one<{ role: string }>(
    "SELECT role FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'",
    cls.id, user.id
  );
  const allowed = cls.teacher_id === user.id || isSchoolAdmin(user) || !!membership;
  if (!allowed) throw new Error("You are not a member of that class.");
  return cls;
}

async function recordFor(user: SessionUser, topicKey: string, recordId: string) {
  const topic = topicByKey(topicKey);
  const record = await one<LearningRecord>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    recordId, topic.app, user.school_id || ""
  );
  if (!record) throw new Error("Record not found in your school.");
  const meta = parseJsonObject(record.meta);
  const canManage = record.owner_id === user.id || isSchoolAdmin(user);
  if (!canManage) throw new Error("Only the owner or a school administrator can change this record.");
  return { topic, record, meta };
}

async function staffIds(user: SessionUser, raw: string[]): Promise<string[]> {
  const ids = raw.filter((id) => /^[A-Za-z0-9_-]{2,80}$/.test(id)).slice(0, 30);
  if (!ids.length || !user.school_id) return [];
  const marks = ids.map(() => "?").join(",");
  const roles = STAFF_ROLES.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${marks}) AND role IN (${roles})`,
    user.school_id, ...ids, ...STAFF_ROLES
  );
  return rows.map((row) => row.id);
}

async function guardiansOf(studentId: string): Promise<string[]> {
  if (!studentId) return [];
  const rows = await all<{ id: string }>(
    `SELECT p.id FROM parent_links pl JOIN users p ON p.id = pl.parent_id AND p.status = 'active'
     WHERE pl.student_id = ? AND pl.status = 'verified'`,
    studentId
  );
  return rows.map((row) => row.id);
}

async function teachingTeam(classId: string, teacherId: string): Promise<string[]> {
  if (!classId) return [];
  const rows = await all<{ id: string }>(
    `SELECT ?::text AS id UNION SELECT user_id AS id FROM enrollments
     WHERE class_id = ? AND status = 'enrolled' AND role IN ('co_teacher','teacher')`,
    teacherId, classId
  );
  return [...new Set(rows.map((row) => row.id))];
}

async function notifyFor(user: SessionUser, _topicKey: string, record: LearningRecord) {
  const meta = parseJsonObject(record.meta);
  const recipients = new Set<string>([record.owner_id, ...(meta.shared_with || [])]);
  if (meta.class_id) {
    const cls = await one<{ teacher_id: string }>("SELECT teacher_id FROM classes WHERE id = ?", meta.class_id);
    if (cls) for (const id of await teachingTeam(meta.class_id, cls.teacher_id)) recipients.add(id);
  }
  if (meta.audience === "families" && meta.student_id) {
    for (const id of await guardiansOf(meta.student_id)) recipients.add(id);
  }
  if (record.school_id) {
    const admins = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal')",
      record.school_id
    );
    for (const row of admins) recipients.add(row.id);
  }
  recipients.delete(user.id);
  return [...recipients];
}

export async function createLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topic = topicFrom(formData);
  try {
    if (!user.school_id) throw new Error("A school membership is required.");
    const isStudent = user.role === "student";
    if (!isStudent && !STAFF_ROLES.includes(user.role)) throw new Error("Only students and staff can create learning records.");
    const classId = clean(formData.get("class_id"), 80);
    const cls = classId ? await classFor(user, classId) : null;
    const title = clean(formData.get("title"), 200);
    if (!title) throw new Error("A title is required.");
    const body = clean(formData.get("body"), 4000);
    const link = clean(formData.get("link"), 500);
    if (link && !/^https:\/\//.test(link)) throw new Error("Links must start with https://.");
    const audience = learningAudience(formData.get("audience"));
    if (isStudent && audience === "staff") throw new Error("Students can share with their class, their family or keep it private.");
    const studentId = isStudent ? user.id : clean(formData.get("student_id"), 80);
    const id = uid("learn_");
    const at = now();
    const meta = {
      class_id: cls?.id || "",
      student_id: studentId,
      audience,
      shared_with: [] as string[],
      labels: stringList(formData.get("labels")).slice(0, 8),
      pinned: bool(formData.get("pinned")),
      archived: false,
      link,
      review: null,
    };
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, user.school_id, topic.app, user.id, title, topic.label, body, "active", audience, JSON.stringify(meta), at, at
    );
    await audit(user.id, user.school_id, `learning.${topic.key}.create`, id, { title, class_id: cls?.id || "", audience });
    back(topic.key, { saved: `${topic.short} saved.` });
  } catch (error) {
    rethrowRedirect(error);
    back(topic.key, { error: error instanceof Error ? error.message : "Could not save the record." });
  }
}

export async function editLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    const { topic, record, meta } = await recordFor(user, topicKey, clean(formData.get("record_id"), 80));
    const title = clean(formData.get("title"), 200);
    if (!title) throw new Error("A title is required.");
    const body = clean(formData.get("body"), 4000);
    const link = clean(formData.get("link"), 500);
    if (link && !/^https:\/\//.test(link)) throw new Error("Links must start with https://.");
    const audience = learningAudience(formData.get("audience"));
    meta.audience = audience;
    meta.link = link;
    if (formData.has("labels")) meta.labels = stringList(formData.get("labels")).slice(0, 8);
    await run(
      "UPDATE records SET title = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      title, body, audience, JSON.stringify(meta), now(), record.id, user.school_id || ""
    );
    await audit(user.id, user.school_id, `learning.${topic.key}.edit`, record.id, { title });
    back(topic.key, { saved: `${topic.short} updated.` });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not update the record." });
  }
}

export async function organizeLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    const { topic, record, meta } = await recordFor(user, topicKey, clean(formData.get("record_id"), 80));
    const mode = clean(formData.get("mode"), 20);
    if (mode === "pin") meta.pinned = true;
    else if (mode === "unpin") meta.pinned = false;
    else if (mode === "archive") meta.archived = true;
    else if (mode === "restore") meta.archived = false;
    else if (mode !== "labels") throw new Error("Unknown organize action.");
    if (formData.has("labels")) meta.labels = stringList(formData.get("labels")).slice(0, 8);
    await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), record.id, user.school_id || "");
    await audit(user.id, user.school_id, `learning.${topic.key}.organize`, record.id, { mode, labels: meta.labels || [] });
    back(topic.key, { saved: "Record organized." });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not organize the record." });
  }
}

export async function shareLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    const { topic, record, meta } = await recordFor(user, topicKey, clean(formData.get("record_id"), 80));
    const audience = learningAudience(formData.get("audience"));
    const staff = await staffIds(user, stringList(formData.get("staff_ids")));
    meta.audience = audience;
    meta.shared_with = staff;
    await run("UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", audience, JSON.stringify(meta), now(), record.id, user.school_id || "");
    await audit(user.id, user.school_id, `learning.${topic.key}.share`, record.id, { audience, staff });
    back(topic.key, { saved: staff.length ? `Shared with ${staff.length} staff member(s).` : "Sharing updated." });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not share the record." });
  }
}

export async function notifyLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    const { topic, record, meta } = await recordFor(user, topicKey, clean(formData.get("record_id"), 80));
    const message = clean(formData.get("message"), 300) || `${topic.label} updated.`;
    const recipients = await notifyFor(user, topic.key, record);
    if (!recipients.length) throw new Error("There is nobody to notify yet. Share the record first.");
    await notify(recipients, {
      category: "learning",
      title: `${topic.label}: ${record.title}`,
      body: message,
      link: `/learning-hub?topic=${topic.key}&record=${record.id}`,
    });
    meta.notified_at = now();
    await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), record.id, user.school_id || "");
    await audit(user.id, user.school_id, `learning.${topic.key}.notify`, record.id, { recipients: recipients.length, message });
    back(topic.key, { saved: `Notified ${recipients.length} person(s).` });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not send the notice." });
  }
}

export async function reviewLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    if (!STAFF_ROLES.includes(user.role)) throw new Error("Only staff can review a learning record.");
    const topic = topicByKey(topicKey);
    const record = await one<LearningRecord>(
      "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
      clean(formData.get("record_id"), 80), topic.app, user.school_id || ""
    );
    if (!record) throw new Error("Record not found in your school.");
    const meta = parseJsonObject(record.meta);
    const allowed = record.owner_id === user.id || isSchoolAdmin(user) || meta.audience === "staff" || (meta.shared_with || []).includes(user.id);
    if (!allowed) throw new Error("This record has not been shared with you for review.");
    if (record.owner_id === user.id) throw new Error("Ask another staff member to review your own record.");
    const decision = clean(formData.get("decision"), 30);
    if (!["approved", "needs_work", "seen"].includes(decision)) throw new Error("Choose a valid review decision.");
    const note = clean(formData.get("note"), 500);
    meta.review = { status: decision, note, by: user.id, at: now() };
    await run(
      "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      decision === "needs_work" ? "needs_work" : "active", JSON.stringify(meta), now(), record.id, user.school_id || ""
    );
    await audit(user.id, user.school_id, `learning.${topic.key}.review`, record.id, { decision, note });
    await notify([record.owner_id].filter((id) => id && id !== user.id), {
      category: "learning",
      title: `${topic.label} reviewed: ${record.title}`,
      body: note || `Decision: ${decision.replace("_", " ")}`,
      link: `/learning-hub?topic=${topic.key}&record=${record.id}`,
    });
    back(topic.key, { saved: "Review saved." });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not save the review." });
  }
}

export async function duplicateLearningRecordAction(formData: FormData) {
  const user = await requireUser();
  const topicKey = clean(formData.get("topic"), 40);
  try {
    const { topic, record, meta } = await recordFor(user, topicKey, clean(formData.get("record_id"), 80));
    const id = uid("learn_");
    const at = now();
    await batch([{
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, record.school_id, topic.app, user.id, `${record.title} copy`, record.subtitle, record.body, "active", record.visibility, JSON.stringify({ ...meta, review: null, archived: false, pinned: false }), at, at],
    }]);
    await audit(user.id, user.school_id, `learning.${topic.key}.duplicate`, id, { from: record.id });
    back(topic.key, { saved: "Record duplicated." });
  } catch (error) {
    rethrowRedirect(error);
    back(topicByKey(topicKey).key, { error: error instanceof Error ? error.message : "Could not duplicate the record." });
  }
}
