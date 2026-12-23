import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { rsvpEvent } from "@/app/actions/communication";
import { updateEventDetailsAction, cancelEventAction, setEventAttendanceAction } from "@/app/actions/events-extra";
import { Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Event" };

type EventRow = {
  id: string; school_id: string; title: string; description: string | null; starts_at: string; ends_at: string | null;
  location: string | null; class_id: string | null; audience: string; type: string; created_by: string | null;
  created_at: string; host_name: string | null; class_name: string | null;
};
type Person = { id: string; name: string; role: string; avatar_color: string };
type AttendanceRow = { owner_id: string; status: string; subtitle: string | null };

export default async function EventDetailPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; rsvp?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const notice = await searchParams;
  if (!user.school_id || user.role === "district_admin") notFound();
  const event = await one<EventRow>(
    `SELECT e.*, u.name AS host_name, c.name AS class_name FROM events e
     LEFT JOIN users u ON u.id = e.created_by LEFT JOIN classes c ON c.id = e.class_id
     WHERE e.id = ? AND e.school_id = ?`,
    id, user.school_id
  );
  if (!event || event.type === "meeting") notFound();
  const broad = ["admin", "principal", "counselor", "it_admin"].includes(user.role);
  if (!broad && event.audience !== "school" && (!event.class_id || !(await canAccessClass(user, event.class_id)))) notFound();
  const meta = await one<{ status: string; body: string | null; meta: string | null }>(
    "SELECT status, body, meta FROM records WHERE app = 'event_meta' AND title = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    event.id, event.school_id
  );
  const cancelled = meta?.status === "cancelled";
  const canManage = event.created_by === user.id || isSchoolAdmin(user) || (user.school_id === event.school_id && ["principal", "it_admin"].includes(user.role));
  const attendees = await all<Person & { rsvp: string }>(
    `SELECT u.id, u.name, u.role, u.avatar_color, r.status AS rsvp
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'event-rsvp' AND r.title = ? AND r.school_id = ? AND r.status IN ('going','maybe')
     ORDER BY CASE r.status WHEN 'going' THEN 0 ELSE 1 END, u.name`,
    event.id, event.school_id
  );
  const attendance = await all<AttendanceRow>(
    "SELECT owner_id, status, subtitle FROM records WHERE app = 'event-attendance' AND title = ? AND school_id = ?",
    event.id, event.school_id
  );
  const attendanceMap = new Map(attendance.map((row) => [row.owner_id, row.status]));
  const myRsvp = await one<{ status: string }>(
    "SELECT status FROM records WHERE app = 'event-rsvp' AND title = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 1",
    event.id, user.id
  );
  const history = canManage
    ? await all<{ action: string; created_at: string }>(
      "SELECT action, created_at FROM audit_logs WHERE target = ? AND action LIKE 'event.%' ORDER BY created_at DESC LIMIT 10",
      event.id
    )
    : [];
  const startValue = new Date(event.starts_at).toISOString().slice(0, 16);
  const endValue = event.ends_at ? new Date(event.ends_at).toISOString().slice(0, 16) : "";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/events">Events</Link><Icon name="chevron-right" size={12} /><span>{event.title}</span></div>
      {notice.error ? <div className="alert alert-danger mb-2">{notice.error}</div> : null}
      {notice.saved || notice.rsvp ? <div className="alert alert-success mb-2">{notice.rsvp ? "Your RSVP was saved." : "Event record saved."}</div> : null}
      <PageHeader
        eyebrow="Event record"
        title={event.title}
        subtitle={`${formatDateTime(event.starts_at)}${event.ends_at ? ` – ${formatDateTime(event.ends_at)}` : ""} · ${event.location || "Location to be announced"}`}
        actions={<div className="row wrap">
          {canManage ? <a className="btn btn-sm" href={`/api/events/${event.id}/attendance/export`}><Icon name="download" /> Attendance CSV</a> : null}
          <a className="btn btn-sm" href={`/api/events/${event.id}/ics`}><Icon name="calendar" /> Add to calendar</a>
        </div>}
      />
      <div className="grid grid-3 mb-3">
        <Stat label="Going" value={attendees.filter((person) => person.rsvp === "going").length} icon="checkCircle" tone="green" />
        <Stat label="Maybe" value={attendees.filter((person) => person.rsvp === "maybe").length} icon="clock" tone="amber" />
        <Stat label="Attendance" value={attendance.filter((row) => row.status === "present").length} hint="Marked present" icon="attendance" tone="blue" />
      </div>
      {cancelled ? <div className="alert alert-danger mb-2"><strong>Cancelled.</strong> {meta?.body || "The host cancelled this event."}</div> : null}
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Event details" action={<Badge tone={cancelled ? "red" : event.audience === "school" ? "blue" : "purple"}>{cancelled ? "Cancelled" : event.audience === "school" ? "Whole school" : event.class_name || "Class"}</Badge>} />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Host</span><strong>{event.host_name || "School staff"}</strong></div>
              <div className="row-between"><span>Type</span><span>{event.type}</span></div>
              {event.description ? <p style={{ margin: "8px 0 0", whiteSpace: "pre-wrap" }}>{event.description}</p> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="Responses" subtitle="Going and maybe responses for this event." />
            {attendees.length ? (
              <div className="list">
                {attendees.map((person) => {
                  const status = attendanceMap.get(person.id);
                  return (
                    <div key={person.id} className="list-item" style={{ alignItems: "center" }}>
                      <Avatar name={person.name} color={person.avatar_color} size="sm" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title tiny">{person.name}</div>
                        <div className="sub">{person.role.replace("_", " ")} · {person.rsvp}</div>
                      </div>
                      {status ? <Badge tone={status === "present" ? "green" : "red"}>{status}</Badge> : null}
                      {canManage && !cancelled ? (
                        <div className="row" style={{ gap: 4 }}>
                          <form action={setEventAttendanceAction}>
                            <input type="hidden" name="event_id" value={event.id} />
                            <input type="hidden" name="attendee_id" value={person.id} />
                            <input type="hidden" name="status" value="present" />
                            <button className="btn btn-sm" type="submit">Present</button>
                          </form>
                          <form action={setEventAttendanceAction}>
                            <input type="hidden" name="event_id" value={event.id} />
                            <input type="hidden" name="attendee_id" value={person.id} />
                            <input type="hidden" name="status" value="absent" />
                            <button className="btn btn-sm btn-ghost" type="submit">Absent</button>
                          </form>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : <div className="card-body"><Empty icon="users" title="No responses yet" message="RSVP responses will appear here." /></div>}
          </Card>
          {history.length ? (
            <Card>
              <CardHeader title="Event history" subtitle="Host edits, cancellation and attendance." />
              <div className="list">
                {history.map((entry, index) => (
                  <div className="list-item" key={`${entry.created_at}-${index}`}>
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div><div className="title tiny">{entry.action.replace("event.", "").replaceAll(".", " · ")}</div><div className="sub">{formatDateTime(entry.created_at)}</div></div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
        <div className="stack">
          {!cancelled ? (
            <Card>
              <CardHeader title="Your response" />
              <div className="card-body row wrap" style={{ gap: 6 }}>
                <form action={rsvpEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="going" /><button className="btn btn-sm btn-primary" type="submit">Going</button></form>
                <form action={rsvpEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="maybe" /><button className="btn btn-sm" type="submit">Maybe</button></form>
                <form action={rsvpEvent}><input type="hidden" name="event_id" value={event.id} /><input type="hidden" name="status" value="declined" /><button className="btn btn-sm btn-ghost" type="submit">Can&apos;t go</button></form>
                {myRsvp ? <Badge>You: {myRsvp.status}</Badge> : null}
              </div>
            </Card>
          ) : null}
          {canManage ? (
            <Card id="edit">
              <CardHeader title="Edit event" subtitle="Only the host or a school administrator can edit." />
              <form action={updateEventDetailsAction}>
                <input type="hidden" name="event_id" value={event.id} />
                <div className="card-body stack-sm">
                  <Field label="Title" htmlFor="event_title" required><input id="event_title" name="title" defaultValue={event.title} required maxLength={180} /></Field>
                  <Field label="Starts" htmlFor="event_starts" required><input id="event_starts" name="starts_at" type="datetime-local" defaultValue={startValue} required /></Field>
                  <Field label="Ends" htmlFor="event_ends"><input id="event_ends" name="ends_at" type="datetime-local" defaultValue={endValue} /></Field>
                  <Field label="Location" htmlFor="event_location"><input id="event_location" name="location" defaultValue={event.location || ""} maxLength={220} /></Field>
                  <Field label="Details" htmlFor="event_description"><textarea id="event_description" name="description" rows={4} defaultValue={event.description || ""} maxLength={4000} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save event</button>
                </div>
              </form>
              {!cancelled ? (
                <div className="card-foot">
                  <form action={cancelEventAction} className="stack-sm">
                    <input type="hidden" name="event_id" value={event.id} />
                    <input name="reason" placeholder="Reason for cancellation" maxLength={1000} aria-label="Reason for cancellation" />
                    <button className="btn btn-sm btn-danger" type="submit">Cancel event</button>
                  </form>
                </div>
              ) : null}
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Privacy" />
            <div className="card-body small muted">
              <p style={{ margin: 0 }}>Class events are limited to the class, teaching team and verified guardians. Attendance records are visible to the host and school administrators.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
