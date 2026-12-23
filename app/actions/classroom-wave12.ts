"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import {
  MANAGED_APPS,
  ROSTER_CATEGORIES,
  SETUP_LAYOUTS,
  cleanCode,
  labelsFrom,
  parseClassMeta,
  safeClassPath,
  topicByApp,
} from "@/lib/classroom-tools";

type ClassRow = { id: string; name: string; school_id: string; teacher_id: string; join_code: string };
type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};
type ReviewDecision = "approved" | "changes_requested" | "rejected";
type Audience = "staff" | "class" | "families";

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function dateValue(value: unknown): string {
  const raw = clean(value, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function audienceFrom(value: unknown): Audience {
  const raw = String(value ?? "");
  if (raw === "class" || raw === "families" || raw === "staff") return raw;
  throw new Error("Choose a valid audience.");
}

function decisionFrom(value: unknown): ReviewDecision {
  const raw = String(value ?? "");
  if (raw === "approved" || raw === "changes_requested" || raw === "rejected") return raw;
  throw new Error("Choose a valid review decision.");
}

function fail(classId: string, message: string, key = "error"): never {
  redirect(safeClassPath(classId, { [key]: message }));
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not manage class records.");
  return user.school_id;
}

async function classContext(user: SessionUser, classId: string): Promise<ClassRow> {
  const schoolId = requireSchool(user);
  const cls = await one<ClassRow>(
    "SELECT id, name, school_id, teacher_id, join_code FROM classes WHERE id = ? AND archived = 0",
    classId
  );
  if (!cls || cls.school_id !== schoolId) throw new Error("Class not found in your school.");
  const coTeacher = await one<{ ok: number }>(
    "SELECT 1 AS ok FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled' AND role IN ('co_teacher','teacher') LIMIT 1",
    cls.id, user.id
  );
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    throw new Error("Only the class teacher, a co-teacher or a school administrator can manage this class.");
  }
  return cls;
}

async function recordFor(user: SessionUser, classId: string, app: string, id: string) {
  if (!MANAGED_APPS.includes(app)) throw new Error("Unknown classroom record type.");
  const cls = await classContext(user, classId);
  const record = await one<RecordRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, app, cls.school_id
  );
  if (!record) throw new Error("Record not found in this class.");
  const meta = parseClassMeta(record.meta);
  if (meta.class_id !== cls.id) throw new Error("Record not found in this class.");
  return { cls, record, meta };
}

async function studentOnRoster(cls: ClassRow, studentId: string): Promise<{ id: string; name: string } | undefined> {
  return one<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM users u
     JOIN enrollments e ON e.user_id = u.id
     WHERE e.class_id = ? AND e.user_id = ? AND e.role = 'student' AND e.status = 'enrolled'
       AND u.school_id = ? AND u.role = 'student' AND u.status = 'active'`,
    cls.id, studentId, cls.school_id
  );
}

async function staffRecipients(cls: ClassRow, requested: string[]): Promise<string[]> {
  const ids = requested.filter((id) => /^[A-Za-z0-9_-]{2,80}$/.test(id));
  if (!ids.length) return [];
  const idMarks = ids.map(() => "?").join(",");
  const roleMarks = STAFF_ROLES.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${idMarks}) AND role IN (${roleMarks})`,
    cls.school_id, ...ids, ...STAFF_ROLES
  );
  return rows.map((row) => row.id);
}

async function familyRecipients(cls: ClassRow): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id FROM enrollments e
     JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
     JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'`,
    cls.school_id, cls.id
  );
  return rows.map((row) => row.id);
}

