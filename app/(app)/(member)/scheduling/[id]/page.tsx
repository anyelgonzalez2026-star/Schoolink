import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  updateScheduleEvent, deleteScheduleEvent, shareScheduleEvent, rsvpScheduleEvent,
  cancelScheduleEvent,
} from "@/app/actions/scheduling";
import {
  accessibleClassIds, canManageSchedule, canViewSchedule, eventEnd, occurrenceDates,
  parseMeta, recurrenceLabel, type ScheduleRecord,
} from "@/components/scheduling/data";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Schedule event" };

type EventWithOwner = ScheduleRecord & { owner_name: string | null };
type ResponseRow = { user_id: string; data: string | null; name: string | null };
type AuditRow = { action: string; actor_name: string | null; meta: string | null; created_at: string };

function localInput(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusOf(data: string | null): string {
  try { return String(JSON.parse(data || "{}").status || ""); } catch { return ""; }
}

export default async function ScheduleEventPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; saved?: string; shared?: string; rsvp?: string; cancelled?: string; planned?: string; approved?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const event = await one<EventWithOwner>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = 'schedule_event'`, id
  );
  if (!event) notFound();
  const classIds = await accessibleClassIds(user);
  if (!canViewSchedule(user, event, classIds)) notFound();
  const meta = parseMeta(event.meta);
  const canManage = canManageSchedule(user, event);
  const canAdmin = isSchoolAdmin(user);
  const classes = user.school_id
    ? (await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id))
      .filter((c) => classIds.has(c.id))
    : [];
  const className = new Map(classes.map((c) => [c.id, c.name]));
  const responses = await all<ResponseRow>(
    `SELECT rr.user_id, rr.data, u.name FROM record_responses rr LEFT JOIN users u ON u.id = rr.user_id
     WHERE rr.record_id = ? ORDER BY rr.created_at ASC`, id
  );
  const shares = await all<ScheduleRecord>("SELECT * FROM records WHERE app = 'schedule_share' AND title = ? ORDER BY created_at DESC", id);
  const audit = await all<AuditRow>(
    `SELECT a.action, u.name AS actor_name, a.meta, a.created_at FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, id
  );
  const start = meta.starts_at ? new Date(meta.starts_at) : null;
  const end = eventEnd(meta);
  const occurrences = start ? occurrenceDates(meta, new Date(), new Date(Date.now() + 60 * 86400000)) : [];
  const going = responses.filter((r) => statusOf(r.data) === "going").length;
  const maybe = responses.filter((r) => statusOf(r.data) === "maybe").length;
  const mine = responses.find((r) => r.user_id === user.id);
  const myStatus = mine ? statusOf(mine.data) : "";
  const canRsvp = event.status === "scheduled" && !!start && start >= new Date();

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow={meta.type || "Schedule event"}
        title={event.title}
        subtitle={`${meta.class_id ? className.get(meta.class_id) || "Class" : "Whole school"} · ${meta.location || "Location to be announced"} · ${meta.timezone || "School time"}`}
        actions={<div className="row wrap"><a className="btn btn-sm" href={`/api/scheduling/${event.id}/ics`}><Icon name="download" /> .ics</a><Link className="btn btn-sm" href="/scheduling"><Icon name="arrowLeft" /> Scheduling</Link></div>}
      />
      {query.created ? <div className="mb-2"><Alert tone="success">Event created.</Alert></div> : null}
      {query.approved ? <div className="mb-2"><Alert tone="success">Schedule request approved and the audience was notified.</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Event updated.</Alert></div> : null}
      {query.shared ? <div className="mb-2"><Alert tone="success">Audience updated and notifications sent.</Alert></div> : null}
      {query.rsvp ? <div className="mb-2"><Alert tone="success">Your response was saved.</Alert></div> : null}
      {query.cancelled ? <div className="mb-2"><Alert tone="warn">Event cancelled. The audience was notified.</Alert></div> : null}
      {query.planned ? <div className="mb-2"><Alert tone="success">Private planning block added.</Alert></div> : null}
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Event details" subtitle={`Created by ${event.owner_name || "School"}`} action={<Badge tone={event.status === "cancelled" ? "red" : "green"}>{event.status}</Badge>} />
            <div className="card-body stack-sm">
              <div className="row wrap" style={{ gap: 7 }}>
                <Badge tone={meta.class_id ? "amber" : "blue"}>{meta.class_id ? className.get(meta.class_id) || "Class" : "Whole school"}</Badge>
                <Badge tone={meta.type === "exam" ? "red" : meta.type === "meeting" ? "purple" : "default"}>{meta.type || "event"}</Badge>
                <Badge tone="green">{recurrenceLabel(meta)}</Badge>
                {meta.recurrence?.until ? <Badge>Until {meta.recurrence.until}</Badge> : null}
              </div>
              <div className="small"><strong>Starts:</strong> {start ? formatDateTime(start.toISOString()) : "—"}</div>
              <div className="small"><strong>Ends:</strong> {end ? formatDateTime(end.toISOString()) : "—"}</div>
              <div className="small"><strong>Location:</strong> {meta.location || "To be announced"}</div>
              <div className="small"><strong>Audience:</strong> {event.visibility === "private" ? "Only the owner" : event.visibility === "class" ? "Class members" : "Whole school"}</div>
              {event.body ? <p className="small" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{event.body}</p> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Next dates" subtitle="Recurring events expand for the next 60 days." />
            <div className="list">
              {occurrences.length ? occurrences.slice(0, 12).map((d) => (
                <div key={d.toISOString()} className="list-item">
                  <div className="list-icon"><Icon name="calendar" /></div>
                  <div style={{ flex: 1 }}><div className="title">{formatDateTime(d.toISOString())}</div><div className="sub">{meta.location || "School"} · {meta.timezone || "School time"}</div></div>
                </div>
              )) : <p className="small muted" style={{ padding: 14, margin: 0 }}>No future dates in the next 60 days.</p>}
            </div>
          </Card>

          <Card>
            <CardHeader title="Responses" subtitle={`${going} going · ${maybe} maybe`} />
            <div className="card-body stack-sm">
              {canRsvp ? (
                <div className="row wrap" style={{ gap: 6 }}>
                  <form action={rsvpScheduleEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="going" /><button className={`btn btn-sm ${myStatus === "going" ? "btn-primary" : ""}`} type="submit">Going</button></form>
                  <form action={rsvpScheduleEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="maybe" /><button className={`btn btn-sm ${myStatus === "maybe" ? "btn-primary" : ""}`} type="submit">Maybe</button></form>
                  <form action={rsvpScheduleEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="declined" /><button className={`btn btn-sm ${myStatus === "declined" ? "btn-primary" : ""}`} type="submit">Can&apos;t go</button></form>
                </div>
              ) : <p className="small muted" style={{ margin: 0 }}>Responses are closed for this event.</p>}
              {responses.length ? <div className="small muted">{responses.map((r) => `${r.name || "Member"} (${statusOf(r.data) || "no response"})`).join(" · ")}</div> : <p className="tiny muted" style={{ margin: 0 }}>No responses yet.</p>}
            </div>
          </Card>

          <Card>
            <CardHeader title="Activity history" subtitle="Audit entries for this event." />
            <div className="list">
              {audit.length ? audit.map((a, i) => (
                <div key={`${a.created_at}-${i}`} className="list-item">
                  <div className="list-icon"><Icon name="activity" /></div>
                  <div style={{ flex: 1 }}><div className="title">{a.action}</div><div className="sub">{a.actor_name || "System"} · {formatDateTime(a.created_at)}</div></div>
                </div>
              )) : <p className="small muted" style={{ padding: 14, margin: 0 }}>No audit entries yet.</p>}
            </div>
          </Card>
        </div>

        <div className="stack">
          {canManage ? (
            <>
              <Card>
                <CardHeader title="Edit event" subtitle="Changes notify the audience." />
                <form action={updateScheduleEvent}>
                  <input type="hidden" name="event_id" value={event.id} />
                  <div className="card-body">
                    <Field label="Title" htmlFor="edit_title" required><input id="edit_title" name="title" defaultValue={event.title} required maxLength={160} /></Field>
                    <div className="form-grid">
                      <Field label="Type" htmlFor="edit_type"><select id="edit_type" name="type" defaultValue={meta.type || "event"}>{["event", "meeting", "deadline", "exam", "holiday", "conference", "other"].map((t) => <option key={t} value={t}>{t}</option>)}</select></Field>
                      <Field label="Audience" htmlFor="edit_visibility"><select id="edit_visibility" name="visibility" defaultValue={event.visibility}><option value="private">Only me</option><option value="class">One class</option>{canAdmin ? <option value="school">Whole school</option> : null}</select></Field>
                    </div>
                    <Field label="Class" htmlFor="edit_class"><select id="edit_class" name="class_id" defaultValue={meta.class_id || ""}><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <div className="form-grid">
                      <Field label="Starts" htmlFor="edit_start" required><input id="edit_start" name="starts_at" type="datetime-local" defaultValue={localInput(meta.starts_at)} required /></Field>
                      <Field label="Ends" htmlFor="edit_end"><input id="edit_end" name="ends_at" type="datetime-local" defaultValue={localInput(meta.ends_at)} /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Repeat" htmlFor="edit_recurrence"><select id="edit_recurrence" name="recurrence" defaultValue={meta.recurrence?.frequency || "none"}><option value="none">One time</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
                      <Field label="Repeat until" htmlFor="edit_until"><input id="edit_until" name="recurrence_until" type="date" defaultValue={meta.recurrence?.until || ""} /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Location" htmlFor="edit_location"><input id="edit_location" name="location" defaultValue={meta.location || ""} maxLength={240} /></Field>
                      <Field label="Time zone" htmlFor="edit_timezone"><input id="edit_timezone" name="timezone" defaultValue={meta.timezone || user.school_timezone || "School time"} maxLength={80} /></Field>
                    </div>
                    <Field label="Details" htmlFor="edit_body"><textarea id="edit_body" name="body" rows={3} defaultValue={event.body || ""} maxLength={6000} /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="save" /> Save changes</button>
                  </div>
                </form>
              </Card>

              <Card>
                <CardHeader title="Share and audience" subtitle="Update who can see this event." />
                <form action={shareScheduleEvent}>
                  <input type="hidden" name="event_id" value={event.id} />
                  <div className="card-body">
                    <Field label="Audience" htmlFor="share_visibility"><select id="share_visibility" name="visibility" defaultValue={event.visibility}><option value="private">Only me</option><option value="class">One class</option>{canAdmin ? <option value="school">Whole school</option> : null}</select></Field>
                    <Field label="Class" htmlFor="share_class"><select id="share_class" name="class_id" defaultValue={meta.class_id || ""}><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="share" /> Update audience</button>
                  </div>
                </form>
                {shares.length ? <div className="card-body small muted">Shared {shares.length} time{shares.length === 1 ? "" : "s"}. Latest: {shares[0].subtitle || "audience"}.</div> : null}
              </Card>

              <Card>
                <CardHeader title="Event controls" />
                <div className="card-body row wrap" style={{ gap: 8 }}>
                  {event.status !== "cancelled" ? <form action={cancelScheduleEvent}><input type="hidden" name="event_id" value={event.id} /><button className="btn btn-sm" type="submit"><Icon name="close" /> Cancel event</button></form> : null}
                  <form action={deleteScheduleEvent}><input type="hidden" name="event_id" value={event.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete event</button></form>
                </div>
              </Card>
            </>
          ) : (
            <Card>
              <CardHeader title="Read-only event" />
              <div className="card-body small muted">Only the event owner or a school administrator can edit, share or delete this event.</div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
