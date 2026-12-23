"use server";

import { checkbox, cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  LATE_POLICIES,
  REVIEW_DECISIONS,
  assignmentIdList,
  assignmentLabels,
  dateOnly,
  parseAssignmentMeta,
  topicByKey,
  type AssignmentMeta,
  type AssignmentTopic,
} from "@/lib/assignment-tools";

type ClassRow = { id: string; name: string; school_id: string; teacher_id: string };
type RecordRow = {
  id: string; school_id: string | null; owner_id: string; app: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};

const STAFF_ROLES = ["teacher", "assistant", "substitute", "counselor", "librarian", "it_admin", "principal", "admin"];

const clean = (value: unknown, max = 2000) => cleanText(value, max);

const bool = checkbox;

function fail(topic: AssignmentTopic, message: string): never {
  redirect(`/assignments/workspace?tab=${topic.key}&error=${encodeURIComponent(message)}`);
}

function done(topic: AssignmentTopic, id: string, state: string): never {
  redirect(`/assignments/workspace?tab=${topic.key}&record=${id}&saved=${state}`);
}

async function staffContext(user: SessionUser): Promise<string> {
  if (!isStaff(user)) throw new Error("School staff only.");
  if (!user.school_id) throw new Error("A school membership is required.");
  return user.school_id;
}

async function classFor(user: SessionUser, classId: string): Promise<ClassRow> {
  const schoolId = await staffContext(user);
  const cls = await one<ClassRow>("SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", classId);
  if (!cls || cls.school_id !== schoolId) throw new Error("Class not found in your school.");
  if (!(await canManageClass(user, cls))) throw new Error("Only the class teacher, a co-teacher or a school administrator can manage this class.");
  return cls;
}

async function canManageClass(user: SessionUser, cls: ClassRow): Promise<boolean> {
  if (cls.teacher_id === user.id || isSchoolAdmin(user)) return true;
  const co = await one<{ ok: number }>(
    "SELECT 1 AS ok FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled' AND role IN ('co_teacher','teacher') LIMIT 1",
    cls.id, user.id
  );
  return !!co;
}

async function recordFor(user: SessionUser, topic: AssignmentTopic, id: string) {
  const schoolId = await staffContext(user);
  const record = await one<RecordRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, topic.app, schoolId
  );
  if (!record) throw new Error("Record not found in this school.");
  const meta = parseAssignmentMeta(record.meta);
  if (!meta.class_id) throw new Error("This record has no class.");
  const cls = await one<ClassRow>("SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", meta.class_id);
  if (!cls || cls.school_id !== schoolId) throw new Error("Class not found in your school.");
  if (!(await canManageClass(user, cls)) && record.owner_id !== user.id) {
    throw new Error("Only the class teacher, a co-teacher or a school administrator can change this record.");
  }
  return { record, meta, cls };
}

async function staffRecipients(schoolId: string, value: unknown): Promise<string[]> {
  const ids = assignmentIdList(value);
  if (!ids.length) return [];
  const idMarks = ids.map(() => "?").join(",");
  const roleMarks = STAFF_ROLES.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${idMarks}) AND role IN (${roleMarks})`,
    schoolId, ...ids, ...STAFF_ROLES
  );
  return rows.map((row) => row.id);
}

async function classRecipients(schoolId: string, classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT u.id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?
     UNION
     SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.role IN ('co_teacher','teacher') AND e.status = 'enrolled' AND u.status = 'active'
     UNION
     SELECT c.teacher_id AS id FROM classes c WHERE c.id = ? AND c.school_id = ?`,
    classId, schoolId, classId, classId, schoolId
  );
  return [...new Set(rows.map((row) => row.id))];
}

async function familyRecipients(schoolId: string, classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id FROM enrollments e
     JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
     JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'`,
    schoolId, classId
  );
  return rows.map((row) => row.id);
}

function reviewFrom(value: unknown): string {
  const raw = clean(value, 30);
  if (!REVIEW_DECISIONS.includes(raw as (typeof REVIEW_DECISIONS)[number])) throw new Error("Choose a valid review decision.");
  return raw;
}