async function teachingTeam(cls: ClassRow): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT ?::text AS id UNION
     SELECT user_id AS id FROM enrollments WHERE class_id = ? AND status = 'enrolled' AND role IN ('co_teacher','teacher')`,
    cls.teacher_id, cls.id
  );
  return [...new Set(rows.map((row) => row.id))];
}

function audit(topic: string, verb: string): string {
  return `${topic}.${verb}`;
}

function redirectSaved(classId: string, kind: string): never {
  revalidatePath(`/classroom/${classId}`);
  redirect(safeClassPath(classId, { saved: kind }));
}

/* ------------------------------ classroom setup ------------------------------ */

export async function saveClassSetupAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const recordId = clean(formData.get("record_id"), 80);
  const title = clean(formData.get("setup_title"), 180);
  const theme = clean(formData.get("setup_theme"), 80);
  const layoutRaw = clean(formData.get("setup_layout"), 20);
  const layout = SETUP_LAYOUTS.includes(layoutRaw as (typeof SETUP_LAYOUTS)[number]) ? layoutRaw : "rows";
  const rules = clean(formData.get("setup_rules"), 4000);
  const routines = clean(formData.get("setup_routines"), 2000);
  const notes = clean(formData.get("setup_notes"), 2000);
  if (!title) fail(classId, "Add a setup plan title.");
  if (!rules) fail(classId, "Add the classroom rules or expectations.");

  let cls: ClassRow;
  try {
    cls = await classContext(user, classId);
  } catch (error) {
    fail(classId, error instanceof Error ? error.message : "Class not found.");
  }

  const stamp = now();
  if (recordId) {
    const existing = await recordFor(user, classId, "class_setup_plan", recordId).catch((error: unknown) => {
      fail(classId, error instanceof Error ? error.message : "Record not found.");
    });
    const meta = {
      ...existing.meta,
      class_id: cls.id,
      theme,
      layout,
      routines,
      notes,
      updated_by: user.id,
      updated_at: stamp,
    };
    await batch([
      {
        sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = 'active', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
        params: [title, theme || "Classroom setup", rules, JSON.stringify(meta), stamp, recordId, cls.school_id],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.setup", "update"), recordId, JSON.stringify({ class_id: cls.id }), stamp],
      },
    ]);
  } else {
    const id = uid("csu_");
    const meta = {
      class_id: cls.id,
      theme,
      layout,
      routines,
      notes,
      pinned: false,
      labels: [],
      shared_with: [],
      created_by: user.id,
      created_at: stamp,
      updated_at: stamp,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [id, cls.school_id, "class_setup_plan", user.id, title, theme || "Classroom setup", rules, "active", "private", JSON.stringify(meta), stamp, stamp],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.setup", "create"), id, JSON.stringify({ class_id: cls.id }), stamp],
      },
    ]);
  }
  redirectSaved(classId, "setup");
}

/* -------------------------------- roster notes -------------------------------- */

export async function saveRosterNoteAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const recordId = clean(formData.get("record_id"), 80);
  const studentId = clean(formData.get("roster_student_id"), 80);
  const categoryRaw = clean(formData.get("roster_category"), 30);
  const category = ROSTER_CATEGORIES.includes(categoryRaw as (typeof ROSTER_CATEGORIES)[number]) ? categoryRaw : "support";
  const note = clean(formData.get("roster_note"), 4000);
  const followUp = dateValue(formData.get("roster_follow_up"));
  if (!studentId) fail(classId, "Choose a student from the roster.");
  if (!note) fail(classId, "Add the roster note.");

  let cls: ClassRow;
  try {
    cls = await classContext(user, classId);
  } catch (error) {
    fail(classId, error instanceof Error ? error.message : "Class not found.");
  }
  const student = await studentOnRoster(cls, studentId);
  if (!student) fail(classId, "That student is not enrolled in this class.");

  const stamp = now();
  if (recordId) {
    const existing = await recordFor(user, classId, "class_roster_note", recordId).catch((error: unknown) => {
      fail(classId, error instanceof Error ? error.message : "Record not found.");
    });
    const meta = { ...existing.meta, class_id: cls.id, student_id: student.id, follow_up: followUp, updated_by: user.id, updated_at: stamp };
    await batch([
      {
        sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = 'active', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
        params: [student.name, category, note, JSON.stringify(meta), stamp, recordId, cls.school_id],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.roster", "update"), recordId, JSON.stringify({ class_id: cls.id, student_id: student.id }), stamp],
      },
    ]);
  } else {
    const id = uid("crn_");
    const meta = {
      class_id: cls.id, student_id: student.id, follow_up: followUp, pinned: false,
      labels: [], shared_with: [], created_by: user.id, created_at: stamp, updated_at: stamp,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [id, cls.school_id, "class_roster_note", user.id, student.name, category, note, "active", "private", JSON.stringify(meta), stamp, stamp],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.roster", "create"), id, JSON.stringify({ class_id: cls.id, student_id: student.id }), stamp],
      },
    ]);
  }
  redirectSaved(classId, "roster");
}

/* --------------------------------- invitations -------------------------------- */

export async function saveInvitationAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const recordId = clean(formData.get("record_id"), 80);
  const label = clean(formData.get("invite_label"), 160);
  const code = cleanCode(formData.get("invite_code"));
  const roleRaw = clean(formData.get("invite_role"), 20);
  const role = ["student", "co_teacher", "observer"].includes(roleRaw) ? roleRaw : "student";
  const maxUses = numberIn(formData.get("invite_max_uses"), 1, 200, 30);
  const expiresOn = dateValue(formData.get("invite_expires"));
  const note = clean(formData.get("invite_note"), 2000);
  if (!label) fail(classId, "Add an invitation label.");
  if (code.length < 4) fail(classId, "Add an invitation code with at least 4 letters or numbers.");

  let cls: ClassRow;
  try {
    cls = await classContext(user, classId);
  } catch (error) {
    fail(classId, error instanceof Error ? error.message : "Class not found.");
  }
  const duplicate = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'class_invitation' AND school_id = ? AND subtitle = ?
       AND status <> 'revoked' AND (? = '' OR id <> ?) LIMIT 1`,
    cls.school_id, code, recordId, recordId
  );
  if (duplicate) fail(classId, "That invitation code is already in use.");
  if (code === cls.join_code) fail(classId, "That code is the class join code. Choose a different invitation code.");

  const stamp = now();
  if (recordId) {
    const existing = await recordFor(user, classId, "class_invitation", recordId).catch((error: unknown) => {
      fail(classId, error instanceof Error ? error.message : "Record not found.");
    });
    const meta = {
      ...existing.meta, class_id: cls.id, code, role, max_uses: maxUses, expires_on: expiresOn,
      status: "active", updated_by: user.id, updated_at: stamp,
    };
    await batch([
      {
        sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = 'active', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
        params: [label, code, note || null, JSON.stringify(meta), stamp, recordId, cls.school_id],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.invite", "update"), recordId, JSON.stringify({ class_id: cls.id, code }), stamp],
      },
    ]);
  } else {
    const id = uid("cin_");
    const meta = {
      class_id: cls.id, code, role, max_uses: maxUses, expires_on: expiresOn, status: "active",
      pinned: false, labels: [], shared_with: [], created_by: user.id, created_at: stamp, updated_at: stamp,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [id, cls.school_id, "class_invitation", user.id, label, code, note || null, "active", "private", JSON.stringify(meta), stamp, stamp],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), cls.school_id, user.id, audit("class.invite", "create"), id, JSON.stringify({ class_id: cls.id, code, role }), stamp],
      },
    ]);
  }
  redirectSaved(classId, "invite");
}

