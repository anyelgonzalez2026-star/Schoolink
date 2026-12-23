"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import {
  canAccessClass,
  isSchoolAdmin,
  isStaff,
  logAudit,
  requireUser,
  type SessionUser,
} from "@/lib/auth";
import { notify } from "@/lib/notify";
import { ACCESSIBILITY_LANGUAGES, parseJsonObject } from "@/lib/accessibility";
import {
  parseLibraryMeta,
  topicByApp,
  topicByKey,
  type LibraryTopic,
} from "@/lib/accessibility-library";

const STAFF_ROLES = ["teacher", "assistant", "substitute", "counselor", "admin", "principal", "librarian", "it_admin"];
const REVIEW_ROLES = ["admin", "principal", "counselor"];
const ACCOMMODATION_ROLES = ["teacher", "assistant", "substitute", "counselor", "admin", "principal"];

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function booleanValue(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1" || value === "yes";
}

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.round(Math.max(min, Math.min(max, parsed)));
}

function libraryPath(topic: string, extra = ""): string {
  return `/accessibility?tab=library&topic=${encodeURIComponent(topic)}${extra}`;
}

function fail(topic: string, message: string): never {
  redirect(libraryPath(topic, `&error=${encodeURIComponent(message)}`));
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school accessibility records.");
  return user.school_id;
}

function canAuthor(user: SessionUser): boolean {
  return isStaff(user) && STAFF_ROLES.includes(user.role);
}

function canReview(user: SessionUser): boolean {
  return REVIEW_ROLES.includes(user.role);
}

async function canManageStudent(user: SessionUser, studentId: string): Promise<boolean> {
  if (!user.school_id || user.role === "district_admin") return false;
  if (!ACCOMMODATION_ROLES.includes(user.role)) return false;
  const student = await one<{ id: string; school_id: string; status: string; role: string }>(
    "SELECT id, school_id, status, role FROM users WHERE id = ?",
    studentId
  );
  if (!student || student.school_id !== user.school_id || student.role !== "student" || student.status !== "active") return false;
  if (isSchoolAdmin(user) || user.role === "counselor") return true;
  return !!await one(
    `SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE e.user_id = ? AND e.role = 'student' AND c.archived = 0
       AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
       )) LIMIT 1`,
    studentId, user.id, user.id
  );
}

async function canEditLibraryRecord(user: SessionUser, record: { owner_id: string; school_id: string }): Promise<boolean> {
  if (!user.school_id || record.school_id !== user.school_id) return false;
  if (record.owner_id === user.id) return true;
  return isSchoolAdmin(user) || user.role === "counselor";
}

function readFields(topic: LibraryTopic, formData: FormData): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  for (const field of topic.fields) {
    const raw = formData.get(field.name);
    if (field.type === "checkbox") {
      meta[field.name] = booleanValue(raw);
      continue;
    }
    if (field.type === "number") {
      meta[field.name] = numberIn(raw, field.min ?? 0, field.max ?? 999, field.min ?? 0);
      continue;
    }
    if (field.type === "language") {
      const code = clean(raw, 8);
      meta[field.name] = ACCESSIBILITY_LANGUAGES.some((language) => language.code === code) ? code : "en";
      continue;
    }
    const value = clean(raw, field.type === "textarea" ? 4000 : 400);
    if (field.type === "select") {
      const allowed = field.options?.some((option) => option.value === value);
      meta[field.name] = allowed ? value : field.options?.[0]?.value ?? "";
      continue;
    }
    if (field.type === "url") {
      meta[field.name] = /^https?:\/\//i.test(value) ? value : "";
      continue;
    }
    if (field.type === "quiz") {
      meta[field.name] = value.slice(0, 80);
      continue;
    }
    meta[field.name] = value;
  }
  return meta;
}