export async function createAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const schoolId = await staffContext(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");

  const title = clean(formData.get("title"), 180);
  if (title.length < 3) fail(topic, "Add a title of at least 3 characters.");
  const classId = clean(formData.get("class_id"), 80);
  if (!classId) fail(topic, "Choose a class for this record.");
  const cls = await classFor(user, classId);

  const dueAt = dateOnly(formData.get("due_at"));
  const policyRaw = clean(formData.get("policy"), 30);
  const policy = LATE_POLICIES.includes(policyRaw as (typeof LATE_POLICIES)[number]) ? policyRaw : "";
  const pointsRaw = Number(formData.get("points"));
  const points = Number.isFinite(pointsRaw) && pointsRaw > 0 ? Math.min(1000, Math.round(pointsRaw)) : null;
  const meta: AssignmentMeta = {
    class_id: cls.id,
    assignment_id: clean(formData.get("assignment_id"), 80) || null,
    student_name: clean(formData.get("student_name"), 120),
    due_at: dueAt,
    points,
    criteria: clean(formData.get("criteria"), 2000),
    policy,
    period: clean(formData.get("period"), 60),
    labels: [],
    pinned: false,
    shared_with: [],
    audience: "staff",
    review: null,
    created_by_name: user.name,
  };

  const id = uid(`asg_${topic.key}_`);
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, topic.app, user.id, title, topic.label, clean(formData.get("body"), 4000) || null, "active", "private", JSON.stringify(meta), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `${topic.audit}.create`, id, JSON.stringify({ class_id: cls.id }), stamp],
    },
  ]);
  revalidatePath("/assignments/workspace");
  done(topic, id, "created");
}

export async function editAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record, meta } = await recordFor(user, topic, id);

  const title = clean(formData.get("title"), 180);
  if (title.length < 3) fail(topic, "Add a title of at least 3 characters.");
  const classId = clean(formData.get("class_id"), 80) || meta.class_id || "";
  if (classId !== meta.class_id) await classFor(user, classId);

  const pointsRaw = Number(formData.get("points"));
  const points = Number.isFinite(pointsRaw) && pointsRaw > 0 ? Math.min(1000, Math.round(pointsRaw)) : null;
  const policyRaw = clean(formData.get("policy"), 30);
  const nextMeta: AssignmentMeta = {
    ...meta,
    class_id: classId,
    assignment_id: clean(formData.get("assignment_id"), 80) || meta.assignment_id || null,
    student_name: clean(formData.get("student_name"), 120),
    due_at: dateOnly(formData.get("due_at")),
    points,
    criteria: clean(formData.get("criteria"), 2000),
    policy: LATE_POLICIES.includes(policyRaw as (typeof LATE_POLICIES)[number]) ? policyRaw : meta.policy || "",
    period: clean(formData.get("period"), 60),
    updated_by: user.id,
    updated_at: now(),
  };
  const body = clean(formData.get("body"), 4000);
  await batch([
    {
      sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND app = ?",
      params: [title, body || null, JSON.stringify(nextMeta), now(), id, topic.app],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.edit`, id, JSON.stringify({ title }), now()],
    },
  ]);
  revalidatePath("/assignments/workspace");
  done(topic, id, "updated");
}

export async function organizeAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record, meta } = await recordFor(user, topic, id);

  const labels = assignmentLabels(formData.get("labels"));
  const pinned = bool(formData.get("pinned"));
  const nextMeta: AssignmentMeta = { ...meta, labels, pinned, organized_at: now(), organized_by: user.id };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ?", params: [JSON.stringify(nextMeta), now(), id, topic.app] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.organize`, id, JSON.stringify({ labels, pinned }), now()],
    },
  ]);
  revalidatePath("/assignments/workspace");
  done(topic, id, "organized");
}

