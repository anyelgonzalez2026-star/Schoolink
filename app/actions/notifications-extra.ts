"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, one, now, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isTeacher, requireUser, ROLES, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  DELIVERY_CHANNELS,
  NOTIFICATION_CATEGORIES,
  parseJson,
  nextReminderDue,
  parseReminderDue,
  parseReminderRecurrence,
  safeNotificationReturn,
  safeReminderLink,
  type Audience,
  type ReminderMeta,
  type ReminderPriority,
} from "@/lib/notifications";

function clean(value: unknown, max = 1000): string {
  return String(value ?? "").trim().slice(0, max);
}

function schoolFor(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for notifications.");
  if (user.role === "district_admin") throw new Error("District administrators do not send school notifications.");
  return user.school_id;
}

function fail(path: string, message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}

function parsePriority(value: unknown, admin: boolean): ReminderPriority {
  const priority = String(value || "normal");
  if (priority === "normal" || priority === "high" || (priority === "urgent" && admin)) return priority;
  return "normal";
}

function parseAudience(value: unknown): Audience {
  const audience = String(value || "self");
  if (["self", "class", "school", "staff", "students", "parents", "role"].includes(audience)) {
    return audience as Audience;
  }
  return "self";
}

async function recipientsFor(
  user: SessionUser,
  audience: Audience,
  classId: string,
  role: string,
  ownerId = user.id
): Promise<string[]> {
  const schoolId = schoolFor(user);
  if (audience === "self") return [ownerId];
  if (audience === "class") {
    if (!classId) throw new Error("Choose a class.");
    if (!(await canAccessClass(user, classId))) throw new Error("You cannot notify that class.");
    const cls = await one<{ teacher_id: string }>("SELECT teacher_id FROM classes WHERE id = ? AND school_id = ?", classId, schoolId);
    const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role IN ('co_teacher','teacher')", classId, user.id);
    if (!isSchoolAdmin(user) && (!isTeacher(user) || (cls?.teacher_id !== user.id && !coTeacher))) {
      throw new Error("Only the class teaching team or a school administrator can notify that class.");
    }
    const rows = await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?
       UNION
       SELECT pl.parent_id AS id FROM enrollments e
       JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
       JOIN users s ON s.id = pl.student_id AND s.status = 'active' AND s.school_id = ?
       WHERE e.class_id = ? AND e.role = 'student'`,
      classId, schoolId, schoolId, schoolId, classId
    );
    return [...new Set(rows.map((row) => row.id))];
  }

  const admin = isSchoolAdmin(user);
  if (!admin) throw new Error("Only a school administrator can use that audience.");
  if (audience === "school") {
    return (await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", schoolId)).map((row) => row.id);
  }
  if (audience === "staff") {
    return (await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','principal','admin','librarian','counselor','it_admin','substitute','assistant')`,
      schoolId
    )).map((row) => row.id);
  }
  if (audience === "students") {
    return (await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role = 'student'", schoolId)).map((row) => row.id);
  }
  if (audience === "parents") {
    return (await all<{ id: string }>(
      `SELECT DISTINCT pl.parent_id AS id FROM parent_links pl
       JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
       JOIN users s ON s.id = pl.student_id AND s.status = 'active' AND s.school_id = ?
       WHERE pl.status = 'verified'`,
      schoolId, schoolId
    )).map((row) => row.id);
  }
  if (!ROLES.includes(role as (typeof ROLES)[number]) || role === "district_admin") throw new Error("Choose a valid school role.");
  return (await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role = ?",
    schoolId, role
  )).map((row) => row.id);
}

function deliveryStatements(input: {
  schoolId: string;
  ownerId: string;
  reminderId?: string;
  alertId?: string;
  recipients: number;
}): Array<{ sql: string; params: unknown[] }> {
  return DELIVERY_CHANNELS.map((channel) => ({
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      uid("nd_"),
      input.schoolId,
      "notification_delivery",
      input.ownerId,
      channel.key,
      channel.status,
      channel.detail,
      channel.status,
      "school",
      JSON.stringify({
        channel: channel.key,
        status: channel.status,
        detail: channel.detail,
        recipients: input.recipients,
        reminder_id: input.reminderId || null,
        alert_id: input.alertId || null,
        checked_at: now(),
      }),
      now(),
      now(),
    ],
  }));
}

