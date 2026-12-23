import Link from "next/link";
import { Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import {
  createAssignmentRecord,
  editAssignmentRecord,
  notifyAssignmentRecord,
  organizeAssignmentRecord,
  reviewAssignmentRecord,
  shareAssignmentRecord,
} from "@/app/actions/assignments-wave13";
import {
  ASSIGNMENT_TOPICS,
  LATE_POLICIES,
  parseAssignmentMeta,
  type AssignmentTopic,
} from "@/lib/assignment-tools";

export type WorkspaceRow = {
  id: string;
  title: string;
  body: string | null;
  visibility: string;
  owner_id: string;
  meta: string | null;
  owner_name: string | null;
  created_at: string;
  updated_at: string;
};
export type WorkspaceClass = { id: string; name: string };
export type WorkspaceStaff = { id: string; name: string; role: string };
export type WorkspaceAssignment = { id: string; title: string; class_id: string };

type Props = {
  topic: AssignmentTopic;
  topicCounts: Record<string, number>;
  q: string;
  rows: WorkspaceRow[];
  classes: WorkspaceClass[];
  staff: WorkspaceStaff[];
  assignments: WorkspaceAssignment[];
  saved?: string;
  error?: string;
};

function reviewBadge(status?: string) {
  if (!status) return null;
  const tone = status === "approved" ? "green" : status === "rejected" ? "red" : "amber";
  return <Badge tone={tone}>{status.replace("_", " ")}</Badge>;
}

export function AssignmentWorkspace(props: Props) {
  const { topic, rows, classes, staff, assignments } = props;
  return (
    <div className="fade-in">
      <div className="page-head">
        <div>
          <div className="eyebrow">Schoolink Assignments</div>
          <h1>Assignment workspace</h1>
          <p className="muted">Plan work, publish instructions, control deadlines and record feedback. Every change is scoped to your school and audited.</p>
        </div>
        <div className="row wrap">
          <a className="btn" href={`/api/assignments/workspace/export?topic=${topic.key}`}><Icon name="download" /> CSV</a>
          <Link className="btn" href="/assignments"><Icon name="assignments" /> All assignments</Link>
        </div>
      </div>

      {props.saved ? <div className="alert success">Saved: {props.saved}. The change is stored in the school database.</div> : null}
      {props.error ? <div className="alert danger">{props.error}</div> : null}

      <div className="tabs mb-3" role="tablist" aria-label="Assignment topics">
        {ASSIGNMENT_TOPICS.map((item) => (
          <Link key={item.key} role="tab" aria-selected={item.key === topic.key} className={`tab${item.key === topic.key ? " active" : ""}`} href={`/assignments/workspace?tab=${item.key}`}>
            {item.plural} <span className="tiny muted">{props.topicCounts[item.key] || 0}</span>
          </Link>
        ))}
      </div>

      <div className="grid grid-2 mb-3" style={{ alignItems: "start" }}>
        <Card>
          <CardHeader title={`New ${topic.label.toLowerCase()}`} subtitle={topic.hint} />
          <div className="card-body">
            <form action={createAssignmentRecord} className="stack-sm">
              <input type="hidden" name="topic" value={topic.key} />
              <Field label="Title" htmlFor="asg-title"><input id="asg-title" name="title" required minLength={3} maxLength={180} placeholder={`${topic.label} title`} /></Field>
              <div className="form-grid">
                <Field label="Class" htmlFor="asg-class">
                  <select id="asg-class" name="class_id" required defaultValue="">
                    <option value="" disabled>Choose a class</option>
                    {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                  </select>
                </Field>
                <Field label="Assignment (optional)" htmlFor="asg-assignment">
                  <select id="asg-assignment" name="assignment_id" defaultValue="">
                    <option value="">No linked assignment</option>
                    {assignments.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Notes, steps or criteria" htmlFor="asg-body"><textarea id="asg-body" name="body" rows={4} maxLength={4000} placeholder="What students must do, and how it is checked." /></Field>
              <div className="form-grid">
                <Field label="Due date" htmlFor="asg-due"><input id="asg-due" name="due_at" type="date" /></Field>
                <Field label="Points" htmlFor="asg-points"><input id="asg-points" name="points" type="number" min={1} max={1000} /></Field>
              </div>
              <div className="form-grid">
                <Field label="Student (optional)" htmlFor="asg-student"><input id="asg-student" name="student_name" maxLength={120} placeholder="Student name for individual feedback" /></Field>
                <Field label="Reporting period (optional)" htmlFor="asg-period"><input id="asg-period" name="period" maxLength={60} placeholder="Term 2, week 4" /></Field>
              </div>
              <Field label={topic.key === "late" ? "Late policy" : "Policy note"} htmlFor="asg-policy">
                <select id="asg-policy" name="policy" defaultValue="">
                  <option value="">No policy set</option>
                  {LATE_POLICIES.map((policy) => <option key={policy} value={policy}>{policy.replace("_", " ")}</option>)}
                </select>
              </Field>
              <Field label="Extra criteria" htmlFor="asg-criteria"><input id="asg-criteria" name="criteria" maxLength={2000} placeholder="Clarity, evidence, accuracy" /></Field>
              <button className="btn primary" type="submit">Create {topic.label.toLowerCase()}</button>
            </form>
          </div>
        </Card>

        <Card>
          <CardHeader title={topic.plural} subtitle={`${rows.length} record${rows.length === 1 ? "" : "s"} you can see in this school.`} />
          <div className="card-body stack-sm">
            <form method="get" action="/assignments/workspace" className="row" style={{ gap: 8 }}>
              <input type="hidden" name="tab" value={topic.key} />
              <input name="q" defaultValue={props.q} placeholder="Search title, notes or labels" aria-label="Search records" style={{ flex: 1 }} />
              <button className="btn" type="submit"><Icon name="search" /> Search</button>
            </form>
            {!rows.length ? (
              <Empty title="No records yet" message="Create the first record on this tab." />
            ) : (
              <div className="list">
                {rows.map((row) => {
                  const meta = parseAssignmentMeta(row.meta);
                  const shared = staff.filter((member) => (meta.shared_with || []).includes(member.id));
                  return (
                    <div key={row.id} className="card" style={{ marginBottom: 10 }}>
                      <div className="card-body stack-sm">
                        <div className="row wrap" style={{ justifyContent: "space-between", gap: 8 }}>
                          <div style={{ minWidth: 0 }}>
                            <strong>{row.title}</strong>
                            <div className="tiny muted">
                              {row.owner_name || "Staff"} · updated {formatDate(row.updated_at)}
                              {meta.class_id ? ` · ${classes.find((cls) => cls.id === meta.class_id)?.name || meta.class_id}` : ""}
                              {meta.due_at ? ` · due ${meta.due_at}` : ""}
                              {meta.points ? ` · ${meta.points} points` : ""}
                              {meta.policy ? ` · ${meta.policy.replace("_", " ")}` : ""}
                            </div>
                          </div>
                          <div className="row wrap" style={{ gap: 6 }}>
                            {meta.pinned ? <Badge tone="blue">pinned</Badge> : null}
                            {shared.length ? <Badge tone="green">shared {shared.length}</Badge> : null}
                            {reviewBadge(meta.review?.status)}
                            {(meta.labels || []).map((label) => <Badge key={label}>{label}</Badge>)}
                          </div>
                        </div>
                        {row.body ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{row.body}</p> : null}
                        {meta.criteria ? <p className="tiny muted" style={{ margin: 0 }}>Criteria: {meta.criteria}</p> : null}
                        {meta.review?.note ? <p className="tiny muted" style={{ margin: 0 }}>Review by {meta.review.reviewer_name}: {meta.review.note}</p> : null}
                        {shared.length ? <p className="tiny muted" style={{ margin: 0 }}>Shared with {shared.map((member) => member.name).join(", ")}</p> : null}

                        <div className="row wrap" style={{ gap: 6 }}>
                          <Link className="btn small" href={`/assignments/workspace/history?topic=${topic.key}&record=${row.id}`}><Icon name="activity" /> History</Link>
                        </div>

                        <details>
                          <summary className="small">Edit details</summary>
                          <form action={editAssignmentRecord} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="topic" value={topic.key} />
                            <input type="hidden" name="record_id" value={row.id} />
                            <input name="title" defaultValue={row.title} required minLength={3} maxLength={180} aria-label="Edit title" />
                            <textarea name="body" defaultValue={row.body || ""} rows={3} maxLength={4000} aria-label="Edit notes" />
                            <div className="form-grid">
                              <input name="due_at" type="date" defaultValue={meta.due_at || ""} aria-label="Edit due date" />
                              <input name="points" type="number" min={1} max={1000} defaultValue={meta.points || ""} aria-label="Edit points" />
                            </div>
                            <input name="criteria" defaultValue={meta.criteria || ""} maxLength={2000} aria-label="Edit criteria" />
                            <select name="policy" defaultValue={meta.policy || ""} aria-label="Edit policy">
                              <option value="">No policy</option>
                              {LATE_POLICIES.map((policy) => <option key={policy} value={policy}>{policy.replace("_", " ")}</option>)}
                            </select>
                            <button className="btn" type="submit">Save changes</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Organise</summary>
                          <form action={organizeAssignmentRecord} className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <input type="hidden" name="topic" value={topic.key} />
                            <input type="hidden" name="record_id" value={row.id} />
                            <input name="labels" defaultValue={(meta.labels || []).join(", ")} placeholder="labels, comma separated" maxLength={200} aria-label="Labels" />
                            <label className="small row" style={{ gap: 4 }}><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin</label>
                            <button className="btn" type="submit">Organise</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Share with staff</summary>
                          <form action={shareAssignmentRecord} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="topic" value={topic.key} />
                            <input type="hidden" name="record_id" value={row.id} />
                            <div className="row wrap" style={{ gap: 10 }}>
                              {staff.map((member) => (
                                <label key={member.id} className="small row" style={{ gap: 4 }}>
                                  <input type="checkbox" name="staff_ids" value={member.id} defaultChecked={(meta.shared_with || []).includes(member.id)} />
                                  {member.name}
                                </label>
                              ))}
                            </div>
                            <input name="message" maxLength={500} placeholder="Message for the staff you share with" aria-label="Share message" />
                            <button className="btn" type="submit">Share and notify</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Notify</summary>
                          <form action={notifyAssignmentRecord} className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <input type="hidden" name="topic" value={topic.key} />
                            <input type="hidden" name="record_id" value={row.id} />
                            <select name="audience" defaultValue="class" aria-label="Notify audience">
                              <option value="class">Class and teaching team</option>
                              <option value="families">Verified guardians</option>
                              <option value="staff">Shared staff</option>
                            </select>
                            <input name="message" maxLength={500} placeholder="Short update" aria-label="Notify message" />
                            <button className="btn" type="submit">Send</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Review</summary>
                          <form action={reviewAssignmentRecord} className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <input type="hidden" name="topic" value={topic.key} />
                            <input type="hidden" name="record_id" value={row.id} />
                            <select name="decision" defaultValue="approved" aria-label="Review decision">
                              <option value="approved">Approve</option>
                              <option value="changes_requested">Request changes</option>
                              <option value="rejected">Reject</option>
                            </select>
                            <input name="note" maxLength={1000} placeholder="Review note" required aria-label="Review note" />
                            <button className="btn" type="submit">Record review</button>
                          </form>
                        </details>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
