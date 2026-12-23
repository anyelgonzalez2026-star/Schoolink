"use server";

import { cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  canManageSchedRecord,
  nextOccurrences,
  parseSchedMeta,
  repeatRule,
  stringList,
  topicByKey,
  validTimezone,
  type SchedulingRecord,
  type SchedulingTopic,
} from "@/lib/scheduling-tools";

const PAGE = "/calendar/scheduling";

const clean = (value: unknown, max = 500) => cleanText(value, max);

function pageFor(topic: string, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ topic });
  for (const [key, value] of Object.entries(extra)) if (value) params.set(key, value);
  return `${PAGE}?${params.toString()}`;
}

function fail(topic: string, message: string): never {
  redirect(pageFor(topic, { error: message }));
}

function requireStaff(user: SessionUser): void {
  if (!isStaff(user) || !user.school_id) throw new Error("Scheduling workspace access requires an active school staff account.");
}

async function classFor(user: SessionUser, classId: string): Promise<{ id: string; name: string } | undefined> {
  if (!classId || !user.school_id) return undefined;
  if (!(user.role === "admin" || user.role === "principal") && !canAccessClass(user, classId)) return undefined;
  return one<{ id: string; name: string }>("SELECT id, name FROM classes WHERE id = ? AND school_id = ? AND archived = 0", classId, user.school_id);
}

async function recordFor(user: SessionUser, topic: SchedulingTopic, id: string): Promise<SchedulingRecord> {
  const record = await one<SchedulingRecord>("SELECT * FROM records WHERE id = ? AND app = ?", id, topic.app);
  if (!record) fail(topic.key, "That scheduling record was not found.");
  if (record.school_id !== user.school_id) fail(topic.key, "That record belongs to another school.");
  if (!canManageSchedRecord(user, record)) fail(topic.key, "Only the record owner or a school administrator can change it.");
  return record;
}

function readFields(formData: FormData): Record<string, unknown> {
  return {
    date: clean(formData.get("date"), 10),
    start_time: clean(formData.get("start_time"), 5),
    end_time: clean(formData.get("end_time"), 5),
    timezone: clean(formData.get("timezone"), 80),
    repeat: repeatRule(formData.get("repeat")),
    location: clean(formData.get("location"), 160),
  };
}

function validate(fields: Record<string, unknown>): string {
  const date = String(fields.date || "");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Use a date in YYYY-MM-DD format.";
  if (!validTimezone(String(fields.timezone || ""))) return "Choose a valid IANA time zone, for example Europe/London.";
  return "";
}

export async function createSchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  if (topic.adminOnly && !isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can add to this calendar.");
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title for the scheduling record.");
  const fields = readFields(formData);
  const problem = validate(fields);
  if (problem) fail(topic.key, problem);
  let classId = "";
  let className = "";
  if (topic.requiresClass) {
    classId = clean(formData.get("class_id"), 80);
    const cls = await classFor(user, classId);
    if (!cls) fail(topic.key, "Choose a class you are assigned to teach.");
    className = cls.name;
  }
  const audience = ["private", "staff", "school"].includes(String(formData.get("audience"))) ? String(formData.get("audience")) : "private";
  if (audience === "school" && !isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can publish to the whole school.");
  const id = uid(`sched_${topic.key}_`);
  const stamp = now();
  const meta = {
    ...fields,
    class_id: classId || undefined,
    class_name: className || undefined,
    labels: [],
    pinned: false,
    archived: false,
    shared_with: [],
    review: null,
    created_by_name: user.name,
    updated_by: user.id,
    next_dates: nextOccurrences(String(fields.repeat), String(fields.date)),
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.school_id, topic.app, user.id, title, topic.label, clean(formData.get("notes"), 5000) || null,
    "scheduled", audience, JSON.stringify(meta), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "calendar.sched.create", id, { topic: topic.key, classId: classId || null, repeat: fields.repeat });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: id, created: "1" }));
}

export async function editSchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  const record = await recordFor(user, topic, clean(formData.get("record_id"), 100));
  const title = clean(formData.get("title"), 180);
  if (!title) fail(topic.key, "Add a title for the scheduling record.");
  const fields = readFields(formData);
  const problem = validate(fields);
  if (problem) fail(topic.key, problem);
  const meta = parseSchedMeta(record.meta);
  let classId = meta.class_id || "";
  let className = meta.class_name || "";
  if (topic.requiresClass) {
    classId = clean(formData.get("class_id"), 80) || classId;
    const cls = await classFor(user, classId);
    if (!cls) fail(topic.key, "Choose a class you are assigned to teach.");
    className = cls.name;
  }
  const merged = {
    ...meta,
    ...fields,
    class_id: classId || undefined,
    class_name: className || undefined,
    updated_by: user.id,
    next_dates: nextOccurrences(String(fields.repeat), String(fields.date)),
  };
  await run(
    "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    title, clean(formData.get("notes"), 5000) || null, JSON.stringify(merged), now(), record.id, user.school_id
  );
  await logAudit(user.id, user.school_id, "calendar.sched.update", record.id, { topic: topic.key });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: record.id, updated: "1" }));
}