/* --------------------------- existing record editing --------------------------- */

export async function editClassResourceAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const resourceId = clean(formData.get("record_id"), 80);
  const title = clean(formData.get("resource_title"), 180);
  const body = clean(formData.get("resource_body"), 4000);
  const url = clean(formData.get("resource_url"), 500);
  if (!title) fail(classId, "Add a resource title.");
  if (url && !/^https?:\/\//i.test(url)) fail(classId, "The resource link must start with http or https.");
  const { cls, record, meta } = await recordFor(user, classId, "class_resource", resourceId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, body || null, JSON.stringify({ ...meta, class_id: cls.id, url: url || null, updated_at: stamp }), stamp, resourceId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit("class.resource", "update"), record.id, JSON.stringify({ class_id: cls.id }), stamp],
    },
  ]);
  redirectSaved(classId, "resource");
}

export async function editClassGroupAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const groupId = clean(formData.get("record_id"), 80);
  const title = clean(formData.get("group_title"), 120);
  const memberIds = String(formData.get("group_members") ?? "")
    .split(",").map((id) => id.trim()).filter(Boolean).slice(0, 60);
  if (!title) fail(classId, "Add a group name.");
  if (!memberIds.length) fail(classId, "Choose at least one enrolled student.");
  const { cls, record, meta } = await recordFor(user, classId, "class_group", groupId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const valid: string[] = [];
  for (const studentId of [...new Set(memberIds)]) {
    const student = await studentOnRoster(cls, studentId);
    if (!student) fail(classId, "Every group member must be an enrolled student in this class.");
    valid.push(studentId);
  }
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, JSON.stringify({ ...meta, class_id: cls.id, members: valid, updated_at: stamp }), stamp, groupId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit("class.group", "update"), record.id, JSON.stringify({ class_id: cls.id, members: valid.length }), stamp],
    },
  ]);
  redirectSaved(classId, "group");
}

