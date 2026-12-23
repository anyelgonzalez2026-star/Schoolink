import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";
import {
  MEETING_TOPICS,
  PROVIDER_STATES,
  meetingPath,
  parseMeetingMeta,
  topicByKey,
} from "@/lib/meetings-wave13";
import {
  saveMeetingRecordAction,
  organizeMeetingRecordAction,
  shareMeetingRecordAction,
  notifyMeetingRecordAction,
  reviewMeetingRecordAction,
} from "@/app/actions/meetings-wave13";

export const metadata = { title: "Meetings workspace" };
export const dynamic = "force-dynamic";

type Row = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  owner_id: string; owner_name: string | null; meta: string | null; created_at: string; updated_at: string;
};
type Staff = { id: string; name: string; role: string };
type HistoryRow = { id: string; action: string; actor_name: string | null; created_at: string };

export default async function MeetingWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; q?: string; record?: string; saved?: string; error?: string; show?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  if (!user.school_id) redirect("/dashboard");
  const sp = await searchParams;
  const topic = topicByKey(sp.topic) || MEETING_TOPICS[0];
  const q = String(sp.q || "").trim().slice(0, 80);
  const showArchived = sp.show === "archived";
  const like = `%${q}%`;
  const rows = await all<Row>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? AND r.status ${showArchived ? "= 'archived'" : "!= 'archived'"}
       AND (? = '' OR r.title ILIKE ? OR r.body ILIKE ? OR r.subtitle ILIKE ?)
     ORDER BY r.updated_at DESC LIMIT 60`,
    topic.app, user.school_id, q, like, like, like
  );
  const staff = await all<Staff>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name",
    user.school_id
  );
  const selected = sp.record ? rows.find((row) => row.id === sp.record) : undefined;
  const history = selected
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target = ? ORDER BY a.created_at DESC LIMIT 12`,
      user.school_id, selected.id
    )
    : [];
  const canReview = isSchoolAdmin(user);
  const selectedMeta = selected ? parseMeetingMeta(selected.meta) : null;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Meetings"
        title="Meeting workspace"
        subtitle="Scheduling, room rules, devices, screen sharing, captions, breakouts and chat policy. Every change is school-scoped and audited."
        actions={<Link className="btn btn-sm" href="/meetings">Back to meetings</Link>}
      />

      {sp.saved ? <Alert tone="success" title="Saved">The meeting record and its audit entry were written.</Alert> : null}
      {sp.error ? <Alert tone="danger" title="Not saved">{sp.error}</Alert> : null}

      <div className="tabs" style={{ flexWrap: "wrap" }}>
        {MEETING_TOPICS.map((item) => (
          <Link key={item.key} className={`tab ${item.key === topic.key ? "active" : ""}`} href={meetingPath(item.key)}>
            {item.short}
          </Link>
        ))}
      </div>

      <Card>
        <CardHeader
          title={`${topic.label} records`}
          subtitle={topic.hint}
          action={<Badge tone="blue">{rows.length} shown</Badge>}
        />
        <div className="card-body stack-sm">
          <form method="get" action="/meetings/workspace" className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <input type="hidden" name="topic" value={topic.key} />
            <input type="hidden" name="show" value={showArchived ? "archived" : "active"} />
            <input name="q" defaultValue={q} placeholder="Search title, room or notes" aria-label="Search records" style={{ flex: 1, minWidth: 220 }} />
            <button className="btn btn-sm" type="submit">Search</button>
            <Link className="btn btn-sm btn-ghost" href={meetingPath(topic.key, { show: showArchived ? "active" : "archived" })}>
              {showArchived ? "Show active" : "Show archived"}
            </Link>
            <Link prefetch={false} className="btn btn-sm btn-ghost" href={`/api/meetings/workspace/export?topic=${topic.key}`}>Export CSV</Link>
          </form>

          {rows.length ? (
            <div className="list">
              {rows.map((row) => {
                const meta = parseMeetingMeta(row.meta);
                return (
                  <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Link className="title" href={meetingPath(topic.key, { record: row.id })} style={{ fontSize: 14 }}>
                        {meta.pinned ? "★ " : ""}{row.title}
                      </Link>
                      <div className="tiny muted">
                        {row.subtitle || "No subtitle"} · {row.owner_name || "Staff"} · updated {formatDateTime(row.updated_at)}
                        {meta.review?.status ? ` · review ${meta.review.status}` : ""}
                      </div>
                    </div>
                    <Badge tone={row.status === "archived" ? "amber" : "green"}>{row.status}</Badge>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty icon="calendar" title="No records yet" message={q ? "No record matches this search. Clear the search to see all records." : `Create the first ${topic.label.toLowerCase()} record below.`} />
          )}
        </div>
      </Card>

      {selected ? (
        <>
          <Card>
            <CardHeader title={selected.title} subtitle={`${topic.short} · owner ${selected.owner_name || "staff"} · ${selected.status}`} />
            <div className="card-body stack-sm">
              {selected.subtitle ? <p className="small"><strong>{selected.subtitle}</strong></p> : null}
              <p className="small" style={{ whiteSpace: "pre-wrap" }}>{selected.body}</p>
              <div className="tiny muted">
                {selectedMeta?.scheduled_for ? `Scheduled ${selectedMeta.scheduled_for} · ` : ""}
                {selectedMeta?.duration_min ? `${selectedMeta.duration_min} minutes · ` : ""}
                {selectedMeta?.provider_state || "in-app room only"}
              </div>
              {selectedMeta?.labels?.length ? <div className="tiny muted">Labels: {selectedMeta.labels.join(", ")}</div> : null}
              {selectedMeta?.review?.status ? (
                <Alert tone={selectedMeta.review.status === "approved" ? "success" : "warn"} title={`Review: ${selectedMeta.review.status}`}>
                  {selectedMeta.review.note}
                </Alert>
              ) : null}

              {rows.some((row) => row.id === selected.id) && (selected.owner_id === user.id || canReview) ? (
                <form action={saveMeetingRecordAction} className="stack-sm">
                  <input type="hidden" name="topic" value={topic.key} />
                  <input type="hidden" name="record_id" value={selected.id} />
                  <div className="form-grid">
                    <Field label="Title" htmlFor="mtg-edit-title" required>
                      <input id="mtg-edit-title" name="title" defaultValue={selected.title} required maxLength={180} />
                    </Field>
                    <Field label="Subtitle or room" htmlFor="mtg-edit-subtitle">
                      <input id="mtg-edit-subtitle" name="subtitle" defaultValue={selected.subtitle || ""} maxLength={180} />
                    </Field>
                    <Field label="Date and time" htmlFor="mtg-edit-when">
                      <input id="mtg-edit-when" name="scheduled_for" type="datetime-local" defaultValue={selectedMeta?.scheduled_for || ""} />
                    </Field>
                    <Field label="Duration (minutes)" htmlFor="mtg-edit-duration">
                      <input id="mtg-edit-duration" name="duration_min" type="number" min={0} max={600} defaultValue={selectedMeta?.duration_min || 0} />
                    </Field>
                    <Field label="Provider state" htmlFor="mtg-edit-provider">
                      <select id="mtg-edit-provider" name="provider_state" defaultValue={selectedMeta?.provider_state || PROVIDER_STATES[0]}>
                        {PROVIDER_STATES.map((state) => <option key={state} value={state}>{state}</option>)}
                      </select>
                    </Field>
                  </div>
                  <Field label="Notes or rules" htmlFor="mtg-edit-body" required>
                    <textarea id="mtg-edit-body" name="body" rows={4} defaultValue={selected.body || ""} required />
                  </Field>
                  <button className="btn btn-sm" type="submit">Save changes</button>
                </form>
              ) : (
                <p className="tiny muted">Only the owner or a school administrator can edit this record.</p>
              )}

              <div className="form-grid">
                <form action={organizeMeetingRecordAction} className="stack-sm">
                  <input type="hidden" name="topic" value={topic.key} />
                  <input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Labels" htmlFor="mtg-org-labels" hint="Comma separated, up to eight.">
                    <input id="mtg-org-labels" name="labels" defaultValue={(selectedMeta?.labels || []).join(", ")} />
                  </Field>
                  <label className="tiny"><input type="checkbox" name="pinned" defaultChecked={!!selectedMeta?.pinned} /> Pin to the top</label>
                  <label className="tiny"><input type="checkbox" name="archived" defaultChecked={selected.status === "archived"} /> Archive</label>
                  <button className="btn btn-sm btn-ghost" type="submit">Organize</button>
                </form>

                <form action={shareMeetingRecordAction} className="stack-sm">
                  <input type="hidden" name="topic" value={topic.key} />
                  <input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Share with staff" htmlFor="mtg-share" hint="Only active staff in this school can receive a share.">
                    <select id="mtg-share" name="share_ids" multiple size={4} defaultValue={selectedMeta?.shared_with || []}>
                      {staff.filter((person) => person.id !== user.id).map((person) => (
                        <option key={person.id} value={person.id}>{person.name} ({person.role})</option>
                      ))}
                    </select>
                  </Field>
                  <button className="btn btn-sm btn-ghost" type="submit">Share</button>
                </form>

                <form action={notifyMeetingRecordAction} className="stack-sm">
                  <input type="hidden" name="topic" value={topic.key} />
                  <input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Message" htmlFor="mtg-notify">
                    <input id="mtg-notify" name="message" placeholder="Optional note for the shared staff" maxLength={400} />
                  </Field>
                  <button className="btn btn-sm btn-ghost" type="submit">Notify</button>
                </form>

                {canReview ? (
                  <form action={reviewMeetingRecordAction} className="stack-sm">
                    <input type="hidden" name="topic" value={topic.key} />
                    <input type="hidden" name="record_id" value={selected.id} />
                    <Field label="Decision" htmlFor="mtg-review">
                      <select id="mtg-review" name="decision" defaultValue="approved">
                        <option value="approved">approved</option>
                        <option value="changes_requested">changes_requested</option>
                        <option value="rejected">rejected</option>
                      </select>
                    </Field>
                    <Field label="Review note" htmlFor="mtg-review-note">
                      <input id="mtg-review-note" name="note" placeholder="Short note" required maxLength={1000} />
                    </Field>
                    <button className="btn btn-sm btn-ghost" type="submit">Review</button>
                  </form>
                ) : null}
              </div>

              <div>
                <h3 style={{ fontSize: 14, margin: "6px 0" }}>History</h3>
                {history.length ? (
                  <div className="list">
                    {history.map((row) => (
                      <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="tiny">{row.action}</div>
                          <div className="tiny muted">{row.actor_name || "System"} · {formatDateTime(row.created_at)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : <p className="tiny muted">No history yet.</p>}
              </div>
            </div>
          </Card>
        </>
      ) : null}

      <Card>
        <CardHeader title={`Create ${topic.label.toLowerCase()} record`} subtitle="The record is saved in this school only. No external meeting provider is called." />
        <div className="card-body">
          <form action={saveMeetingRecordAction} className="stack-sm">
            <input type="hidden" name="topic" value={topic.key} />
            <div className="form-grid">
              <Field label="Title" htmlFor="mtg-new-title" required>
                <input id="mtg-new-title" name="title" required maxLength={180} placeholder="e.g. Grade 10 lab meeting plan" />
              </Field>
              <Field label="Subtitle or room" htmlFor="mtg-new-subtitle">
                <input id="mtg-new-subtitle" name="subtitle" maxLength={180} placeholder="Room, join code or agenda label" />
              </Field>
              <Field label="Date and time" htmlFor="mtg-new-when">
                <input id="mtg-new-when" name="scheduled_for" type="datetime-local" />
              </Field>
              <Field label="Duration (minutes)" htmlFor="mtg-new-duration">
                <input id="mtg-new-duration" name="duration_min" type="number" min={0} max={600} defaultValue={30} />
              </Field>
              <Field label="Provider state" htmlFor="mtg-new-provider">
                <select id="mtg-new-provider" name="provider_state" defaultValue={PROVIDER_STATES[0]}>
                  {PROVIDER_STATES.map((state) => <option key={state} value={state}>{state}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Notes or rules" htmlFor="mtg-new-body" required>
              <textarea id="mtg-new-body" name="body" rows={3} required placeholder="Who joins, what is allowed, what to prepare" />
            </Field>
            <button className="btn btn-sm" type="submit">Create record</button>
          </form>
        </div>
      </Card>
    </div>
  );
}
