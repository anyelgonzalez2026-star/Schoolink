"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, isTeacher, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { NOTIFICATION_CATEGORIES, parseJson, parseReminderDue, parseReminderRecurrence, type ReminderMeta, type ReminderPriority } from "@/lib/notifications";

type Kind = "category" | "channel" | "push" | "email" | "action" | "prefs" | "monitor";

const KINDS: Record<Kind, { app: string; tab: string; label: string; adminOnly: boolean }> = {
  category: { app: "notification_category", tab: "categories", label: "category", adminOnly: true },
  channel: { app: "notification_channel", tab: "channels", label: "channel", adminOnly: true },
  push: { app: "notification_push", tab: "channels", label: "push provider", adminOnly: true },
  email: { app: "notification_email", tab: "channels", label: "email provider", adminOnly: true },
  action: { app: "notification_action_template", tab: "actions", label: "action template", adminOnly: false },
  prefs: { app: "notification_prefs_template", tab: "preferences", label: "preference profile", adminOnly: false },
  monitor: { app: "notification_monitor", tab: "monitoring", label: "monitoring run", adminOnly: true },
};

const CHANNEL_KEYS = ["in_app", "browser", "email", "push", "sms"] as const;
const ACTION_TYPES = ["done", "open", "snooze", "link"] as const;
const DIGESTS = ["off", "daily", "weekly"] as const;
const PRIORITIES = ["normal", "high", "urgent"] as const;
const STAFF_ROLES = ["teacher", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"] as const;

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function slug(value: unknown): string {
  const text = clean(value, 40).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return text.slice(0, 40);
}

function allow<T extends string>(value: unknown, list: readonly T[], fallback: T): T {
  const text = String(value ?? "");
  return (list as readonly string[]).includes(text) ? (text as T) : fallback;
}

function list(value: unknown, allowed: readonly string[]): string[] {
  const values = String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  return [...new Set(values.filter((item) => allowed.includes(item)))].slice(0, 20);
}

function multi(formData: FormData, name: string, allowed: readonly string[]): string[] {
  return list(formData.getAll(name).map(String).join(","), allowed);
}

function bool(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

function kindFrom(value: unknown): Kind {
  const text = String(value ?? "");
  if (text in KINDS) return text as Kind;
  throw new Error("Unknown notification library type.");
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id || user.role === "district_admin") {
    throw new Error("A school staff membership is required for notification settings.");
  }
  return user.school_id;
}

function fail(path: string, message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}

function requireManage(user: SessionUser, kind: Kind): string {
  if (!isStaff(user)) fail(`/notifications?tab=${KINDS[kind].tab}`, "Only school staff can manage notification settings.");
  if (KINDS[kind].adminOnly && !isSchoolAdmin(user)) {
    fail(`/notifications?tab=${KINDS[kind].tab}`, `Only a school administrator or principal can manage each ${KINDS[kind].label}.`);
  }
  return requireSchool(user);
}

/** Honest provider detection. No credentials means no delivery claim. */
function providerConfigured(channel: string): boolean {
  if (channel === "in_app") return true;
  if (channel === "browser") return true; // browser permission is a client capability, not a server provider
  if (channel === "email") return !!process.env.EMAIL_PROVIDER_API_KEY;
  if (channel === "push") return !!(process.env.PUSH_PROVIDER_PUBLIC_KEY && process.env.PUSH_PROVIDER_PRIVATE_KEY);
  if (channel === "sms") return !!process.env.SMS_PROVIDER_API_KEY;
  return false;
}

async function itemFor(user: SessionUser, kind: Kind, id: string, schoolId: string, adminOnlyManage = true) {
  const item = await one<{
    id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
    status: string; visibility: string; meta: string | null;
  }>(
    "SELECT id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, KINDS[kind].app, schoolId
  );
  if (!item) fail(`/notifications?tab=${KINDS[kind].tab}`, "That record was not found in your school.");
  if (adminOnlyManage && item.owner_id !== user.id && !isSchoolAdmin(user)) {
    fail(`/notifications?tab=${KINDS[kind].tab}`, "Only the owner or a school administrator can change that record.");
  }
  return item;
}

async function staffRecipientsFor(user: SessionUser, audience: string, classId: string): Promise<string[]> {
  const schoolId = requireSchool(user);
  if (audience === "self") return [user.id];
  if (audience === "staff") {
    return (await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active'
       AND role IN (${STAFF_ROLES.map(() => "?").join(",")})`,
      schoolId, ...STAFF_ROLES
    )).map((row) => row.id);
  }
  if (audience === "class") {
    if (!classId) fail("/notifications", "Choose a class.");
    if (!(await canAccessClass(user, classId))) fail("/notifications", "You cannot notify that class.");
    return (await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active'
       UNION SELECT pl.parent_id AS id FROM enrollments e
       JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       JOIN users p ON p.id = pl.parent_id AND p.status = 'active' AND p.school_id = ?
       JOIN users s ON s.id = pl.student_id AND s.status = 'active' AND s.school_id = ?
       WHERE e.class_id = ? AND e.role = 'student'`,
      classId, schoolId, schoolId, classId
    )).map((row) => row.id);
  }
  if (audience === "school") {
    if (!isSchoolAdmin(user)) fail("/notifications", "Only a school administrator can notify the whole school.");
    return (await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND status = 'active'",
      schoolId
    )).map((row) => row.id);
  }
  fail("/notifications", "Choose a valid audience.");
}

