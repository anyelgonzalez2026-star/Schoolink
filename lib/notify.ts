import { one, all, uid, now, batch, run } from "./db";
import { broadcastNotifications } from "./notification-realtime";

export type NotifyInput = {
  category: string;
  title: string;
  body?: string;
  link?: string;
  priority?: "normal" | "high" | "urgent";
};

/** Inserts one in-app notification per recipient. Deduplicates identical unread notifications sent in the last minute. */
export async function notify(userIds: string[], input: NotifyInput): Promise<string[]> {
  const ids: string[] = [];
  const cutoff = new Date(Date.now() - 60000).toISOString();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  for (const userId of new Set(userIds.filter(Boolean))) {
    const id = uid("n_");
    ids.push(id);
    statements.push({
      sql: `INSERT INTO notifications (id, user_id, category, title, body, link, priority, created_at)
            SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (
              SELECT 1 FROM notifications WHERE user_id = ? AND title = ? AND category = ?
                AND body IS NOT DISTINCT FROM ? AND link IS NOT DISTINCT FROM ?
                AND created_at > ? AND read_at IS NULL
            )`,
      params: [id, userId, input.category, input.title, input.body ?? null, input.link ?? null, input.priority ?? "normal", now(), userId, input.title, input.category, input.body ?? null, input.link ?? null, cutoff],
    });
  }
  await batch(statements);
  await broadcastNotifications([...new Set(userIds.filter(Boolean))], "notification");
  return ids;
}

export async function notifySchool(schoolId: string, input: NotifyInput, exceptUserId?: string) {
  const rows = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", schoolId);
  return notify(rows.map((r) => r.id).filter((id) => id !== exceptUserId), input);
}

export async function notifyClass(classId: string, input: NotifyInput, exceptUserId?: string) {
  const rows = await all<{ id: string }>(
    `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active'
     UNION SELECT pl.parent_id AS id FROM enrollments e
       JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       JOIN users p ON p.id = pl.parent_id AND p.status = 'active'
       JOIN users s ON s.id = pl.student_id AND s.status = 'active'
       WHERE e.class_id = ? AND e.role = 'student'`,
    classId, classId
  );
  return notify(rows.map((r) => r.id).filter((id) => id !== exceptUserId), input);
}

export async function unreadCount(userId: string): Promise<number> {
  const row = await one<{ c: number }>(
    "SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read_at IS NULL AND archived_at IS NULL", userId
  );
  return row?.c ?? 0;
}

export async function markAllRead(userId: string) {
  await run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL", now(), userId);
}
