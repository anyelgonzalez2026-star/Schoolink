"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now } from "@/lib/db";
import { putObject, buildStorageKey, type StorageBucket } from "@/lib/storage";
import { requireUser, isSchoolAdmin, isTeacher, canAccessClass, logAudit, type SessionUser } from "@/lib/auth";
import { notify, notifyClass, markAllRead } from "@/lib/notify";
import { broadcastNotifications } from "@/lib/notification-realtime";
import { joinCode as makeJoinCode } from "@/lib/utils";

function assertSchool(user: SessionUser, schoolId: string | null | undefined) {
  if (!user.school_id || user.school_id !== schoolId) throw new Error("You do not have access to this school.");
}

async function assertTeacherOf(user: SessionUser, classId: string) {
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?", classId
  );
  if (!cls) throw new Error("Class not found.");
  assertSchool(user, cls.school_id);
  if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the class teacher or a school administrator can do this.");
  return cls;
}

/** The owning teacher, a co-teacher, or a school administrator may publish class resources. */
async function assertClassStaff(user: SessionUser, classId: string) {
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?", classId
  );
  if (!cls) throw new Error("Class not found.");
  assertSchool(user, cls.school_id);
  const coTeacher = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id
  );
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    throw new Error("Only the teaching team or a school administrator can do this.");
  }
  return cls;
}

async function enrolledStudents(classId: string) {
  return all<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled' ORDER BY u.name`,
    classId
  );
}

export async function markNotificationRead(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("id") || "");
  await db.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?").run(now(), id, user.id);
  await broadcastNotifications([user.id], "refresh");
  const link = String(formData.get("link") || "");
  if (link) redirect(link);
  revalidatePath("/notifications");
}

export async function markNotificationUnread(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("id") || "");
  await db.prepare("UPDATE notifications SET read_at = NULL WHERE id = ? AND user_id = ? AND archived_at IS NULL").run(id, user.id);
  await broadcastNotifications([user.id], "refresh");
  revalidatePath("/notifications");
}

export async function markAllNotificationsRead() {
  const user = await requireUser();
  await markAllRead(user.id);
  await broadcastNotifications([user.id], "refresh");
  revalidatePath("/notifications");
  revalidatePath("/dashboard");
}

export async function archiveNotification(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("id") || "");
  const notification = await one<{ priority: string }>("SELECT priority FROM notifications WHERE id = ? AND user_id = ?", id, user.id);
  if (notification?.priority === "urgent") redirect("/notifications?error=Urgent%20emergency%20alerts%20must%20stay%20visible.%20Mark%20it%20read%20instead.");
  await db.prepare("UPDATE notifications SET archived_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?").run(now(), now(), id, user.id);
  await broadcastNotifications([user.id], "refresh");
  revalidatePath("/notifications");
}

export async function restoreNotification(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("id") || "");
  await db.prepare("UPDATE notifications SET archived_at = NULL WHERE id = ? AND user_id = ?").run(id, user.id);
  await broadcastNotifications([user.id], "refresh");
  revalidatePath("/notifications");
}

export async function deleteNotification(formData: FormData) {
  const user = await requireUser();
  await db.prepare("DELETE FROM notifications WHERE id = ? AND user_id = ?").run(String(formData.get("id") || ""), user.id);
  await broadcastNotifications([user.id], "refresh");
  revalidatePath("/notifications");
}

export async function saveNotificationPrefs(formData: FormData) {
  const user = await requireUser();
  const email = formData.get("email") ? 1 : 0;
  const push = formData.get("push") ? 1 : 0;
  const browser = formData.get("browser") ? 1 : 0;
  const quietStart = String(formData.get("quiet_start") || "21:00");
  const quietEnd = String(formData.get("quiet_end") || "07:00");
  const digest = String(formData.get("digest") || "daily");
  const categories = formData.getAll("categories").map(String);
  await db.prepare(
    `INSERT INTO notification_prefs (user_id, email, push, browser, quiet_start, quiet_end, digest, categories)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET email=excluded.email, push=excluded.push, browser=excluded.browser,
       quiet_start=excluded.quiet_start, quiet_end=excluded.quiet_end, digest=excluded.digest, categories=excluded.categories`
  ).run(user.id, email, push, browser, quietStart, quietEnd, digest, JSON.stringify(categories));
  await broadcastNotifications([user.id], "refresh");
  redirect("/notifications?tab=preferences&saved=1");
}