function tabWithNotice(kind: Kind, saved: string): string {
  return `/notifications?tab=${KINDS[kind].tab}&saved=${saved}`;
}

/* ------------------------------- Create/edit ------------------------------- */

export async function saveNotificationItemAction(formData: FormData) {
  const user = await requireUser();
  const kind = kindFrom(formData.get("kind"));
  const schoolId = requireManage(user, kind);
  const itemId = clean(formData.get("item_id"), 80);
  const title = clean(formData.get("title"), 160);
  const subtitle = clean(formData.get("subtitle"), 120);
  const body = clean(formData.get("body"), 4000);
  if (!title) fail(`/notifications?tab=${KINDS[kind].tab}`, "Add a name.");

  const existing = itemId
    ? await one<{ id: string; owner_id: string; subtitle: string | null; status: string; meta: string | null; visibility: string }>(
      "SELECT id, owner_id, subtitle, status, meta, visibility FROM records WHERE id = ? AND app = ? AND school_id = ?",
      itemId, KINDS[kind].app, schoolId
    )
    : undefined;
  if (itemId && !existing) fail(`/notifications?tab=${KINDS[kind].tab}`, "That record was not found in your school.");
  if (existing && existing.owner_id !== user.id && !isSchoolAdmin(user)) {
    fail(`/notifications?tab=${KINDS[kind].tab}`, "Only the owner or a school administrator can edit that record.");
  }

  const oldMeta = parseJson<Record<string, unknown>>(existing?.meta, {});
  const meta: Record<string, unknown> = { ...oldMeta };

  let nextSubtitle = subtitle;
  let status = existing?.status || "active";
  let visibility = existing?.visibility || (KINDS[kind].adminOnly ? "school" : "private");

  if (kind === "category") {
    const key = slug(subtitle || title);
    if (key.length < 2) fail("/notifications?tab=categories", "Add a category key of at least two letters.");
    const clash = await one<{ id: string }>(
      "SELECT id FROM records WHERE app = 'notification_category' AND school_id = ? AND subtitle = ? AND id <> ? LIMIT 1",
      schoolId, key, itemId || ""
    );
    if (clash) fail("/notifications?tab=categories", "Another category already uses that key.");
    nextSubtitle = key;
    meta.key = key;
    meta.color = allow(formData.get("color"), ["blue", "green", "amber", "red", "purple", "default"], "blue");
    meta.default_priority = allow(formData.get("default_priority"), PRIORITIES, "normal");
    const categoryRoles = multi(formData, "roles", STAFF_ROLES);
    if (formData.has("roles")) meta.roles = categoryRoles;
    status = bool(formData.get("active")) || formData.get("active") === null ? "active" : "paused";
  } else if (kind === "channel") {
    const channel = allow(subtitle, CHANNEL_KEYS, "in_app");
    nextSubtitle = channel;
    meta.channel = channel;
    meta.provider_status = channel === "browser" ? "permission" : providerConfigured(channel) ? "configured" : "not_configured";
    meta.detail = clean(formData.get("body"), 400);
    status = channel === "in_app" ? "active" : channel === "browser" ? "client" : meta.provider_status === "configured" ? "active" : "not_configured";
  } else if (kind === "push" || kind === "email") {
    nextSubtitle = subtitle || (kind === "push" ? "web-push" : "smtp");
    meta.provider = nextSubtitle;
    meta.environment = clean(formData.get("environment"), 30) || "preview";
    meta.provider_status = "not_configured";
    status = allow(formData.get("status"), ["pending", "not_configured"], "not_configured");
    meta.detail = body;
  } else if (kind === "action") {
    nextSubtitle = allow(subtitle, ACTION_TYPES, "done");
    meta.action_type = nextSubtitle;
    meta.target = clean(formData.get("target"), 300);
    const actionRoles = multi(formData, "roles", STAFF_ROLES);
    if (formData.has("roles")) meta.roles = actionRoles;
  } else if (kind === "prefs") {
    const quietStart = clean(formData.get("quiet_start"), 5) || "21:00";
    const quietEnd = clean(formData.get("quiet_end"), 5) || "07:00";
    nextSubtitle = allow(subtitle, DIGESTS, "daily");
    meta.digest = nextSubtitle;
    meta.quiet_start = /^\d{2}:\d{2}$/.test(quietStart) ? quietStart : "21:00";
    meta.quiet_end = /^\d{2}:\d{2}$/.test(quietEnd) ? quietEnd : "07:00";
    const prefCategories = multi(formData, "categories", [...NOTIFICATION_CATEGORIES]);
    if (formData.has("categories")) meta.categories = prefCategories;
    const prefRoles = multi(formData, "roles", STAFF_ROLES);
    if (formData.has("roles")) meta.roles = prefRoles;
  } else if (kind === "monitor") {
    nextSubtitle = clean(formData.get("scope"), 20) || "school";
    meta.scope = nextSubtitle;
    meta.notes = body;
  }

  meta.detail = meta.detail ?? body;
  meta.updated_by = user.id;
  const stamp = now();
  const id = existing?.id || uid(`nl_${kind}_`);
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, nextSubtitle, body || null, status, visibility, JSON.stringify(meta), stamp, id, schoolId],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, KINDS[kind].app, user.id, title, nextSubtitle, body || null, status, visibility, JSON.stringify(meta), stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, `notification.${kind}.${existing ? "update" : "create"}`, id, JSON.stringify({ title, status }), stamp],
  });
  await batch(statements);
  revalidatePath("/notifications");
  redirect(tabWithNotice(kind, existing ? "updated" : "created"));
}