export async function createReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isSchoolAdmin(user) && !isTeacher(user)) fail("/notifications?tab=reminders", "Only teachers and school administrators can schedule reminders.");
  const title = clean(formData.get("title"), 180);
  const body = clean(formData.get("body"), 4000);
  const category = clean(formData.get("category"), 40);
  const dueRaw = clean(formData.get("due_at"), 40);
  const audience = parseAudience(formData.get("audience"));
  const classId = clean(formData.get("class_id"), 80);
  const role = clean(formData.get("role"), 40);
  const link = safeReminderLink(formData.get("link"));
  const priority = parsePriority(formData.get("priority"), isSchoolAdmin(user));
  const recurrence = parseReminderRecurrence(formData.get("recurrence"));
  const dueAt = parseReminderDue(dueRaw, user.school_timezone || "UTC");
  if (!title) fail("/notifications?tab=reminders", "Add a reminder title.");
  if (!dueAt) fail("/notifications?tab=reminders", "Choose a valid due date and time.");
  if (!NOTIFICATION_CATEGORIES.includes(category as (typeof NOTIFICATION_CATEGORIES)[number])) {
    fail("/notifications?tab=reminders", "Choose a valid notification category.");
  }
  if (!isSchoolAdmin(user) && !["self", "class"].includes(audience)) {
    fail("/notifications?tab=reminders", "Only a school administrator can send to that audience.");
  }
  try {
    await recipientsFor(user, audience, classId, role);
  } catch (error) {
    fail("/notifications?tab=reminders", error instanceof Error ? error.message : "Choose a valid audience.");
  }

  const meta: ReminderMeta & { category: string } = {
    due_at: dueAt,
    audience,
    class_id: audience === "class" ? classId : null,
    role: audience === "role" ? role : null,
    priority,
    recurrence,
    link: link || null,
    category,
    created_by: user.id,
    sent_at: null,
    last_sent_at: null,
    next_due_at: null,
    sent_count: 0,
    recipient_count: 0,
    error: null,
  };
  const id = uid("rem_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "notification_reminder", user.id, title, category, body || null, "scheduled", audience === "self" ? "private" : "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "notification.reminder.create", id, JSON.stringify({ audience, due_at: meta.due_at, priority }), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&saved=reminder");
}

export async function deleteReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  const id = clean(formData.get("reminder_id"), 80);
  const reminder = await one<{ id: string; owner_id: string; status: string }>(
    "SELECT id, owner_id, status FROM records WHERE id = ? AND app = 'notification_reminder' AND school_id = ?",
    id, schoolId
  );
  if (!reminder) fail("/notifications?tab=reminders", "Reminder not found.");
  if (reminder.owner_id !== user.id && !isSchoolAdmin(user)) fail("/notifications?tab=reminders", "Only the creator or an administrator can delete this reminder.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "notification.reminder.delete", id, JSON.stringify({ status: reminder.status }), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&saved=deleted");
}

export async function runDueRemindersAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isSchoolAdmin(user) && !isTeacher(user)) fail("/notifications?tab=reminders", "Only teachers and school administrators can run reminders.");
  const admin = isSchoolAdmin(user);
  const requestedId = clean(formData.get("reminder_id"), 80);
  const rows = await all<{
    id: string; owner_id: string; title: string; body: string | null; subtitle: string; meta: string | null;
  }>(
    `SELECT id, owner_id, title, body, subtitle, meta FROM records
     WHERE app = 'notification_reminder' AND school_id = ? AND status = 'scheduled'
       AND (owner_id = ? OR ? = 1)
       AND (? = '' OR id = ?)
       AND (meta::jsonb ->> 'due_at')::timestamptz <= now()
     ORDER BY (meta::jsonb ->> 'due_at')::timestamptz ASC
     LIMIT 10`,
    schoolId, user.id, admin ? 1 : 0, requestedId, requestedId
  );
  if (!rows.length) redirect("/notifications?tab=reminders&ran=0");

  const statements: Array<{ sql: string; params: unknown[] }> = [];
  let created = 0;
  for (const row of rows) {
    const meta = parseJson<ReminderMeta>(row.meta, {});
    const audience = parseAudience(meta.audience);
    const category = clean(row.subtitle, 40) || "announcements";
    const priority: ReminderPriority = meta.priority === "urgent" && admin ? "urgent" : meta.priority === "high" ? "high" : "normal";
    let recipients: string[] = [];
    try {
      recipients = await recipientsFor(user, audience, String(meta.class_id || ""), String(meta.role || ""), row.owner_id);
    } catch {
      recipients = [];
    }
    if (!recipients.length) {
      statements.push({
        sql: "UPDATE records SET status = 'failed', meta = ?, updated_at = ? WHERE id = ?",
        params: [JSON.stringify({ ...meta, sent_at: now(), recipient_count: 0, error: "No eligible recipients" }), now(), row.id],
      });
      continue;
    }
    await notify(recipients, {
      category,
      title: row.title,
      body: row.body || "",
      link: meta.link || undefined,
      priority,
    });
    created += 1;
    const recurrence = parseReminderRecurrence(meta.recurrence);
    const nextDue = nextReminderDue(String(meta.due_at || now()), recurrence);
    const nextMeta = {
      ...meta,
      sent_at: now(),
      last_sent_at: now(),
      next_due_at: nextDue,
      due_at: nextDue || meta.due_at,
      sent_count: Number(meta.sent_count || 0) + 1,
      recipient_count: recipients.length,
      error: null,
    };
    statements.push(
      { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [nextDue ? "scheduled" : "sent", JSON.stringify(nextMeta), now(), row.id] },
      ...deliveryStatements({ schoolId, ownerId: row.owner_id, reminderId: row.id, recipients: recipients.length }),
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), schoolId, user.id, "notification.reminder.run", row.id, JSON.stringify({ recipients: recipients.length, priority }), now()],
      }
    );
  }
  await batch(statements);
  revalidatePath("/notifications");
  redirect(`/notifications?tab=reminders&ran=${created}`);
}

