"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";

const SUBJECTS = ["math", "science", "read"] as const;
type Subject = (typeof SUBJECTS)[number];

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function subjectOf(value: FormDataEntryValue | null): Subject {
  const subject = String(value || "");
  if (!SUBJECTS.includes(subject as Subject)) throw new Error("Unknown practice subject.");
  return subject as Subject;
}

function canManage(user: SessionUser): boolean {
  return ["teacher", "admin", "principal"].includes(user.role);
}

async function ownedActivity(user: SessionUser, id: string) {
  const row = await one<{
    id: string; school_id: string; owner_id: string; title: string; body: string | null;
    status: string; meta: string | null;
  }>("SELECT id, school_id, owner_id, title, body, status, meta FROM records WHERE id = ? AND app = 'practice_activity'", id);
  if (!row || !user.school_id || row.school_id !== user.school_id) throw new Error("Practice activity not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can change this activity.");
  return row;
}

function metaOf(raw: string | null): Record<string, string> {
  try { return JSON.parse(raw || "{}") as Record<string, string>; } catch { return {}; }
}

export async function savePracticeActivityAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !canManage(user)) throw new Error("Only teachers and school administrators can create practice activities.");
  const subject = subjectOf(formData.get("subject"));
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("instructions"), 4000);
  const classId = clean(formData.get("class_id"), 80);
  const dueAt = clean(formData.get("due_at"), 40) || null;
  const activityId = clean(formData.get("activity_id"), 80);
  if (!title || !body || !classId) redirect(`/${subject}?error=Title%2C+instructions+and+class+are+required`);
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0",
    classId
  );
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  if (!isSchoolAdmin(user) && cls.teacher_id !== user.id) throw new Error("Only the class teacher or a school administrator can assign practice to this class.");
  const stamp = now();
  const meta = JSON.stringify({ subject, class_id: cls.id, due_at: dueAt });
  if (activityId) {
    const activity = await ownedActivity(user, activityId);
    await db.prepare("UPDATE records SET title = ?, body = ?, status = 'published', visibility = 'class', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
      .run(title, body, meta, stamp, activity.id, user.school_id);
    await logAudit(user.id, user.school_id, "practice.edit", activity.id, { subject, classId: cls.id });
  } else {
    const id = uid("practice_");
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, user.school_id, "practice_activity", user.id, title, cls.name, body, "published", "class", meta, stamp, stamp);
    await logAudit(user.id, user.school_id, "practice.create", id, { subject, classId: cls.id });
  }
  revalidatePath(`/${subject}`);
  redirect(`/${subject}?saved=activity`);
}

export async function archivePracticeActivityAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !canManage(user)) throw new Error("Only teachers and school administrators can organize practice activities.");
  const subject = subjectOf(formData.get("subject"));
  const activity = await ownedActivity(user, clean(formData.get("activity_id"), 80));
  const mode = clean(formData.get("mode"), 10);
  const status = mode === "restore" ? "published" : "archived";
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(status, now(), activity.id, user.school_id);
  await logAudit(user.id, user.school_id, mode === "restore" ? "practice.restore" : "practice.organize", activity.id, { status });
  revalidatePath(`/${subject}`);
  redirect(`/${subject}?saved=organized`);
}

export async function notifyPracticeActivityAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !canManage(user)) throw new Error("Only teachers and school administrators can notify a class.");
  const subject = subjectOf(formData.get("subject"));
  const activity = await ownedActivity(user, clean(formData.get("activity_id"), 80));
  const meta = metaOf(activity.meta);
  const classId = meta.class_id;
  if (!classId) throw new Error("This activity is not linked to a class.");
  const recipients = await notifyClass(classId, {
    category: "classroom",
    title: `New ${subject === "read" ? "reading" : subject} practice: ${activity.title}`,
    body: "Open the practice page for instructions and the due date.",
    link: `/${subject}`,
    priority: "normal",
  }, user.id);
  if (!recipients.length) throw new Error("No active students or verified guardians are in this class.");
  await logAudit(user.id, user.school_id, "practice.notify", activity.id, { classId, recipients: recipients.length });
  revalidatePath(`/${subject}`);
  redirect(`/${subject}?saved=notified`);
}

export async function submitPracticeResponseAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || user.role !== "student") throw new Error("Only enrolled students can complete practice.");
  const subject = subjectOf(formData.get("subject"));
  const activityId = clean(formData.get("activity_id"), 80);
  const response = clean(formData.get("response"), 8000);
  if (!response) redirect(`/${subject}?error=Write+your+response+before+submitting`);
  const activity = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string; meta: string | null }>(
    "SELECT id, school_id, owner_id, title, status, meta FROM records WHERE id = ? AND app = 'practice_activity'",
    activityId
  );
  if (!activity || activity.school_id !== user.school_id || activity.status !== "published") throw new Error("Practice activity is not available.");
  const classId = metaOf(activity.meta).class_id;
  if (!classId) throw new Error("Practice activity is not assigned to a class.");
  const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'enrolled'", classId, user.id);
  if (!enrolled) throw new Error("This practice is not assigned to your class.");
  const existing = await one<{ id: string }>("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ?", activity.id, user.id);
  const data = JSON.stringify({ response, submitted_at: now() });
  if (existing) {
    await db.prepare("UPDATE record_responses SET data = ?, created_at = ? WHERE id = ?").run(data, now(), existing.id);
  } else {
    await db.prepare("INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)")
      .run(uid("resp_"), activity.id, user.id, data, now());
  }
  await notify([activity.owner_id], {
    category: "classroom",
    title: `Practice submitted: ${activity.title}`,
    body: `${user.name} submitted a response.`,
    link: `/${subject}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "practice.submit", activity.id, { subject });
  revalidatePath(`/${subject}`);
  redirect(`/${subject}?submitted=1`);
}

export async function reviewPracticeResponseAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !canManage(user)) throw new Error("Only teachers and school administrators can review practice.");
  const subject = subjectOf(formData.get("subject"));
  const responseId = clean(formData.get("response_id"), 80);
  const feedback = clean(formData.get("feedback"), 3000);
  if (!feedback) redirect(`/${subject}?error=Write+feedback+before+saving`);
  const response = await one<{ id: string; record_id: string; user_id: string }>(
    "SELECT id, record_id, user_id FROM record_responses WHERE id = ?",
    responseId
  );
  if (!response) throw new Error("Practice response not found.");
  const activity = await ownedActivity(user, response.record_id);
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE app = 'practice_review' AND title = ? AND status = 'active'", response.id);
  const meta = JSON.stringify({ activity_id: activity.id, student_id: response.user_id });
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, meta = ?, owner_id = ?, updated_at = ? WHERE id = ?")
      .run(feedback, meta, user.id, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("review_"), user.school_id, "practice_review", user.id, response.id, activity.title, feedback, "active", "private", meta, now(), now());
  }
  await notify([response.user_id], {
    category: "classroom",
    title: `Practice feedback: ${activity.title}`,
    body: "Your teacher added feedback to your response.",
    link: `/${subject}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "practice.review", activity.id, { responseId: response.id, subject });
  revalidatePath(`/${subject}`);
  redirect(`/${subject}?saved=review`);
}