export async function createClass(formData: FormData) {
  const user = await requireUser();
  if (!isTeacher(user) && !isSchoolAdmin(user)) throw new Error("Only teachers and administrators can create classes.");
  const name = String(formData.get("name") || "").trim();
  const subject = String(formData.get("subject") || "").trim();
  if (!name) redirect("/classroom?error=Class+name+is+required");
  const id = uid("c_");
  await db.prepare(
    `INSERT INTO classes (id, school_id, teacher_id, name, subject, section, room, term, period, join_code, color, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, user.id, name, subject || null, String(formData.get("section") || "") || null,
    String(formData.get("room") || "") || null, String(formData.get("term") || "Spring 2026"),
    String(formData.get("period") || "") || null, makeJoinCode(name),
    String(formData.get("color") || "#2563eb"), now()
  );
  await logAudit(user.id, user.school_id, "class.create", id, { name });
  revalidatePath("/classroom");
  redirect(`/classroom/${id}`);
}

export async function updateClass(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  await assertTeacherOf(user, classId);
  await db.prepare("UPDATE classes SET name = ?, subject = ?, section = ?, room = ?, period = ?, term = ?, color = ? WHERE id = ?")
    .run(
      String(formData.get("name") || "").trim(), String(formData.get("subject") || ""), String(formData.get("section") || ""),
      String(formData.get("room") || ""), String(formData.get("period") || ""), String(formData.get("term") || ""),
      String(formData.get("color") || "#2563eb"), classId
    );
  await logAudit(user.id, user.school_id, "class.update", classId, {});
  revalidatePath(`/classroom/${classId}`);
  revalidatePath("/classroom");
}

export async function archiveClass(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  await assertTeacherOf(user, classId);
  await db.prepare("UPDATE classes SET archived = 1 WHERE id = ?").run(classId);
  await logAudit(user.id, user.school_id, "class.archive", classId, {});
  revalidatePath("/classroom");
  redirect("/classroom");
}

export async function joinClass(formData: FormData) {
  const user = await requireUser();
  const code = String(formData.get("code") || "").trim().toUpperCase();
  const cls = await one<{ id: string; school_id: string; name: string; teacher_id: string }>(
    "SELECT id, school_id, name, teacher_id FROM classes WHERE upper(join_code) = ?", code
  );
  if (!cls) redirect("/classroom?error=No+class+matches+that+join+code");
  if (cls.school_id !== user.school_id) redirect("/classroom?error=This+class+belongs+to+another+school");
  if (user.role !== "student" && !isTeacher(user)) redirect("/classroom?error=Only+students+can+join+with+a+code");
  await db.prepare("INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (class_id, user_id) DO NOTHING")
    .run(uid("en_"), cls.id, user.id, user.role === "student" ? "student" : "co_teacher", "enrolled", now());
  await notify([cls.teacher_id], {
    category: "classroom", title: `${user.name} joined ${cls.name}`, body: user.role === "student" ? "A student joined with the class code." : "A staff member joined the class.", link: `/classroom/${cls.id}`,
  });
  await logAudit(user.id, user.school_id, "class.join", cls.id, { code });
  revalidatePath("/classroom");
  redirect(`/classroom/${cls.id}`);
}

export async function removeClassMember(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const userId = String(formData.get("user_id") || "");
  await assertTeacherOf(user, classId);
  await db.prepare("DELETE FROM enrollments WHERE class_id = ? AND user_id = ? AND role != 'teacher'").run(classId, userId);
  await logAudit(user.id, user.school_id, "class.member.remove", classId, { userId });
  revalidatePath(`/classroom/${classId}`);
}

type RubricCriterion = { criterion: string; points: number };

/** Parse one rubric criterion per line: Criterion | Points. */
function parseRubric(raw: unknown, maxPoints: number): { rubric: RubricCriterion[]; error?: string } {
  const text = String(raw ?? "").trim();
  if (!text) return { rubric: [] };
  const rubric: RubricCriterion[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("|").map((part) => part.trim());
    if (parts.length < 2) continue;
    const points = Number(parts[parts.length - 1]);
    const criterion = parts.slice(0, -1).join(" | ").trim();
    if (!criterion || !Number.isFinite(points) || points <= 0) continue;
    rubric.push({ criterion: criterion.slice(0, 160), points: Math.min(1000, Math.round(points * 2) / 2) });
    if (rubric.length >= 10) break;
  }
  if (!rubric.length) return { rubric: [], error: "Add at least one rubric line in Criterion | Points format." };
  const total = rubric.reduce((sum, item) => sum + item.points, 0);
  if (total > maxPoints) return { rubric, error: `Rubric total ${total} is more than the assignment's ${maxPoints} points.` };
  return { rubric };
}

function cleanAssignmentPoints(raw: unknown): number {
  return Math.max(1, Math.min(1000, Math.round(Number(raw || 100) || 100)));
}

function cleanAssignmentDue(raw: unknown): string | null {
  const due = String(raw || "");
  if (!due) return null;
  const date = new Date(due);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export async function createAssignment(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const cls = await assertTeacherOf(user, classId);
  const title = String(formData.get("title") || "").trim();
  if (!title) redirect(`/classroom/${classId}?tab=assignments&error=Title+is+required`);
  const points = cleanAssignmentPoints(formData.get("points"));
  const parsed = parseRubric(formData.get("rubric"), points);
  if (parsed.error) redirect(`/classroom/${classId}?tab=assignments&error=${encodeURIComponent(parsed.error)}`);
  const due = cleanAssignmentDue(formData.get("due_at"));
  const id = uid("a_");
  await db.prepare(
    `INSERT INTO assignments (id, class_id, school_id, title, instructions, type, points, due_at, rubric, status, allow_late, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, classId, cls.school_id, title, String(formData.get("instructions") || ""), String(formData.get("type") || "homework"),
    points, due, parsed.rubric.length ? JSON.stringify(parsed.rubric) : null, "published",
    formData.get("allow_late") ? 1 : 0, user.id, now()
  );
  await notifyClass(classId, {
    category: "assignments", title: `New assignment: ${title}`,
    body: `${cls.name}${due ? ` · due ${new Date(due).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}`,
    link: `/assignments/${id}`, priority: "normal",
  }, user.id);
  await logAudit(user.id, cls.school_id, "assignment.create", id, { title, classId });
  revalidatePath(`/classroom/${classId}`);
  revalidatePath("/assignments");
  redirect(`/assignments/${id}`);
}

export async function updateAssignment(formData: FormData) {
  const user = await requireUser();
  const assignmentId = String(formData.get("assignment_id") || "");
  const current = await one<{ id: string; class_id: string; title: string; points: number }>(
    "SELECT id, class_id, title, points FROM assignments WHERE id = ?", assignmentId
  );
  if (!current) throw new Error("Assignment not found.");
  await assertTeacherOf(user, current.class_id);
  const title = String(formData.get("title") || "").trim();
  if (!title) redirect(`/assignments/${assignmentId}?error=Title+is+required`);
  const points = cleanAssignmentPoints(formData.get("points"));
  const highest = await one<{ grade: number | null }>(
    "SELECT MAX(grade) AS grade FROM submissions WHERE assignment_id = ? AND status = 'graded'", assignmentId
  );
  if (highest?.grade != null && points < Number(highest.grade)) {
    redirect(`/assignments/${assignmentId}?error=${encodeURIComponent(`Points cannot be lower than an existing grade (${highest.grade}).`)}`);
  }
  const parsed = parseRubric(formData.get("rubric"), points);
  if (parsed.error) redirect(`/assignments/${assignmentId}?error=${encodeURIComponent(parsed.error)}`);
  await db.prepare(
    `UPDATE assignments SET title = ?, instructions = ?, type = ?, points = ?, due_at = ?, rubric = ?, allow_late = ? WHERE id = ?`
  ).run(
    title, String(formData.get("instructions") || ""), String(formData.get("type") || "homework"), points,
    cleanAssignmentDue(formData.get("due_at")), parsed.rubric.length ? JSON.stringify(parsed.rubric) : null,
    formData.get("allow_late") ? 1 : 0, assignmentId
  );
  await logAudit(user.id, user.school_id, "assignment.update", assignmentId, { title, points, rubric: parsed.rubric.length });
  revalidatePath(`/assignments/${assignmentId}`);
  revalidatePath(`/classroom/${current.class_id}`);
  revalidatePath("/assignments");
  redirect(`/assignments/${assignmentId}?saved=assignment`);
}

export async function duplicateAssignment(formData: FormData) {
  const user = await requireUser();
  const assignmentId = String(formData.get("assignment_id") || "");
  const source = await one<{ id: string; class_id: string; school_id: string; title: string; instructions: string; type: string; points: number; rubric: string | null; allow_late: number }>(
    "SELECT id, class_id, school_id, title, instructions, type, points, rubric, allow_late FROM assignments WHERE id = ?", assignmentId
  );
  if (!source) throw new Error("Assignment not found.");
  await assertTeacherOf(user, source.class_id);
  const targetClassId = String(formData.get("class_id") || source.class_id);
  const cls = await assertTeacherOf(user, targetClassId);
  const title = String(formData.get("title") || `${source.title} (copy)`).trim().slice(0, 160) || "Untitled assignment";
  const id = uid("a_");
  await db.prepare(
    `INSERT INTO assignments (id, class_id, school_id, title, instructions, type, points, due_at, rubric, status, allow_late, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, targetClassId, cls.school_id, title, source.instructions, source.type, source.points, null,
    source.rubric, "published", source.allow_late, user.id, now()
  );
  await notifyClass(targetClassId, {
    category: "assignments", title: `New assignment: ${title}`,
    body: `${cls.name} · copied from an existing assignment`, link: `/assignments/${id}`, priority: "normal",
  }, user.id);
  await logAudit(user.id, cls.school_id, "assignment.duplicate", id, { sourceId: assignmentId, classId: targetClassId });
  revalidatePath(`/classroom/${targetClassId}`);
  revalidatePath("/assignments");
  redirect(`/assignments/${id}?saved=duplicate`);
}

export async function submitAssignment(formData: FormData) {
  const user = await requireUser();
  const assignmentId = String(formData.get("assignment_id") || "");
  const assignment = await one<{ id: string; class_id: string; school_id: string; title: string; allow_late: number; due_at: string | null; teacher_id: string }>(
    `SELECT a.id, a.class_id, a.school_id, a.title, a.allow_late, a.due_at, c.teacher_id FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?`, assignmentId
  );
  if (!assignment) throw new Error("Assignment not found.");
  if (!user.school_id || user.school_id !== assignment.school_id) throw new Error("School access denied.");
  const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'", assignment.class_id, user.id);
  if (!enrolled) throw new Error("Only enrolled students can submit this assignment.");
  const content = String(formData.get("content") || "").trim();
  const fileIds = String(formData.get("file_ids") || "[]");
  const existing = await one<{ id: string }>("SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?", assignmentId, user.id);
  if (!existing && assignment.due_at && new Date(assignment.due_at) < new Date() && !assignment.allow_late) {
    redirect(`/assignments/${assignmentId}?error=${encodeURIComponent("This assignment does not accept late work.")}`);
  }
  if (existing) {
    await db.prepare("UPDATE submissions SET content = ?, status = 'submitted', submitted_at = ?, file_ids = ? WHERE id = ?")
      .run(content, now(), fileIds, existing.id);
  } else {
    await db.prepare(
      `INSERT INTO submissions (id, assignment_id, student_id, content, status, submitted_at, file_ids)
       VALUES (?,?,?,?,?,?,?)`
    ).run(uid("sub_"), assignmentId, user.id, content, "submitted", now(), fileIds);
  }
  await notify([assignment.teacher_id], {
    category: "submissions", title: "Submission ready to grade",
    body: `${user.name} submitted ${assignment.title}.`, link: `/assignments/${assignmentId}`, priority: "high",
  });
  await logAudit(user.id, assignment.school_id, "submission.create", assignmentId, {});
  revalidatePath(`/assignments/${assignmentId}`);
  redirect(`/assignments/${assignmentId}?submitted=1`);
}

export async function submitAssignmentWithFile(formData: FormData) {
  const user = await requireUser();
  const assignmentId = String(formData.get("assignment_id") || "");
  const assignment = await one<{ id: string; class_id: string; school_id: string; title: string; allow_late: number; due_at: string | null; teacher_id: string }>(
    `SELECT a.id, a.class_id, a.school_id, a.title, a.allow_late, a.due_at, c.teacher_id FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?`, assignmentId
  );
  if (!assignment) throw new Error("Assignment not found.");
  if (!user.school_id || user.school_id !== assignment.school_id) throw new Error("School access denied.");
  const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'", assignment.class_id, user.id);
  if (!enrolled) throw new Error("Only enrolled students can submit this assignment.");
  const graded = await one("SELECT 1 FROM submissions WHERE assignment_id = ? AND student_id = ? AND status = 'graded'", assignmentId, user.id);
  if (graded) throw new Error("This submission has already been graded and cannot be changed.");
  const prior = await one("SELECT 1 FROM submissions WHERE assignment_id = ? AND student_id = ?", assignmentId, user.id);
  if (!prior && assignment.due_at && new Date(assignment.due_at) < new Date() && !assignment.allow_late) {
    redirect(`/assignments/${assignmentId}?error=${encodeURIComponent("This assignment does not accept late work.")}`);
  }
  const content = String(formData.get("content") || "").trim();
  const file = formData.get("file");
  let fileIds: string[] = [];
  if (file instanceof File && file.size > 0) {
    if (file.size > 12 * 1024 * 1024) throw new Error("Attachments must be 12 MB or smaller in this deployment.");
    const fileId = uid("file_");
    const bucket: StorageBucket = "classroom-assignments";
    const key = buildStorageKey(bucket, {
      schoolId: user.school_id,
      fileId,
      name: file.name,
      classId: assignment.class_id,
      subpath: ["submissions", user.id],
    });
    await putObject(bucket, key, Buffer.from(await file.arrayBuffer()), file.type || "application/octet-stream");
    await db.prepare(
      `INSERT INTO files (id, school_id, owner_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(fileId, user.school_id, user.id, file.name.slice(0, 180), file.type || "application/octet-stream", file.size, key, bucket, "private", assignment.class_id, now());
    await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(uid("fv_"), fileId, key, bucket, file.size, user.id, now());
    fileIds = [fileId];
  }
  if (!content && !fileIds.length) throw new Error("Add a response or attach a file before turning in.");
  const existing = await one<{ id: string }>("SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?", assignmentId, user.id);
  if (existing) {
    await db.prepare("UPDATE submissions SET content = ?, status = 'submitted', submitted_at = ?, file_ids = ? WHERE id = ?")
      .run(content, now(), JSON.stringify(fileIds), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO submissions (id, assignment_id, student_id, content, status, submitted_at, file_ids)
       VALUES (?,?,?,?,?,?,?)`
    ).run(uid("sub_"), assignmentId, user.id, content, "submitted", now(), JSON.stringify(fileIds));
  }
  await notify([assignment.teacher_id], {
    category: "submissions", title: "Submission ready to grade",
    body: `${user.name} submitted ${assignment.title}.`, link: `/assignments/${assignmentId}`, priority: "high",
  });
  await logAudit(user.id, assignment.school_id, "submission.create", assignmentId, { attachment: fileIds.length > 0 });
  revalidatePath(`/assignments/${assignmentId}`);
  redirect(`/assignments/${assignmentId}?submitted=1`);
}

export async function gradeSubmission(formData: FormData) {
  const user = await requireUser();
  const submissionId = String(formData.get("submission_id") || "");
  const sub = await one<{ id: string; assignment_id: string; student_id: string; class_id: string; school_id: string; points: number; title: string; teacher_id: string }>(
    `SELECT s.id, s.assignment_id, s.student_id, a.class_id, a.school_id, a.points, a.title, c.teacher_id
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id WHERE s.id = ?`, submissionId
  );
  if (!sub) throw new Error("Submission not found.");
  await assertTeacherOf(user, sub.class_id);
  const grade = Number(formData.get("grade"));
  if (!Number.isFinite(grade) || grade < 0 || grade > sub.points) throw new Error(`Grade must be between 0 and ${sub.points}.`);
  const feedback = String(formData.get("feedback") || "");
  await db.prepare("UPDATE submissions SET grade = ?, feedback = ?, status = 'graded', graded_by = ?, graded_at = ? WHERE id = ?")
    .run(grade, feedback, user.id, now(), submissionId);
  const parents = (await all<{ id: string }>(
    `SELECT pl.parent_id as id FROM parent_links pl WHERE pl.student_id = ? AND pl.status = 'verified'`, sub.student_id
  )).map((p) => p.id);
  await notify([sub.student_id, ...parents], {
    category: "grades", title: `${sub.title} was graded`,
    body: `Score: ${grade}/${sub.points}${feedback ? " · Feedback is ready" : ""}.`,
    link: `/assignments/${sub.assignment_id}`, priority: "normal",
  });
  await logAudit(user.id, sub.school_id, "submission.grade", sub.assignment_id, { studentId: sub.student_id, grade });
  revalidatePath(`/assignments/${sub.assignment_id}`);
  revalidatePath("/dashboard");
}

export async function saveAttendance(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  await assertTeacherOf(user, classId);
  const date = String(formData.get("date") || new Date().toISOString().slice(0, 10));
  const roster = await all<{ user_id: string }>("SELECT user_id FROM enrollments WHERE class_id = ? AND role = 'student'", classId);
  for (const r of roster) {
    const status = String(formData.get(`status_${r.user_id}`) || "present");
    await db.prepare(
      `INSERT INTO attendance (id, class_id, student_id, date, status, marked_by, created_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(class_id, student_id, date) DO UPDATE SET status = excluded.status, marked_by = excluded.marked_by`
    ).run(uid("att_"), classId, r.user_id, date, status, user.id, now());
  }
  await logAudit(user.id, user.school_id, "attendance.mark", classId, { date });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=attendance&saved=1`);
}

/* ------------------------- Classroom resources, groups ------------------------- */

export async function createClassResource(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const cls = await assertClassStaff(user, classId);
  const title = String(formData.get("title") || "").trim().slice(0, 140);
  const rawUrl = String(formData.get("url") || "").trim().slice(0, 500);
  const body = String(formData.get("body") || "").trim().slice(0, 2000);
  const failure = (message: string) => redirect(`/classroom/${classId}?tab=resources&error=${encodeURIComponent(message)}`);
  if (!title) failure("Resource title is required");
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) failure("Links must start with http:// or https://");
  const id = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, "class_resource", user.id, title, rawUrl ? "Link" : "Note", body || null,
    "active", "class", JSON.stringify({ class_id: classId, url: rawUrl || null }), now(), now()
  );
  await notifyClass(classId, {
    category: "classroom",
    title: `New class resource: ${title}`,
    body: `${cls.name}${rawUrl ? " · link shared" : " · note shared"}`,
    link: `/classroom/${classId}?tab=resources`,
  }, user.id);
  await logAudit(user.id, user.school_id, "class.resource.create", id, { classId, title, link: !!rawUrl });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=resources&saved=1`);
}

export async function deleteClassResource(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const resourceId = String(formData.get("resource_id") || "");
  const record = await one<{ id: string; owner_id: string; school_id: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, meta FROM records WHERE id = ? AND app = 'class_resource'", resourceId
  );
  if (!record) throw new Error("Resource not found.");
  assertSchool(user, record.school_id);
  let meta: { class_id?: string } = {};
  try { meta = JSON.parse(record.meta || "{}"); } catch {}
  if (meta.class_id !== classId) throw new Error("Resource does not belong to this class.");
  if (record.owner_id !== user.id) await assertTeacherOf(user, classId);
  await db.prepare("DELETE FROM records WHERE id = ?").run(resourceId);
  await logAudit(user.id, user.school_id, "class.resource.delete", resourceId, { classId });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=resources&deleted=1`);
}

export async function createClassGroup(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  await assertTeacherOf(user, classId);
  const students = await enrolledStudents(classId);
  if (!students.length) redirect(`/classroom/${classId}?tab=groups&error=No+students+are+enrolled+yet`);
  const stamp = now();

  if (formData.get("auto_split")) {
    const size = Math.max(2, Math.min(6, Number(formData.get("group_size") || 4)));
    const shuffled = [...students];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const groups: Array<{ title: string; members: string[] }> = [];
    for (let i = 0; i < shuffled.length; i += size) {
      groups.push({
        title: `Group ${String.fromCharCode(65 + groups.length)}`,
        members: shuffled.slice(i, i + size).map((s) => s.id),
      });
    }
    for (const group of groups) {
      await db.prepare(
        `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        uid("rec_"), user.school_id, "class_group", user.id, group.title, `${group.members.length} students`,
        null, "active", "class", JSON.stringify({ class_id: classId, members: group.members, auto: true }), stamp, stamp
      );
    }
    await logAudit(user.id, user.school_id, "class.group.auto", classId, { groups: groups.length, size });
    revalidatePath(`/classroom/${classId}`);
    redirect(`/classroom/${classId}?tab=groups&created=${groups.length}`);
  }

  const name = String(formData.get("name") || "").trim().slice(0, 60);
  const selected = formData.getAll("members").map(String);
  const valid = new Set(students.map((s) => s.id));
  const members = [...new Set(selected.filter((id) => valid.has(id)))];
  if (!name) redirect(`/classroom/${classId}?tab=groups&error=Group+name+is+required`);
  if (members.length < 2) redirect(`/classroom/${classId}?tab=groups&error=Choose+at+least+two+enrolled+students`);
  const id = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, "class_group", user.id, name, `${members.length} students`, null,
    "active", "class", JSON.stringify({ class_id: classId, members }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "class.group.create", id, { classId, members: members.length });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=groups&created=1`);
}

export async function deleteClassGroup(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const groupId = String(formData.get("group_id") || "");
  await assertTeacherOf(user, classId);
  const group = await one<{ id: string; meta: string | null }>("SELECT id, meta FROM records WHERE id = ? AND app = 'class_group'", groupId);
  if (!group) throw new Error("Group not found.");
  let meta: { class_id?: string } = {};
  try { meta = JSON.parse(group.meta || "{}"); } catch {}
  if (meta.class_id !== classId) throw new Error("Group does not belong to this class.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(groupId);
  await logAudit(user.id, user.school_id, "class.group.delete", groupId, { classId });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=groups&deleted=1`);
}

export async function saveParticipation(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  await assertTeacherOf(user, classId);
  const studentId = String(formData.get("student_id") || "");
  const students = await enrolledStudents(classId);
  const student = students.find((s) => s.id === studentId);
  if (!student) redirect(`/classroom/${classId}?tab=participation&error=Choose+an+enrolled+student`);
  const points = Number(formData.get("points"));
  if (!Number.isInteger(points) || points < -5 || points > 5) {
    redirect(`/classroom/${classId}?tab=participation&error=Points+must+be+a+whole+number+from+-5+to+5`);
  }
  const note = String(formData.get("note") || "").trim().slice(0, 300);
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, "class_participation", user.id, `${points > 0 ? "+" : ""}${points} points`, student.name,
    note || null, "active", "class", JSON.stringify({ class_id: classId, student_id: studentId, points, date: stamp.slice(0, 10) }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "class.participation.save", id, { classId, studentId, points });
  revalidatePath(`/classroom/${classId}`);
  redirect(`/classroom/${classId}?tab=participation&saved=1`);
}

export async function uploadFile(formData: FormData) {
  const user = await requireUser();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose a file to upload.");
  if (file.size > 12 * 1024 * 1024) throw new Error("Files must be 12 MB or smaller in this deployment.");
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    assertSchool(user, (await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId))?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot add files to that class.");
  }
  if (!user.school_id) throw new Error("No school membership.");
  const id = uid("file_");
  const bucket: StorageBucket = classId ? "classroom-assignments" : visibility === "school" ? "shared-resources" : "private-files";
  const key = buildStorageKey(bucket, { schoolId: user.school_id, fileId: id, name: file.name, classId });
  await putObject(bucket, key, Buffer.from(await file.arrayBuffer()), file.type || "application/octet-stream");
  await db.prepare(
    `INSERT INTO files (id, school_id, owner_id, folder_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, user.id, String(formData.get("folder_id") || "") || null, file.name.slice(0, 180), file.type || "application/octet-stream", file.size, key, bucket, visibility, classId, now());
  await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("fv_"), id, key, bucket, file.size, user.id, now());
  await logAudit(user.id, user.school_id, "file.upload", id, { name: file.name, size: file.size });
  revalidatePath("/drive");
  redirect("/drive?uploaded=1");
}