/* -------------------------------- Organize -------------------------------- */

export async function organizeNotificationItemAction(formData: FormData) {
  const user = await requireUser();
  const kind = kindFrom(formData.get("kind"));
  const schoolId = requireManage(user, kind);
  const id = clean(formData.get("item_id"), 80);
  const item = await itemFor(user, kind, id, schoolId);
  const op = allow(formData.get("op"), ["pin", "unpin", "archive", "restore"], "pin");
  const meta = { ...parseJson<Record<string, unknown>>(item.meta, {}) };
  if (op === "pin" || op === "unpin") meta.pinned = op === "pin";
  else meta.archived = op === "archive";
  meta.updated_by = user.id;
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `notification.${kind}.organize`, id, JSON.stringify({ op }), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect(tabWithNotice(kind, op === "pin" ? "pinned" : op === "unpin" ? "unpinned" : op === "archive" ? "archived" : "restored"));
}

/* ---------------------------------- Share ---------------------------------- */

export async function shareNotificationItemAction(formData: FormData) {
  const user = await requireUser();
  const kind = kindFrom(formData.get("kind"));
  const schoolId = requireManage(user, kind);
  const id = clean(formData.get("item_id"), 80);
  const item = await itemFor(user, kind, id, schoolId);
  const recipientId = clean(formData.get("recipient_id"), 80);
  const note = clean(formData.get("note"), 1000);
  if (!recipientId) fail(`/notifications?tab=${KINDS[kind].tab}`, "Choose a staff recipient.");
  if (recipientId === user.id) fail(`/notifications?tab=${KINDS[kind].tab}`, "Choose another staff member.");
  const recipient = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ?", recipientId
  );
  if (!recipient || recipient.school_id !== schoolId || recipient.status !== "active" || !STAFF_ROLES.includes(recipient.role as (typeof STAFF_ROLES)[number])) {
    fail(`/notifications?tab=${KINDS[kind].tab}`, "That recipient is not active staff in your school.");
  }
  const meta = { ...parseJson<Record<string, unknown>>(item.meta, {}) };
  const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
  meta.shared_with = [...new Set([...shared, recipientId])];
  const shareId = uid("nshare_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        shareId, schoolId, "notification_share", user.id, id, recipientId, note || null, "shared", "private",
        JSON.stringify({ kind, item_title: item.title, recipient_id: recipientId, recipient_name: recipient.name, note }), stamp, stamp,
      ],
    },
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), stamp, id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `notification.${kind}.share`, id, JSON.stringify({ recipient_id: recipientId, share_id: shareId }), stamp],
    },
  ]);
  await notify([recipientId], {
    category: "announcements",
    title: `Shared: ${item.title}`,
    body: note || `A ${KINDS[kind].label} was shared with you.`,
    link: `/notifications?tab=${KINDS[kind].tab}`,
  });
  revalidatePath("/notifications");
  redirect(tabWithNotice(kind, "shared"));
}

