import Link from "next/link";
import { all } from "@/lib/db";
import { isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { Badge, Card, CardHeader, Empty } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import {
  archivePracticeActivityAction,
  notifyPracticeActivityAction,
  reviewPracticeResponseAction,
  savePracticeActivityAction,
  submitPracticeResponseAction,
} from "@/app/actions/math-science-extra";

type Subject = "math" | "science" | "read";
type Activity = {
  id: string; owner_id: string; title: string; body: string | null; status: string; meta: string | null;
  created_at: string; updated_at: string; owner_name: string; class_name: string | null;
  class_id: string | null; due_at: string | null; response_count: number;
};
type ResponseRow = { id: string; record_id: string; user_id: string; data: string | null; created_at: string; student_name: string };
type ReviewRow = { id: string; title: string; body: string | null; owner_id: string; updated_at: string };
type HistoryRow = { action: string; created_at: string; actor_name: string | null; target: string };

function metaOf(raw: string | null): Record<string, string> {
  try { return JSON.parse(raw || "{}") as Record<string, string>; } catch { return {}; }
}

function responseText(raw: string | null): string {
  try {
    const value = JSON.parse(raw || "{}") as { response?: string };
    return value.response || raw || "";
  } catch { return raw || ""; }
}

function localDateTime(raw: string | null): string {
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export async function PracticeSection({
  user, subject, title, basePath, q = "",
}: {
  user: SessionUser; subject: Subject; title: string; basePath: string; q?: string;
}) {
  if (!user.school_id) return null;
  const admin = isSchoolAdmin(user) || user.role === "it_admin";
  const staff = ["teacher", "admin", "principal"].includes(user.role);
  const student = user.role === "student";
  const parent = user.role === "parent";
  const classes = staff
    ? await all<{ id: string; name: string }>(
      `SELECT id, name FROM classes WHERE school_id = ? AND archived = 0
         AND (? = 1 OR teacher_id = ?) ORDER BY name`,
      user.school_id, admin ? 1 : 0, user.id
    )
    : [];
  const activities = await all<Activity>(
    `SELECT r.id, r.owner_id, r.title, r.body, r.status, r.meta, r.created_at, r.updated_at,
       u.name AS owner_name, c.name AS class_name,
       (r.meta::jsonb ->> 'class_id') AS class_id,
       (r.meta::jsonb ->> 'due_at') AS due_at,
       (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS response_count
     FROM records r JOIN users u ON u.id = r.owner_id
     LEFT JOIN classes c ON c.id = (r.meta::jsonb ->> 'class_id') AND c.school_id = r.school_id
     WHERE r.school_id = ? AND r.app = 'practice_activity' AND (r.meta::jsonb ->> 'subject') = ?
       AND (r.owner_id = ? OR ? = 1
         OR (? = 1 AND EXISTS (
           SELECT 1 FROM enrollments e WHERE e.class_id = (r.meta::jsonb ->> 'class_id')
             AND e.user_id = ? AND e.role = 'student' AND e.status = 'enrolled'
         ))
         OR (? = 1 AND EXISTS (
           SELECT 1 FROM parent_links pl JOIN enrollments pe ON pe.user_id = pl.student_id
             AND pe.class_id = (r.meta::jsonb ->> 'class_id') AND pe.status = 'enrolled'
           WHERE pl.parent_id = ? AND pl.status = 'verified'
         ))
       )
       AND (r.status = 'published' OR ? = 1)
     ORDER BY r.updated_at DESC LIMIT 60`,
    user.school_id, subject, user.id, admin ? 1 : 0, student ? 1 : 0, user.id, parent ? 1 : 0, user.id, staff ? 1 : 0
  );
  const visible = q
    ? activities.filter((a) => `${a.title} ${a.body || ""} ${a.class_name || ""}`.toLowerCase().includes(q.toLowerCase()))
    : activities;
  const ids = visible.map((a) => a.id);
  const activityById = new Map(visible.map((a) => [a.id, a]));
  let responses: ResponseRow[] = [];
  if (ids.length) {
    const placeholders = ids.map(() => "?").join(",");
    responses = await all<ResponseRow>(
      `SELECT rr.id, rr.record_id, rr.user_id, rr.data, rr.created_at, u.name AS student_name
       FROM record_responses rr JOIN users u ON u.id = rr.user_id
       WHERE rr.record_id IN (${placeholders}) ORDER BY rr.created_at DESC`,
      ...ids
    );
  }
  let childIds: string[] = [];
  if (parent) {
    childIds = (await all<{ student_id: string }>(
      "SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
    )).map((row) => row.student_id);
  }
  const allowedResponses = staff
    ? responses
    : student
      ? responses.filter((row) => row.user_id === user.id)
      : parent
        ? responses.filter((row) => childIds.includes(row.user_id))
        : [];
  const responseIds = allowedResponses.map((row) => row.id);
  const reviews = responseIds.length
    ? await all<ReviewRow>(
      `SELECT id, title, body, owner_id, updated_at FROM records
       WHERE app = 'practice_review' AND status = 'active' AND title IN (${responseIds.map(() => "?").join(",")})
       ORDER BY updated_at DESC`,
      ...responseIds
    )
    : [];
  const reviewByResponse = new Map(reviews.map((row) => [row.title, row]));
  const history = staff && (ids.length || responseIds.length)
    ? await all<HistoryRow>(
      `SELECT l.action, l.created_at, l.target, u.name AS actor_name FROM audit_logs l
       LEFT JOIN users u ON u.id = l.actor_id
       WHERE l.school_id = ? AND l.action LIKE 'practice.%'
         AND (l.target IN (${ids.length ? ids.map(() => "?").join(",") : "''"})
           ${responseIds.length ? `OR l.target IN (${responseIds.map(() => "?").join(",")})` : ""})
       ORDER BY l.created_at DESC LIMIT 20`,
      user.school_id, ...ids, ...responseIds
    )
    : [];
  const feedbackFor = (responseId: string) => reviewByResponse.get(responseId)?.body || "";

  return (
    <div className="stack mt-3">
      <Card>
        <CardHeader
          title={title}
          subtitle={`Published practice for a class. ${staff ? "You can edit, organize, notify and review responses." : "Only your class can see this work."}`}
          action={
            <div className="row wrap" style={{ gap: 6 }}>
              <form method="get" action={basePath} className="row" style={{ gap: 6 }}>
                <input name="q" defaultValue={q} placeholder="Search practice" aria-label={`Search ${title}`} style={{ width: 150 }} />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                {q ? <Link className="btn btn-sm btn-ghost" href={basePath}>Clear</Link> : null}
              </form>
              {staff ? <a className="btn btn-sm" href={`/api/${subject}/export`}><Icon name="download" /> CSV</a> : null}
            </div>
          }
        />
        {staff ? (
          <form action={savePracticeActivityAction} className="card-body stack-sm">
            <input type="hidden" name="subject" value={subject} />
            <div className="form-grid">
              <div className="field"><label htmlFor={`${subject}-practice-title`}>Title</label><input id={`${subject}-practice-title`} name="title" required placeholder="Add fractions with unlike denominators" /></div>
              <div className="field"><label htmlFor={`${subject}-practice-class`}>Class</label>
                <select id={`${subject}-practice-class`} name="class_id" required>
                  <option value="">Choose a class</option>
                  {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              </div>
            </div>
            <div className="field"><label htmlFor={`${subject}-practice-instructions`}>Instructions</label><textarea id={`${subject}-practice-instructions`} name="instructions" rows={3} required placeholder="Show your method. Explain each step." /></div>
            <div className="field"><label htmlFor={`${subject}-practice-due`}>Due date (optional)</label><input id={`${subject}-practice-due`} name="due_at" type="datetime-local" /></div>
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Publish practice</button>
            {!classes.length ? <p className="hint">You need an active class you teach. Ask a school administrator to assign one.</p> : null}
          </form>
        ) : null}
        {visible.length ? (
          <div className="list">
            {visible.map((activity) => {
              const meta = metaOf(activity.meta);
              const manage = staff && (activity.owner_id === user.id || admin);
              const mine = allowedResponses.filter((row) => row.record_id === activity.id);
              const list = staff ? allowedResponses.filter((row) => row.record_id === activity.id) : mine;
              return (
                <div key={activity.id} className="list-item" style={{ alignItems: "flex-start", display: "block" }}>
                  <div className="row-between wrap" style={{ gap: 8 }}>
                    <div>
                      <div className="title">{activity.title}</div>
                      <div className="sub">{activity.class_name || "Class"} · {activity.owner_name} · {formatDate(meta.due_at || activity.updated_at)}{meta.due_at ? " due" : " updated"}</div>
                    </div>
                    <div className="row wrap">
                      <Badge tone={activity.status === "published" ? "green" : "default"}>{activity.status}</Badge>
                      <Badge>{activity.response_count} responses</Badge>
                    </div>
                  </div>
                  <p className="small" style={{ margin: "10px 0", whiteSpace: "pre-wrap" }}>{activity.body}</p>
                  {manage ? (
                    <div className="row wrap" style={{ gap: 6 }}>
                      <form action={notifyPracticeActivityAction}>
                        <input type="hidden" name="subject" value={subject} />
                        <input type="hidden" name="activity_id" value={activity.id} />
                        <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify class</button>
                      </form>
                      <form action={archivePracticeActivityAction}>
                        <input type="hidden" name="subject" value={subject} />
                        <input type="hidden" name="activity_id" value={activity.id} />
                        <input type="hidden" name="mode" value={activity.status === "archived" ? "restore" : "archive"} />
                        <button className="btn btn-sm" type="submit"><Icon name={activity.status === "archived" ? "refresh" : "file"} /> {activity.status === "archived" ? "Restore" : "Archive"}</button>
                      </form>
                    </div>
                  ) : null}
                  {manage ? (
                    <details style={{ marginTop: 10 }}>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit activity</summary>
                      <form action={savePracticeActivityAction} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="subject" value={subject} />
                        <input type="hidden" name="activity_id" value={activity.id} />
                        <div className="form-grid">
                          <div className="field"><label htmlFor={`edit-title-${activity.id}`}>Title</label><input id={`edit-title-${activity.id}`} name="title" defaultValue={activity.title} required /></div>
                          <div className="field"><label htmlFor={`edit-class-${activity.id}`}>Class</label>
                            <select id={`edit-class-${activity.id}`} name="class_id" required defaultValue={activity.class_id || ""}>
                              {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                            </select>
                          </div>
                        </div>
                        <div className="field"><label htmlFor={`edit-instructions-${activity.id}`}>Instructions</label><textarea id={`edit-instructions-${activity.id}`} name="instructions" rows={3} defaultValue={activity.body || ""} required /></div>
                        <div className="field"><label htmlFor={`edit-due-${activity.id}`}>Due date</label><input id={`edit-due-${activity.id}`} name="due_at" type="datetime-local" defaultValue={localDateTime(meta.due_at || null)} /></div>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save activity</button>
                      </form>
                    </details>
                  ) : null}
                  {student && !mine.length ? (
                    <form action={submitPracticeResponseAction} className="stack-sm" style={{ marginTop: 10 }}>
                      <input type="hidden" name="subject" value={subject} />
                      <input type="hidden" name="activity_id" value={activity.id} />
                      <div className="field"><label htmlFor={`response-${activity.id}`}>Your response</label><textarea id={`response-${activity.id}`} name="response" rows={3} required placeholder="Show your work and explain your reasoning." /></div>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="checkCircle" /> Submit response</button>
                    </form>
                  ) : null}
                  {list.length ? (
                    <div className="stack-sm" style={{ marginTop: 12 }}>
                      <strong className="tiny">Responses</strong>
                      {list.map((row) => (
                        <div key={row.id} className="card" style={{ background: "var(--surface-2)" }}>
                          <div className="card-body stack-sm">
                            <div className="row-between"><strong className="small">{row.student_name}</strong><span className="tiny muted">{formatDate(row.created_at)}</span></div>
                            <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{responseText(row.data)}</p>
                            {feedbackFor(row.id) ? <div className="alert alert-info small" style={{ margin: 0 }}><strong>Feedback:</strong> {feedbackFor(row.id)}</div> : null}
                            {staff && (activity.owner_id === user.id || admin) ? (
                              <form action={reviewPracticeResponseAction} className="row wrap" style={{ gap: 6 }}>
                                <input type="hidden" name="subject" value={subject} />
                                <input type="hidden" name="response_id" value={row.id} />
                                <input name="feedback" defaultValue={feedbackFor(row.id)} placeholder="Written feedback" required style={{ flex: 1, minWidth: 200 }} />
                                <button className="btn btn-sm" type="submit"><Icon name="comment" /> {feedbackFor(row.id) ? "Update feedback" : "Save feedback"}</button>
                              </form>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : student ? <p className="tiny muted" style={{ marginTop: 8 }}>No response yet.</p> : null}
                </div>
              );
            })}
          </div>
        ) : <div className="card-body"><Empty icon="study" title={q ? "No matching practice" : "No practice yet"} message={q ? "Try another title or class." : staff ? "Publish the first practice activity for a class." : "Your teacher has not published practice yet."} /></div>}
      </Card>
      {staff && history.length ? (
        <Card>
          <CardHeader title="Practice history" subtitle="Creates, edits, notifications, reviews and organization changes." />
          <div className="list">
            {history.map((row, index) => (
              <div key={`${row.created_at}-${index}`} className="list-item">
                <div className="list-icon"><Icon name="activity" /></div>
                <div style={{ flex: 1, minWidth: 0 }}><div className="title tiny">{row.action.replaceAll(".", " · ")}</div><div className="sub">{row.actor_name || "System"} · {formatDate(row.created_at)} · {activityById.get(row.target)?.title || "Response"}</div></div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