export async function editParticipationAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const recordId = clean(formData.get("record_id"), 80);
  const points = numberIn(formData.get("participation_points"), -100, 100, 0);
  const note = clean(formData.get("participation_note"), 1000);
  const { cls, record, meta } = await recordFor(user, classId, "class_participation", recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [String(points), note || null, JSON.stringify({ ...meta, class_id: cls.id, points, note, updated_at: stamp }), stamp, recordId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit("class.participation", "update"), record.id, JSON.stringify({ class_id: cls.id, points }), stamp],
    },
  ]);
  redirectSaved(classId, "participation");
}

/* --------------------------- organise, share, notify, review --------------------------- */

export async function organizeClassRecordAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const app = clean(formData.get("app"), 40);
  const recordId = clean(formData.get("record_id"), 80);
  const mode = clean(formData.get("mode"), 20);
  const label = clean(formData.get("label"), 40);
  const { cls, record, meta } = await recordFor(user, classId, app, recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const topic = topicByApp(app);
  if (!topic) fail(classId, "Unknown record type.");
  const stamp = now();
  const next = { ...meta, class_id: cls.id, updated_at: stamp };
  if (mode === "pin") next.pinned = true;
  else if (mode === "unpin") next.pinned = false;
  else if (mode === "archive") { next.archived = true; next.pinned = false; }
  else if (mode === "restore") next.archived = false;
  else if (mode === "label") {
    if (!label) fail(classId, "Add a label first.");
    next.labels = [...new Set([...(Array.isArray(meta.labels) ? meta.labels : []), label])].slice(0, 8);
  }   else if (mode === "clear_label") next.labels = labelsFrom("");
  else fail(classId, "Choose a valid organise action.");
  if (label && mode !== "clear_label" && mode !== "label") {
    next.labels = [...new Set([...(Array.isArray(next.labels) ? next.labels : []), label])].slice(0, 8);
  }

  const status = mode === "archive" ? "archived" : mode === "restore" ? "active" : record.status;
  await batch([
    {
      sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [status, JSON.stringify(next), stamp, recordId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit(topic.audit, "organize"), recordId, JSON.stringify({ class_id: cls.id, mode }), stamp],
    },
  ]);
  redirectSaved(classId, "organized");
}

export async function shareClassRecordAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const app = clean(formData.get("app"), 40);
  const recordId = clean(formData.get("record_id"), 80);
  const message = clean(formData.get("message"), 600);
  let audience: Audience;
  try { audience = audienceFrom(formData.get("audience")); } catch (error) { fail(classId, error instanceof Error ? error.message : "Choose an audience."); }
  const { cls, record, meta } = await recordFor(user, classId, app, recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const topic = topicByApp(app);
  if (!topic) fail(classId, "Unknown record type.");
  const payload = {
    category: "classroom",
    title: `${cls.name}: ${record.title}`,
    body: message || `Your teacher shared ${topic.label.toLowerCase()} for ${cls.name}.`,
    link: `/classroom/${cls.id}?tab=manage`,
  };
  let recipients: string[] = [];
  let sharedWith: string[] = [];
  if (audience === "staff") {
    const requested = String(formData.get("staff_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    const ids = await staffRecipients(cls, requested.length ? requested : await teachingTeam(cls));
    const team = await teachingTeam(cls);
    recipients = [...new Set([...ids, ...team])].filter((id) => id !== user.id);
    sharedWith = recipients;
    if (!recipients.length) fail(classId, "Choose at least one staff member to share with.");
    await notify(recipients, payload);
  } else if (audience === "families") {
    recipients = await familyRecipients(cls);
    if (!recipients.length) fail(classId, "No verified family accounts are linked to this class.");
    await notify(recipients, payload);
  } else {
    recipients = await teachingTeam(cls);
    await notifyClass(cls.id, payload, user.id);
  }
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [
        JSON.stringify({ ...meta, class_id: cls.id, shared_with: [...new Set([...(meta.shared_with || []), ...sharedWith])], shared_audience: audience, updated_at: stamp }),
        stamp, recordId, cls.school_id,
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit(topic.audit, "share"), recordId, JSON.stringify({ class_id: cls.id, audience, recipients: recipients.length }), stamp],
    },
  ]);
  redirectSaved(classId, "shared");
}