export async function retryReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  const id = clean(formData.get("reminder_id"), 80);
  const reminder = await one<{ id: string; owner_id: string; status: string; meta: string | null }>(
    "SELECT id, owner_id, status, meta FROM records WHERE id = ? AND app = 'notification_reminder' AND school_id = ?",
    id, schoolId
  );
  if (!reminder) fail("/notifications?tab=reminders", "Reminder not found.");
  if (reminder.owner_id !== user.id && !isSchoolAdmin(user)) fail("/notifications?tab=reminders", "Only the creator or an administrator can retry this reminder.");
  if (reminder.status !== "failed") fail("/notifications?tab=reminders", "Only a failed reminder can be retried.");
  const meta = { ...parseJson<ReminderMeta>(reminder.meta, {}), due_at: now(), error: null, sent_at: null };
  await batch([
    { sql: "UPDATE records SET status = 'scheduled', meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "notification.reminder.retry", id, JSON.stringify({ previous_status: reminder.status }), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&retried=1");
}

export async function sendEmergencyAlertAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=alerts", "Only a school administrator or principal can send an emergency alert.");
  const title = clean(formData.get("title"), 180);
  const body = clean(formData.get("body"), 4000);
  const audience = parseAudience(formData.get("audience"));
  const classId = clean(formData.get("class_id"), 80);
  const role = clean(formData.get("role"), 40);
  const link = safeReminderLink(formData.get("link"));
  const mandatory = !!formData.get("mandatory");
  if (!title || !body) fail("/notifications?tab=alerts", "Add a title and message for the alert.");
  if (["self"].includes(audience)) fail("/notifications?tab=alerts", "Choose a school, role, or class audience for an emergency alert.");
  let recipients: string[];
  try {
    recipients = await recipientsFor(user, audience, classId, role);
  } catch (error) {
    fail("/notifications?tab=alerts", error instanceof Error ? error.message : "Choose a valid audience.");
  }
  if (!recipients.length) fail("/notifications?tab=alerts", "No active users match that audience.");
  await notify(recipients, { category: "security", title, body, link: link || "/notifications", priority: "urgent" });
  const id = uid("alert_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "notification_alert", user.id, title, mandatory ? "Mandatory emergency" : "Emergency alert", body, "sent", "school", JSON.stringify({ audience, class_id: classId || null, role: role || null, mandatory, recipients: recipients.length, link }), stamp, stamp],
    },
    ...deliveryStatements({ schoolId, ownerId: user.id, alertId: id, recipients: recipients.length }),
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "notification.emergency.send", id, JSON.stringify({ audience, recipients: recipients.length, mandatory }), stamp],
    },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=alerts&sent=1");
}

export async function completeNotificationAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("id"), 80);
  const returnTo = safeNotificationReturn(formData.get("return_to"));
  const notification = await one<{ id: string; link: string | null; priority: string }>("SELECT id, link, priority FROM notifications WHERE id = ? AND user_id = ?", id, user.id);
  if (!notification) fail(returnTo, "Notification not found.");
  if (notification.priority === "urgent") fail(returnTo, "Urgent emergency alerts must stay visible. Mark it read instead.");
  const stamp = now();
  await batch([
    { sql: "UPDATE notifications SET read_at = COALESCE(read_at, ?), archived_at = ? WHERE id = ? AND user_id = ?", params: [stamp, stamp, id, user.id] },
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("na_"), user.school_id, "notification_action", user.id, id, "done", notification.link, "done", "private", JSON.stringify({ action: "done", notification_id: id }), stamp, stamp],
    },
  ]);
  revalidatePath("/notifications");
  redirect(returnTo);
}

export async function snoozeNotificationAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("id"), 80);
  const hours = Math.max(1, Math.min(168, Number(formData.get("hours") || 1)));
  const returnTo = safeNotificationReturn(formData.get("return_to"));
  const notification = await one<{ id: string; priority: string }>("SELECT id, priority FROM notifications WHERE id = ? AND user_id = ?", id, user.id);
  if (!notification) fail(returnTo, "Notification not found.");
  if (notification.priority === "urgent") fail(returnTo, "Urgent emergency alerts cannot be snoozed.");
  const until = new Date(Date.now() + hours * 3600000).toISOString();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("sn_"), user.school_id, "notification_snooze", user.id, id, `${hours} hour${hours === 1 ? "" : "s"}`, null, "active", "private", JSON.stringify({ until, hours }), now(), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}snoozed=${hours}`);
}
