import Link from "next/link";
import { redirect } from "next/navigation";
import { isSchoolAdmin, requireUser, type SessionUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  createAssessRecordAction,
  editAssessRecordAction,
  notifyAssessRecordAction,
  organizeAssessRecordAction,
  reviewAssessRecordAction,
  shareAssessRecordAction,
} from "@/app/actions/assess-wave13";
import {
  ASSESS_TOPICS,
  assessStringList,
  assessTopicByKey,
  canManageAssessRecord,
  canReadAssessRecord,
  canReviewAssess,
  isAssessStaff,
  parseAssessMeta,
  type AssessField,
  type AssessRecord,
  type AssessTopic,
} from "@/lib/assess-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Assessment workspace" };

type ClassRow = { id: string; name: string };
type HistoryRow = { id: string; action: string; target: string | null; meta: string | null; created_at: string; actor_name: string | null };
type Review = { status?: string; note?: string; by?: string; at?: string };

function statusTone(value: string): "green" | "amber" | "red" | "blue" | "default" | "purple" {
  if (value === "approved" || value === "active") return "green";
  if (value === "needs_work" || value === "rejected") return "red";
  if (value === "staff") return "blue";
  if (value === "school") return "purple";
  if (value === "class") return "amber";
  return "default";
}

function text(meta: Record<string, unknown>, name: string): string {
  const value = meta[name];
  return value == null ? "" : String(value);
}