async function verifyQuiz(user: SessionUser, schoolId: string, quizId: string): Promise<{ id: string; title: string } | undefined> {
  if (!quizId) return undefined;
  const quiz = await one<{ id: string; title: string; class_id: string | null; school_id: string }>(
    "SELECT id, title, class_id, school_id FROM quizzes WHERE id = ?",
    quizId
  );
  if (!quiz || quiz.school_id !== schoolId) throw new Error("Assessment not found in your school.");
  if (quiz.class_id && !(await canAccessClass(user, quiz.class_id))) {
    throw new Error("You cannot link that assessment.");
  }
  return { id: quiz.id, title: quiz.title };
}

export async function createLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const topic = topicByKey(clean(formData.get("topic"), 40));
  if (!canAuthor(user)) fail(topic.key, "Only school staff can add an accessibility resource.");
  const schoolId = requireSchool(user);
  const title = clean(formData.get("title"), 180);
  if (title.length < 3) fail(topic.key, "Add a title with at least 3 characters.");
  const body = clean(formData.get("body"), 4000);
  const meta = readFields(topic, formData);
  if (topic.key === "assessment") {
    const quiz = await verifyQuiz(user, schoolId, String(meta.quiz_id || ""));
    meta.quiz_id = quiz?.id || "";
    meta.quiz_title = quiz?.title || null;
  }
  const stamp = now();
  const id = uid(`a11y_${topic.key}_`);
  const payload = JSON.stringify({
    ...meta,
    created_by_name: user.name,
    shared_with: [],
    pinned: false,
    archived: false,
  });
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, topic.app, user.id, title, topic.label, body || null, "draft", "private", payload, stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.create", id, JSON.stringify({ topic: topic.key, app: topic.app }), stamp],
    },
  ]);
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=created`));
}

export async function updateLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; meta: string | null }>(
    "SELECT id, app, school_id, owner_id, meta FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  if (!(await canEditLibraryRecord(user, record))) fail(topic.key, "You cannot edit this resource.");
  const title = clean(formData.get("title"), 180);
  if (title.length < 3) fail(topic.key, "Add a title with at least 3 characters.");
  const body = clean(formData.get("body"), 4000);
  const prior = parseLibraryMeta(record.meta);
  const meta = { ...prior, ...readFields(topic, formData) };
  if (topic.key === "assessment") {
    const quiz = await verifyQuiz(user, schoolId, String(meta.quiz_id || ""));
    meta.quiz_id = quiz?.id || "";
    meta.quiz_title = quiz?.title || null;
  }
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, body || null, JSON.stringify({ ...meta, updated_at: stamp }), stamp, id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.update", id, JSON.stringify({ topic: topic.key }), stamp],
    },
  ]);
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=updated`));
}