/* ---------------------------------- Notify --------------------------------- */

export async function notifyNotificationItemAction(formData: FormData) {
  const user = await requireUser();
  const kind = kindFrom(formData.get("kind"));
  const schoolId = requireManage(user, kind);
  const id = clean(formData.get("item_id"), 80);
  const item = await itemFor(user, kind, id, schoolId);
  const audience = allow(formData.get("audience"), ["self", "class", "staff", "school"], "self");
  const classId = clean(formData.get("class_id"), 80);
  const message = clean(formData.get("message"), 4000);
  if (kind === "push" || kind === "email") {
    if (!isSchoolAdmin(user)) fail(`/notifications?tab=${KINDS[kind].tab}`, "Only a school administrator can notify about provider setup.");
  }
  const recipients = await staffRecipientsFor(user, audience, classId);
  if (!recipients.length) fail(`/notifications?tab=${KINDS[kind].tab}`, "No active recipients match that audience.");
  await notify(recipients, {
    category: "announcements",
    title: `Notification ${KINDS[kind].label}: ${item.title}`,
    body: message || item.body || `A ${KINDS[kind].label} was updated.`,
    link: `/notifications?tab=${KINDS[kind].tab}`,
    priority: kind === "category" ? "high" : "normal",
  });
  await logAudit(user.id, schoolId, `notification.${kind}.notify`, id, { audience, recipients: recipients.length, class_id: classId || null });
  revalidatePath("/notifications");
  redirect(tabWithNotice(kind, "notified"));
}

/* ---------------------------------- Review --------------------------------- */

export async function reviewNotificationItemAction(formData: FormData) {
  const user = await requireUser();
  const kind = kindFrom(formData.get("kind"));
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail(`/notifications?tab=${KINDS[kind].tab}`, "Only a school administrator can review notification settings.");
  const id = clean(formData.get("item_id"), 80);
  const item = await itemFor(user, kind, id, schoolId, false);
  const decision = allow(formData.get("decision"), ["approved", "changes_requested"], "approved");
  const note = clean(formData.get("note"), 2000);
  const meta = {
    ...parseJson<Record<string, unknown>>(item.meta, {}),
    review_status: decision,
    review_note: note,
    reviewed_by: user.id,
    reviewed_at: now(),
  };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `notification.${kind}.review`, id, JSON.stringify({ decision, note }), now()],
    },
  ]);
  if (item.owner_id !== user.id) {
    await notify([item.owner_id], {
      category: "announcements",
      title: `${item.title}: ${decision === "approved" ? "approved" : "changes requested"}`,
      body: note || `An administrator reviewed your ${KINDS[kind].label}.`,
      link: `/notifications?tab=${KINDS[kind].tab}`,
    });
  }
  revalidatePath("/notifications");
  redirect(tabWithNotice(kind, "reviewed"));
}

/* ------------------------------- Reminders -------------------------------- */

