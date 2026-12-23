import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { createEvent, rsvpEvent } from "@/app/actions/communication";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Events" };

type EventRow = {
  id: string; title: string; description: string | null; starts_at: string; ends_at: string | null;
  location: string | null; class_id: string | null; audience: string; type: string; class_name: string | null; host_name: string | null;
  event_status: string | null; event_note: string | null;
};

async function eventVisible(user: Awaited<ReturnType<typeof requireUser>>, e: EventRow) {
  if (!user.school_id || user.role === "district_admin") return false;
  if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return true;
  if (e.audience === "school") return true;
  return e.class_id ? await canAccessClass(user, e.class_id) : false;
}

export default async function EventsPage({ searchParams }: { searchParams: Promise<{ rsvp?: string; error?: string; view?: string; type?: string; class?: string; q?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const view = params.view || "upcoming";
  const query = (params.q || "").trim().toLowerCase();
  const typeFilter = ["all", "event", "meeting"].includes(String(params.type || "")) ? String(params.type) : "all";
  const classFilter = String(params.class || "");
  const nowIso = new Date().toISOString();
  const rawEvents = user.school_id && user.role !== "district_admin"
    ? await all<EventRow>(
      `SELECT e.*, c.name AS class_name, u.name AS host_name,
         (SELECT em.status FROM records em WHERE em.app = 'event_meta' AND em.title = e.id AND em.school_id = e.school_id ORDER BY em.updated_at DESC LIMIT 1) AS event_status,
         (SELECT em.body FROM records em WHERE em.app = 'event_meta' AND em.title = e.id AND em.school_id = e.school_id ORDER BY em.updated_at DESC LIMIT 1) AS event_note
       FROM events e
       LEFT JOIN classes c ON c.id = e.class_id LEFT JOIN users u ON u.id = e.created_by
       WHERE e.school_id = ? ORDER BY e.starts_at ASC`, user.school_id
    )
    : [];
  const events: EventRow[] = [];
  for (const e of rawEvents) if (await eventVisible(user, e)) events.push(e);
  const filtered = events.filter((e) =>
    (typeFilter === "all" || e.type === typeFilter) &&
    (!classFilter || e.class_id === classFilter) &&
    (!query || `${e.title} ${e.description || ""} ${e.location || ""} ${e.host_name || ""}`.toLowerCase().includes(query))
  );
  const upcoming = filtered.filter((e) => (e.ends_at || e.starts_at) >= nowIso);
  const past = filtered.filter((e) => (e.ends_at || e.starts_at) < nowIso).reverse();
  const shown = view === "past" ? past : upcoming;
  const counts = user.school_id
    ? await all<{ title: string; status: string; c: number }>(
      "SELECT title, status, COUNT(*) as c FROM records WHERE app = 'event-rsvp' AND school_id = ? GROUP BY title, status", user.school_id
    )
    : [];
  const countFor = (id: string, status: string) => counts.find((c) => c.title === id && c.status === status)?.c || 0;
  const myRsvps = new Map(
    (await all<{ title: string; status: string }>("SELECT title, status FROM records WHERE app = 'event-rsvp' AND owner_id = ?", user.id))
      .map((r) => [r.title, r.status])
  );
  const classes = await classesFor(user);
  const canCreate = isStaff(user);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School life"
        title="Events"
        subtitle={`Science fairs, field trips, conferences, clubs, and class activities. Times are in ${user.school_timezone || "school time"}.`}
        actions={<div className="row"><Link href={`/events?view=${view === "upcoming" ? "past" : "upcoming"}`} className="btn btn-sm">{view === "upcoming" ? "Past events" : "Upcoming events"}</Link></div>}
      />
      {params.rsvp ? <div className="mb-2"><Alert tone="success">Your RSVP was saved.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <form action="/events" method="get" className="row wrap mb-2" style={{ gap: 8 }}>
        <input type="hidden" name="view" value={view} />
        <input name="q" defaultValue={params.q || ""} placeholder="Search events" aria-label="Search events" style={{ flex: 1, minWidth: 180 }} />
        <select name="type" defaultValue={typeFilter} aria-label="Filter event type">
          <option value="all">All types</option>
          <option value="event">Events</option>
          <option value="meeting">Meetings</option>
        </select>
        <select name="class" defaultValue={classFilter} aria-label="Filter class">
          <option value="">All classes</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Filter</button>
      </form>
      <div className="grid grid-wide">
        <div className="stack">
          <div className="row-between"><h2 style={{ fontSize: 15 }}>{view === "past" ? "Past events" : "Upcoming events"}</h2><Badge>{shown.length}</Badge></div>
          {shown.length ? shown.map((e) => {
            const d = new Date(e.starts_at);
            const mine = myRsvps.get(e.id);
            const isPast = (e.ends_at || e.starts_at) < nowIso;
            const cancelled = e.event_status === "cancelled";
            return (
              <Card key={e.id}>
                <div className="card-body">
                  <div className="row" style={{ gap: 15, alignItems: "flex-start" }}>
                    <div style={{ width: 62, flex: "none", textAlign: "center", background: "linear-gradient(155deg,var(--blue-soft),#fff)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 0" }}>
                      <div className="tiny muted" style={{ textTransform: "uppercase", letterSpacing: ".08em" }}>{d.toLocaleDateString("en-US", { month: "short" })}</div>
                      <div style={{ fontWeight: 700, fontSize: 23, lineHeight: 1.1 }}>{d.getDate()}</div>
                      <div className="tiny muted">{d.toLocaleDateString("en-US", { weekday: "short" })}</div>
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 7 }}>
                        <strong style={{ fontSize: 15 }}>{e.title}</strong>
                        {e.class_id ? <Badge tone="amber">{e.class_name || "Class"}</Badge> : <Badge tone="blue">Whole school</Badge>}
                        {e.type === "meeting" ? <Badge tone="purple">Meeting</Badge> : null}
                        {cancelled ? <Badge tone="red">Cancelled</Badge> : isPast ? <Badge>Past</Badge> : null}
                      </div>
                      <div className="small muted" style={{ marginTop: 2 }}>
                        {formatDateTime(e.starts_at)}{e.ends_at ? ` – ${new Date(e.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}
                        {" · "}{e.location || "Location to be announced"}{" · "}{e.host_name || "School"}
                      </div>
                      {e.description ? <p className="small" style={{ margin: "7px 0 0" }}>{e.description}</p> : null}
                      {cancelled && e.event_note ? <p className="small" style={{ margin: "7px 0 0", color: "var(--danger)" }}>{e.event_note}</p> : null}
                      <div className="row wrap" style={{ gap: 12, marginTop: 10 }}>
                        <span className="tiny muted"><Icon name="checkCircle" size={12} /> {countFor(e.id, "going")} going</span>
                        <span className="tiny muted"><Icon name="info" size={12} /> {countFor(e.id, "maybe")} maybe</span>
                        {mine ? <Badge tone={mine === "going" ? "green" : mine === "maybe" ? "amber" : "default"}>You: {mine}</Badge> : null}
                        {e.type === "meeting" ? <Link href={`/meetings/${e.id}`} className="btn btn-sm">Meeting room</Link> : <Link href={`/events/${e.id}`} className="btn btn-sm">Details</Link>}
                        <a href={`/api/events/${e.id}/ics`} className="btn btn-sm"><Icon name="download" /> .ics</a>
                      </div>
                    </div>
                    {!isPast && !cancelled ? (
                      <div className="stack-sm" style={{ flex: "none" }}>
                        <form action={rsvpEvent}><input type="hidden" name="event_id" value={e.id} /><input type="hidden" name="status" value="going" /><button className="btn btn-sm btn-primary" type="submit">Going</button></form>
                        <form action={rsvpEvent}><input type="hidden" name="event_id" value={e.id} /><input type="hidden" name="status" value="maybe" /><button className="btn btn-sm" type="submit">Maybe</button></form>
                        <form action={rsvpEvent}><input type="hidden" name="event_id" value={e.id} /><input type="hidden" name="status" value="declined" /><button className="btn btn-sm btn-ghost" type="submit">Can&apos;t go</button></form>
                      </div>
                    ) : null}
                  </div>
                </div>
              </Card>
            );
          }) : <Card><Empty icon="events" title={view === "past" ? "No past events" : "No upcoming events"} message={canCreate ? "Create a school or class event for your community." : "New school events will appear here."} /></Card>}
        </div>
        <div className="stack">
          {canCreate ? (
            <Card>
              <CardHeader title="Create an event" subtitle="Notifies the audience in Schoolink." />
              <form action={createEvent}>
                <input type="hidden" name="return_to" value="/events" />
                <div className="card-body">
                  <Field label="Title" htmlFor="title" required><input id="title" name="title" required /></Field>
                  <Field label="Class" htmlFor="class_id">
                    <select id="class_id" name="class_id" defaultValue="">
                      <option value="">{isSchoolAdmin(user) || user.role === "counselor" ? "Whole school" : "Select a class"}</option>
                      {classes.filter((c) => c.my_role === "teacher").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Starts" htmlFor="starts_at" required><input id="starts_at" name="starts_at" type="datetime-local" required /></Field>
                  <Field label="Ends" htmlFor="ends_at"><input id="ends_at" name="ends_at" type="datetime-local" /></Field>
                  <Field label="Location" htmlFor="location"><input id="location" name="location" placeholder="Main Hall" /></Field>
                  <Field label="Details" htmlFor="description"><textarea id="description" name="description" rows={3} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create event</button>
                </div>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Event policy" />
            <div className="card-body small stack-sm">
              <p className="muted" style={{ margin: 0 }}>Events are visible to the audience selected by school staff. Class events are limited to the class and verified guardians.</p>
              <p className="tiny muted" style={{ margin: 0 }}>RSVPs are stored as school records. Emergency changes are sent as high-priority notifications.</p>
              <Link href="/calendar" className="btn btn-sm"><Icon name="calendar" /> Open calendar</Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
