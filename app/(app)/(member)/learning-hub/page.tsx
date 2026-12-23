import Link from "next/link";
import { isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  createLearningRecordAction,
  duplicateLearningRecordAction,
  editLearningRecordAction,
  notifyLearningRecordAction,
  organizeLearningRecordAction,
  reviewLearningRecordAction,
  shareLearningRecordAction,
} from "@/app/actions/student-learning-wave13";
import {
  LEARNING_TOPICS,
  canManageLearningRecord,
  canReadLearningRecord,
  parseJsonObject,
  topicByKey,
  type LearningRecord,
} from "@/lib/student-learning-tools";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Learning hub" };

type ClassRow = { id: string; name: string };
type AuditRow = { id: string; action: string; actor_name: string | null; meta: string | null; created_at: string };

function canReview(user: SessionUser): boolean {
  return isStaff(user) || isSchoolAdmin(user);
}

function audienceLabel(value: string | undefined): string {
  if (value === "class") return "Class";
  if (value === "families") return "Families";
  if (value === "staff") return "Staff";
  return "Private";
}

export default async function LearningHubPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; q?: string; record?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const topic = topicByKey((params.topic || "").slice(0, 40));
  const q = (params.q || "").trim().slice(0, 120);
  const showSaved = params.saved || "";
  const showError = params.error || "";

  const classes: ClassRow[] = (await classesFor(user)).map((cls) => ({ id: cls.id, name: cls.name }));
  const classIds = new Set(classes.map((cls) => cls.id));
  const classNames = new Map(classes.map((cls) => [cls.id, cls.name]));

  const childIds = user.role === "parent"
    ? new Set((await all<{ id: string }>(
        "SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
      )).map((row) => row.id))
    : new Set<string>();

  const rows = await all<LearningRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`,
    topic.app, user.school_id || ""
  );

  const visible = rows.filter((record) => {
    const meta = parseJsonObject(record.meta);
    if (user.role === "parent") {
      if (!meta.student_id || !childIds.has(meta.student_id)) return false;
      return meta.audience === "families" || meta.audience === "class";
    }
    return canReadLearningRecord(user, record, classIds);
  });
  const searched = q
    ? visible.filter((record) => `${record.title} ${record.body || ""} ${record.owner_name || ""}`.toLowerCase().includes(q.toLowerCase()))
    : visible;

  const selected = params.record ? visible.find((record) => record.id === params.record) : undefined;
  const history: AuditRow[] = selected
    ? await all<AuditRow>(
        `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 30`,
        selected.id
      )
    : [];

  const canCreate = user.role === "student" || (isStaff(user) && !!user.school_id && user.role !== "district_admin");
  const activeCount = searched.filter((record) => parseJsonObject(record.meta).archived !== true).length;
  const pinnedCount = searched.filter((record) => parseJsonObject(record.meta).pinned === true).length;

  return (
    <div className="fade-in">
      <PageHeader
        title="Learning hub"
        subtitle="Student learning records: paths, mastery, goals, study, reflection and resources."
        actions={<Link prefetch={false} className="btn btn-sm" href={`/api/learning-hub/export?topic=${topic.key}`}><Icon name="download" /> Export CSV</Link>}
      />
      {showSaved ? <Alert tone="success">{showSaved}</Alert> : null}
      {showError ? <Alert tone="danger">{showError}</Alert> : null}

      <Tabs
        items={LEARNING_TOPICS.map((item) => ({ href: `/learning-hub?topic=${item.key}`, label: item.label, active: item.key === topic.key }))}
      />

      <div className="grid grid-3" style={{ marginBottom: 16 }}>
        <Card><div className="card-body"><div className="small muted">Visible records</div><div className="stat">{searched.length}</div></div></Card>
        <Card><div className="card-body"><div className="small muted">Active</div><div className="stat">{activeCount}</div></div></Card>
        <Card><div className="card-body"><div className="small muted">Pinned</div><div className="stat">{pinnedCount}</div></div></Card>
      </div>

      <div className="row wrap" style={{ marginBottom: 16 }}>
        <form method="get" action="/learning-hub" className="row wrap">
          <input type="hidden" name="topic" value={topic.key} />
          <input name="q" defaultValue={q} placeholder={`Search ${topic.label.toLowerCase()}`} aria-label="Search learning records" />
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
          {q ? <Link className="btn btn-sm btn-ghost" href={`/learning-hub?topic=${topic.key}`}>Clear</Link> : null}
        </form>
        <div className="small muted" style={{ marginLeft: "auto" }}>{topic.hint}</div>
      </div>

      {canCreate ? (
        <Card>
          <CardHeader title={`New ${topic.short}`} subtitle="Saved in your school. Students own their records; staff can review them." />
          <form method="post" action={createLearningRecordAction} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <div className="grid grid-2">
              <Field label="Title" htmlFor="new_title" required>
                <input id="new_title" name="title" required maxLength={200} placeholder={`${topic.short} title`} />
              </Field>
              <Field label="Labels" htmlFor="new_labels" hint="Comma-separated, up to 8.">
                <input id="new_labels" name="labels" placeholder="term 2, revise" />
              </Field>
              {classes.length ? (
                <Field label="Class" htmlFor="new_class">
                  <select id="new_class" name="class_id" defaultValue="">
                    <option value="">No class</option>
                    {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                  </select>
                </Field>
              ) : null}
              <Field label="Audience" htmlFor="new_audience">
                <select id="new_audience" name="audience" defaultValue="private">
                  <option value="private">Only me</option>
                  <option value="staff">Staff</option>
                  <option value="class">Class</option>
                  <option value="families">Families</option>
                </select>
              </Field>
            </div>
            <Field label="Notes" htmlFor="new_body">
              <textarea id="new_body" name="body" rows={3} maxLength={4000} placeholder="What is this record about?" />
            </Field>
            <Field label="Link" htmlFor="new_link" hint="Optional https link.">
              <input id="new_link" name="link" placeholder="https://" />
            </Field>
            <div className="row">
              <label className="row small" style={{ gap: 8 }}><input type="checkbox" name="pinned" /> <span>Pin this record</span></label>
              <button className="btn btn-primary btn-sm" type="submit" style={{ marginLeft: "auto" }}><Icon name="save" /> Save record</button>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={topic.label} subtitle={`${searched.length} visible of ${rows.length} in your school.`} />
        {searched.length === 0 ? (
          <Empty title="No records yet" message={canCreate ? `Create the first ${topic.short.toLowerCase()} above.` : "Nothing has been shared with you yet."} />
        ) : (
          <div className="stack" style={{ gap: 0 }}>
            {searched.map((record) => {
              const meta = parseJsonObject(record.meta);
              const mine = canManageLearningRecord(user, record);
              const review = meta.review;
              return (
                <details key={record.id} className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                  <summary className="row wrap" style={{ cursor: "pointer", gap: 10 }}>
                    <strong>{record.title}</strong>
                    {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                    <Badge tone={review?.status === "needs_work" ? "red" : review?.status ? "green" : "default"}>
                      {review?.status ? review.status.replace("_", " ") : "No review"}
                    </Badge>
                    <Badge tone="purple">{audienceLabel(meta.audience)}</Badge>
                    <span className="small muted">{record.owner_name || record.owner_id} · {timeAgo(record.updated_at)}</span>
                    <span className="small muted" style={{ marginLeft: "auto" }}>{meta.class_id ? classNames.get(meta.class_id) || meta.class_id : "No class"}</span>
                  </summary>

                  {record.body ? <p style={{ marginTop: 10 }}>{record.body}</p> : null}
                  {meta.link ? <p className="small"><a href={meta.link} target="_blank" rel="noreferrer">Open resource</a></p> : null}
                  {meta.labels?.length ? <div className="row wrap">{meta.labels.map((label) => <Badge key={label}>{label}</Badge>)}</div> : null}

                  {mine ? (
                    <div className="grid grid-2" style={{ marginTop: 12 }}>
                      <Card>
                        <CardHeader title="Edit" subtitle="Title, notes, link and audience." />
                        <form method="post" action={editLearningRecordAction} className="card-body stack">
                          <input type="hidden" name="topic" value={topic.key} />
                          <input type="hidden" name="record_id" value={record.id} />
                          <input name="title" defaultValue={record.title} aria-label="Title" required />
                          <textarea name="body" defaultValue={record.body || ""} rows={2} aria-label="Notes" />
                          <input name="link" defaultValue={meta.link || ""} placeholder="https://" aria-label="Link" />
                          <select name="audience" defaultValue={meta.audience || "private"} aria-label="Audience">
                            <option value="private">Only me</option>
                            <option value="staff">Staff</option>
                            <option value="class">Class</option>
                            <option value="families">Families</option>
                          </select>
                          <button className="btn btn-sm" type="submit"><Icon name="save" /> Save changes</button>
                        </form>
                      </Card>

                      <Card>
                        <CardHeader title="Organize" subtitle="Labels, pin and archive." />
                        <form method="post" action={organizeLearningRecordAction} className="card-body stack">
                          <input type="hidden" name="topic" value={topic.key} />
                          <input type="hidden" name="record_id" value={record.id} />
                          <input name="labels" defaultValue={(meta.labels || []).join(", ")} placeholder="labels" aria-label="Labels" />
                          <select name="mode" defaultValue={meta.pinned ? "unpin" : "pin"} aria-label="Organize action">
                            <option value="pin">Pin</option>
                            <option value="unpin">Unpin</option>
                            <option value="labels">Save labels</option>
                            <option value={meta.archived ? "restore" : "archive"}>{meta.archived ? "Restore" : "Archive"}</option>
                          </select>
                          <div className="row">
                            <button className="btn btn-sm" type="submit">Apply</button>
                            <button className="btn btn-sm btn-ghost" type="submit" formAction={duplicateLearningRecordAction}>Duplicate</button>
                          </div>
                        </form>
                      </Card>

                      <Card>
                        <CardHeader title="Share" subtitle="Staff in your school only." />
                        <form method="post" action={shareLearningRecordAction} className="card-body stack">
                          <input type="hidden" name="topic" value={topic.key} />
                          <input type="hidden" name="record_id" value={record.id} />
                          <select name="audience" defaultValue={meta.audience || "private"} aria-label="Share audience">
                            <option value="private">Only me</option>
                            <option value="staff">Staff</option>
                            <option value="class">Class</option>
                            <option value="families">Families</option>
                          </select>
                          <input name="staff_ids" defaultValue={(meta.shared_with || []).join(", ")} placeholder="u-teacher3, u-counselor" aria-label="Staff ids" />
                          <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                        </form>
                      </Card>

                      <Card>
                        <CardHeader title="Notify" subtitle="Sends an in-app notice to the people who can see it." />
                        <form method="post" action={notifyLearningRecordAction} className="card-body stack">
                          <input type="hidden" name="topic" value={topic.key} />
                          <input type="hidden" name="record_id" value={record.id} />
                          <input name="message" placeholder="Optional message" aria-label="Message" />
                          <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button>
                        </form>
                      </Card>

                    </div>
                  ) : null}

                  {canReview(user) ? (
                    <Card>
                      <CardHeader title="Review" subtitle="Staff-only review of this record." />
                      <form method="post" action={reviewLearningRecordAction} className="card-body stack">
                        <input type="hidden" name="topic" value={topic.key} />
                        <input type="hidden" name="record_id" value={record.id} />
                        <select name="decision" defaultValue={review?.status || "seen"} aria-label="Review decision">
                          <option value="seen">Seen</option>
                          <option value="approved">Approved</option>
                          <option value="needs_work">Needs work</option>
                        </select>
                        <input name="note" defaultValue={review?.note || ""} placeholder="Review note" aria-label="Review note" />
                        <button className="btn btn-sm" type="submit"><Icon name="shield" /> Save review</button>
                      </form>
                    </Card>
                  ) : null}

                  <div className="row" style={{ marginTop: 10 }}>
                    <Link className="btn btn-sm btn-ghost" href={`/learning-hub?topic=${topic.key}&record=${record.id}`}>
                      <Icon name="activity" /> History
                    </Link>
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </Card>

      {selected ? (
        <Card>
          <CardHeader title={`History: ${selected.title}`} subtitle="Audit entries for this record." />
          {history.length === 0 ? <Empty title="No history yet" message="Changes to this record will appear here." /> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Detail</th></tr></thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.id}>
                    <td className="small muted">{timeAgo(row.created_at)}</td>
                    <td>{row.actor_name || "System"}</td>
                    <td><code>{row.action}</code></td>
                    <td className="small">{row.meta ? row.meta.slice(0, 160) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