export async function editReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user) && !isTeacher(user)) fail("/notifications?tab=reminders", "Only teachers and school administrators edit reminders.");
  const id = clean(formData.get("reminder_id"), 80);
  const reminder = await one<{ id: string; owner_id: string; subtitle: string; meta: string | null; title: string; body: string | null }>(
    "SELECT id, owner_id, subtitle, meta, title, body FROM records WHERE id = ? AND app = 'notification_reminder' AND school_id = ?",
    id, schoolId
  );
  if (!reminder) fail("/notifications?tab=reminders", "Reminder not found.");
  if (reminder.owner_id !== user.id && !isSchoolAdmin(user)) fail("/notifications?tab=reminders", "Only the creator or an administrator can edit this reminder.");
  const meta = parseJson<ReminderMeta>(reminder.meta, {});
  const title = clean(formData.get("title"), 180) || reminder.title;
  const body = clean(formData.get("body"), 4000);
  const dueRaw = clean(formData.get("due_at"), 40);
  const dueAt = dueRaw ? parseReminderDue(dueRaw, user.school_timezone || "UTC") : meta.due_at || null;
  if (dueRaw && !dueAt) fail("/notifications?tab=reminders", "Choose a valid due date and time.");
  const nextMeta: ReminderMeta = {
    ...meta,
    due_at: dueAt || meta.due_at,
    recurrence: parseReminderRecurrence(formData.get("recurrence") ?? meta.recurrence),
    priority: allow(formData.get("priority"), PRIORITIES, meta.priority || "normal") as ReminderPriority,
  };
  await batch([
    { sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, body || null, JSON.stringify(nextMeta), now(), id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "notification.reminder.update", id, JSON.stringify({ title, due_at: nextMeta.due_at }), now()],
    },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&saved=reminder");
}

export async function organizeReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("reminder_id"), 80);
  const reminder = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'notification_reminder' AND school_id = ?", id, schoolId
  );
  if (!reminder) fail("/notifications?tab=reminders", "Reminder not found.");
  if (reminder.owner_id !== user.id && !isSchoolAdmin(user)) fail("/notifications?tab=reminders", "Only the creator or an administrator can organize this reminder.");
  const op = allow(formData.get("op"), ["pin", "unpin", "archive", "restore"], "pin");
  const meta = parseJson<ReminderMeta & { pinned?: boolean; archived?: boolean }>(reminder.meta, {});
  if (op === "pin" || op === "unpin") meta.pinned = op === "pin";
  else meta.archived = op === "archive";
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, schoolId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.reminder.organize", id, JSON.stringify({ op }), now()] },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&saved=reminder");
}

export async function shareReminderAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) fail("/notifications?tab=reminders", "Only school staff share reminders.");
  const id = clean(formData.get("reminder_id"), 80);
  const reminder = await one<{ id: string; owner_id: string; title: string; meta: string | null }>(
    "SELECT id, owner_id, title, meta FROM records WHERE id = ? AND app = 'notification_reminder' AND school_id = ?", id, schoolId
  );
  if (!reminder) fail("/notifications?tab=reminders", "Reminder not found.");
  if (reminder.owner_id !== user.id && !isSchoolAdmin(user)) fail("/notifications?tab=reminders", "Only the creator or an administrator can share this reminder.");
  const recipientId = clean(formData.get("recipient_id"), 80);
  if (!recipientId || recipientId === user.id) fail("/notifications?tab=reminders", "Choose another staff recipient.");
  const recipient = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ?", recipientId
  );
  if (!recipient || recipient.school_id !== schoolId || recipient.status !== "active" || !STAFF_ROLES.includes(recipient.role as (typeof STAFF_ROLES)[number])) {
    fail("/notifications?tab=reminders", "That recipient is not active staff in your school.");
  }
  const meta = parseJson<ReminderMeta & { shared_with?: string[] }>(reminder.meta, {});
  meta.shared_with = [...new Set([...(meta.shared_with || []), recipientId])];
  const shareId = uid("nshare_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [shareId, schoolId, "notification_share", user.id, id, recipientId, clean(formData.get("note"), 1000) || null, "shared", "private", JSON.stringify({ kind: "reminder", item_title: reminder.title, recipient_id: recipientId, recipient_name: recipient.name }), now(), now()],
    },
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, schoolId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.reminder.share", id, JSON.stringify({ recipient_id: recipientId }), now()] },
  ]);
  await notify([recipientId], { category: "announcements", title: `Shared reminder: ${reminder.title}`, body: "A scheduled reminder was shared with you.", link: "/notifications?tab=reminders" });
  revalidatePath("/notifications");
  redirect("/notifications?tab=reminders&saved=shared");
}