function FieldInput({ field, meta, classes, idPrefix }: { field: AssessField; meta: Record<string, unknown>; classes: ClassRow[]; idPrefix: string }) {
  const id = `${idPrefix}_${field.name}`;
  if (field.type === "class") {
    return (
      <Field label={field.label} htmlFor={id} required={field.required}>
        <select id={id} name={field.name} defaultValue={text(meta, field.name)}>
          <option value="">Choose a class</option>
          {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
        </select>
      </Field>
    );
  }
  if (field.type === "select") {
    return (
      <Field label={field.label} htmlFor={id} required={field.required}>
        <select id={id} name={field.name} defaultValue={text(meta, field.name)}>
          {(field.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </Field>
    );
  }
  if (field.type === "textarea") {
    return (
      <Field label={field.label} htmlFor={id} required={field.required} hint={field.hint}>
        <textarea id={id} name={field.name} rows={3} defaultValue={text(meta, field.name)} />
      </Field>
    );
  }
  return (
    <Field label={field.label} htmlFor={id} required={field.required} hint={field.hint}>
      <input id={id} name={field.name} type={field.type === "number" ? "number" : "text"} defaultValue={text(meta, field.name)} placeholder={field.placeholder} required={field.required} />
    </Field>
  );
}

function RecordForm({
  topic, classes, action, record, submit,
}: {
  topic: AssessTopic;
  classes: ClassRow[];
  action: (formData: FormData) => void | Promise<void>;
  record?: AssessRecord;
  submit: string;
}) {
  const meta = parseAssessMeta(record?.meta);
  const fields = topic.fields.filter((field) => field.name !== "notes");
  return (
    <form method="post" action={action} className="card-body stack">
      <input type="hidden" name="topic" value={topic.key} />
      {record ? <input type="hidden" name="record_id" value={record.id} /> : null}
      <Field label="Title" htmlFor={`title_${topic.key}_${record?.id || "new"}`} required>
        <input id={`title_${topic.key}_${record?.id || "new"}`} name="title" defaultValue={record?.title || ""} placeholder={`${topic.short} record`} required />
      </Field>
      <div className="grid grid-2">
        {fields.map((field) => <FieldInput key={field.name} field={field} meta={meta} classes={classes} idPrefix={`${topic.key}_${record?.id || "new"}`} />)}
      </div>
      <Field label="Notes" htmlFor={`notes_${topic.key}_${record?.id || "new"}`}>
        <textarea id={`notes_${topic.key}_${record?.id || "new"}`} name="notes" rows={2} defaultValue={record?.body || ""} />
      </Field>
      <div className="row"><button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> {submit}</button></div>
    </form>
  );
}

function RecordActions({ user, topic, record, canManage, classes }: { user: SessionUser; topic: AssessTopic; record: AssessRecord; canManage: boolean; classes: ClassRow[] }) {
  const meta = parseAssessMeta(record.meta);
  const review = meta.review as Review | null;
  const pinned = meta.pinned === true;
  return (
    <div className="stack" style={{ gap: 12 }}>
      {canManage ? (
        <Card>
          <CardHeader title="Organize" subtitle="Pin, favorite or archive this assessment record." />
          <form method="post" action={organizeAssessRecordAction} className="card-body row wrap">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={record.id} />
            <select name="mode" aria-label="Organize action" defaultValue={pinned ? "unpin" : "pin"}>
              <option value="pin">Pin</option>
              <option value="unpin">Unpin</option>
              <option value="favorite">Favorite</option>
              <option value="unfavorite">Remove favorite</option>
              <option value="archive">Archive</option>
              <option value="restore">Restore</option>
            </select>
            <button className="btn btn-sm" type="submit">Apply</button>
          </form>
        </Card>
      ) : null}

      {canManage ? (
        <Card>
          <CardHeader title="Share" subtitle="Only staff your school verifies can receive this record." />
          <form method="post" action={shareAssessRecordAction} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={record.id} />
            <div className="grid grid-2">
              <Field label="Audience" htmlFor={`share_aud_${record.id}`}>
                <select id={`share_aud_${record.id}`} name="audience" defaultValue="staff">
                  <option value="staff">Selected staff</option>
                  <option value="class">Class</option>
                  {isSchoolAdmin(user) ? <option value="school">Whole school</option> : null}
                  <option value="self">Only me</option>
                </select>
              </Field>
              <Field label="Staff ids" htmlFor={`staff_${record.id}`} hint="Comma-separated user ids from your school.">
                <input id={`staff_${record.id}`} name="staff_ids" placeholder="u-teacher3" />
              </Field>
              <Field label="Class" htmlFor={`share_class_${record.id}`}>
                <select id={`share_class_${record.id}`} name="class_id" defaultValue={text(meta, "class_id")}>
                  <option value="">Use the record class</option>
                  {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Message" htmlFor={`share_msg_${record.id}`}>
              <input id={`share_msg_${record.id}`} name="message" placeholder="Optional note for recipients" />
            </Field>
            <div className="row"><button className="btn btn-primary btn-sm" type="submit"><Icon name="share" /> Share</button></div>
          </form>
        </Card>
      ) : null}

      {canManage ? (
        <Card>
          <CardHeader title="Notify" subtitle="Send an in-app notice about this record." />
          <form method="post" action={notifyAssessRecordAction} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={record.id} />
            <Field label="Audience" htmlFor={`notify_aud_${record.id}`}>
              <select id={`notify_aud_${record.id}`} name="audience" defaultValue="shared">
                <option value="shared">People it is shared with</option>
                <option value="class">Class</option>
                <option value="self">Only me</option>
                {isSchoolAdmin(user) ? <option value="school">Whole school staff</option> : null}
              </select>
            </Field>
            <Field label="Message" htmlFor={`notify_msg_${record.id}`}>
              <input id={`notify_msg_${record.id}`} name="message" placeholder="What changed?" />
            </Field>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button></div>
          </form>
        </Card>
      ) : null}

      {canReviewAssess(user) ? (
        <Card>
          <CardHeader title="Review" subtitle={`Approve this record or return it. Current: ${review?.status || "not reviewed"}.`} />
          <form method="post" action={reviewAssessRecordAction} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={record.id} />
            <div className="grid grid-2">
              <Field label="Decision" htmlFor={`decision_${record.id}`}>
                <select id={`decision_${record.id}`} name="decision" defaultValue="approved">
                  <option value="approved">Approved</option>
                  <option value="needs_work">Needs work</option>
                  <option value="rejected">Rejected</option>
                </select>
              </Field>
              <Field label="Note" htmlFor={`review_note_${record.id}`}>
                <input id={`review_note_${record.id}`} name="note" placeholder="Review note" />
              </Field>
            </div>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="shield" /> Save review</button></div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}

export default async function AssessTestingPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; q?: string; record?: string; archived?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isAssessStaff(user)) redirect("/assess");
  const params = await searchParams;
  const topic = assessTopicByKey(params.topic);
  const allClasses = await classesFor(user);
  const classes: ClassRow[] = allClasses.map((cls) => ({ id: cls.id, name: cls.name }));
  const classIds = new Set(classes.map((cls) => cls.id));
  const classNames = new Map(classes.map((cls) => [cls.id, cls.name]));
  const q = (params.q || "").trim().toLowerCase().slice(0, 120);
  const showArchived = params.archived === "1";

  const rawRows = await all<AssessRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`,
    topic.app,
    user.school_id
  );
  const rows = rawRows
    .filter((record) => canReadAssessRecord(user, record, classIds))
    .filter((record) => {
      const meta = parseAssessMeta(record.meta);
      if (!showArchived && meta.archived === true) return false;
      if (!q) return true;
      return [record.title, record.subtitle, record.body, record.owner_name, JSON.stringify(meta)]
        .some((value) => String(value || "").toLowerCase().includes(q));
    });

  const selected = params.record ? rows.find((record) => record.id === params.record) : undefined;
  const selectedMeta = selected ? parseAssessMeta(selected.meta) : {};
  const history = selected
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 30`,
      selected.id
    )
    : [];

  const savedMessage =
    params.error ? "" :
      params.saved === "created" ? "Assessment record created." :
        params.saved === "updated" ? "Assessment record updated." :
          params.saved === "organized" ? "Organize change saved." :
            params.saved === "shared" ? "Record shared. Verified recipients were notified." :
              params.saved === "notified" ? "In-app notifications sent." :
                params.saved === "reviewed" ? "Review decision saved." : "";

  const tabs = ASSESS_TOPICS.map((item) => ({
    href: `/assess/testing?topic=${item.key}`,
    label: item.short,
    active: item.key === topic.key,
  }));

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Assessment workspace"
        title={topic.label}
        subtitle={`${topic.description} Every record is school-scoped, permission-checked and audited.`}
        actions={
          <div className="row wrap">
            <a className="btn btn-sm" href={`/api/assess/wave13/export?topic=${topic.key}`}><Icon name="download" /> Report CSV</a>
            <Link className="btn btn-sm" href="/assess"><Icon name="assess" /> Quizzes</Link>
          </div>
        }
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {savedMessage ? <div className="mb-2"><Alert tone="success">{savedMessage}</Alert></div> : null}

      <div className="mb-3"><Tabs items={tabs} wrap /></div>

      <Card className="mb-3">
        <form method="get" className="card-body row wrap" style={{ alignItems: "end" }}>
          <input type="hidden" name="topic" value={topic.key} />
          <Field label="Search records" htmlFor="assess_q">
            <input id="assess_q" name="q" defaultValue={params.q || ""} placeholder="Title, class or note" />
          </Field>
          <div className="row">
            <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
            <Link className="btn btn-sm" href={`/assess/testing?topic=${topic.key}`}>Reset</Link>
            <Link className="btn btn-sm" href={`/assess/testing?topic=${topic.key}&archived=${showArchived ? "0" : "1"}`}>{showArchived ? "Hide archived" : "Show archived"}</Link>
          </div>
        </form>
      </Card>

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <div className="stack">
          <Card>
            <CardHeader title={`Saved ${topic.short.toLowerCase()} records`} subtitle={`${rows.length} record${rows.length === 1 ? "" : "s"} you can read`} />
            <div className="card-body stack">
              {rows.length ? rows.map((record) => {
                const meta = parseAssessMeta(record.meta);
                const review = meta.review as Review | null;
                return (
                  <div key={record.id} className="card" style={{ padding: 12 }}>
                    <div className="row-between wrap">
                      <div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong>{record.title}</strong>
                          {meta.pinned === true ? <Badge tone="blue">Pinned</Badge> : null}
                          {meta.archived === true ? <Badge>Archived</Badge> : null}
                          <Badge tone={statusTone(String(review?.status || record.status))}>{String(review?.status || record.status)}</Badge>
                          <Badge tone={statusTone(record.visibility)}>{record.visibility}</Badge>
                        </div>
                        <div className="tiny muted">
                          {record.owner_name || "Staff"} · {timeAgo(record.updated_at)}
                          {meta.class_id ? ` · ${classNames.get(String(meta.class_id)) || "Class"}` : ""}
                        </div>
                        {record.body ? <div className="small" style={{ marginTop: 6 }}>{record.body}</div> : null}
                      </div>
                      <Link className="btn btn-sm" href={`/assess/testing?topic=${topic.key}&record=${record.id}`}>Open</Link>
                    </div>
                  </div>
                );
              }) : <Empty icon="assess" title="No records yet" message="Create one with the form, or change the search and archive filters." />}
            </div>
          </Card>

          {selected ? (
            <>
              <Card id="detail">
                <CardHeader title={selected.title} subtitle={`${selected.subtitle || topic.label} · ${selected.visibility}`} action={<Badge tone={statusTone(selected.status)}>{selected.status}</Badge>} />
                <div className="card-body stack">
                  <div className="grid grid-2 small">
                    {topic.fields.filter((field) => field.type !== "textarea").map((field) => (
                      <div key={field.name}><span className="muted">{field.label}:</span> {String(selectedMeta[field.name] ?? "—") || "—"}</div>
                    ))}
                    <div><span className="muted">Owner:</span> {selected.owner_name || selected.owner_id}</div>
                    <div><span className="muted">Shared with:</span> {assessStringList(selectedMeta.shared_with).length} people</div>
                    <div><span className="muted">Review:</span> {String((selectedMeta.review as Review | null)?.status || "Not reviewed")}</div>
                  </div>
                  {selected.body ? <p className="small" style={{ whiteSpace: "pre-wrap" }}>{selected.body}</p> : null}
                  {canManageAssessRecord(user, selected) ? (
                    <details>
                      <summary className="small"><strong>Edit this record</strong></summary>
                      <div style={{ marginTop: 8 }}>
                        <RecordForm topic={topic} classes={classes} action={editAssessRecordAction} record={selected} submit="Save changes" />
                      </div>
                    </details>
                  ) : null}
                </div>
              </Card>

              <RecordActions user={user} topic={topic} record={selected} canManage={canManageAssessRecord(user, selected)} classes={classes} />

              <Card>
                <CardHeader title="History" subtitle="Audit entries for this record" />
                <div className="card-body">
                  {history.length ? (
                    <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                      {history.map((row) => (
                        <li key={row.id} className="row-between small" style={{ padding: "6px 0", borderBottom: "1px solid var(--border, #e5e7eb)" }}>
                          <span><strong>{row.action}</strong> · {row.actor_name || "System"}</span>
                          <span className="tiny muted">{timeAgo(row.created_at)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <span className="small muted">No audit entries yet.</span>}
                </div>
              </Card>
            </>
          ) : null}
        </div>

        <div className="stack">
          {topic.canCreate ? (
            <Card>
              <CardHeader title={`Create ${topic.short.toLowerCase()}`} subtitle="Saved with your fields and notes." />
              <RecordForm topic={topic} classes={classes} action={createAssessRecordAction} submit="Create record" />
            </Card>
          ) : null}
          <Card>
            <CardHeader title="What this area stores" />
            <div className="card-body small muted">
              <p>{topic.description}</p>
              <p>The report CSV includes only records you can read. Class records are checked against your assigned classes on every request.</p>
              <p>Review decisions are administrator-only. Students and guardians cannot open this workspace.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