export async function organizeLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const action = clean(formData.get("organize_action"), 20);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; meta: string | null }>(
    "SELECT id, app, school_id, owner_id, meta FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  if (!(await canEditLibraryRecord(user, record))) fail(topic.key, "You cannot organize this resource.");
  const meta = parseLibraryMeta(record.meta);
  if (action === "pin") meta.pinned = true;
  else if (action === "unpin") meta.pinned = false;
  else if (action === "archive") meta.archived = true;
  else if (action === "restore") meta.archived = false;
  else fail(topic.key, "Choose a valid organize action.");
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify({ ...meta, updated_at: now() }), now(), id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.organize", id, JSON.stringify({ topic: topic.key, action }), now()],
    },
  ]);
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=organized`));
}

export async function shareLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; title: string; meta: string | null }>(
    "SELECT id, app, school_id, owner_id, title, meta FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  if (!(await canEditLibraryRecord(user, record))) fail(topic.key, "You cannot share this resource.");
  const classId = clean(formData.get("class_id"), 80);
  const staffIds = [
    ...formData.getAll("staff_ids").map((value) => clean(value, 80)),
    clean(formData.get("staff_id"), 80),
  ].filter(Boolean);
  let recipients: string[] = [];
  for (const staffId of [...new Set(staffIds)]) {
    const staff = await one<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','counselor','admin','principal','librarian','it_admin')`,
      staffId, schoolId
    );
    if (!staff) fail(topic.key, "Choose staff members from your school.");
    recipients.push(staff.id);
  }
  if (classId) {
    if (!(await canAccessClass(user, classId))) fail(topic.key, "You cannot share with that class.");
  }
  if (!recipients.length && !classId) fail(topic.key, "Choose a staff member or a class.");
  const meta = parseLibraryMeta(record.meta);
  meta.shared_with = [...new Set([...(meta.shared_with || []), ...recipients])];
  meta.shared_class_id = classId || null;
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [
    {
      sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [classId ? "class" : "staff", JSON.stringify({ ...meta, updated_at: stamp }), stamp, id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.share", id, JSON.stringify({ topic: topic.key, staff: recipients, class_id: classId || null }), stamp],
    },
  ];
  await batch(statements);
  if (recipients.length) {
    await notify(recipients, {
      category: "accessibility",
      title: `Accessibility support shared: ${record.title}`,
      body: `${user.name} shared a ${topic.label.toLowerCase()} item with you.`,
      link: libraryPath(topic.key, `&record=${encodeURIComponent(id)}`),
    });
  }
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=shared`));
}

export async function notifyLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; title: string; meta: string | null }>(
    "SELECT id, app, school_id, owner_id, title, meta FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  if (!(await canEditLibraryRecord(user, record))) fail(topic.key, "You cannot send a notice for this resource.");
  const meta = parseLibraryMeta(record.meta);
  const audience = clean(formData.get("audience"), 20) === "class" ? "class" : "shared";
  const recipients: string[] = [...(meta.shared_with || [])];
  if (audience === "class" && meta.shared_class_id) {
    const enrolled = await one(
      "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'",
      meta.shared_class_id, user.id
    );
    const teacher = await one("SELECT teacher_id FROM classes WHERE id = ? AND school_id = ?", meta.shared_class_id, schoolId);
    if (!isSchoolAdmin(user) && teacher?.teacher_id !== user.id && !enrolled) fail(topic.key, "You cannot notify that class.");
    const rows = await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active'
       UNION SELECT pl.parent_id AS id FROM enrollments e
       JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       JOIN users p ON p.id = pl.parent_id AND p.status = 'active'
       WHERE e.class_id = ? AND e.role = 'student'`,
      meta.shared_class_id, meta.shared_class_id
    );
    recipients.push(...rows.map((row) => row.id));
  }
  const unique = [...new Set(recipients.filter(Boolean))].filter((recipientId) => recipientId !== user.id);
  if (!unique.length) fail(topic.key, "Share this resource with someone before you send a notice.");
  await notify(unique, {
    category: "accessibility",
    title: `Accessibility support updated: ${record.title}`,
    body: `${user.name} shared an update about a ${topic.label.toLowerCase()} item.`,
    link: libraryPath(topic.key, `&record=${encodeURIComponent(id)}`),
    priority: "normal",
  });
  await logAudit(user.id, schoolId, "accessibility.library.notify", id, { topic: topic.key, recipients: unique.length });
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=notified`));
}

export async function reviewLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!canReview(user)) {
    const fallback = topicByKey(clean(formData.get("topic"), 40));
    fail(fallback.key, "Only an administrator, principal or counselor can review an accessibility resource.");
  }
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; title: string; meta: string | null }>(
    "SELECT id, app, school_id, owner_id, title, meta FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  const decision = clean(formData.get("decision"), 20) === "approve" ? "approve" : "return";
  const note = clean(formData.get("review_note"), 800);
  if (decision === "return" && note.length < 3) fail(topic.key, "Add a short note when you return a resource.");
  const meta = parseLibraryMeta(record.meta);
  const stamp = now();
  const nextMeta = {
    ...meta,
    reviewed_by: user.id,
    reviewed_by_name: user.name,
    review_note: note,
    reviewed_at: stamp,
    approved: decision === "approve",
    updated_at: stamp,
  };
  await batch([
    {
      sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [decision === "approve" ? "approved" : "draft", JSON.stringify(nextMeta), stamp, id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.review", id, JSON.stringify({ topic: topic.key, decision, note }), stamp],
    },
  ]);
  if (record.owner_id !== user.id) {
    await notify([record.owner_id], {
      category: "accessibility",
      title: decision === "approve" ? `Accessibility resource approved: ${record.title}` : `Accessibility resource returned: ${record.title}`,
      body: note || "A reviewer approved this resource.",
      link: libraryPath(topic.key, `&record=${encodeURIComponent(id)}`),
    });
  }
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, `&record=${encodeURIComponent(id)}&saved=reviewed`));
}

export async function deleteLibraryItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string }>(
    "SELECT id, app, school_id, owner_id FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("sr", "Resource not found.");
  const topic = topicByApp(record.app);
  if (!topic) fail("sr", "That record is not an accessibility resource.");
  if (!(await canEditLibraryRecord(user, record))) fail(topic.key, "You cannot delete this resource.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ? AND school_id = ?", params: [id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.library.delete", id, JSON.stringify({ topic: topic.key }), now()],
    },
  ]);
  revalidatePath("/accessibility");
  redirect(libraryPath(topic.key, "&saved=deleted"));
}

export async function applyLibraryPresetAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("record_id"), 80);
  const record = await one<{ id: string; app: string; school_id: string; owner_id: string; meta: string | null; visibility: string }>(
    "SELECT id, app, school_id, owner_id, meta, visibility FROM records WHERE id = ?",
    id
  );
  if (!record || record.school_id !== schoolId) fail("text", "Preset not found.");
  const topic = topicByApp(record.app);
  if (!topic || topic.key !== "text") fail("text", "That record is not a text preset.");
  const meta = parseLibraryMeta(record.meta);
  const sharedWithMe = (meta.shared_with || []).includes(user.id);
  if (record.owner_id !== user.id && !sharedWithMe && record.visibility !== "school" && !isStaff(user)) {
    fail("text", "You cannot use this preset.");
  }
  const settings = {
    text_size: Math.max(90, Math.min(140, Number(meta.text_size) || 100)),
    line_spacing: Math.max(1.3, Math.min(2.3, Number(meta.line_spacing) || 1.65)),
    wide_font: meta.wide_font === true,
    contrast: meta.contrast === true,
    reduced_motion: meta.reduced_motion === true,
    reading_ruler: meta.reading_ruler === true,
    locale: user.locale || "en",
    tts_preferred: false,
    captions_preferred: false,
    notes: `Applied preset: ${record.id}`,
  };
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'accessibility_profile' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, schoolId
  );
  const profileId = existing?.id || uid("accessibility_profile_");
  const stamp = now();
  const payload = JSON.stringify({ ...settings, updated_at: stamp });
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET meta = ?, body = NULL, status = 'active', updated_at = ? WHERE id = ? AND school_id = ?",
      params: [payload, stamp, profileId, schoolId],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [profileId, schoolId, "accessibility_profile", user.id, "Accessibility profile", "Accessibility profile", null, "active", "private", payload, stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "accessibility.library.apply", id, JSON.stringify({ profile_id: profileId }), stamp],
  });
  statements.push({
    sql: "UPDATE users SET text_size = ?, reduced_motion = ? WHERE id = ?",
    params: [settings.text_size, settings.reduced_motion ? 1 : 0, user.id],
  });
  await batch(statements);
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=profile&saved=preset");
}

export async function organizeAccommodationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("accommodation_id"), 80);
  const action = clean(formData.get("organize_action"), 20);
  const record = await one<{ id: string; meta: string | null; school_id: string }>(
    "SELECT id, meta, school_id FROM records WHERE id = ? AND app = 'accommodation'",
    id
  );
  if (!record || record.school_id !== schoolId) redirect("/accessibility?tab=accommodations&error=Support+not+found");
  const meta = parseJsonObject(record.meta);
  const studentId = String(meta.student_id || "");
  if (!studentId || !(await canManageStudent(user, studentId))) {
    redirect("/accessibility?tab=accommodations&error=You+cannot+organize+that+support");
  }
  const next = { ...meta };
  if (action === "pin") next.pinned = true;
  else if (action === "unpin") next.pinned = false;
  else if (action === "archive") next.archived = true;
  else if (action === "restore") next.archived = false;
  else redirect("/accessibility?tab=accommodations&error=Choose+a+valid+organize+action");
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(next), now(), id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.accommodation.organize", id, JSON.stringify({ action, studentId }), now()],
    },
  ]);
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=accommodations&saved=organized");
}

export async function shareAccommodationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("accommodation_id"), 80);
  const staffId = clean(formData.get("staff_id"), 80);
  const record = await one<{ id: string; meta: string | null; school_id: string; title: string }>(
    "SELECT id, meta, school_id, title FROM records WHERE id = ? AND app = 'accommodation'",
    id
  );
  if (!record || record.school_id !== schoolId) redirect("/accessibility?tab=accommodations&error=Support+not+found");
  const meta = parseJsonObject(record.meta);
  const studentId = String(meta.student_id || "");
  if (!studentId || !(await canManageStudent(user, studentId))) {
    redirect("/accessibility?tab=accommodations&error=You+cannot+share+that+support");
  }
  const staff = await one<{ id: string; name: string }>(
    `SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'
     AND role IN ('teacher','assistant','substitute','counselor','admin','principal','it_admin','librarian')`,
    staffId, schoolId
  );
  if (!staff) redirect("/accessibility?tab=accommodations&error=Choose+staff+from+your+school");
  const sharedWith = Array.isArray(meta.shared_with) ? (meta.shared_with as unknown[]).map(String) : [];
  const next = { ...meta, shared_with: [...new Set([...sharedWith, staff.id])] };
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(next), now(), id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.accommodation.share", id, JSON.stringify({ studentId, staff_id: staff.id }), now()],
    },
  ]);
  await notify([staff.id], {
    category: "accessibility",
    title: `Support plan shared: ${studentId}`,
    body: `${user.name} shared an accommodation record with you.`,
    link: "/accessibility?tab=accommodations",
  });
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=accommodations&saved=shared");
}

export async function notifyAccommodationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("accommodation_id"), 80);
  const record = await one<{ id: string; meta: string | null; school_id: string; title: string; body: string | null; status: string }>(
    "SELECT id, meta, school_id, title, body, status FROM records WHERE id = ? AND app = 'accommodation'",
    id
  );
  if (!record || record.school_id !== schoolId) redirect("/accessibility?tab=accommodations&error=Support+not+found");
  const meta = parseJsonObject(record.meta);
  const studentId = String(meta.student_id || "");
  if (!studentId || !(await canManageStudent(user, studentId))) {
    redirect("/accessibility?tab=accommodations&error=You+cannot+notify+for+that+support");
  }
  const parentRows = await all<{ parent_id: string }>(
    "SELECT parent_id FROM parent_links WHERE student_id = ? AND status = 'verified'",
    studentId
  );
  const recipients = [studentId, ...parentRows.map((row) => row.parent_id)];
  await notify(recipients, {
    category: "accessibility",
    title: "Your support plan was updated",
    body: record.body || "An authorized staff member shared an update about your support plan.",
    link: "/accessibility?tab=accommodations",
    priority: "high",
  });
  await logAudit(user.id, schoolId, "accessibility.accommodation.notify", id, {
    studentId,
    parents: parentRows.length,
  });
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=accommodations&saved=notified");
}