/* --------------------------------- Alerts --------------------------------- */

export async function editAlertAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=alerts", "Only a school administrator can edit emergency alerts.");
  const id = clean(formData.get("alert_id"), 80);
  const alert = await one<{ id: string; title: string; body: string | null; meta: string | null }>(
    "SELECT id, title, body, meta FROM records WHERE id = ? AND app = 'notification_alert' AND school_id = ?", id, schoolId
  );
  if (!alert) fail("/notifications?tab=alerts", "Alert not found.");
  const title = clean(formData.get("title"), 180) || alert.title;
  const body = clean(formData.get("body"), 4000) || alert.body || "";
  const correction = clean(formData.get("correction_note"), 1000);
  const meta = { ...parseJson<Record<string, unknown>>(alert.meta, {}), correction_note: correction, corrected_at: now(), corrected_by: user.id };
  await batch([
    { sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, body, JSON.stringify(meta), now(), id, schoolId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.alert.update", id, JSON.stringify({ title, correction }), now()] },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=alerts&sent=1");
}

export async function shareAlertAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=alerts", "Only a school administrator can share emergency alert records.");
  const id = clean(formData.get("alert_id"), 80);
  const alert = await one<{ id: string; title: string }>(
    "SELECT id, title FROM records WHERE id = ? AND app = 'notification_alert' AND school_id = ?", id, schoolId
  );
  if (!alert) fail("/notifications?tab=alerts", "Alert not found.");
  const recipientId = clean(formData.get("recipient_id"), 80);
  const recipient = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ?", recipientId
  );
  if (!recipient || recipient.school_id !== schoolId || recipient.status !== "active" || !STAFF_ROLES.includes(recipient.role as (typeof STAFF_ROLES)[number])) {
    fail("/notifications?tab=alerts", "That recipient is not active staff in your school.");
  }
  const shareId = uid("nshare_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [shareId, schoolId, "notification_share", user.id, id, recipientId, null, "shared", "private", JSON.stringify({ kind: "alert", item_title: alert.title, recipient_id: recipientId, recipient_name: recipient.name }), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.alert.share", id, JSON.stringify({ recipient_id: recipientId }), now()] },
  ]);
  await notify([recipientId], { category: "security", title: `Shared alert: ${alert.title}`, body: "An emergency alert record was shared with you for review.", link: "/notifications?tab=alerts", priority: "high" });
  revalidatePath("/notifications");
  redirect("/notifications?tab=alerts&sent=1");
}

export async function resendAlertAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=alerts", "Only a school administrator can resend emergency alerts.");
  const id = clean(formData.get("alert_id"), 80);
  const alert = await one<{ id: string; title: string; body: string | null; meta: string | null }>(
    "SELECT id, title, body, meta FROM records WHERE id = ? AND app = 'notification_alert' AND school_id = ?", id, schoolId
  );
  if (!alert) fail("/notifications?tab=alerts", "Alert not found.");
  const audience = allow(formData.get("audience"), ["staff", "school"], "staff");
  const note = clean(formData.get("message"), 1000);
  const recipients = await staffRecipientsFor(user, audience, "");
  if (!recipients.length) fail("/notifications?tab=alerts", "No active recipients match that audience.");
  await notify(recipients, {
    category: "security",
    title: `Updated alert: ${alert.title}`,
    body: note || alert.body || "The emergency alert was updated.",
    link: "/notifications?tab=alerts",
    priority: "urgent",
  });
  await logAudit(user.id, schoolId, "notification.alert.notify", id, { audience, recipients: recipients.length, note });
  revalidatePath("/notifications");
  redirect("/notifications?tab=alerts&sent=1");
}

/* ------------------------- Notification center share ------------------------ */