export async function notifyClassRecordAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const app = clean(formData.get("app"), 40);
  const recordId = clean(formData.get("record_id"), 80);
  const message = clean(formData.get("message"), 600);
  let audience: Audience;
  try { audience = audienceFrom(formData.get("audience")); } catch (error) { fail(classId, error instanceof Error ? error.message : "Choose an audience."); }
  if (!message) fail(classId, "Add a message for the notification.");
  const { cls, record } = await recordFor(user, classId, app, recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const topic = topicByApp(app);
  if (!topic) fail(classId, "Unknown record type.");
  const payload = { category: "classroom", title: `${cls.name}: ${record.title}`, body: message, link: `/classroom/${cls.id}?tab=manage` };
  let count = 0;
  if (audience === "staff") {
    const requested = String(formData.get("staff_ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean);
    const recipients = (requested.length ? await staffRecipients(cls, requested) : await teachingTeam(cls)).filter((id) => id !== user.id);
    if (!recipients.length) fail(classId, "Choose at least one staff member to notify.");
    await notify(recipients, payload);
    count = recipients.length;
  } else if (audience === "families") {
    const recipients = await familyRecipients(cls);
    if (!recipients.length) fail(classId, "No verified family accounts are linked to this class.");
    await notify(recipients, payload);
    count = recipients.length;
  } else {
    await notifyClass(cls.id, payload, user.id);
    count = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM enrollments WHERE class_id = ? AND status = 'enrolled'", cls.id).then((row) => row?.n || 0);
  }
  await logAudit(user.id, cls.school_id, audit(topic.audit, "notify"), recordId, { class_id: cls.id, audience, recipients: count });
  redirectSaved(classId, "notified");
}

export async function reviewClassRecordAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const app = clean(formData.get("app"), 40);
  const recordId = clean(formData.get("record_id"), 80);
  const note = clean(formData.get("note"), 1000);
  let decision: ReviewDecision;
  try { decision = decisionFrom(formData.get("decision")); } catch (error) { fail(classId, error instanceof Error ? error.message : "Choose a decision."); }
  if (decision !== "approved" && !note) fail(classId, "Add a note that explains the review decision.");
  const { cls, record, meta } = await recordFor(user, classId, app, recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const topic = topicByApp(app);
  if (!topic) fail(classId, "Unknown record type.");
  const stamp = now();
  const review = { status: decision, note, reviewer_id: user.id, reviewer_name: user.name, at: stamp };
  const status = decision === "approved" ? "approved" : decision === "rejected" ? "rejected" : record.status;
  await batch([
    {
      sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [status, JSON.stringify({ ...meta, class_id: cls.id, review, updated_at: stamp }), stamp, recordId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, audit(topic.audit, "review"), recordId, JSON.stringify({ class_id: cls.id, decision }), stamp],
    },
  ]);
  redirectSaved(classId, "reviewed");
}

export async function reviewClassSettingsAction(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const recordId = clean(formData.get("record_id"), 80);
  const note = clean(formData.get("note"), 1000);
  let decision: ReviewDecision;
  try { decision = decisionFrom(formData.get("decision")); } catch (error) { fail(classId, error instanceof Error ? error.message : "Choose a decision."); }
  if (decision !== "approved" && !note) fail(classId, "Add a note that explains the review decision.");
  const { cls, meta } = await recordFor(user, classId, "class_settings", recordId).catch((error: unknown) => {
    fail(classId, error instanceof Error ? error.message : "Record not found.");
  });
  const stamp = now();
  const review = { status: decision, note, reviewer_id: user.id, reviewer_name: user.name, at: stamp };
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify({ ...meta, class_id: cls.id, review, updated_at: stamp }), stamp, recordId, cls.school_id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), cls.school_id, user.id, "class.settings.review", recordId, JSON.stringify({ class_id: cls.id, decision }), stamp],
    },
  ]);
  redirectSaved(classId, "reviewed");
}
