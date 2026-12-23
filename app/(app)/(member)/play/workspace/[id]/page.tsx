import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { editPlayRecord, notifyPlayRecord, organizePlayRecord, reviewPlayRecord, sharePlayRecord } from "@/app/actions/play-wave13";
import { kindByApp, parsePlayMeta } from "@/lib/play-wave13";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Game record" };

type Row = { id: string; school_id: string; app: string; owner_id: string; title: string; body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string };
type HistoryRow = { id: string; action: string; actor_name: string | null; created_at: string };

export default async function PlayRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) redirect("/dashboard");
  const { id } = await params;
  const query = await searchParams;
  const row = await one<Row>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
      WHERE r.id = ? AND r.school_id = ?`,
    id, user.school_id
  );
  if (!row) notFound();
  const kind = kindByApp(row.app);
  if (!kind) notFound();
  const meta = parsePlayMeta(row.meta);
  const history = await all<HistoryRow>(
    `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_id WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, id
  );
  const staff = kind.verbs.includes("share") || kind.verbs.includes("notify")
    ? await all<{ id: string; name: string }>(
      "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name LIMIT 25",
      user.school_id, user.id
    )
    : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow={kind.topic}
        title={row.title}
        subtitle={`${kind.label} · owned by ${row.owner_name} · ${timeAgo(row.created_at)}`}
        actions={<Link className="btn btn-sm" href={`/play/workspace?tab=${kind.kind}`}><Icon name="arrowLeft" /> Workspace</Link>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.ok ? <div className="mb-2"><Alert tone="success">{query.ok}</Alert></div> : null}
      <div className="row wrap mb-3" style={{ gap: 6 }}>
        <Badge tone="blue">{meta.mode}</Badge>
        <Badge>{meta.audience}</Badge>
        {meta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
        {meta.archived_at ? <Badge tone="red">Archived</Badge> : null}
        <Badge tone={meta.review?.status === "approved" ? "green" : meta.review?.status ? "amber" : "default"}>{meta.review?.status || "unreviewed"}</Badge>
      </div>

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <div className="stack">
          <Card>
            <CardHeader title="Record" subtitle={row.status} />
            <div className="card-body stack">
              <p>{row.body || <span className="muted">No detail yet.</span>}</p>
              <dl className="stack text-sm">
                <div><dt className="muted">Grade band</dt><dd>{meta.grade || "Not set"}</dd></div>
                <div><dt className="muted">Shared with</dt><dd>{meta.shared_with?.length ? `${meta.shared_with.length} staff member(s)` : "Not shared"}</dd></div>
                <div><dt className="muted">Last notice</dt><dd>{meta.notified_at ? timeAgo(meta.notified_at) : "None sent"}</dd></div>
                {meta.review ? <div><dt className="muted">Review note</dt><dd>{meta.review.note || "No note"}</dd></div> : null}
              </dl>
              {kind.verbs.includes("report") ? <a className="btn btn-sm" href={`/api/play/workspace/export?tab=${kind.kind}&id=${row.id}`}><Icon name="download" /> Record CSV</a> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Audit history" subtitle={`${history.length} entries`} />
            <div className="card-body stack">
              {history.length ? history.map((entry) => (
                <div key={entry.id} className="row" style={{ justifyContent: "space-between" }}>
                  <span><strong>{entry.action}</strong> · {entry.actor_name || "System"}</span>
                  <span className="muted text-sm">{timeAgo(entry.created_at)}</span>
                </div>
              )) : <p className="muted text-sm">No history yet.</p>}
            </div>
          </Card>
        </div>

        <div className="stack">
          {kind.verbs.includes("edit") ? (
            <Card>
              <CardHeader title="Edit" />
              <form action={editPlayRecord} className="card-body stack">
                <input type="hidden" name="id" value={row.id} />
                <Field label="Title" htmlFor="edit_title" required><input id="edit_title" name="title" defaultValue={row.title} required /></Field>
                <Field label="Detail" htmlFor="edit_body"><textarea id="edit_body" name="body" rows={4} defaultValue={row.body || ""} /></Field>
                <div className="row wrap">
                  <Field label="Mode" htmlFor="edit_mode"><select id="edit_mode" name="mode" defaultValue={meta.mode}><option value="solo">Solo</option><option value="teams">Teams</option><option value="live">Live</option></select></Field>
                  <Field label="Audience" htmlFor="edit_audience"><select id="edit_audience" name="audience" defaultValue={meta.audience}><option value="staff">Staff</option><option value="class">Class</option><option value="families">Families</option></select></Field>
                  <Field label="Grade" htmlFor="edit_grade"><input id="edit_grade" name="grade" defaultValue={meta.grade} /></Field>
                </div>
                <button className="btn" type="submit">Save changes</button>
              </form>
            </Card>
          ) : null}

          {kind.verbs.includes("organize") ? (
            <Card>
              <CardHeader title="Organize" />
              <form action={organizePlayRecord} className="card-body stack">
                <input type="hidden" name="id" value={row.id} />
                <Field label="Labels (comma separated)" htmlFor="organize_labels"><input id="organize_labels" name="labels" defaultValue={(meta.labels || []).join(", ")} /></Field>
                <div className="row wrap">
                  <button className="btn btn-sm" name="action" value={meta.pinned ? "unpin" : "pin"} type="submit">{meta.pinned ? "Unpin" : "Pin"}</button>
                  <button className="btn btn-sm" name="action" value={meta.archived_at ? "restore" : "archive"} type="submit">{meta.archived_at ? "Restore" : "Archive"}</button>
                  <button className="btn btn-sm" name="action" value="labels" type="submit">Save labels</button>
                </div>
              </form>
            </Card>
          ) : null}

          {kind.verbs.includes("share") ? (
            <Card>
              <CardHeader title="Share" subtitle="Same-school staff only" />
              <form action={sharePlayRecord} className="card-body stack">
                <input type="hidden" name="id" value={row.id} />
                <Field label="Staff" htmlFor="share_staff" required>
                  <select id="share_staff" name="staff_csv" multiple size={5} required>
                    {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                  </select>
                </Field>
                <button className="btn" type="submit">Share record</button>
              </form>
            </Card>
          ) : null}

          {kind.verbs.includes("notify") ? (
            <Card>
              <CardHeader title="Notify" subtitle="In-app notice to named staff" />
              <form action={notifyPlayRecord} className="card-body stack">
                <input type="hidden" name="id" value={row.id} />
                <Field label="Staff" htmlFor="notify_staff">
                  <select id="notify_staff" name="staff_csv" multiple size={5}>
                    {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                  </select>
                </Field>
                <button className="btn" type="submit">Send in-app notice</button>
              </form>
            </Card>
          ) : null}

          {kind.verbs.includes("review") && isSchoolAdmin(user) ? (
            <Card>
              <CardHeader title="Administrator review" />
              <form action={reviewPlayRecord} className="card-body stack">
                <input type="hidden" name="id" value={row.id} />
                <Field label="Decision" htmlFor="review_decision"><select id="review_decision" name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="changes_requested">Request changes</option><option value="rejected">Reject</option></select></Field>
                <Field label="Note" htmlFor="review_note"><textarea id="review_note" name="note" rows={3} /></Field>
                <button className="btn" type="submit">Save review</button>
              </form>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