export async function shareNotificationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) fail("/notifications?tab=center", "Only school staff can forward notifications.");
  const notificationId = clean(formData.get("notification_id"), 80);
  const notification = await one<{ id: string; title: string; body: string | null; link: string | null }>(
    "SELECT id, title, body, link FROM notifications WHERE id = ? AND user_id = ?", notificationId, user.id
  );
  if (!notification) fail("/notifications?tab=center", "You can only share a notification from your own inbox.");
  const recipientId = clean(formData.get("recipient_id"), 80);
  if (!recipientId || recipientId === user.id) fail("/notifications?tab=center", "Choose another staff recipient.");
  const recipient = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ?", recipientId
  );
  if (!recipient || recipient.school_id !== schoolId || recipient.status !== "active" || !STAFF_ROLES.includes(recipient.role as (typeof STAFF_ROLES)[number])) {
    fail("/notifications?tab=center", "That recipient is not active staff in your school.");
  }
  const note = clean(formData.get("note"), 1000);
  const shareId = uid("nshare_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [shareId, schoolId, "notification_center_share", user.id, notificationId, recipientId, note || null, "shared", "private", JSON.stringify({ kind: "center", item_title: notification.title, recipient_id: recipientId, recipient_name: recipient.name }), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.center.share", notificationId, JSON.stringify({ recipient_id: recipientId, share_id: shareId }), now()] },
  ]);
  await notify([recipientId], {
    category: "messages",
    title: `Shared notification: ${notification.title}`,
    body: note || notification.body || "A colleague shared a notification with you.",
    link: notification.link || "/notifications",
  });
  revalidatePath("/notifications");
  redirect("/notifications?tab=center&saved=shared");
}

/* ----------------------------- Monitoring runs ---------------------------- */

export async function createMonitoringRunAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=monitoring", "Only a school administrator can record a monitoring run.");
  const title = clean(formData.get("title"), 160) || `Delivery check ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const note = clean(formData.get("body"), 2000);
  const notifications = await one<{ total: number; unread: number; urgent: number }>(
    `SELECT COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE n.read_at IS NULL AND n.archived_at IS NULL)::int AS unread,
       COUNT(*) FILTER (WHERE n.priority = 'urgent' AND n.read_at IS NULL)::int AS urgent
     FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.school_id = ?`,
    schoolId
  );
  const deliveries = await all<{ channel: string; status: string; c: number }>(
    `SELECT title AS channel, status, COUNT(*)::int AS c FROM records
     WHERE app = 'notification_delivery' AND school_id = ? GROUP BY title, status`,
    schoolId
  );
  const reminders = await one<{ scheduled: number; failed: number }>(
    `SELECT COUNT(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
       COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
     FROM records WHERE app = 'notification_reminder' AND school_id = ?`,
    schoolId
  );
  const counts = {
    notifications: notifications?.total ?? 0,
    unread: notifications?.unread ?? 0,
    urgent: notifications?.urgent ?? 0,
    reminders_scheduled: reminders?.scheduled ?? 0,
    reminders_failed: reminders?.failed ?? 0,
    channels: Object.fromEntries(deliveries.map((row) => [`${row.channel}_${row.status}`, row.c])),
  };
  const id = uid("nmon_");
  const summary = `${counts.notifications} notifications, ${counts.unread} unread, ${counts.urgent} urgent, ${counts.reminders_scheduled} scheduled reminders`;
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "notification_monitor", user.id, title, "school", summary, "complete", "school", JSON.stringify({ scope: "school", counts, notes: note, detail: note, run_at: now() }), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.monitor.create", id, JSON.stringify({ counts }), now()] },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=monitoring&saved=created");
}

export async function editMonitoringRunAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) fail("/notifications?tab=monitoring", "Only a school administrator can edit monitoring runs.");
  const id = clean(formData.get("item_id"), 80);
  const row = await one<{ id: string; meta: string | null; title: string }>(
    "SELECT id, meta, title FROM records WHERE id = ? AND app = 'notification_monitor' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/notifications?tab=monitoring", "Monitoring run not found.");
  const title = clean(formData.get("title"), 160) || row.title;
  const note = clean(formData.get("body"), 2000);
  const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), notes: note, detail: note, updated_by: user.id };
  await batch([
    { sql: "UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, JSON.stringify(meta), now(), id, schoolId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "notification.monitor.update", id, JSON.stringify({ title }), now()] },
  ]);
  revalidatePath("/notifications");
  redirect("/notifications?tab=monitoring&saved=updated");
}
