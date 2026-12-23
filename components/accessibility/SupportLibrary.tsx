import Link from "next/link";
import type { ReactNode } from "react";
import type { SessionUser } from "@/lib/auth";
import { isSchoolAdmin } from "@/lib/auth";
import {
  applyLibraryPresetAction,
  createLibraryItemAction,
  deleteLibraryItemAction,
  notifyLibraryItemAction,
  organizeLibraryItemAction,
  reviewLibraryItemAction,
  shareLibraryItemAction,
  updateLibraryItemAction,
} from "@/app/actions/accessibility-wave11";
import { Badge, Card, CardHeader, Empty, Field, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import {
  describeLibraryValue,
  libraryFieldValue,
  librarySummary,
  parseLibraryMeta,
  type LibraryField,
  type LibraryTopic,
} from "@/lib/accessibility-library";

export type LibraryRow = {
  id: string;
  title: string;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  owner_id: string;
  owner_name?: string | null;
  updated_at: string;
};

type Staff = { id: string; name: string; role: string };
type ClassRow = { id: string; name: string };
type QuizRow = { id: string; title: string };
type AuditRow = { id: string; action: string; actor_name: string | null; created_at: string; meta: string | null };

function controlId(prefix: string, name: string): string {
  return `${prefix}_${name}`;
}

function FieldInput({
  field,
  value,
  prefix,
  quizzes,
}: {
  field: LibraryField;
  value: string | boolean;
  prefix: string;
  quizzes: QuizRow[];
}) {
  const id = controlId(prefix, field.name);
  if (field.type === "checkbox") {
    return (
      <label className="check">
        <input type="checkbox" id={id} name={field.name} defaultChecked={value === true} /> {field.label}
      </label>
    );
  }
  let control: ReactNode;
  if (field.type === "textarea") {
    control = <textarea id={id} name={field.name} rows={4} required={field.required} maxLength={4000} placeholder={field.placeholder} defaultValue={String(value ?? "")} />;
  } else if (field.type === "select") {
    control = (
      <select id={id} name={field.name} defaultValue={String(value ?? field.options?.[0]?.value ?? "")}>
        {(field.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    );
  } else if (field.type === "language") {
    control = (
      <select id={id} name={field.name} defaultValue={String(value || "en")}>
        <option value="en">English</option>
        <option value="es">Spanish</option>
        <option value="fr">French</option>
        <option value="pt">Portuguese</option>
        <option value="vi">Vietnamese</option>
        <option value="zh">Chinese</option>
        <option value="ar">Arabic</option>
        <option value="he">Hebrew</option>
      </select>
    );
  } else if (field.type === "quiz") {
    control = (
      <select id={id} name={field.name} defaultValue={String(value || "")}>
        <option value="">No assessment link</option>
        {quizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
      </select>
    );
  } else {
    control = (
      <input
        id={id}
        name={field.name}
        type={field.type === "number" ? "number" : field.type === "url" ? "url" : "text"}
        min={field.min}
        max={field.max}
        required={field.required}
        maxLength={400}
        placeholder={field.placeholder}
        defaultValue={String(value ?? "")}
      />
    );
  }
  return (
    <Field label={field.label} htmlFor={id} required={field.required} hint={field.hint}>
      {control}
    </Field>
  );
}

function ItemFields({
  topic,
  prefix,
  meta,
  quizzes,
  body,
  title,
}: {
  topic: LibraryTopic;
  prefix: string;
  meta?: ReturnType<typeof parseLibraryMeta>;
  quizzes: QuizRow[];
  body?: string | null;
  title?: string;
}) {
  return (
    <>
      <Field label="Title" htmlFor={controlId(prefix, "title")} required>
        <input id={controlId(prefix, "title")} name="title" required maxLength={180} defaultValue={title || ""} />
      </Field>
      {topic.fields.map((field) => (
        <FieldInput key={field.name} field={field} value={libraryFieldValue(meta || {}, field)} prefix={prefix} quizzes={quizzes} />
      ))}
      <Field label="Notes or description" htmlFor={controlId(prefix, "body")}>
        <textarea id={controlId(prefix, "body")} name="body" rows={3} maxLength={4000} defaultValue={body || ""} />
      </Field>
    </>
  );
}

function metaRows(topic: LibraryTopic, meta: ReturnType<typeof parseLibraryMeta>) {
  return topic.fields
    .filter((field) => field.type !== "checkbox" && meta[field.name])
    .slice(0, 4)
    .map((field) => (
      <span key={field.name} className="tiny muted">
        <strong>{field.label}:</strong> {describeLibraryValue(field, meta[field.name])}
      </span>
    ));
}

export function SupportLibrary({
  user,
  topic,
  rows,
  q,
  selectedId,
  auditRows,
  staff,
  classes,
  quizzes,
  canAuthor,
  canReview,
}: {
  user: SessionUser;
  topic: LibraryTopic;
  rows: LibraryRow[];
  q: string;
  selectedId: string;
  auditRows: AuditRow[];
  staff: Staff[];
  classes: ClassRow[];
  quizzes: QuizRow[];
  canAuthor: boolean;
  canReview: boolean;
}) {
  const selected = rows.find((row) => row.id === selectedId);
  const activeRows = rows.filter((row) => !parseLibraryMeta(row.meta).archived);
  const archivedRows = rows.filter((row) => parseLibraryMeta(row.meta).archived);
  const admin = isSchoolAdmin(user) || user.role === "counselor";

  return (
    <div className="grid grid-wide">
      <div className="stack">
        <Card>
          <CardHeader
            title={topic.label}
            subtitle={topic.blurb}
            action={
              <div className="row wrap">
                <Badge tone="blue">{rows.length} record{rows.length === 1 ? "" : "s"}</Badge>
                <Link prefetch={false} className="btn btn-sm" href={`/api/accessibility/library/export?topic=${topic.key}`}>Download CSV</Link>
              </div>
            }
          />
          <div className="card-body stack-sm">
            <form action="/accessibility" method="get" className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
              <input type="hidden" name="tab" value="library" />
              <input type="hidden" name="topic" value={topic.key} />
              <div style={{ flex: 1, minWidth: 180 }}>
                <Field label="Search this library" htmlFor="library_search">
                  <input id="library_search" name="q" type="search" defaultValue={q} placeholder="Title, wording or notes" />
                </Field>
              </div>
              <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
              {q ? <Link className="btn btn-sm" href={`/accessibility?tab=library&topic=${topic.key}`}>Clear</Link> : null}
            </form>
            <p className="hint" style={{ margin: 0 }}>
              Search runs on the server for your school only. Archived records stay listed under Archived so history is not lost.
            </p>
          </div>
          {activeRows.length ? (
            <div className="list">
              {activeRows.map((row) => {
                const meta = parseLibraryMeta(row.meta);
                return (
                  <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="accessibility" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <Link className="strong small" href={`/accessibility?tab=library&topic=${topic.key}&record=${row.id}`}>{row.title}</Link>
                        <Badge tone={row.status === "approved" ? "green" : row.status === "draft" ? "amber" : "default"}>{row.status}</Badge>
                        <Badge tone="blue">{row.visibility}</Badge>
                        {meta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                      </div>
                      <p className="small" style={{ margin: "5px 0 0", whiteSpace: "pre-wrap" }}>{librarySummary(topic, meta)}</p>
                      <div className="row wrap" style={{ gap: 10, marginTop: 5 }}>{metaRows(topic, meta)}</div>
                      <div className="tiny muted" style={{ marginTop: 5 }}>
                        {row.owner_name || "Staff"}{row.owner_id === user.id ? " (you)" : ""} · updated {formatDate(row.updated_at)}
                        {meta.shared_with?.length ? ` · shared with ${meta.shared_with.length}` : ""}
                        {meta.review_note ? ` · review: ${meta.review_note}` : ""}
                      </div>
                      <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                        <form action={organizeLibraryItemAction}>
                          <input type="hidden" name="record_id" value={row.id} />
                          <input type="hidden" name="organize_action" value={meta.pinned ? "unpin" : "pin"} />
                          <button className="btn btn-sm" type="submit">{meta.pinned ? "Unpin" : "Pin"}</button>
                        </form>
                        <form action={organizeLibraryItemAction}>
                          <input type="hidden" name="record_id" value={row.id} />
                          <input type="hidden" name="organize_action" value="archive" />
                          <button className="btn btn-sm" type="submit">Archive</button>
                        </form>
                        {topic.key === "text" ? (
                          <form action={applyLibraryPresetAction}>
                            <input type="hidden" name="record_id" value={row.id} />
                            <button className="btn btn-sm btn-primary" type="submit">Use this preset</button>
                          </form>
                        ) : null}
                        <Link className="btn btn-sm" href={`/accessibility?tab=library&topic=${topic.key}&record=${row.id}`}>Open</Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              icon="accessibility"
              title={q ? "No matching records" : "Nothing saved yet"}
              message={q ? "Try different words, or clear the search." : "Use the form on the right to save the first item."}
            />
          )}
          {archivedRows.length ? (
            <div className="card-body stack-sm">
              <h3 className="small strong" style={{ margin: 0 }}>Archived</h3>
              {archivedRows.map((row) => (
                <div key={row.id} className="row-between small">
                  <Link href={`/accessibility?tab=library&topic=${topic.key}&record=${row.id}`}>{row.title}</Link>
                  <form action={organizeLibraryItemAction}>
                    <input type="hidden" name="record_id" value={row.id} />
                    <input type="hidden" name="organize_action" value="restore" />
                    <button className="btn btn-sm" type="submit">Restore</button>
                  </form>
                </div>
              ))}
            </div>
          ) : null}
        </Card>

        {selected ? (
          <Card>
            <CardHeader title="Activity history" subtitle={`Who changed ${selected.title}, and when.`} />
            {auditRows.length ? (
              <TableWrap>
                <table className="data">
                  <caption className="sr-only">Accessibility record history</caption>
                  <thead><tr><th scope="col">Action</th><th scope="col">Person</th><th scope="col">When</th></tr></thead>
                  <tbody>
                    {auditRows.map((entry) => (
                      <tr key={entry.id}>
                        <td className="small">{entry.action}</td>
                        <td className="small">{entry.actor_name || "System"}</td>
                        <td className="small">{formatDate(entry.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No history yet.</p></div>}
            <div className="card-body stack-sm">
              <h3 className="small strong" style={{ margin: 0 }}>Share this record</h3>
              <form action={shareLibraryItemAction} className="stack-sm">
                <input type="hidden" name="record_id" value={selected.id} />
                <Field label="Staff member" htmlFor="share_staff">
                  <select id="share_staff" name="staff_id" defaultValue="">
                    <option value="">No staff member</option>
                    {staff.filter((member) => member.id !== user.id).map((member) => (
                      <option key={member.id} value={member.id}>{member.name} · {member.role}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Class" htmlFor="share_class" hint="Sharing with a class also gives enrolled students and their verified family read access.">
                  <select id="share_class" name="class_id" defaultValue="">
                    <option value="">No class</option>
                    {classes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                </Field>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="share" /> Share and notify</button>
              </form>
              <form action={notifyLibraryItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                <input type="hidden" name="record_id" value={selected.id} />
                <Field label="Send another notice" htmlFor="notify_audience">
                  <select id="notify_audience" name="audience" defaultValue="shared">
                    <option value="shared">Shared staff</option>
                    <option value="class">Shared class</option>
                  </select>
                </Field>
                <button className="btn btn-sm" type="submit">Notify</button>
              </form>
              {canReview ? (
                <form action={reviewLibraryItemAction} className="stack-sm">
                  <input type="hidden" name="record_id" value={selected.id} />
                  <input type="hidden" name="topic" value={topic.key} />
                  <Field label="Review decision" htmlFor="review_decision">
                    <select id="review_decision" name="decision" defaultValue="approve">
                      <option value="approve">Approve</option>
                      <option value="return">Return for changes</option>
                    </select>
                  </Field>
                  <Field label="Review note" htmlFor="review_note">
                    <input id="review_note" name="review_note" maxLength={800} placeholder="What did you check?" />
                  </Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="check" /> Save review</button>
                </form>
              ) : null}
              {selected.owner_id === user.id || admin ? (
                <form action={deleteLibraryItemAction}>
                  <input type="hidden" name="record_id" value={selected.id} />
                  <button className="btn btn-sm btn-danger" type="submit">Delete record</button>
                </form>
              ) : null}
            </div>
          </Card>
        ) : null}
      </div>

      <div className="stack">
        {canAuthor ? (
          <Card>
            <CardHeader title="Add to the library" subtitle="Saved privately until you share it. Every action is audited." />
            <form action={createLibraryItemAction}>
              <input type="hidden" name="topic" value={topic.key} />
              <div className="card-body stack-sm">
                <ItemFields topic={topic} prefix={`create_${topic.key}`} quizzes={quizzes} />
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save record</button>
              </div>
            </form>
          </Card>
        ) : (
          <Card>
            <CardHeader title="Read-only library" />
            <div className="card-body small muted">Staff author resources. You can read records shared with you, your class or your school.</div>
          </Card>
        )}

        {selected ? (
          <Card>
            <CardHeader title="Edit record" subtitle="Changes keep the same row and add a history entry." />
            <form action={updateLibraryItemAction}>
              <input type="hidden" name="record_id" value={selected.id} />
              <div className="card-body stack-sm">
                <ItemFields
                  topic={topic}
                  prefix={`edit_${topic.key}`}
                  meta={parseLibraryMeta(selected.meta)}
                  body={selected.body}
                  title={selected.title}
                  quizzes={quizzes}
                />
                <button className="btn btn-primary" type="submit"><Icon name="save" /> Save changes</button>
              </div>
            </form>
          </Card>
        ) : (
          <Card>
            <CardHeader title="How sharing works" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Private records open for the author and school administrators only.</p>
              <p style={{ margin: 0 }}>Staff sharing opens the record to selected colleagues. Class sharing opens it to that class and their verified family.</p>
              <p style={{ margin: 0 }}>A review stores the reviewer, the decision and the note. It does not change who can read the record.</p>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
