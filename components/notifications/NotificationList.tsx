import { Icon } from "@/components/icons";
import { Badge, Card, Empty } from "@/components/ui";
import {
  archiveNotification,
  deleteNotification,
  markNotificationRead,
  markNotificationUnread,
  restoreNotification,
} from "@/app/actions/core";
import { completeNotificationAction, snoozeNotificationAction } from "@/app/actions/notifications-extra";
import { timeAgo } from "@/lib/utils";

export type NotificationListItem = {
  id: string;
  category: string;
  title: string;
  body: string | null;
  link: string | null;
  priority: string;
  read_at: string | null;
  archived_at: string | null;
  created_at: string;
};

type Props = {
  rows: NotificationListItem[];
  done: Record<string, string>;
  group: "none" | "category" | "priority" | "date";
  returnTo: string;
  emptyTab: string;
};

const PRIORITY_LABEL: Record<string, string> = { normal: "Normal", high: "High", urgent: "Urgent" };

function dateBucket(value: string): string {
  const time = new Date(value).getTime();
  const age = Date.now() - time;
  if (age < 86400000) return "Today";
  if (age < 172800000) return "Yesterday";
  if (age < 604800000) return "This week";
  return "Older";
}

function groupsFor(rows: NotificationListItem[], group: Props["group"]): Array<{ label: string; rows: NotificationListItem[] }> {
  if (group === "none") return [{ label: "", rows }];
  const order: string[] = [];
  const buckets = new Map<string, NotificationListItem[]>();
  for (const row of rows) {
    const key = group === "category"
      ? row.category
      : group === "priority"
        ? (PRIORITY_LABEL[row.priority] || row.priority)
        : dateBucket(row.created_at);
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)?.push(row);
  }
  return order.map((label) => ({ label, rows: buckets.get(label) || [] }));
}

function categoryIcon(category: string) {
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

export function NotificationList({ rows, done, group, returnTo, emptyTab }: Props) {
  if (!rows.length) {
    return (
      <Card>
        <Empty
          icon="bell"
          title="No notifications here"
          message={emptyTab === "unread" ? "You are all caught up." : emptyTab === "archived" ? "Archived notifications will appear here." : "Notifications from your apps will appear here."}
        />
      </Card>
    );
  }

  return (
    <Card>
      <div className="list">
        {groupsFor(rows, group).map((section) => (
          <div key={section.label || "all"}>
            {section.label ? (
              <div className="card-body" style={{ borderBottom: "1px solid var(--line)", paddingTop: 10, paddingBottom: 8 }}>
                <h3 style={{ margin: 0, fontSize: 12, letterSpacing: ".06em", textTransform: "uppercase" }}>{section.label}</h3>
                <span className="tiny muted">{section.rows.length} notification{section.rows.length === 1 ? "" : "s"}</span>
              </div>
            ) : null}
            {section.rows.map((n) => {
              const isDone = done[n.id] === "done";
              return (
                <div key={n.id} className="list-item notification-row" style={{ background: n.read_at ? undefined : "color-mix(in srgb, var(--blue-soft) 55%, transparent)", alignItems: "center" }}>
                  <div className="list-icon" style={n.priority === "high" || n.priority === "urgent" ? { background: "var(--red-soft)", color: "var(--red)" } : undefined}>
                    <Icon name={categoryIcon(n.category)} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 7 }}>
                      <span className="title">{n.title}</span>
                      {!n.read_at ? <span className="dot" style={{ background: "var(--blue)" }} /> : null}
                      {n.priority !== "normal" ? <Badge tone={n.priority === "urgent" ? "red" : "amber"}>{n.priority === "urgent" ? "mandatory" : n.priority}</Badge> : null}
                      <Badge>{n.category}</Badge>
                      {isDone ? <Badge tone="green">Done</Badge> : null}
                    </div>
                    <div className="sub">{n.body}</div>
                    <div className="tiny muted" style={{ marginTop: 2 }}>{timeAgo(n.created_at)}{n.link ? ` · ${n.link}` : ""}</div>
                  </div>
                  <div className="row wrap notification-actions" style={{ gap: 5, justifyContent: "flex-end", maxWidth: 330 }}>
                    {n.link ? (
                      <form action={markNotificationRead}>
                        <input type="hidden" name="id" value={n.id} />
                        <input type="hidden" name="link" value={n.link} />
                        <button className="btn btn-sm" type="submit">Open</button>
                      </form>
                    ) : null}
                    {n.priority === "urgent" ? (
                      n.read_at ? <Badge tone="green">Read</Badge> : (
                        <form action={markNotificationRead}>
                          <input type="hidden" name="id" value={n.id} />
                          <input type="hidden" name="link" value={n.link || ""} />
                          <button className="btn btn-sm" type="submit"><Icon name="check" /> Mark read</button>
                        </form>
                      )
                    ) : !isDone ? (
                      <form action={completeNotificationAction}>
                        <input type="hidden" name="id" value={n.id} />
                        <input type="hidden" name="return_to" value={returnTo} />
                        <button className="btn btn-sm" type="submit"><Icon name="check" /> Done</button>
                      </form>
                    ) : null}
                    {n.read_at && !n.archived_at ? (
                      <form action={markNotificationUnread}>
                        <input type="hidden" name="id" value={n.id} />
                        <button className="btn btn-sm" type="submit">Mark unread</button>
                      </form>
                    ) : null}
                    {n.priority !== "urgent" && !n.archived_at ? (
                      <form action={snoozeNotificationAction} className="row" style={{ gap: 3 }}>
                        <input type="hidden" name="id" value={n.id} />
                        <input type="hidden" name="return_to" value={returnTo} />
                        <select name="hours" defaultValue="1" aria-label="Snooze duration" style={{ width: 78, minHeight: 32, padding: "4px 6px" }}>
                          <option value="1">1h</option>
                          <option value="8">8h</option>
                          <option value="24">1d</option>
                          <option value="72">3d</option>
                        </select>
                        <button className="btn btn-sm" type="submit" title="Snooze"><Icon name="clock" /></button>
                      </form>
                    ) : <Badge tone="red">Required</Badge>}
                    {n.priority !== "urgent" && !n.archived_at ? (
                      <form action={archiveNotification}>
                        <input type="hidden" name="id" value={n.id} />
                        <button className="icon-btn" type="submit" aria-label="Archive" title="Archive"><Icon name="download" /></button>
                      </form>
                    ) : null}
                    {n.archived_at ? (
                      <>
                        <form action={restoreNotification}>
                          <input type="hidden" name="id" value={n.id} />
                          <button className="btn btn-sm" type="submit">Restore</button>
                        </form>
                        <form action={deleteNotification}>
                          <input type="hidden" name="id" value={n.id} />
                          <button className="icon-btn" type="submit" aria-label="Delete" title="Delete"><Icon name="trash" /></button>
                        </form>
                      </>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Card>
  );
}
