import Link from "next/link";
import { requireUser, isSchoolAdmin, isTeacher, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { markAllNotificationsRead, saveNotificationPrefs } from "@/app/actions/core";
import {
  createReminderAction,
  deleteReminderAction,
  retryReminderAction,
  runDueRemindersAction,
  sendEmergencyAlertAction,
} from "@/app/actions/notifications-extra";
import { Icon, type IconName } from "@/components/icons";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { formatDateTime, timeAgo } from "@/lib/utils";
import { BrowserNotifications } from "@/components/BrowserNotifications";
import { NotificationRealtime } from "@/components/NotificationRealtime";
import { NotificationList } from "@/components/notifications/NotificationList";
import { NotificationLibraryPanel, type AuditRow, type LibraryRow, type StaffOption } from "@/components/notifications/NotificationLibraryPanel";
import {
  createMonitoringRunAction,
  editAlertAction,
  editReminderAction,
  organizeReminderAction,
  resendAlertAction,
  saveNotificationItemAction,
  shareAlertAction,
  shareNotificationAction,
  shareReminderAction,
} from "@/app/actions/notifications-wave11";
import {
  AUDIENCE_OPTIONS,
  DELIVERY_CHANNELS,
  NOTIFICATION_CATEGORIES as CATEGORIES,
  deliveryChannelLabel,
  deliveryStatusTone,
  parseJson,
  reminderAudienceLabel,
  type NotificationPrefs,
  type ReminderMeta,
} from "@/lib/notifications";

export const metadata = { title: "Notifications" };

type NotificationRow = {
  id: string; category: string; title: string; body: string | null; link: string | null;
  priority: string; read_at: string | null; archived_at: string | null; created_at: string;
};
type ReminderRow = {
  id: string; title: string; subtitle: string; body: string | null; status: string;
  owner_id: string; owner_name: string; meta: string | null; created_at: string;
};
type AlertRow = {
  id: string; title: string; subtitle: string; body: string | null; status: string;
  owner_name: string; meta: string | null; created_at: string;
};
type DeliveryRow = {
  id: string; title: string; subtitle: string; body: string | null; status: string; created_at: string;
  source_title: string | null;
};
type ActionRow = { title: string; status: string };

const ROLE_OPTIONS = ["teacher", "student", "parent", "librarian", "counselor", "it_admin", "assistant", "substitute"];
const TAB_LABEL: Record<string, string> = {
  all: "Inbox", unread: "Unread", archived: "Archive", reminders: "Reminders",
  alerts: "Emergency alerts", monitoring: "Delivery monitoring", digest: "Digest", preferences: "Preferences",
  categories: "Categories", channels: "Channels", actions: "Actions", center: "Sharing",
};

function categoryIcon(category: string): IconName {
  if (category === "grades") return "progress";
  if (category === "security") return "shield";
  if (category === "messages") return "connect";
  if (category === "events" || category === "scheduling") return "calendar";
  if (category === "assignments") return "assignments";
  if (category === "meetings") return "meetings";
  if (category === "learning") return "academy";
  if (category === "integrations") return "globe";
  if (category === "operations") return "admin";
  return "bell";
}

function statusTone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (status === "sent" || status === "delivered") return "green";
  if (status === "scheduled" || status === "client") return "amber";
  if (status === "failed" || status === "blocked") return "red";
  if (status === "active") return "blue";
  return "default";
}

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; category?: string; priority?: string; group?: string; saved?: string; q?: string; rq?: string; lq?: string; pq?: string; error?: string; ran?: string; retried?: string; sent?: string; snoozed?: string; ra?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = params.tab && TAB_LABEL[params.tab] ? params.tab : "all";
  const category = params.category && (CATEGORIES as readonly string[]).includes(params.category) ? params.category : "";
  const priority = ["normal", "high", "urgent"].includes(params.priority || "") ? params.priority || "" : "";
  const group = ["category", "priority", "date"].includes(params.group || "") ? params.group as "category" | "priority" | "date" : "none";
  const q = (params.q || "").trim();
  const reminderQuery = (params.rq || "").trim();
  const admin = isSchoolAdmin(user);
  const canSchedule = admin || isTeacher(user);
  const schoolId = user.school_id || "";
  const isPrefs = tab === "preferences";
  const isDigest = tab === "digest";
  const isReminders = tab === "reminders";
  const isAlerts = tab === "alerts";
  const isMonitoring = tab === "monitoring";
  const isCategories = tab === "categories";
  const isChannels = tab === "channels";
  const isActions = tab === "actions";
  const isCenter = tab === "center";
  const staff = isStaff(user) && user.role !== "district_admin";
  const libraryQuery = (params.lq || "").trim();
  const isInbox = !isPrefs && !isDigest && !isReminders && !isAlerts && !isMonitoring && !isCategories && !isChannels && !isActions && !isCenter;

  const where: string[] = ["n.user_id = ?"];
  const args: unknown[] = [user.id];
  if (tab === "unread") where.push("n.read_at IS NULL AND n.archived_at IS NULL");
  else if (tab === "archived") where.push("n.archived_at IS NOT NULL");
  else where.push("n.archived_at IS NULL");
  if (category) { where.push("n.category = ?"); args.push(category); }
  if (priority) { where.push("n.priority = ?"); args.push(priority); }
  if (q) { where.push("(n.title ILIKE ? OR n.body ILIKE ?)"); args.push(`%${q}%`, `%${q}%`); }
  where.push(`NOT EXISTS (
    SELECT 1 FROM records sr WHERE sr.app = 'notification_snooze' AND sr.owner_id = ?
      AND sr.title = n.id AND COALESCE((sr.meta::jsonb ->> 'until')::timestamptz, now()) > now()
  )`);
  args.push(user.id);

  const rows = isInbox ? await all<NotificationRow>(
    `SELECT n.* FROM notifications n WHERE ${where.join(" AND ")} ORDER BY n.created_at DESC LIMIT 200`,
    ...args
  ) : [];
  const doneMap = new Map<string, string>();
  if (rows.length) {
    const actionRows = await all<ActionRow>(
      `SELECT title, status FROM records WHERE app = 'notification_action' AND owner_id = ?
       AND title IN (${rows.map(() => "?").join(",")}) ORDER BY created_at DESC`,
      user.id, ...rows.map((row) => row.id)
    );
    for (const row of actionRows) if (!doneMap.has(row.title)) doneMap.set(row.title, row.status);
  }

  const unread = (await one<{ c: number }>(
    `SELECT COUNT(*)::int AS c FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL AND n.archived_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM records sr WHERE sr.app = 'notification_snooze' AND sr.owner_id = ?
       AND sr.title = n.id AND COALESCE((sr.meta::jsonb ->> 'until')::timestamptz, now()) > now())`,
    user.id, user.id
  ))?.c ?? 0;
  const urgentUnread = (await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM notifications WHERE user_id = ? AND priority = 'urgent' AND read_at IS NULL AND archived_at IS NULL",
    user.id
  ))?.c ?? 0;
  const prefs = await one<NotificationPrefs>("SELECT * FROM notification_prefs WHERE user_id = ?", user.id);
  const enabledCategories = prefs?.categories ? parseJson<string[]>(prefs.categories, [...CATEGORIES]) : [...CATEGORIES];
  const reminderStats = await one<{ scheduled: number; due: number }>(
    `SELECT COUNT(*)::int AS scheduled,
       COUNT(*) FILTER (WHERE (meta::jsonb ->> 'due_at')::timestamptz <= now())::int AS due
     FROM records WHERE app = 'notification_reminder' AND school_id = ? AND status = 'scheduled'
       AND (owner_id = ? OR ? = 1)`,
    schoolId, user.id, admin ? 1 : 0
  );
  const snoozeCount = (await one<{ c: number }>(
    `SELECT COUNT(*)::int AS c FROM records WHERE app = 'notification_snooze' AND owner_id = ?
     AND COALESCE((meta::jsonb ->> 'until')::timestamptz, now()) > now()`, user.id
  ))?.c ?? 0;
  const alertCount = admin ? (await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'notification_alert' AND school_id = ?", schoolId
  ))?.c ?? 0 : 0;
  const classes = user.school_id ? await classesFor(user) : [];
  const staffRows: StaffOption[] = staff && user.school_id
    ? await all<StaffOption>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
      user.school_id
    )
    : [];

  const libraryItems = async (app: string): Promise<LibraryRow[]> => {
    if (!staff || !user.school_id) return [];
    return all<LibraryRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = ? AND r.school_id = ?
         AND (? = 1 OR r.owner_id = ? OR r.visibility = 'school' OR EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(r.meta::jsonb -> 'shared_with') entry WHERE entry = ?
         ))
         AND (? = '' OR r.title ILIKE ? OR r.body ILIKE ? OR r.subtitle ILIKE ?)
         AND COALESCE((r.meta::jsonb ->> 'archived')::boolean, false) = false
       ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC LIMIT 100`,
      app, user.school_id, admin ? 1 : 0, user.id, user.id,
      libraryQuery, `%${libraryQuery}%`, `%${libraryQuery}%`, `%${libraryQuery}%`
    );
  };
  const libraryHistory = async (patterns: string[]): Promise<AuditRow[]> => {
    if (!staff || !user.school_id) return [];
    const clause = patterns.map(() => "a.action LIKE ?").join(" OR ");
    return all<AuditRow>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND (${clause})
         AND (? = 1 OR a.actor_id = ?)
       ORDER BY a.created_at DESC LIMIT 25`,
      user.school_id, ...patterns.map((pattern) => `${pattern}%`), admin ? 1 : 0, user.id
    );
  };

  const categoryItems = isCategories ? await libraryItems("notification_category") : [];
  const channelItems = isChannels ? await libraryItems("notification_channel") : [];
  const pushItems = isChannels ? await libraryItems("notification_push") : [];
  const emailItems = isChannels ? await libraryItems("notification_email") : [];
  const actionItems = isActions ? await libraryItems("notification_action_template") : [];
  const prefsItems = isPrefs ? await libraryItems("notification_prefs_template") : [];
  const monitorItems = isMonitoring ? await libraryItems("notification_monitor") : [];
  const categoryHistory = isCategories ? await libraryHistory(["notification.category."]) : [];
  const channelHistory = isChannels ? await libraryHistory(["notification.channel.", "notification.push.", "notification.email."]) : [];
  const actionHistory = isActions ? await libraryHistory(["notification.action."]) : [];
  const prefsHistory = isPrefs ? await libraryHistory(["notification.prefs."]) : [];
  const monitorHistory = isMonitoring ? await libraryHistory(["notification.monitor."]) : [];
  const alertHistory = isAlerts && admin && user.school_id
    ? await all<AuditRow>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'notification.alert.%' ORDER BY a.created_at DESC LIMIT 25`,
      user.school_id
    )
    : [];
  const centerSent = isCenter && staff
    ? await all<{ id: string; title: string; body: string | null; subtitle: string | null; meta: string | null; created_at: string }>(
      `SELECT id, title, body, subtitle, meta, created_at FROM records
       WHERE app = 'notification_center_share' AND school_id = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 25`,
      user.school_id, user.id
    )
    : [];
  const centerReceived = isCenter && staff
    ? await all<{ id: string; title: string; body: string | null; subtitle: string | null; meta: string | null; created_at: string }>(
      `SELECT id, title, body, subtitle, meta, created_at FROM records
       WHERE app = 'notification_center_share' AND school_id = ? AND (meta::jsonb ->> 'recipient_id') = ? ORDER BY created_at DESC LIMIT 25`,
      user.school_id, user.id
    )
    : [];
  const centerHistory = isCenter && staff
    ? await all<AuditRow>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action = 'notification.center.share'
         AND (a.actor_id = ? OR (a.meta::jsonb ->> 'recipient_id') = ?)
       ORDER BY a.created_at DESC LIMIT 25`,
      user.school_id, user.id, user.id
    )
    : [];
  const shareableNotifications = isCenter && staff
    ? await all<{ id: string; title: string; category: string; created_at: string }>(
      "SELECT id, title, category, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 20",
      user.id
    )
    : [];

  const reminders = isReminders ? await all<ReminderRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'notification_reminder' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1)
       AND COALESCE((r.meta::jsonb ->> 'archived')::boolean, false) = ?
       AND (? = '' OR r.title ILIKE ? OR r.body ILIKE ? OR r.subtitle ILIKE ?)
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, COALESCE((r.meta::jsonb ->> 'due_at')::timestamptz, r.created_at) ASC LIMIT 100`,
    schoolId, user.id, admin ? 1 : 0, params.ra === "reminders", reminderQuery, `%${reminderQuery}%`, `%${reminderQuery}%`, `%${reminderQuery}%`
  ) : [];
  const alerts = isAlerts && admin ? await all<AlertRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'notification_alert' AND r.school_id = ? ORDER BY r.created_at DESC LIMIT 30`, schoolId
  ) : [];
  const channelRows = isMonitoring && admin ? await all<{ channel: string; status: string; c: number; last_at: string }>(
    `SELECT title AS channel, status, COUNT(*)::int AS c, MAX(created_at) AS last_at
     FROM records WHERE app = 'notification_delivery' AND school_id = ?
     GROUP BY title, status ORDER BY title, status`, schoolId
  ) : [];
  const categoryRows = isMonitoring ? await all<{ category: string; c: number }>(
    admin
      ? `SELECT n.category, COUNT(*)::int AS c FROM notifications n JOIN users u ON u.id = n.user_id
         WHERE u.school_id = ? GROUP BY n.category ORDER BY c DESC`
      : "SELECT category, COUNT(*)::int AS c FROM notifications WHERE user_id = ? GROUP BY category ORDER BY c DESC",
    admin ? schoolId : user.id
  ) : [];
  const deliveries = isMonitoring && admin ? await all<DeliveryRow>(
    `SELECT d.*, COALESCE(rem.title, alert.title) AS source_title
     FROM records d
     LEFT JOIN records rem ON rem.id = d.meta::jsonb ->> 'reminder_id'
     LEFT JOIN records alert ON alert.id = d.meta::jsonb ->> 'alert_id'
     WHERE d.app = 'notification_delivery' AND d.school_id = ?
     ORDER BY d.created_at DESC LIMIT 20`, schoolId
  ) : [];
  const digestCounts = isDigest ? await all<{ category: string; c: number }>(
    "SELECT category, COUNT(*)::int AS c FROM notifications WHERE user_id = ? AND archived_at IS NULL AND read_at IS NULL GROUP BY category ORDER BY c DESC",
    user.id
  ) : [];
  const digestTotal = digestCounts.reduce((sum, row) => sum + Number(row.c), 0);
  const digestRecent = isDigest ? await all<NotificationRow>(
    "SELECT * FROM notifications WHERE user_id = ? AND archived_at IS NULL AND read_at IS NULL ORDER BY created_at DESC LIMIT 6",
    user.id
  ) : [];
  const returnTo = `/notifications?tab=${tab}${category ? `&category=${category}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Central notification center"
        title="Notifications"
        subtitle="One inbox for every Schoolink app. Role permissions, school isolation, and school policy always apply."
        actions={
          <div className="row wrap">
            <a className="btn btn-sm" href="/notifications/export?scope=me"><Icon name="download" /> Export</a>
            <NotificationRealtime />
            <BrowserNotifications />
            <form action={markAllNotificationsRead}><button className="btn btn-sm" type="submit"><Icon name="check" /> Mark all read</button></form>
          </div>
        }
      />
      {params.saved === "reminder" ? <div className="mb-2"><Alert tone="success">Reminder scheduled. It will stay pending until its due time, then you can run it.</Alert></div> : null}
      {params.saved === "deleted" ? <div className="mb-2"><Alert tone="success">Reminder deleted.</Alert></div> : null}
      {params.retried === "1" ? <div className="mb-2"><Alert tone="success">Reminder returned to the schedule and is due now.</Alert></div> : null}
      {params.saved === "shared" ? <div className="mb-2"><Alert tone="success">Shared with the selected staff member. They received an in-app notification.</Alert></div> : null}
      {params.saved === "notified" ? <div className="mb-2"><Alert tone="success">Notification sent to the selected audience as in-app records.</Alert></div> : null}
      {params.saved === "reviewed" ? <div className="mb-2"><Alert tone="success">Review saved.</Alert></div> : null}
      {params.saved && ["created", "updated", "pinned", "unpinned", "archived", "restored"].includes(params.saved) ? <div className="mb-2"><Alert tone="success">Notification setting saved.</Alert></div> : null}
      {params.saved === "1" ? <div className="mb-2"><Alert tone="success">Notification preferences saved.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.ran === "0" ? <div className="mb-2"><Alert tone="warn">No scheduled reminders are due yet. Check the due time, or run one explicitly from the reminder list.</Alert></div> : null}
      {params.ran && params.ran !== "0" ? <div className="mb-2"><Alert tone="success">{params.ran} due reminder{params.ran === "1" ? "" : "s"} ran and created in-app notifications.</Alert></div> : null}
      {params.sent ? <div className="mb-2"><Alert tone="success">Emergency alert sent to the selected audience and recorded in delivery monitoring.</Alert></div> : null}
      {params.snoozed ? <div className="mb-2"><Alert tone="info">Notification snoozed for {params.snoozed} hour{params.snoozed === "1" ? "" : "s"}. It is hidden until the snooze ends.</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Unread" value={unread} hint="In-app inbox" icon="bell" tone={unread ? "amber" : "green"} />
        <Stat label="Scheduled reminders" value={reminderStats?.scheduled ?? 0} hint={`${reminderStats?.due ?? 0} due to run`} icon="clock" tone={reminderStats?.due ? "amber" : "blue"} />
        <Stat label="Urgent unread" value={urgentUnread} hint="Mandatory alerts cannot be muted" icon="shield" tone={urgentUnread ? "red" : "green"} />
        <Stat label="Snoozed" value={snoozeCount} hint="Hidden until the snooze ends" icon="moon" tone="purple" />
      </div>

      <Tabs wrap items={[
        { href: "/notifications", label: "Inbox", active: tab === "all" },
        { href: "/notifications?tab=unread", label: "Unread", active: tab === "unread", count: unread },
        { href: "/notifications?tab=reminders", label: "Reminders", active: isReminders, count: reminderStats?.scheduled ?? 0 },
        ...(admin ? [{ href: "/notifications?tab=alerts", label: "Emergency alerts", active: isAlerts, count: alertCount }] : []),
        ...(staff ? [
          { href: "/notifications?tab=categories", label: "Categories", active: isCategories },
          { href: "/notifications?tab=channels", label: "Channels", active: isChannels },
          { href: "/notifications?tab=actions", label: "Actions", active: isActions },
        ] : []),
        { href: "/notifications?tab=center", label: "Sharing", active: isCenter },
        { href: "/notifications?tab=monitoring", label: "Delivery monitoring", active: isMonitoring },
        { href: "/notifications?tab=digest", label: "Digest", active: isDigest },
        { href: "/notifications?tab=preferences", label: "Preferences", active: isPrefs },
        { href: "/notifications?tab=archived", label: "Archive", active: tab === "archived" },
      ]} />

      {isCategories || isChannels || isActions || isCenter ? (
        <div className="stack">
          {isCenter ? (
            <>
              <div className="grid grid-wide">
                <Card>
                  <CardHeader title="Share a notification" subtitle="Forward one of your own inbox items to another staff member. The share is stored and the recipient gets a real in-app notification." />
                  {staff ? <form action={shareNotificationAction}>
                    <div className="card-body stack-sm">
                      <Field label="Notification" htmlFor="center-notification" required>
                        <select id="center-notification" name="notification_id" required defaultValue="">
                          <option value="">Choose a notification</option>
                          {shareableNotifications.map((n) => <option key={n.id} value={n.id}>{n.title} · {n.category}</option>)}
                        </select>
                      </Field>
                      <Field label="Recipient" htmlFor="center-recipient" required hint="Only active staff in your school can receive a shared notification.">
                        <select id="center-recipient" name="recipient_id" required defaultValue="">
                          <option value="">Choose staff</option>
                          {staffRows.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name} ({person.role.replace("_", " ")})</option>)}
                        </select>
                      </Field>
                      <Field label="Note" htmlFor="center-note"><textarea id="center-note" name="note" rows={2} maxLength={1000} placeholder="Why are you sharing this?" /></Field>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="send" /> Share notification</button>
                    </div>
                  </form> : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>Only school staff can forward a notification. Your inbox stays private.</p></div>}
                </Card>
                <Card>
                  <CardHeader title="Shared with me" subtitle="Notifications a colleague forwarded to you" />
                  {centerReceived.length ? (
                    <div className="list">
                      {centerReceived.map((row) => {
                        const meta = parseJson<Record<string, unknown>>(row.meta, {});
                        return (
                          <div key={row.id} className="list-item">
                            <div className="list-icon"><Icon name="bell" /></div>
                            <div style={{ minWidth: 0 }}>
                              <div className="title">{String(meta.item_title || "Shared notification")}</div>
                              <div className="sub">{row.body || "No note."}</div>
                              <div className="tiny muted">{String(meta.recipient_name || "")} · {timeAgo(row.created_at)}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No shared notifications yet.</p></div>}
                </Card>
              </div>
              <Card>
                <CardHeader title="Your shares" subtitle="Every forward you sent, newest first" />
                {centerSent.length ? (
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Notification</th><th>Recipient</th><th>Note</th><th>When</th></tr></thead>
                      <tbody>{centerSent.map((row) => {
                        const meta = parseJson<Record<string, unknown>>(row.meta, {});
                        return <tr key={row.id}><td className="small">{String(meta.item_title || row.title)}</td><td className="small">{String(meta.recipient_name || row.subtitle || "")}</td><td className="small">{row.body || ""}</td><td className="small">{formatDateTime(row.created_at)}</td></tr>;
                      })}</tbody>
                    </table>
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>You have not shared a notification yet.</p></div>}
              </Card>
              <Card>
                <CardHeader title="Sharing history" subtitle="Audited forwards where you sent or received the share" />
                {centerHistory.length ? (
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Action</th><th>Actor</th><th>Target</th><th>When</th></tr></thead>
                      <tbody>{centerHistory.map((row) => <tr key={row.id}><td className="small">{row.action}</td><td className="small">{row.actor_name || "System"}</td><td className="tiny muted">{row.target || ""}</td><td className="small">{formatDateTime(row.created_at)}</td></tr>)}</tbody>
                    </table>
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No sharing history yet.</p></div>}
              </Card>
            </>
          ) : (
            <form method="get" action="/notifications" className="row wrap" role="search">
              <input type="hidden" name="tab" value={tab} />
              <input name="lq" defaultValue={libraryQuery} placeholder="Search notification settings" aria-label="Search notification settings" style={{ maxWidth: 340 }} />
              <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
              {libraryQuery ? <Link href={`/notifications?tab=${tab}`} className="btn btn-sm btn-ghost">Clear</Link> : null}
            </form>
          )}

          {isCategories ? (
            <NotificationLibraryPanel
              kind="category"
              title="Notification categories"
              subtitle="Custom school categories with a stable key, accent and default priority. They label real in-app notifications and never invent a delivery channel."
              rows={categoryItems}
              staff={staffRows}
              admin={admin}
              tab="categories"
              history={categoryHistory}
              exportHref="/api/notifications/library/export?kind=category"
              classes={classes}
              note="Category controls affect future in-app notifications. Existing notifications keep their stored category."
            >
              {admin ? (
                <form action={saveNotificationItemAction} className="stack-sm">
                  <input type="hidden" name="kind" value="category" />
                  <div className="form-grid">
                    <Field label="Category name" htmlFor="new-cat-title" required><input id="new-cat-title" name="title" required maxLength={160} placeholder="Family news" /></Field>
                    <Field label="Category key" htmlFor="new-cat-key" hint="Lowercase letters, numbers and underscore."><input id="new-cat-key" name="subtitle" maxLength={40} placeholder="family_news" /></Field>
                  </div>
                  <Field label="Description" htmlFor="new-cat-body"><textarea id="new-cat-body" name="body" rows={2} maxLength={4000} /></Field>
                  <div className="form-grid">
                    <Field label="Accent" htmlFor="new-cat-color"><select id="new-cat-color" name="color" defaultValue="blue"><option value="blue">Blue</option><option value="green">Green</option><option value="amber">Amber</option><option value="red">Red</option><option value="purple">Purple</option><option value="default">Default</option></select></Field>
                    <Field label="Default priority" htmlFor="new-cat-priority"><select id="new-cat-priority" name="default_priority" defaultValue="normal"><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field>
                  </div>
                  <Field label="Allowed staff roles" htmlFor="new-cat-roles" hint="Hold Ctrl or Cmd to select more than one."><select id="new-cat-roles" name="roles" multiple size={4}>{["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"].map((role) => <option key={role} value={role}>{role.replace("_", " ")}</option>)}</select></Field>
                  <label className="check"><input type="checkbox" name="active" defaultChecked /> Active category</label>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Create category</button>
                </form>
              ) : <p className="small muted" style={{ margin: 0 }}>Only a school administrator or principal can create, edit, or review categories. Staff can view, search, share and receive category notices.</p>}
            </NotificationLibraryPanel>
          ) : null}

          {isChannels ? (
            <div className="stack">
              <NotificationLibraryPanel
                kind="channel"
                title="Delivery channels"
                subtitle="Channel configuration is stored honestly. In-app delivery is live. Browser delivery depends on the user's permission. Email, push and SMS are not configured."
                rows={channelItems}
                staff={staffRows}
                admin={admin}
                tab="channels"
                history={channelHistory}
                exportHref="/api/notifications/library/export?kind=channel"
                classes={classes}
                note="The app never counts a blocked channel as sent. Provider status is derived on the server, not typed by a client."
              >
                {admin ? (
                  <form action={saveNotificationItemAction} className="stack-sm">
                    <input type="hidden" name="kind" value="channel" />
                    <div className="form-grid">
                      <Field label="Label" htmlFor="new-channel-title" required><input id="new-channel-title" name="title" required maxLength={160} placeholder="Email to families" /></Field>
                      <Field label="Channel" htmlFor="new-channel-key"><select id="new-channel-key" name="subtitle" defaultValue="email"><option value="in_app">In-app</option><option value="browser">Browser</option><option value="email">Email</option><option value="push">Push</option><option value="sms">SMS</option></select></Field>
                    </div>
                    <Field label="Notes" htmlFor="new-channel-body"><textarea id="new-channel-body" name="body" rows={2} maxLength={400} placeholder="What would this channel deliver?" /></Field>
                    <div className="alert alert-warn"><Icon name="warning" /><div>Email, push and SMS save as provider not configured. The server refuses to claim delivery without credentials.</div></div>
                    <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Save channel</button>
                  </form>
                ) : <p className="small muted" style={{ margin: 0 }}>Only a school administrator or principal can change channel configuration.</p>}
              </NotificationLibraryPanel>

              <NotificationLibraryPanel
                kind="push"
                title="Push delivery"
                subtitle="Push configuration records a provider request. No push provider or device registration is configured in this deployment."
                rows={pushItems}
                staff={staffRows}
                admin={admin}
                tab="channels"
                history={channelHistory}
                exportHref="/api/notifications/library/export?kind=push"
                classes={classes}
                note="Push delivery needs a configured provider and registered devices. The browser notification option, where the user grants permission, is separate."
              >
                {admin ? (
                  <form action={saveNotificationItemAction} className="stack-sm">
                    <input type="hidden" name="kind" value="push" />
                    <div className="form-grid">
                      <Field label="Config name" htmlFor="new-push-title" required><input id="new-push-title" name="title" required maxLength={160} placeholder="School push provider" /></Field>
                      <Field label="Provider" htmlFor="new-push-provider"><input id="new-push-provider" name="subtitle" maxLength={60} placeholder="web-push" /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Environment" htmlFor="new-push-environment"><input id="new-push-environment" name="environment" maxLength={30} defaultValue="preview" /></Field>
                      <Field label="Setup state" htmlFor="new-push-status"><select id="new-push-status" name="status" defaultValue="not_configured"><option value="not_configured">Not configured</option><option value="pending">Setup pending</option></select></Field>
                    </div>
                    <Field label="Notes" htmlFor="new-push-body"><textarea id="new-push-body" name="body" rows={2} maxLength={2000} /></Field>
                    <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Record push setup</button>
                  </form>
                ) : null}
              </NotificationLibraryPanel>

              <NotificationLibraryPanel
                kind="email"
                title="Email delivery"
                subtitle="Email configuration records a provider request. No sender credential is configured, so the app does not send email."
                rows={emailItems}
                staff={staffRows}
                admin={admin}
                tab="channels"
                history={channelHistory}
                exportHref="/api/notifications/library/export?kind=email"
                classes={classes}
                note="Digest email remains an in-app summary until an email provider and verified sender are configured."
              >
                {admin ? (
                  <form action={saveNotificationItemAction} className="stack-sm">
                    <input type="hidden" name="kind" value="email" />
                    <div className="form-grid">
                      <Field label="Config name" htmlFor="new-email-title" required><input id="new-email-title" name="title" required maxLength={160} placeholder="Family email sender" /></Field>
                      <Field label="Provider" htmlFor="new-email-provider"><input id="new-email-provider" name="subtitle" maxLength={60} placeholder="smtp" /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Environment" htmlFor="new-email-environment"><input id="new-email-environment" name="environment" maxLength={30} defaultValue="preview" /></Field>
                      <Field label="Setup state" htmlFor="new-email-status"><select id="new-email-status" name="status" defaultValue="not_configured"><option value="not_configured">Not configured</option><option value="pending">Setup pending</option></select></Field>
                    </div>
                    <Field label="Notes" htmlFor="new-email-body"><textarea id="new-email-body" name="body" rows={2} maxLength={2000} /></Field>
                    <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Record email setup</button>
                  </form>
                ) : null}
              </NotificationLibraryPanel>
            </div>
          ) : null}

          {isActions ? (
            <NotificationLibraryPanel
              kind="action"
              title="Notification action templates"
              subtitle="Reusable actions that staff attach to in-app notifications: done, open, snooze or link."
              rows={actionItems}
              staff={staffRows}
              admin={admin}
              tab="actions"
              history={actionHistory}
              exportHref="/api/notifications/library/export?kind=action"
              classes={classes}
              note="A template never sends anything by itself. Applying it writes a per-user notification action record."
            >
              <form action={saveNotificationItemAction} className="stack-sm">
                <input type="hidden" name="kind" value="action" />
                <div className="form-grid">
                  <Field label="Action label" htmlFor="new-action-title" required><input id="new-action-title" name="title" required maxLength={160} placeholder="Review the grade change" /></Field>
                  <Field label="Action type" htmlFor="new-action-type"><select id="new-action-type" name="subtitle" defaultValue="done"><option value="done">Done</option><option value="open">Open link</option><option value="snooze">Snooze</option><option value="link">Reference link</option></select></Field>
                </div>
                <Field label="Instructions" htmlFor="new-action-body"><textarea id="new-action-body" name="body" rows={2} maxLength={4000} /></Field>
                <Field label="Target path or label" htmlFor="new-action-target"><input id="new-action-target" name="target" maxLength={300} placeholder="/assignments" /></Field>
                <Field label="Allowed staff roles" htmlFor="new-action-roles" hint="Hold Ctrl or Cmd to select more than one."><select id="new-action-roles" name="roles" multiple size={4}>{["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"].map((role) => <option key={role} value={role}>{role.replace("_", " ")}</option>)}</select></Field>
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Create action template</button>
              </form>
            </NotificationLibraryPanel>
          ) : null}
        </div>
      ) : isPrefs ? (
        <>
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Notification preferences" subtitle="Controls browser, email and push delivery where available. Every in-app notification stays in your inbox." />
            <form action={saveNotificationPrefs}>
              <div className="card-body">
                <h3 style={{ fontSize: 13, marginBottom: 8 }}>Channels</h3>
                <label className="check"><input type="checkbox" name="browser" defaultChecked={prefs ? !!prefs.browser : true} /> Browser notifications (after permission)</label>
                <label className="check"><input type="checkbox" name="email" defaultChecked={prefs ? !!prefs.email : false} disabled /> Email delivery <span className="badge" style={{ marginLeft: 4 }}>Not configured</span></label>
                <label className="check"><input type="checkbox" name="push" defaultChecked={prefs ? !!prefs.push : false} disabled /> Push delivery <span className="badge" style={{ marginLeft: 4 }}>Requires provider keys</span></label>
                <div className="divider" />
                <h3 style={{ fontSize: 13, marginBottom: 8 }}>Categories</h3>
                <div className="grid grid-2" style={{ gap: 2 }}>
                  {CATEGORIES.map((c) => (
                    <label key={c} className="check" style={{ textTransform: "capitalize" }}>
                      <input type="checkbox" name="categories" value={c} defaultChecked={enabledCategories.includes(c)} /> {c}
                    </label>
                  ))}
                </div>
                <div className="alert alert-warn" style={{ marginTop: 10 }}>
                  Security alerts, emergency announcements, and mandatory school communications cannot be disabled by personal preferences.
                </div>
                <div className="form-grid" style={{ marginTop: 16 }}>
                  <div className="field"><label htmlFor="quiet_start">Quiet hours start</label><input id="quiet_start" name="quiet_start" type="time" defaultValue={String(prefs?.quiet_start || "21:00")} /></div>
                  <div className="field"><label htmlFor="quiet_end">Quiet hours end</label><input id="quiet_end" name="quiet_end" type="time" defaultValue={String(prefs?.quiet_end || "07:00")} /></div>
                </div>
                <div className="field">
                  <label htmlFor="digest">Summary email</label>
                  <select id="digest" name="digest" defaultValue={String(prefs?.digest || "daily")}>
                    <option value="off">Off</option><option value="daily">Daily summary</option><option value="weekly">Weekly summary</option>
                  </select>
                  <div className="hint">Digest delivery needs an email provider. In-app summaries are always built from live records.</div>
                </div>
                <div className="alert alert-info" style={{ marginTop: 14 }}>
                  <Icon name="moon" />
                  <div><strong>Quiet hours: {String(prefs?.quiet_start || "21:00")} to {String(prefs?.quiet_end || "07:00")}.</strong> In-app notifications still arrive in the inbox. Your category selection and quiet hours suppress non-urgent browser alerts; urgent security alerts always bypass them. Email and push are not delivered because no provider is configured.</div>
                </div>
                <button className="btn btn-primary" type="submit">Save preferences</button>
              </div>
            </form>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Delivery status" subtitle="Honest status for every channel" />
              <div className="card-body stack-sm">
                {DELIVERY_CHANNELS.map((channel) => (
                  <div key={channel.key} className="row-between small">
                    <span>{channel.label}</span>
                    <Badge tone={deliveryStatusTone(channel.status)}>{channel.status === "delivered" ? "Working" : channel.status === "client" ? "Permission-based" : "Not configured"}</Badge>
                  </div>
                ))}
                <p className="tiny muted" style={{ marginTop: 6 }}>In-app delivery is always stored. The app does not claim email, push, or SMS delivery without a configured provider.</p>
              </div>
            </Card>
            <Card>
              <CardHeader title="Quiet-hours behavior" />
              <div className="card-body small muted stack-sm">
                <p style={{ margin: 0 }}>Quiet hours reduce non-urgent browser alerts. They do not remove notifications from this inbox.</p>
                <p style={{ margin: 0 }}>Urgent security and emergency alerts are always shown and cannot be muted.</p>
                <p style={{ margin: 0 }}>Email, push, and SMS remain off until an administrator configures a provider.</p>
              </div>
            </Card>
          </div>
        </div>
        <div style={{ marginTop: 16 }}>
          <NotificationLibraryPanel
            kind="prefs"
            title="Shared preference profiles"
            subtitle="Save and share quiet hours, digest choice and category selections with other staff. Each person still controls their own inbox."
            rows={prefsItems}
            staff={staffRows}
            admin={admin}
            tab="preferences"
            history={prefsHistory}
            exportHref="/api/notifications/library/export?kind=prefs"
            classes={classes}
            note="A shared profile is a suggestion. It never changes another person's saved preferences and it cannot mute urgent alerts."
          >
            <div className="stack-sm">
              <form method="get" action="/notifications" className="row wrap" role="search">
                <input type="hidden" name="tab" value="preferences" />
                <input name="lq" defaultValue={libraryQuery} placeholder="Search preference profiles" aria-label="Search preference profiles" style={{ maxWidth: 320 }} />
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                {libraryQuery ? <Link href="/notifications?tab=preferences" className="btn btn-sm btn-ghost">Clear</Link> : null}
              </form>
              {staff ? (
                <form action={saveNotificationItemAction} className="stack-sm">
                  <input type="hidden" name="kind" value="prefs" />
                  <div className="form-grid">
                    <Field label="Profile name" htmlFor="new-prefs-title" required><input id="new-prefs-title" name="title" required maxLength={160} placeholder="Quiet grading week" /></Field>
                    <Field label="Digest" htmlFor="new-prefs-digest"><select id="new-prefs-digest" name="subtitle" defaultValue="daily"><option value="off">Off</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Quiet start" htmlFor="new-prefs-start"><input id="new-prefs-start" name="quiet_start" type="time" defaultValue="21:00" /></Field>
                    <Field label="Quiet end" htmlFor="new-prefs-end"><input id="new-prefs-end" name="quiet_end" type="time" defaultValue="07:00" /></Field>
                  </div>
                  <Field label="Notes" htmlFor="new-prefs-body"><textarea id="new-prefs-body" name="body" rows={2} maxLength={4000} /></Field>
                  <Field label="Categories" htmlFor="new-prefs-categories" hint="Hold Ctrl or Cmd to select more than one."><select id="new-prefs-categories" name="categories" multiple size={5}>{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Create preference profile</button>
                </form>
              ) : <p className="small muted" style={{ margin: 0 }}>Staff can save and share preference profiles. Your own preference controls stay private.</p>}
            </div>
          </NotificationLibraryPanel>
        </div>
        </>
      ) : isDigest ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Daily digest" subtitle={`${digestTotal} unread notification${digestTotal === 1 ? "" : "s"} · generated now`} />
            <div className="card-body">
              {digestCounts.length ? (
                <div className="stack-sm">
                  {digestCounts.map((row) => (
                    <Link key={row.category} href={`/notifications?category=${row.category}`} className="row-between" style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                      <span style={{ textTransform: "capitalize" }}>{row.category}</span>
                      <Badge tone="blue">{Number(row.c)}</Badge>
                    </Link>
                  ))}
                </div>
              ) : <p className="small muted">You are all caught up.</p>}
              <div className="alert alert-info" style={{ marginTop: 14 }}>
                <Icon name="info" />
                <div>This digest comes from live in-app records. Email and push delivery are not configured.</div>
              </div>
              <div className="row wrap" style={{ marginTop: 12 }}>
                <Link href="/notifications" className="btn btn-sm">Open inbox</Link>
                <Link href="/notifications?tab=preferences" className="btn btn-sm">Preferences</Link>
              </div>
            </div>
          </Card>
          <Card>
            <CardHeader title="Latest unread" subtitle="Newest first" />
            <div className="list">
              {digestRecent.length ? digestRecent.map((n) => (
                <div key={n.id} className="list-item">
                  <div className="list-icon"><Icon name={categoryIcon(n.category)} /></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="title">{n.title}</div>
                    <div className="sub">{n.body}</div>
                    <div className="tiny muted">{timeAgo(n.created_at)}</div>
                  </div>
                </div>
              )) : <Empty icon="bell" title="No unread notifications" message="You are all caught up." />}
            </div>
          </Card>
        </div>
      ) : isReminders ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader
                title="Scheduled reminders"
                subtitle="Only due reminders run. The in-app notification is created by the server when you run it."
                action={
                  <div className="row wrap" style={{ gap: 6 }}>
                    <a className="btn btn-sm" href={`/api/notifications/reminders/export${reminderQuery ? `?q=${encodeURIComponent(reminderQuery)}` : ""}`}><Icon name="download" /> CSV</a>
                    {canSchedule ? <form action={runDueRemindersAction}>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="play" /> Run due</button>
                    </form> : null}
                  </div>
                }
              />
              <form method="get" action="/notifications" className="card-body row wrap" style={{ gap: 6, borderBottom: "1px solid var(--line)" }} role="search">
                <input type="hidden" name="tab" value="reminders" />
                <input name="rq" defaultValue={reminderQuery} placeholder="Search reminders" aria-label="Search reminders" style={{ maxWidth: 320 }} />
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                {reminderQuery ? <Link href="/notifications?tab=reminders" className="btn btn-sm btn-ghost">Clear</Link> : null}
              </form>
              {reminders.length ? (
                <div className="list">
                  {reminders.map((reminder) => {
                    const meta = parseJson<ReminderMeta & { category?: string }>(reminder.meta, {});
                    const due = meta.due_at;
                    return (
                      <div key={reminder.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="clock" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 6 }}>
                            <strong className="small">{reminder.title}</strong>
                            <Badge tone={statusTone(reminder.status)}>{reminder.status}</Badge>
                            <Badge>{meta.category || reminder.subtitle}</Badge>
                            {(meta as ReminderMeta & { pinned?: boolean }).pinned ? <Badge tone="blue">Pinned</Badge> : null}
                            <Badge tone={meta.priority === "urgent" ? "red" : meta.priority === "high" ? "amber" : "default"}>{meta.priority || "normal"}</Badge>
                            {meta.recurrence && meta.recurrence !== "none" ? <Badge tone="blue">Repeats {meta.recurrence}</Badge> : null}
                          </div>
                          <div className="sub">{reminder.body || "No message body."}</div>
                          <div className="tiny muted" style={{ marginTop: 3 }}>
                            Due {due ? formatDateTime(due) : "not set"} · {reminderAudienceLabel(meta)} · {reminder.owner_name}
                            {meta.recipient_count ? ` · ${meta.recipient_count} recipients` : ""}
                            {meta.sent_count ? ` · sent ${meta.sent_count} time${meta.sent_count === 1 ? "" : "s"}` : ""}
                            {meta.error ? ` · ${meta.error}` : ""}
                          </div>
                        </div>
                        <div className="row" style={{ gap: 5 }}>
                          {reminder.status === "scheduled" ? (
                            <>
                              <form action={runDueRemindersAction}><input type="hidden" name="reminder_id" value={reminder.id} /><button className="btn btn-sm" type="submit">Run</button></form>
                              <form action={deleteReminderAction}><input type="hidden" name="reminder_id" value={reminder.id} /><button className="btn btn-sm btn-ghost" type="submit" aria-label="Delete reminder"><Icon name="trash" /></button></form>
                            </>
                          ) : null}
                          {reminder.status === "failed" ? (
                            <>
                              <form action={retryReminderAction}><input type="hidden" name="reminder_id" value={reminder.id} /><button className="btn btn-sm btn-primary" type="submit">Retry</button></form>
                              <form action={deleteReminderAction}><input type="hidden" name="reminder_id" value={reminder.id} /><button className="btn btn-sm btn-ghost" type="submit" aria-label="Delete reminder"><Icon name="trash" /></button></form>
                            </>
                          ) : null}
                        </div>
                        <div style={{ flexBasis: "100%" }}>
                          <details style={{ marginTop: 6 }}>
                            <summary className="tiny" style={{ cursor: "pointer" }}>Edit, organize or share</summary>
                            <div className="stack-sm" style={{ marginTop: 8 }}>
                              <form action={editReminderAction} className="stack-sm">
                                <input type="hidden" name="reminder_id" value={reminder.id} />
                                <div className="form-grid">
                                  <Field label={`Title for ${reminder.title}`} htmlFor={`${reminder.id}-title`} required><input id={`${reminder.id}-title`} name="title" defaultValue={reminder.title} required maxLength={180} /></Field>
                                  <Field label="Due at" htmlFor={`${reminder.id}-due`}><input id={`${reminder.id}-due`} name="due_at" type="datetime-local" defaultValue={meta.due_at ? String(meta.due_at).slice(0, 16) : ""} /></Field>
                                </div>
                                <Field label="Message" htmlFor={`${reminder.id}-body`}><textarea id={`${reminder.id}-body`} name="body" rows={2} defaultValue={reminder.body || ""} maxLength={4000} /></Field>
                                <div className="form-grid">
                                  <Field label="Repeat" htmlFor={`${reminder.id}-repeat`}><select id={`${reminder.id}-repeat`} name="recurrence" defaultValue={meta.recurrence || "none"}><option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></Field>
                                  <Field label="Priority" htmlFor={`${reminder.id}-priority`}><select id={`${reminder.id}-priority`} name="priority" defaultValue={meta.priority || "normal"}><option value="normal">Normal</option><option value="high">High</option>{admin ? <option value="urgent">Urgent (admin)</option> : null}</select></Field>
                                </div>
                                <button className="btn btn-sm btn-primary" type="submit">Save reminder</button>
                              </form>
                              <div className="row wrap" style={{ gap: 6 }}>
                                <form action={organizeReminderAction}>
                                  <input type="hidden" name="reminder_id" value={reminder.id} />
                                  <select name="op" defaultValue="pin" aria-label="Organize reminder" style={{ minHeight: 32, padding: "4px 8px" }}><option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option></select>
                                  <button className="btn btn-sm" type="submit">Organize</button>
                                </form>
                                <form action={shareReminderAction} className="row wrap" style={{ gap: 4 }}>
                                  <input type="hidden" name="reminder_id" value={reminder.id} />
                                  <select name="recipient_id" defaultValue="" aria-label="Share reminder with staff" style={{ minHeight: 32, padding: "4px 8px" }}><option value="">Choose staff</option>{staffRows.filter((person) => person.id !== reminder.owner_id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                                  <input name="note" placeholder="Note" aria-label="Reminder share note" maxLength={1000} style={{ maxWidth: 140 }} />
                                  <button className="btn btn-sm" type="submit">Share</button>
                                </form>
                              </div>
                            </div>
                          </details>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="clock" title="No reminders yet" message="Schedule a reminder for yourself, a class, or a school audience." />}
            </Card>
            <Card>
              <CardHeader title="How reminders work" />
              <div className="card-body small muted stack-sm">
                <p style={{ margin: 0 }}>Reminders are stored in school records and only become notifications when they are due and someone runs them.</p>
                <p style={{ margin: 0 }}>There is no background email or push worker. A teacher or administrator runs due reminders from this page.</p>
                <p style={{ margin: 0 }}>Class reminders include enrolled students and their verified parents. Whole-school audiences require an administrator.</p>
              </div>
            </Card>
          </div>
          {canSchedule ? <Card>
            <CardHeader title="Schedule a reminder" subtitle="Choose the smallest audience that needs it." />
            <form action={createReminderAction}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="reminder-title" required><input id="reminder-title" name="title" required maxLength={180} placeholder="e.g. Grade 10 lab safety check" /></Field>
                <Field label="Message" htmlFor="reminder-body"><textarea id="reminder-body" name="body" rows={3} maxLength={4000} placeholder="What should the recipient know?" /></Field>
                <div className="form-grid">
                  <Field label="Category" htmlFor="reminder-category">
                    <select id="reminder-category" name="category" defaultValue="announcements">
                      {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </Field>
                  <Field label="Priority" htmlFor="reminder-priority">
                    <select id="reminder-priority" name="priority" defaultValue="normal">
                      <option value="normal">Normal</option><option value="high">High</option>{admin ? <option value="urgent">Urgent (admin)</option> : null}
                    </select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Due at" htmlFor="reminder-due" required><input id="reminder-due" name="due_at" type="datetime-local" required /></Field>
                  <Field label="Repeat" htmlFor="reminder-repeat" hint="A recurring reminder returns to the schedule after each run.">
                    <select id="reminder-repeat" name="recurrence" defaultValue="none"><option value="none">Does not repeat</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Audience" htmlFor="reminder-audience">
                    <select id="reminder-audience" name="audience" defaultValue="self">
                      {(admin ? [...AUDIENCE_OPTIONS, { value: "role", label: "One school role" }] : AUDIENCE_OPTIONS.filter((a) => a.value === "self" || a.value === "class")).map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Class (for a class reminder)" htmlFor="reminder-class">
                    <select id="reminder-class" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  </Field>
                </div>
                {admin ? (
                  <Field label="Role (for a role reminder)" htmlFor="reminder-role">
                    <select id="reminder-role" name="role" defaultValue=""><option value="">No role</option>{ROLE_OPTIONS.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</select>
                  </Field>
                ) : null}
                <Field label="Link (optional)" htmlFor="reminder-link" hint="Only a same-site path beginning with / is accepted."><input id="reminder-link" name="link" maxLength={600} placeholder="/assignments" /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Schedule reminder</button>
              </div>
            </form>
          </Card> : <Card><CardHeader title="Staff reminders" subtitle="Teachers and school administrators schedule reminders." /><div className="card-body"><p className="small muted" style={{ margin: 0 }}>Students and guardians receive reminders but cannot send class or school reminders. Contact your teacher or school office to schedule one.</p></div></Card>}
        </div>
      ) : isAlerts ? (
        admin ? (
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Recent emergency alerts" subtitle="Every send is recorded with its audience and delivery status." />
              {alerts.length ? (
                <div className="list">
                  {alerts.map((alert) => {
                    const meta = parseJson<{ audience?: string; mandatory?: boolean; recipients?: number; class_id?: string; role?: string }>(alert.meta, {});
                    return (
                      <div key={alert.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon" style={{ background: "var(--red-soft)", color: "var(--red)" }}><Icon name="warning" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 6 }}><strong className="small">{alert.title}</strong><Badge tone="red">{alert.subtitle}</Badge>{meta.mandatory ? <Badge tone="red">Mandatory</Badge> : null}</div>
                          <div className="sub">{alert.body}</div>
                          <div className="tiny muted" style={{ marginTop: 3 }}>{reminderAudienceLabel({ audience: meta.audience as ReminderMeta["audience"], class_id: meta.class_id, role: meta.role })} · {meta.recipients || 0} recipients · {alert.owner_name} · {formatDateTime(alert.created_at)}</div>
                          <details style={{ marginTop: 6 }}>
                            <summary className="tiny" style={{ cursor: "pointer" }}>Correct, share or resend</summary>
                            <div className="stack-sm" style={{ marginTop: 8 }}>
                              <form action={editAlertAction} className="stack-sm">
                                <input type="hidden" name="alert_id" value={alert.id} />
                                <Field label={`Corrected title for ${alert.title}`} htmlFor={`${alert.id}-title`} required><input id={`${alert.id}-title`} name="title" defaultValue={alert.title} required maxLength={180} /></Field>
                                <Field label="Corrected message" htmlFor={`${alert.id}-body`}><textarea id={`${alert.id}-body`} name="body" rows={2} defaultValue={alert.body || ""} maxLength={4000} /></Field>
                                <Field label="Correction note" htmlFor={`${alert.id}-correction`}><input id={`${alert.id}-correction`} name="correction_note" maxLength={1000} placeholder="Why did the alert change?" /></Field>
                                <button className="btn btn-sm btn-primary" type="submit">Save correction</button>
                              </form>
                              <div className="row wrap" style={{ gap: 6 }}>
                                <form action={shareAlertAction} className="row wrap" style={{ gap: 4 }}>
                                  <input type="hidden" name="alert_id" value={alert.id} />
                                  <select name="recipient_id" defaultValue="" aria-label="Share alert with staff" style={{ minHeight: 32, padding: "4px 8px" }}><option value="">Choose staff</option>{staffRows.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                                  <button className="btn btn-sm" type="submit">Share record</button>
                                </form>
                                <form action={resendAlertAction} className="row wrap" style={{ gap: 4 }}>
                                  <input type="hidden" name="alert_id" value={alert.id} />
                                  <select name="audience" defaultValue="staff" aria-label="Resend audience" style={{ minHeight: 32, padding: "4px 8px" }}><option value="staff">All staff</option><option value="school">Whole school</option></select>
                                  <input name="message" placeholder="Update message" aria-label="Resend message" maxLength={1000} style={{ maxWidth: 160 }} />
                                  <button className="btn btn-sm btn-danger" type="submit">Resend urgent</button>
                                </form>
                              </div>
                            </div>
                          </details>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="shield" title="No emergency alerts" message="Use the composer to send a mandatory school alert." />}
            </Card>
            <Card>
              <CardHeader title="Alert history" subtitle="Every correction, share and resend is audited" action={<a className="btn btn-sm" href="/api/notifications/library/export?kind=alert"><Icon name="download" /> CSV</a>} />
              {alertHistory.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Action</th><th>Actor</th><th>Target</th><th>When</th></tr></thead>
                    <tbody>{alertHistory.map((row) => <tr key={row.id}><td className="small">{row.action}</td><td className="small">{row.actor_name || "System"}</td><td className="tiny muted">{row.target || ""}</td><td className="small">{formatDateTime(row.created_at)}</td></tr>)}</tbody>
                  </table>
                </div>
              ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No alert history yet.</p></div>}
            </Card>
            <Card>
              <CardHeader title="Send an emergency alert" subtitle="Urgent in-app alerts cannot be muted by personal preferences." />
              <form action={sendEmergencyAlertAction}>
                <div className="card-body stack-sm">
                  <Field label="Alert title" htmlFor="alert-title" required><input id="alert-title" name="title" required maxLength={180} placeholder="e.g. School closing early" /></Field>
                  <Field label="Message" htmlFor="alert-body" required><textarea id="alert-body" name="body" required rows={4} maxLength={4000} placeholder="Give clear instructions and timing." /></Field>
                  <div className="form-grid">
                    <Field label="Audience" htmlFor="alert-audience" required>
                      <select id="alert-audience" name="audience" defaultValue="school">
                        {[...AUDIENCE_OPTIONS.filter((a) => a.value !== "self"), { value: "role", label: "One school role" }].map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Class (optional)" htmlFor="alert-class"><select id="alert-class" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  </div>
                  <Field label="Role (for a role alert)" htmlFor="alert-role"><select id="alert-role" name="role" defaultValue=""><option value="">No role</option>{ROLE_OPTIONS.map((r) => <option key={r} value={r}>{r.replace("_", " ")}</option>)}</select></Field>
                  <Field label="Action link (optional)" htmlFor="alert-link"><input id="alert-link" name="link" maxLength={600} placeholder="/notifications" /></Field>
                  <label className="check"><input type="checkbox" name="mandatory" defaultChecked /> Mark as mandatory and non-mutable</label>
                  <div className="alert alert-danger"><Icon name="warning" /><div>This sends an urgent in-app alert to every selected school member. There is no email, SMS, or push fallback in this deployment.</div></div>
                  <button className="btn btn-danger" type="submit"><Icon name="send" /> Send emergency alert</button>
                </div>
              </form>
            </Card>
          </div>
        ) : <Alert tone="warn">Only a school administrator or principal can send emergency alerts.</Alert>
      ) : isMonitoring ? (
        <div className="stack">
          {!admin ? <Alert tone="info">School-wide delivery monitoring is visible to administrators. Your own inbox remains private.</Alert> : null}
          <div className="grid grid-3">
            <Stat label={admin ? "School notifications" : "Your notifications"} value={categoryRows.reduce((sum, row) => sum + Number(row.c), 0)} hint="All time" icon="bell" />
            <Stat label="Delivery channels" value={DELIVERY_CHANNELS.length} hint="In-app plus four provider channels" icon="activity" tone="purple" />
            <Stat label="Configured providers" value="0" hint="Email, push, SMS: not configured" icon="warning" tone="amber" />
          </div>
          {admin ? (
            <>
              <Card>
                <CardHeader title="Channel delivery" subtitle="Aggregated from real delivery records. Blocked channels are not counted as sent." action={<a className="btn btn-sm" href="/notifications/export?scope=school"><Icon name="download" /> School CSV</a>} />
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Channel</th><th>Status</th><th>Checks</th><th>Last recorded</th></tr></thead>
                    <tbody>
                      {DELIVERY_CHANNELS.map((channel) => {
                        const rowsForChannel = channelRows.filter((row) => row.channel === channel.key);
                        const count = rowsForChannel.reduce((sum, row) => sum + Number(row.c), 0);
                        const last = rowsForChannel.map((row) => row.last_at).sort().at(-1);
                        return <tr key={channel.key}><td><strong>{deliveryChannelLabel(channel.key)}</strong><div className="tiny muted">{channel.detail}</div></td><td><Badge tone={deliveryStatusTone(channel.status)}>{channel.status}</Badge></td><td>{count}</td><td className="small">{last ? formatDateTime(last) : "No checks"}</td></tr>;
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>
              <Card>
                <CardHeader title="Notifications by category" subtitle="School-wide totals" />
                <div className="card-body">
                  {categoryRows.length ? <div className="stack-sm">{categoryRows.map((row) => <div key={row.category} className="row-between" style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}><span style={{ textTransform: "capitalize" }}>{row.category}</span><Badge tone="blue">{row.c}</Badge></div>)}</div> : <p className="small muted">No notifications yet.</p>}
                </div>
              </Card>
              <Card>
                <CardHeader title="Recent delivery records" subtitle="Newest first" />
                {deliveries.length ? (
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Source</th><th>Channel</th><th>Status</th><th>Detail</th><th>When</th></tr></thead>
                      <tbody>{deliveries.map((delivery) => <tr key={delivery.id}><td className="small">{delivery.source_title || "Notification run"}</td><td className="small">{deliveryChannelLabel(delivery.title)}</td><td><Badge tone={deliveryStatusTone(delivery.subtitle)}>{delivery.subtitle}</Badge></td><td className="small">{delivery.body}</td><td className="small">{formatDateTime(delivery.created_at)}</td></tr>)}</tbody>
                    </table>
                  </div>
                ) : <div className="card-body"><p className="small muted">No delivery records yet. Run a reminder or send an alert.</p></div>}
              </Card>
            </>
          ) : (
            <Card>
              <CardHeader title="Your notification categories" subtitle="Only your own records are counted." />
              <div className="card-body">
                {categoryRows.length ? <div className="stack-sm">{categoryRows.map((row) => <div key={row.category} className="row-between" style={{ padding: "6px 0", borderBottom: "1px solid var(--line)" }}><span style={{ textTransform: "capitalize" }}>{row.category}</span><Badge tone="blue">{row.c}</Badge></div>)}</div> : <p className="small muted">No notifications yet.</p>}
              </div>
            </Card>
          )}
          <NotificationLibraryPanel
            kind="monitor"
            title="Monitoring runs"
            subtitle="A run stores an honest snapshot of in-app notification counts, unread load, reminder state and recorded channel checks."
            rows={monitorItems}
            staff={staffRows}
            admin={admin}
            tab="monitoring"
            history={monitorHistory}
            exportHref="/api/notifications/library/export?kind=monitor"
            classes={classes}
            note="A monitoring run reads real records. It does not test an email or push provider because none is configured."
          >
            {admin ? (
              <form action={createMonitoringRunAction} className="stack-sm">
                <input type="hidden" name="kind" value="monitor" />
                <div className="form-grid">
                  <Field label="Run label" htmlFor="new-monitor-title"><input id="new-monitor-title" name="title" maxLength={160} placeholder="Weekly delivery check" /></Field>
                  <Field label="Notes" htmlFor="new-monitor-body"><input id="new-monitor-body" name="body" maxLength={2000} placeholder="What are you checking?" /></Field>
                </div>
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="activity" /> Record monitoring run</button>
              </form>
            ) : <p className="small muted" style={{ margin: 0 }}>Only a school administrator can record a monitoring run.</p>}
          </NotificationLibraryPanel>
        </div>
      ) : (
        <>
          <form method="get" action="/notifications" className="row wrap mb-2" role="search">
            {tab !== "all" ? <input type="hidden" name="tab" value={tab} /> : null}
            {category ? <input type="hidden" name="category" value={category} /> : null}
            {priority ? <input type="hidden" name="priority" value={priority} /> : null}
            {group !== "none" ? <input type="hidden" name="group" value={group} /> : null}
            <input name="q" defaultValue={q} placeholder="Search notifications" aria-label="Search notifications" style={{ maxWidth: 320 }} />
            <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
            {q ? <Link href={`/notifications${tab !== "all" ? `?tab=${tab}` : ""}`} className="btn btn-sm btn-ghost">Clear</Link> : null}
          </form>
          {q ? <p className="small muted">Results for “{q}”</p> : null}
          <div className="row wrap mb-2" style={{ alignItems: "center" }}>
            <span className="tiny muted" style={{ minWidth: 52 }}>Priority</span>
            {["", "urgent", "high", "normal"].map((p) => (
              <Link key={p || "all"} href={`/notifications?tab=${tab}${category ? `&category=${category}` : ""}${p ? `&priority=${p}` : ""}${group !== "none" ? `&group=${group}` : ""}`} className={`badge ${priority === p ? "badge-blue" : ""}`} style={{ padding: "5px 10px", textTransform: "capitalize" }}>{p || "All"}</Link>
            ))}
            <form method="get" action="/notifications" className="row" style={{ gap: 6, marginLeft: "auto" }}>
              {tab !== "all" ? <input type="hidden" name="tab" value={tab} /> : null}
              {category ? <input type="hidden" name="category" value={category} /> : null}
              {priority ? <input type="hidden" name="priority" value={priority} /> : null}
              <label htmlFor="notification-group" className="tiny muted">Group</label>
              <select id="notification-group" name="group" defaultValue={group} style={{ minHeight: 32, padding: "4px 8px" }}>
                <option value="none">None</option><option value="category">Category</option><option value="priority">Priority</option><option value="date">Date</option>
              </select>
              <button className="btn btn-sm" type="submit">Apply</button>
            </form>
          </div>
          <div className="row wrap mb-2">
            <Link href={`/notifications${tab !== "all" ? `?tab=${tab}` : ""}${priority ? `&priority=${priority}` : ""}${group !== "none" ? `&group=${group}` : ""}`} className={`badge ${!category ? "badge-blue" : ""}`} style={{ padding: "5px 10px" }}>All categories</Link>
            {CATEGORIES.map((c) => (
              <Link key={c} href={`/notifications?tab=${tab}&category=${c}${priority ? `&priority=${priority}` : ""}${group !== "none" ? `&group=${group}` : ""}`} className={`badge ${category === c ? "badge-blue" : ""}`} style={{ padding: "5px 10px", textTransform: "capitalize" }}>{c}</Link>
            ))}
          </div>
          <NotificationList
            rows={rows}
            done={Object.fromEntries(doneMap)}
            group={group}
            returnTo={returnTo}
            emptyTab={tab}
          />
          {rows.length ? <p className="tiny muted" style={{ marginTop: 10 }}>Snoozed notifications are hidden until their snooze ends. Urgent emergency alerts remain visible.</p> : null}
        </>
      )}
    </div>
  );
}
