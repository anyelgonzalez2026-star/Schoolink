import Link from "next/link";
import { redirect } from "next/navigation";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createSchedulingRecord,
  editSchedulingRecord,
  notifySchedulingRecord,
  organizeSchedulingRecord,
  reviewSchedulingRecord,
  shareSchedulingRecord,
} from "@/app/actions/scheduling-wave13";
import {
  canManageSchedRecord,
  nextOccurrences,
  parseSchedMeta,
  stringList,
  topicByKey,
  topicsFor,
  type SchedulingRecord,
} from "@/lib/scheduling-tools";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Scheduling workspace" };

type HistoryRow = { id: string; action: string; target: string | null; meta: string | null; created_at: string; actor_name: string | null };
type ClassRow = { id: string; name: string };

const PAGE = "/calendar/scheduling";
const FLASH: Record<string, string> = {
  created: "Scheduling record created.",
  updated: "Scheduling record updated.",
  organized: "Scheduling record organized.",
  shared: "Scheduling record shared with staff.",
  reviewed: "Scheduling review saved.",
};

export default async function SchedulingWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; q?: string; record?: string; history?: string; archived?: string; error?: string; created?: string; updated?: string; organized?: string; shared?: string; notified?: string; reviewed?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) && user.role !== "district_admin") redirect("/dashboard");
  const params = await searchParams;
  const topics = topicsFor(user);
  const topic = topicByKey(String(params.topic || "")) || topics[0];
  if (!topic) redirect("/dashboard");
  const q = String(params.q || "").trim().slice(0, 120);
  const showArchived = params.archived === "1";
  const apps = topics.map((item) => item.app);
  const marks = apps.map(() => "?").join(",");

  const [classes, rows] = await Promise.all([
    user.school_id
      ? all<ClassRow>(
          isSchoolAdmin(user)
            ? "SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name"
            : `SELECT DISTINCT c.id, c.name FROM classes c LEFT JOIN enrollments e ON e.class_id = c.id AND e.user_id = ?
               WHERE c.school_id = ? AND c.archived = 0 AND (c.teacher_id = ? OR e.role IN ('co_teacher','teacher')) ORDER BY c.name`,
          ...(isSchoolAdmin(user) ? [user.school_id] : [user.id, user.school_id, user.id])
        )
      : [],
    all<SchedulingRecord>(
      `SELECT * FROM records WHERE app IN (${marks}) AND school_id = ? ORDER BY COALESCE((meta::jsonb ->> 'pinned')::boolean, false) DESC, updated_at DESC LIMIT 400`,
      ...apps, user.school_id
    ),
  ]);

  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.app, (counts.get(row.app) || 0) + 1);
  const needle = q.toLowerCase();
  const visible = rows.filter((row) => {
    if (row.app !== topic.app) return false;
    const meta = parseSchedMeta(row.meta);
    if (showArchived ? !meta.archived : !!meta.archived) return false;
    if (!needle) return true;
    return `${row.title} ${row.body || ""} ${stringList(meta.labels).join(" ")} ${meta.location || ""} ${meta.class_name || ""}`.toLowerCase().includes(needle);
  });
  const focus = String(params.record || "");
  const history = focus
    ? await all<HistoryRow>(
        `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.target = ? AND a.action LIKE 'calendar.sched.%' AND a.school_id = ? ORDER BY a.created_at DESC LIMIT 40`,
        focus, user.school_id
      )
    : [];
  const flash = params.error ? "" : Object.keys(FLASH).find((key) => params[key as keyof typeof params]);

  const searchHref = (key: string) => {
    const sp = new URLSearchParams({ topic: key });
    if (q) sp.set("q", q);
    if (showArchived) sp.set("archived", "1");
    return `${PAGE}?${sp.toString()}`;
  };

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Calendar"
        title="Scheduling workspace"
        subtitle="Class, school, academic and personal schedules with recurring rules, sharing and review."
        actions={<Link prefetch={false} className="btn btn-sm" href={`/api/calendar/scheduling/export?topic=${topic.key}${q ? `&q=${encodeURIComponent(q)}` : ""}`}>Export CSV</Link>}
      />
      <Tabs wrap items={topics.map((item) => ({ href: searchHref(item.key), label: item.label, active: item.key === topic.key, count: counts.get(item.app) || 0 }))} />

      {params.error ? <Alert tone="danger" title="Scheduling action failed">{String(params.error)}</Alert> : null}
      {flash ? <Alert tone="success">{FLASH[flash]}</Alert> : null}
      {params.notified ? <Alert tone="success">Sent {params.notified} in-app notifications.</Alert> : null}

      <div className="grid grid-wide" style={{ alignItems: "start" }}>
        <Card>
          <CardHeader title="Add to this calendar" subtitle={topic.description} />
          <form action={createSchedulingRecord} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <Field label="Title" htmlFor="sched-title" required><input id="sched-title" name="title" required maxLength={180} placeholder={`${topic.label} entry`} /></Field>
            <Field label="Notes" htmlFor="sched-notes"><textarea id="sched-notes" name="notes" rows={3} maxLength={5000} placeholder="Agenda, instructions or context" /></Field>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              <Field label="Date" htmlFor="sched-date"><input id="sched-date" type="date" name="date" /></Field>
              <Field label="Start" htmlFor="sched-start"><input id="sched-start" type="time" name="start_time" /></Field>
              <Field label="End" htmlFor="sched-end"><input id="sched-end" type="time" name="end_time" /></Field>
            </div>
            <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
              <Field label="Time zone" htmlFor="sched-tz" hint="IANA name"><input id="sched-tz" name="timezone" defaultValue={user.school_timezone || "UTC"} /></Field>
              <Field label="Repeat" htmlFor="sched-repeat">
                <select id="sched-repeat" name="repeat" defaultValue="none">
                  <option value="none">Does not repeat</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                </select>
              </Field>
            </div>
            <Field label="Location or room" htmlFor="sched-location"><input id="sched-location" name="location" maxLength={160} /></Field>
            {topic.requiresClass ? (
              <Field label="Class" htmlFor="sched-class" required>
                <select id="sched-class" name="class_id" required defaultValue="">
                  <option value="" disabled>Choose a class</option>
                  {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              </Field>
            ) : null}
            <Field label="Visibility" htmlFor="sched-audience">
              <select id="sched-audience" name="audience" defaultValue="private">
                <option value="private">Only me and administrators</option>
                <option value="staff">Staff I share with</option>
                {isSchoolAdmin(user) ? <option value="school">Whole school</option> : null}
              </select>
            </Field>
            <button className="btn btn-primary" type="submit">Save scheduling record</button>
            <p className="tiny muted">Repeat rules show the next dates on read. No background scheduler sends entries automatically.</p>
          </form>
        </Card>

        <Card>
          <CardHeader
            title={`${topic.label} · ${visible.length}`}
            subtitle={`${q ? `Search: ${q}` : "Newest first"}${showArchived ? " · archived" : ""}`}
            action={
              <div className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <form method="get" action={PAGE} className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                  <input type="hidden" name="topic" value={topic.key} />
                  {showArchived ? <input type="hidden" name="archived" value="1" /> : null}
                  <input name="q" defaultValue={q} placeholder="Search schedules" aria-label="Search schedules" />
                  <button className="btn btn-sm" type="submit">Search</button>
                </form>
                <Link className="btn btn-sm" href={`${PAGE}?topic=${topic.key}${showArchived ? "" : "&archived=1"}`}>{showArchived ? "Active" : "Archived"}</Link>
              </div>
            }
          />
          <div className="card-body stack">
            {visible.length === 0 ? <Empty icon="calendar" title="No scheduling records yet" message="Use the form to add the first entry for this calendar." /> : null}
            {visible.map((record) => {
              const meta = parseSchedMeta(record.meta);
              const upcoming = nextOccurrences(String(meta.repeat || "none"), String(meta.date || ""));
              const canManage = canManageSchedRecord(user, record);
              return (
                <div className="card" key={record.id} style={{ padding: 14 }}>
                  <div className="row-between" style={{ alignItems: "start", gap: 8 }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <strong>{record.title}</strong>
                        {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                        {meta.archived ? <Badge tone="amber">Archived</Badge> : null}
                        {meta.review?.status === "approved" ? <Badge tone="green">Reviewed</Badge> : meta.review?.status === "needs_work" ? <Badge tone="red">Needs work</Badge> : <Badge>{record.status}</Badge>}
                      </div>
                      <div className="small muted">
                        {[meta.date, [meta.start_time, meta.end_time].filter(Boolean).join("–"), meta.timezone, meta.class_name, meta.location].filter(Boolean).join(" · ") || "No date set"}
                      </div>
                      {record.body ? <p className="small" style={{ marginTop: 6 }}>{record.body}</p> : null}
                      {upcoming.length ? <div className="tiny muted">Next: {upcoming.join(", ")}</div> : null}
                      {stringList(meta.labels).length ? <div className="tiny muted">Labels: {stringList(meta.labels).join(", ")}</div> : null}
                      {stringList(meta.shared_with).length ? <div className="tiny muted">Shared with {stringList(meta.shared_with).length} staff</div> : null}
                      {meta.review?.note ? <div className="tiny muted">Review: {meta.review.note}</div> : null}
                      <div className="tiny muted">Updated {timeAgo(record.updated_at)}</div>
                    </div>
                    <Link className="btn btn-sm" href={`${PAGE}?topic=${topic.key}&record=${record.id}${showArchived ? "&archived=1" : ""}#history`}>History</Link>
                  </div>

                  {canManage ? (
                    <details style={{ marginTop: 8 }}>
                      <summary className="small">Edit</summary>
                      <form action={editSchedulingRecord} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <Field label="Title" htmlFor={`edit-title-${record.id}`}><input id={`edit-title-${record.id}`} name="title" defaultValue={record.title} required /></Field>
                        <Field label="Notes" htmlFor={`edit-body-${record.id}`}><textarea id={`edit-body-${record.id}`} name="notes" rows={2} defaultValue={record.body || ""} /></Field>
                        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                          <Field label="Date" htmlFor={`edit-date-${record.id}`}><input id={`edit-date-${record.id}`} type="date" name="date" defaultValue={meta.date || ""} /></Field>
                          <Field label="Start" htmlFor={`edit-start-${record.id}`}><input id={`edit-start-${record.id}`} type="time" name="start_time" defaultValue={meta.start_time || ""} /></Field>
                          <Field label="End" htmlFor={`edit-end-${record.id}`}><input id={`edit-end-${record.id}`} type="time" name="end_time" defaultValue={meta.end_time || ""} /></Field>
                        </div>
                        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                          <Field label="Time zone" htmlFor={`edit-tz-${record.id}`}><input id={`edit-tz-${record.id}`} name="timezone" defaultValue={meta.timezone || "UTC"} /></Field>
                          <Field label="Repeat" htmlFor={`edit-repeat-${record.id}`}>
                            <select id={`edit-repeat-${record.id}`} name="repeat" defaultValue={meta.repeat || "none"}>
                              <option value="none">Does not repeat</option>
                              <option value="daily">Daily</option>
                              <option value="weekly">Weekly</option>
                              <option value="monthly">Monthly</option>
                            </select>
                          </Field>
                        </div>
                        <Field label="Location" htmlFor={`edit-location-${record.id}`}><input id={`edit-location-${record.id}`} name="location" defaultValue={meta.location || ""} /></Field>
                        {topic.requiresClass ? (
                          <Field label="Class" htmlFor={`edit-class-${record.id}`}>
                            <select id={`edit-class-${record.id}`} name="class_id" defaultValue={meta.class_id || ""}>
                              <option value="">Keep current class</option>
                              {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                            </select>
                          </Field>
                        ) : null}
                        <button className="btn btn-sm btn-primary" type="submit">Save edit</button>
                      </form>
                    </details>
                  ) : null}

                  {canManage ? (
                    <details style={{ marginTop: 6 }}>
                      <summary className="small">Organize</summary>
                      <form action={organizeSchedulingRecord} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
                          <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin</label>
                          <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="archived" defaultChecked={!!meta.archived} /> Archive</label>
                          <label className="row small" style={{ gap: 6 }}><input type="checkbox" name="restore" /> Restore</label>
                        </div>
                        <Field label="Labels" htmlFor={`edit-labels-${record.id}`} hint="Comma separated"><input id={`edit-labels-${record.id}`} name="labels" defaultValue={stringList(meta.labels).join(", ")} /></Field>
                        <button className="btn btn-sm" type="submit">Save organization</button>
                      </form>
                    </details>
                  ) : null}

                  {canManage ? (
                    <details style={{ marginTop: 6 }}>
                      <summary className="small">Share</summary>
                      <form action={shareSchedulingRecord} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <Field label="Staff user ids" htmlFor={`edit-share-${record.id}`} hint="Comma separated, same school only"><input id={`edit-share-${record.id}`} name="staff_ids" placeholder="u-teacher3" /></Field>
                        <button className="btn btn-sm" type="submit">Share</button>
                      </form>
                      <form action={notifySchedulingRecord} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <Field label="Notify" htmlFor={`edit-notify-${record.id}`}>
                          <select id={`edit-notify-${record.id}`} name="audience" defaultValue="shared">
                            <option value="shared">Shared staff</option>
                            {isSchoolAdmin(user) ? <option value="school">Whole school</option> : null}
                          </select>
                        </Field>
                        <button className="btn btn-sm" type="submit">Send notification</button>
                      </form>
                    </details>
                  ) : null}

                  {isSchoolAdmin(user) ? (
                    <details style={{ marginTop: 6 }}>
                      <summary className="small">Review</summary>
                      <form action={reviewSchedulingRecord} className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <Field label="Decision" htmlFor={`edit-review-${record.id}`}>
                          <select id={`edit-review-${record.id}`} name="review_status" defaultValue={meta.review?.status === "needs_work" ? "needs_work" : "approved"}>
                            <option value="approved">Approve</option>
                            <option value="needs_work">Needs work</option>
                          </select>
                        </Field>
                        <Field label="Review note" htmlFor={`edit-review-note-${record.id}`}><input id={`edit-review-note-${record.id}`} name="review_note" defaultValue={meta.review?.note || ""} /></Field>
                        <button className="btn btn-sm" type="submit">Save review</button>
                      </form>
                    </details>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      <Card id="history" style={{ marginTop: 16 }}>
        <CardHeader title="Record history" subtitle={focus ? `Audit trail for ${focus}` : "Open a record history to see its audit trail"} />
        <div className="card-body">
          {!focus ? <p className="small muted">Choose History on a record.</p> : history.length === 0 ? <Empty icon="notes" title="No history yet" message="Changes appear here after the next edit, share, notify or review." /> : (
            <div className="stack">
              {history.map((entry) => (
                <div className="row-between small" key={entry.id} style={{ gap: 8 }}>
                  <span><strong>{entry.action.replace("calendar.sched.", "")}</strong> · {entry.actor_name || "System"}</span>
                  <span className="muted">{timeAgo(entry.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