export async function organizeSchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  const record = await recordFor(user, topic, clean(formData.get("record_id"), 100));
  const meta = parseSchedMeta(record.meta);
  const labels = clean(formData.get("labels"), 300).split(",").map((label) => label.trim()).filter(Boolean).slice(0, 8);
  const merged = {
    ...meta,
    pinned: formData.get("pinned") === "on" ? true : formData.get("unpin") === "on" ? false : !!meta.pinned,
    archived: formData.get("archived") === "on" ? true : formData.get("restore") === "on" ? false : !!meta.archived,
    labels: labels.length ? labels : stringList(meta.labels),
    updated_by: user.id,
  };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(merged), now(), record.id, user.school_id);
  await logAudit(user.id, user.school_id, "calendar.sched.organize", record.id, { topic: topic.key, pinned: merged.pinned, archived: merged.archived, labels: merged.labels });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: record.id, organized: "1" }));
}

export async function shareSchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  const record = await recordFor(user, topic, clean(formData.get("record_id"), 100));
  const ids = clean(formData.get("staff_ids"), 600).split(",").map((item) => item.trim()).filter(Boolean).slice(0, 40);
  if (!ids.length) fail(topic.key, "Enter at least one staff user id to share with.");
  const marks = ids.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin') AND id IN (${marks})`,
    user.school_id, ...ids
  );
  if (!rows.length) fail(topic.key, "Those users are not active staff in your school.");
  const meta = parseSchedMeta(record.meta);
  const shared = [...new Set([...stringList(meta.shared_with), ...rows.map((row) => row.id)])].filter((id) => id !== record.owner_id);
  const merged = { ...meta, shared_with: shared, updated_by: user.id };
  await run(
    "UPDATE records SET meta = ?, visibility = 'staff', updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify(merged), now(), record.id, user.school_id
  );
  await logAudit(user.id, user.school_id, "calendar.sched.share", record.id, { topic: topic.key, shared: shared.length });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: record.id, shared: "1" }));
}

export async function notifySchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  const record = await recordFor(user, topic, clean(formData.get("record_id"), 100));
  const audience = ["shared", "school"].includes(String(formData.get("audience"))) ? String(formData.get("audience")) : "shared";
  const meta = parseSchedMeta(record.meta);
  let recipients: string[] = [];
  if (audience === "school") {
    if (!isSchoolAdmin(user)) fail(topic.key, "Only a school administrator can notify the whole school.");
    const rows = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", user.school_id);
    recipients = rows.map((row) => row.id);
  } else {
    recipients = stringList(meta.shared_with);
  }
  recipients = [...new Set(recipients)].filter((id) => id !== user.id);
  if (!recipients.length) fail(topic.key, "Share this record with staff before you notify them.");
  const when = [meta.date, meta.start_time].filter(Boolean).join(" ");
  await notify(recipients, {
    category: "scheduling",
    title: `Schedule: ${record.title}`,
    body: [`${topic.label}${when ? ` · ${when}` : ""}${meta.timezone ? ` (${meta.timezone})` : ""}`, record.body || ""].filter(Boolean).join(" · ").slice(0, 280),
    link: pageFor(topic.key, { record: record.id }),
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "calendar.sched.notify", record.id, { topic: topic.key, audience, recipients: recipients.length });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: record.id, notified: String(recipients.length) }));
}

export async function reviewSchedulingRecord(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can review scheduling records.");
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!topic) fail("personal", "Choose a scheduling area.");
  const record = await recordFor(user, topic, clean(formData.get("record_id"), 100));
  const status = String(formData.get("review_status")) === "needs_work" ? "needs_work" : "approved";
  const note = clean(formData.get("review_note"), 1500);
  const meta = parseSchedMeta(record.meta);
  const merged = { ...meta, review: { status, note, by: user.id, at: now() }, updated_by: user.id };
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", status, JSON.stringify(merged), now(), record.id, user.school_id);
  await logAudit(user.id, user.school_id, "calendar.sched.review", record.id, { topic: topic.key, status, note: note.slice(0, 300) });
  revalidatePath(PAGE);
  redirect(pageFor(topic.key, { record: record.id, reviewed: "1" }));
}
