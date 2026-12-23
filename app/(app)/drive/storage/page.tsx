import Link from "next/link";
import { redirect } from "next/navigation";
import { all } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import {
  storageClearError,
  storageCreate,
  storageEdit,
  storageHistoryNote,
  storageNotify,
  storageOrganize,
  storageReview,
  storageShare,
} from "@/app/actions/storage-wave13";
import {
  STORAGE_TOPICS,
  parseStorageMeta,
  storageFieldValue,
  storageStrings,
  storageTopic,
  type StorageField,
  type StorageTopic,
} from "@/lib/storage-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Cloud storage" };

type RecordRow = {
  id: string;
  school_id: string | null;
  owner_id: string;
  app: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name: string | null;
};
type HistoryRow = { id: string; action: string; actor_name: string | null; created_at: string; meta: string | null };

function usableTopics(user: SessionUser): StorageTopic[] {
  if (!isStaff(user)) return [];
  return STORAGE_TOPICS.filter((topic) => !topic.adminOnly || isSchoolAdmin(user));
}

function canManage(user: SessionUser, row: RecordRow): boolean {
  return row.owner_id === user.id || isSchoolAdmin(user);
}

function Input({ field, meta, idPrefix }: { field: StorageField; meta: Record<string, unknown>; idPrefix: string }) {
  const id = `${idPrefix}_${field.name}`;
  const value = storageFieldValue(meta, field);
  if (field.type === "select") {
    return (
      <select id={id} name={field.name} defaultValue={value}>
        {(field.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  }
  if (field.type === "textarea") {
    return <textarea id={id} name={field.name} defaultValue={String(meta[field.name] ?? "")} rows={3} />;
  }
  return (
    <input
      id={id}
      name={field.name}
      type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
      defaultValue={value}
    />
  );
}

function FieldGrid({ topic, meta, prefix }: { topic: StorageTopic; meta: Record<string, unknown>; prefix: string }) {
  return (
    <div className="grid grid-2">
      {topic.fields.map((field) => (
        <Field key={field.name} label={field.label} htmlFor={`${prefix}_${field.name}`}>
          <Input field={field} meta={meta} idPrefix={prefix} />
        </Field>
      ))}
    </div>
  );
}

function RecordDetail({
  user,
  topic,
  row,
  history,
}: {
  user: SessionUser;
  topic: StorageTopic;
  row: RecordRow;
  history: HistoryRow[];
}) {
  const meta = parseStorageMeta(row.meta);
  const review = meta.review && typeof meta.review === "object" ? (meta.review as Record<string, unknown>) : null;
  const shared = storageStrings(meta.shared_with);
  const manage = canManage(user, row);
  const labels = storageStrings(meta.labels);
  return (
    <div className="stack">
      <Card>
        <CardHeader
          title={row.title}
          subtitle={`${topic.label} · updated ${timeAgo(row.updated_at)}${row.owner_name ? ` · ${row.owner_name}` : ""}`}
          action={<Badge tone={meta.pinned ? "blue" : "default"}>{meta.pinned ? "Pinned" : "Open"}</Badge>}
        />
        <div className="card-body stack">
          {row.body ? <p>{row.body}</p> : null}
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {topic.fields.map((field) => (
              <Badge key={field.name} tone="default">{field.label}: {String(meta[field.name] ?? "—")}</Badge>
            ))}
            {labels.map((label) => <Badge key={label} tone="purple">{label}</Badge>)}
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            <span className="muted">Shared with {shared.length} {shared.length === 1 ? "person" : "people"}</span>
            {review ? (
              <Badge tone={review.status === "approved" ? "green" : "amber"}>
                Review: {String(review.status || "")}{review.note ? ` — ${String(review.note)}` : ""}
              </Badge>
            ) : <Badge tone="default">No review yet</Badge>}
          </div>
          {topic.verbs.includes("report") ? (
            <div className="row">
              <a className="btn btn-sm" href={`/api/drive/storage/export?topic=${topic.key}`}>
                <Icon name="download" /> Export CSV
              </a>
              <Link className="btn btn-sm" href={`/drive/storage?topic=${topic.key}`}><Icon name="arrowLeft" /> All records</Link>
            </div>
          ) : null}
        </div>
      </Card>

      {manage && topic.verbs.includes("edit") ? (
        <Card>
          <CardHeader title="Edit" subtitle="Change the stored fields." />
          <form method="post" action={storageEdit} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <Field label="Title" htmlFor={`edit_title_${row.id}`} required>
              <input id={`edit_title_${row.id}`} name="title" defaultValue={row.title} required />
            </Field>
            <Field label="Notes" htmlFor={`edit_body_${row.id}`}>
              <textarea id={`edit_body_${row.id}`} name="body" defaultValue={row.body || ""} rows={3} />
            </Field>
            <FieldGrid topic={topic} meta={meta} prefix={`edit_${row.id}`} />
            <div className="row"><button className="btn btn-primary btn-sm" type="submit">Save changes</button></div>
          </form>
        </Card>
      ) : null}

      {manage && topic.verbs.includes("organize") ? (
        <Card>
          <CardHeader title="Organize" subtitle="Pin the record and add short labels." />
          <form method="post" action={storageOrganize} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <label className="row" htmlFor={`pin_${row.id}`}>
              <input id={`pin_${row.id}`} type="checkbox" name="pinned" defaultChecked={meta.pinned === true} />
              Pin this record
            </label>
            <Field label="Labels" htmlFor={`labels_${row.id}`} hint="Comma-separated, up to 8.">
              <input id={`labels_${row.id}`} name="labels" defaultValue={labels.join(", ")} />
            </Field>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="save" /> Save organization</button></div>
          </form>
        </Card>
      ) : null}

      {manage && topic.verbs.includes("share") ? (
        <Card>
          <CardHeader title="Share" subtitle="Give named staff or a class access." />
          <form method="post" action={storageShare} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <Field label="Staff ids" htmlFor={`share_staff_${row.id}`} hint="Comma-separated user ids from your school.">
              <input id={`share_staff_${row.id}`} name="staff_ids" placeholder="u-teacher3" />
            </Field>
            <Field label="Class id" htmlFor={`share_class_${row.id}`} hint="Optional. Adds the class teacher and enrolled students.">
              <input id={`share_class_${row.id}`} name="class_id" placeholder="c-bio" />
            </Field>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button></div>
          </form>
        </Card>
      ) : null}

      {manage && topic.verbs.includes("notify") ? (
        <Card>
          <CardHeader title="Notify" subtitle="Send an in-app notice." />
          <form method="post" action={storageNotify} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <Field label="Audience" htmlFor={`notify_aud_${row.id}`}>
              <select id={`notify_aud_${row.id}`} name="audience" defaultValue="shared">
                <option value="shared">People it is shared with</option>
                <option value="self">Only me</option>
                {isSchoolAdmin(user) ? <option value="school">Whole school</option> : null}
              </select>
            </Field>
            <Field label="Message" htmlFor={`notify_msg_${row.id}`}>
              <input id={`notify_msg_${row.id}`} name="message" placeholder="What changed?" />
            </Field>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button></div>
          </form>
        </Card>
      ) : null}

      {manage && topic.verbs.includes("review") ? (
        <Card>
          <CardHeader title="Review" subtitle="Approve the record or return it for changes." />
          <form method="post" action={storageReview} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <div className="grid grid-2">
              <Field label="Decision" htmlFor={`decision_${row.id}`}>
                <select id={`decision_${row.id}`} name="decision" defaultValue="approved">
                  <option value="approved">Approved</option>
                  <option value="changes_requested">Changes requested</option>
                </select>
              </Field>
              <Field label="Note" htmlFor={`review_note_${row.id}`}>
                <input id={`review_note_${row.id}`} name="note" placeholder="Review note" />
              </Field>
            </div>
            <div className="row"><button className="btn btn-sm" type="submit"><Icon name="shield" /> Save review</button></div>
          </form>
        </Card>
      ) : null}

      {manage && topic.verbs.includes("history") ? (
        <Card>
          <CardHeader title="History" subtitle="Audit trail and saved checkpoints." />
          <form method="post" action={storageHistoryNote} className="card-body row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={row.id} />
            <input name="note" placeholder="Checkpoint note" aria-label="Checkpoint note" />
            <button className="btn btn-sm" type="submit">Add checkpoint</button>
          </form>
          <div className="card-body stack">
            {history.length ? history.map((entry) => (
              <div key={entry.id} className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                <span><strong>{entry.action}</strong> {entry.actor_name ? `by ${entry.actor_name}` : ""}</span>
                <span className="muted">{timeAgo(entry.created_at)}</span>
              </div>
            )) : <p className="muted">No history entries yet.</p>}
          </div>
        </Card>
      ) : null}
    </div>
  );
}

export default async function StoragePage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; q?: string; record?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/drive");
  const params = await searchParams;
  const topics = usableTopics(user);
  if (!topics.length) redirect("/drive");
  let topic = topics[0];
  try {
    topic = storageTopic(params.topic || topics[0].key);
  } catch {
    redirect(`/drive/storage?topic=${topics[0].key}`);
  }
  if (!topics.some((item) => item.key === topic.key)) redirect(`/drive/storage?topic=${topics[0].key}`);
  const q = (params.q || "").trim().toLowerCase();
  const raw = await all<RecordRow>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`,
    topic.app,
    user.school_id
  );
  const rows = raw.filter((row) => canManage(user, row) || storageStrings(parseStorageMeta(row.meta).shared_with).includes(user.id));
  const filtered = q
    ? rows.filter((row) => [row.title, row.body, row.owner_name, row.meta].some((value) => String(value || "").toLowerCase().includes(q)))
    : rows;
  const selected = params.record ? filtered.find((row) => row.id === params.record) : undefined;
  const history = selected
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.created_at, a.meta, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 25`,
      selected.id
    )
    : [];
  const canCreate = topic.verbs.includes("create") && (!topic.adminOnly || isSchoolAdmin(user));

  return (
    <div className="fade-in stack">
      <PageHeader
        eyebrow="Drive"
        title="Cloud storage management"
        subtitle="Sharing rules, previews, versions, quotas, offline access, search indexes, retention and storage locations."
      />
      {params.saved ? <Alert tone="success" title="Saved">{params.saved}</Alert> : null}
      {params.error ? (
        <Alert tone="danger" title="Could not save">
          {params.error}
          <form method="post" action={storageClearError} style={{ marginTop: 8 }}>
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="record_id" value={params.record || ""} />
            <button className="btn btn-sm" type="submit">Dismiss</button>
          </form>
        </Alert>
      ) : null}
      <Tabs
        wrap
        items={topics.map((item) => ({
          href: `/drive/storage?topic=${item.key}`,
          label: item.plural,
          active: item.key === topic.key,
        }))}
      />
      <form method="get" action="/drive/storage" className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input type="hidden" name="topic" value={topic.key} />
        <input name="q" defaultValue={params.q || ""} placeholder="Search records" aria-label="Search records" />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
      </form>

      {canCreate ? (
        <Card>
          <CardHeader title={`New ${topic.label.toLowerCase()}`} subtitle="Stored in your school with an audit entry." />
          <form method="post" action={storageCreate} className="card-body stack">
            <input type="hidden" name="topic" value={topic.key} />
            <Field label="Title" htmlFor="create_title" required>
              <input id="create_title" name="title" required placeholder={`${topic.label} title`} />
            </Field>
            <Field label="Notes" htmlFor="create_body">
              <textarea id="create_body" name="body" rows={2} placeholder="Optional notes" />
            </Field>
            <FieldGrid topic={topic} meta={{}} prefix={`create_${topic.key}`} />
            <div className="row"><button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Create</button></div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={topic.plural} subtitle={`${filtered.length} ${filtered.length === 1 ? "record" : "records"} you can see`} />
        <div className="card-body stack">
          {filtered.length ? filtered.map((row) => {
            const meta = parseStorageMeta(row.meta);
            return (
              <div key={row.id} className="row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <strong>{row.title}</strong>
                  <div className="muted">
                    {row.owner_name || "Staff"} · updated {timeAgo(row.updated_at)} · {String(meta[String(topic.fields[0]?.name || "")] ?? "")}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                  {meta.review && typeof meta.review === "object" && (meta.review as Record<string, unknown>).status ? (
                    <Badge tone={(meta.review as Record<string, unknown>).status === "approved" ? "green" : "amber"}>
                      {String((meta.review as Record<string, unknown>).status)}
                    </Badge>
                  ) : null}
                  <Link className="btn btn-sm" href={`/drive/storage?topic=${topic.key}&record=${row.id}`}>Open</Link>
                </div>
              </div>
            );
          }) : (
            <Empty
              icon="folder"
              title="No storage records yet"
              message={canCreate ? `Create the first ${topic.label.toLowerCase()}.` : "Nothing has been shared with you yet."}
            />
          )}
        </div>
      </Card>

      {selected ? <RecordDetail user={user} topic={topic} row={selected} history={history} /> : null}
    </div>
  );
}