export async function shareAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const schoolId = await staffContext(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record, meta } = await recordFor(user, topic, id);

  const recipients = await staffRecipients(schoolId, formData.getAll("staff_ids"));
  if (!recipients.length) fail(topic, "Choose at least one school staff member to share with.");
  const message = clean(formData.get("message"), 500);
  const nextMeta: AssignmentMeta = {
    ...meta,
    shared_with: [...new Set([...(meta.shared_with || []), ...recipients])],
    shared_at: now(),
    shared_by: user.id,
  };
  await notify(recipients.filter((recipient) => recipient !== user.id), {
    category: "assignments",
    title: `Assignment shared: ${record.title}`,
    body: message || `${user.name} shared an assignment workspace record with you.`,
    link: `/assignments/workspace?tab=${topic.key}&record=${id}`,
  });
  await batch([
    { sql: "UPDATE records SET visibility = 'staff', meta = ?, updated_at = ? WHERE id = ? AND app = ?", params: [JSON.stringify(nextMeta), now(), id, topic.app] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.share`, id, JSON.stringify({ recipients: recipients.length }), now()],
    },
  ]);
  revalidatePath("/assignments/workspace");
  done(topic, id, "shared");
}

export async function notifyAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const schoolId = await staffContext(user);
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record, meta } = await recordFor(user, topic, id);
  const audience = clean(formData.get("audience"), 20);
  const message = clean(formData.get("message"), 500);
  const classId = meta.class_id || "";

  let recipients: string[] = [];
  if (audience === "class") {
    if (!classId) fail(topic, "This record has no class to notify.");
    recipients = await classRecipients(schoolId, classId);
    if (!recipients.length) fail(topic, "That class has no active recipients.");
  } else if (audience === "families") {
    if (!classId) fail(topic, "This record has no class to notify.");
    recipients = await familyRecipients(schoolId, classId);
    if (!recipients.length) fail(topic, "That class has no verified guardians to notify.");
  } else {
    const shared = meta.shared_with || [];
    recipients = shared.length ? shared : await classRecipients(schoolId, classId);
    if (!recipients.length) fail(topic, "Share the record or choose a class with staff first.");
  }

  await notify(recipients.filter((recipient) => recipient !== user.id), {
    category: "assignments",
    title: `Assignment update: ${record.title}`,
    body: message || `${user.name} sent an update about ${record.title}.`,
    link: `/assignments/workspace?tab=${topic.key}&record=${id}`,
  });
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ?",
      params: [JSON.stringify({ ...meta, last_notified_at: now(), last_notified_audience: audience }), now(), id, topic.app],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.notify`, id, JSON.stringify({ audience, recipients: recipients.length }), now()],
    },
  ]);
  revalidatePath("/assignments/workspace");
  done(topic, id, "notified");
}

export async function reviewAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record, meta } = await recordFor(user, topic, id);
  let decision: string;
  try {
    decision = reviewFrom(formData.get("decision"));
  } catch {
    fail(topic, "Choose a valid review decision.");
  }
  const note = clean(formData.get("note"), 1000);
  if (!note) fail(topic, "Add a short review note.");
  const nextMeta: AssignmentMeta = {
    ...meta,
    review: { status: decision, note, reviewer_id: user.id, reviewer_name: user.name, at: now() },
  };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ?", params: [JSON.stringify(nextMeta), now(), id, topic.app] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.review`, id, JSON.stringify({ decision, note }), now()],
    },
  ]);
  if (record.owner_id !== user.id) {
    await notify([record.owner_id], {
      category: "assignments",
      title: `Assignment review: ${record.title}`,
      body: `${user.name} marked this record ${decision.replace("_", " ")}.`,
      link: `/assignments/workspace?tab=${topic.key}&record=${id}`,
    });
  }
  revalidatePath("/assignments/workspace");
  done(topic, id, "reviewed");
}

/** Removes a record the actor may manage. Kept for test cleanup and owner use. */
export async function deleteAssignmentRecord(formData: FormData) {
  const user = await requireUser();
  const topic = topicByKey(clean(formData.get("topic"), 30));
  if (!topic) throw new Error("Unknown assignment area.");
  const id = clean(formData.get("record_id"), 80);
  const { record } = await recordFor(user, topic, id);
  await batch([
    { sql: "DELETE FROM records WHERE id = ? AND app = ?", params: [id, topic.app] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), record.school_id, user.id, `${topic.audit}.delete`, id, null, now()],
    },
  ]);
  revalidatePath("/assignments/workspace");
  redirect(`/assignments/workspace?tab=${topic.key}&saved=deleted`);
}
