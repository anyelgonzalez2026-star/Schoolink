import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createScheduleEvent, requestScheduleEvent, decideScheduleRequest, createAcademicTerm,
  archiveAcademicTerm, planAssignmentDeadline,
} from "@/app/actions/scheduling";
import {
  accessibleClassIds, canViewSchedule, eventEnd, occurrenceDates, parseMeta, recurrenceLabel,
  type ScheduleMeta, type ScheduleRecord,
} from "@/components/scheduling/data";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Scheduling" };

type EventView = {
  rec: ScheduleRecord;
  meta: ScheduleMeta;
  next: Date;
  occurrences: Date[];
  conflict: boolean;
  going: number;
  maybe: number;
  mine: string | null;
};

type ResponseRow = { record_id: string; user_id: string; data: string | null };

function dayStart(value: string | undefined, fallback: Date): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T00:00:00`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

function dayEnd(value: string | undefined, fallback: Date): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T23:59:59`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

function responseStatus(data: string | null): string {
  try { return String(JSON.parse(data || "{}").status || ""); } catch { return ""; }
}

function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart < bEnd && aEnd > bStart;
}

export default async function SchedulingPage({ searchParams }: {
  searchParams: Promise<{
    tab?: string; q?: string; type?: string; class?: string; from?: string; to?: string;
    error?: string; requested?: string; created?: string; deleted?: string; term?: string; decided?: string;
  }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = ["requests", "terms", "deadlines"].includes(String(params.tab || "")) ? String(params.tab) : "upcoming";
  const q = (params.q || "").trim().toLowerCase();
  const typeFilter = ["event", "meeting", "deadline", "exam", "holiday", "conference", "other"].includes(String(params.type || "")) ? String(params.type) : "all";
  const classFilter = String(params.class || "");
  const now = new Date();
  const from = dayStart(params.from, new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  const to = dayEnd(params.to, new Date(now.getTime() + 60 * 86400000));
  const classIds = await accessibleClassIds(user);
  const classes = user.school_id
    ? (await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id))
      .filter((c) => classIds.has(c.id))
    : [];
  const className = new Map(classes.map((c) => [c.id, c.name]));
  const rawEvents = user.school_id && user.role !== "district_admin"
    ? await all<ScheduleRecord>("SELECT * FROM records WHERE app = 'schedule_event' AND school_id = ? ORDER BY created_at DESC LIMIT 300", user.school_id)
    : [];
  const responses = user.school_id
    ? await all<ResponseRow>(
      `SELECT rr.record_id, rr.user_id, rr.data FROM record_responses rr
       JOIN records r ON r.id = rr.record_id WHERE r.app = 'schedule_event' AND r.school_id = ?`,
      user.school_id
    )
    : [];
  const responseMap = new Map<string, { going: number; maybe: number; mine: string | null }>();
  for (const row of responses) {
    const entry = responseMap.get(row.record_id) || { going: 0, maybe: 0, mine: null };
    const status = responseStatus(row.data);
    if (status === "going") entry.going += 1;
    if (status === "maybe") entry.maybe += 1;
    if (row.user_id === user.id) entry.mine = status || null;
    responseMap.set(row.record_id, entry);
  }

  const eventViews: EventView[] = [];
  for (const rec of rawEvents) {
    if (!canViewSchedule(user, rec, classIds)) continue;
    const meta = parseMeta(rec.meta);
    const occurrences = occurrenceDates(meta, from, to);
    if (!occurrences.length) continue;
    const next = occurrences[0];
    const counts = responseMap.get(rec.id) || { going: 0, maybe: 0, mine: null };
    eventViews.push({ rec, meta, next, occurrences, conflict: false, going: counts.going, maybe: counts.maybe, mine: counts.mine });
  }
  for (const view of eventViews) {
    const start = view.next;
    const end = eventEnd(view.meta) || new Date(start.getTime() + 3600000);
    view.conflict = eventViews.some((other) => {
      if (other.rec.id === view.rec.id) return false;
      if (view.meta.class_id && other.meta.class_id && view.meta.class_id !== other.meta.class_id) return false;
      if (!view.meta.class_id && other.meta.class_id) return false;
      const otherEnd = eventEnd(other.meta) || new Date(other.next.getTime() + 3600000);
      return overlaps(start, end, other.next, otherEnd);
    });
  }
  const filteredEvents = eventViews
    .filter((v) => !q || `${v.rec.title} ${v.rec.body || ""} ${v.meta.location || ""}`.toLowerCase().includes(q))
    .filter((v) => typeFilter === "all" || v.meta.type === typeFilter)
    .filter((v) => !classFilter || v.meta.class_id === classFilter)
    .sort((a, b) => a.next.getTime() - b.next.getTime());

  const requests = user.school_id
    ? (await all<ScheduleRecord>("SELECT * FROM records WHERE app = 'schedule_request' AND school_id = ? ORDER BY created_at DESC LIMIT 100", user.school_id))
      .filter((r) => canViewSchedule(user, r, classIds))
    : [];
  const pendingRequests = requests.filter((r) => r.status === "pending");
  const terms = user.school_id
    ? (await all<ScheduleRecord>("SELECT * FROM records WHERE app = 'academic_term' AND school_id = ? ORDER BY created_at DESC LIMIT 100", user.school_id))
      .filter((r) => canViewSchedule(user, r, classIds))
    : [];
  const activeTerms = terms.filter((t) => t.status === "active");
  const assignments = user.school_id && user.role !== "district_admin"
    ? (await all<{ id: string; class_id: string; title: string; due_at: string | null }>(
      `SELECT id, class_id, title, due_at FROM assignments
       WHERE school_id = ? AND status = 'published' AND due_at IS NOT NULL
       AND due_at >= ? AND due_at <= ? ORDER BY due_at ASC LIMIT 80`,
      user.school_id, from.toISOString(), to.toISOString()
    )).filter((a) => classIds.has(a.class_id))
    : [];
  const weekEnd = new Date(now.getTime() + 7 * 86400000);
  const thisWeek = eventViews.filter((v) => v.next >= now && v.next <= weekEnd).length;
  const canCreate = isStaff(user);
  const canAdmin = isSchoolAdmin(user);
  const formAction = canCreate ? createScheduleEvent : requestScheduleEvent;
  const defaultVisibility = canAdmin ? "school" : "class";

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Time and calendar"
        title="Scheduling"
        subtitle={`Events, recurring classes, academic terms, requests and deadlines. Times are shown in ${user.school_timezone || "school time"}.`}
        actions={<div className="row wrap"><Link href="/calendar" className="btn btn-sm"><Icon name="calendar" /> Calendar</Link><Link href="/api/calendar/ics" className="btn btn-sm"><Icon name="download" /> Export .ics</Link></div>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.requested ? <div className="mb-2"><Alert tone="success">Request sent. A school administrator will review it.</Alert></div> : null}
      {params.created ? <div className="mb-2"><Alert tone="success">Event created and the audience was notified.</Alert></div> : null}
      {params.deleted ? <div className="mb-2"><Alert tone="success">Event deleted.</Alert></div> : null}
      {params.term ? <div className="mb-2"><Alert tone="success">{params.term === "archived" ? "Academic term archived." : "Academic term saved."}</Alert></div> : null}
      {params.decided ? <div className="mb-2"><Alert tone="success">Request decision saved.</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Upcoming" value={eventViews.length} hint="Next 60 days" icon="calendar" />
        <Stat label="This week" value={thisWeek} hint="Scheduled soon" icon="clock" tone="green" />
        <Stat label="Pending requests" value={pendingRequests.length} hint="Need a decision" icon="bell" tone="amber" />
        <Stat label="Active terms" value={activeTerms.length} hint="Academic calendar" icon="bookOpen" tone="purple" />
      </div>

      <Tabs items={[
        { href: "/scheduling", label: "Upcoming", active: tab === "upcoming", count: eventViews.length },
        { href: "/scheduling?tab=requests", label: "Requests", active: tab === "requests", count: pendingRequests.length },
        { href: "/scheduling?tab=terms", label: "Academic terms", active: tab === "terms", count: activeTerms.length },
        { href: "/scheduling?tab=deadlines", label: "Deadlines", active: tab === "deadlines", count: assignments.length },
      ]} />

      {tab === "upcoming" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Find an event" subtitle="Search and filter by type, class or date." />
              <form action="/scheduling" method="get" className="card-body row wrap" style={{ gap: 8 }}>
                <input name="q" defaultValue={params.q || ""} placeholder="Search title, place or details" aria-label="Search events" style={{ flex: 1, minWidth: 180 }} />
                <select name="type" defaultValue={typeFilter} aria-label="Event type">
                  <option value="all">All types</option>
                  {["event", "meeting", "deadline", "exam", "holiday", "conference", "other"].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <select name="class" defaultValue={classFilter} aria-label="Class">
                  <option value="">All classes</option>
                  {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <input name="from" type="date" defaultValue={params.from || ""} aria-label="From date" />
                <input name="to" type="date" defaultValue={params.to || ""} aria-label="To date" />
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Apply</button>
              </form>
            </Card>

            {filteredEvents.length ? (
              <div className="stack">
                {filteredEvents.map((v) => (
                  <Card key={v.rec.id}>
                    <div className="card-body">
                      <div className="row-between wrap" style={{ alignItems: "flex-start", gap: 10 }}>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <Link href={`/scheduling/${v.rec.id}`} style={{ color: "var(--text)", fontWeight: 700, fontSize: 15 }}>{v.rec.title}</Link>
                            <Badge tone={v.meta.class_id ? "amber" : "blue"}>{v.meta.class_id ? className.get(v.meta.class_id) || "Class" : "Whole school"}</Badge>
                            <Badge tone={v.meta.type === "exam" ? "red" : v.meta.type === "meeting" ? "purple" : "default"}>{v.meta.type || "event"}</Badge>
                            {v.meta.recurrence?.frequency && v.meta.recurrence.frequency !== "none" ? <Badge tone="green">{recurrenceLabel(v.meta)}</Badge> : null}
                            {v.rec.status === "cancelled" ? <Badge tone="red">Cancelled</Badge> : null}
                            {v.conflict ? <Badge tone="red"><Icon name="warning" size={11} /> Time conflict</Badge> : null}
                          </div>
                          <div className="small muted" style={{ marginTop: 4 }}>
                            {formatDateTime(v.next.toISOString())}
                            {v.meta.location ? ` · ${v.meta.location}` : ""}
                            {v.meta.timezone ? ` · ${v.meta.timezone}` : ""}
                          </div>
                          {v.rec.body ? <p className="small" style={{ margin: "7px 0 0" }}>{v.rec.body.slice(0, 220)}{v.rec.body.length > 220 ? "…" : ""}</p> : null}
                          <div className="row wrap" style={{ gap: 12, marginTop: 8 }}>
                            <span className="tiny muted"><Icon name="checkCircle" size={12} /> {v.going} going</span>
                            <span className="tiny muted"><Icon name="info" size={12} /> {v.maybe} maybe</span>
                            {v.mine ? <Badge tone={v.mine === "going" ? "green" : v.mine === "maybe" ? "amber" : "default"}>You: {v.mine}</Badge> : null}
                            <span className="tiny muted">{v.occurrences.length} date{v.occurrences.length === 1 ? "" : "s"} in range</span>
                          </div>
                        </div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <a className="btn btn-sm" href={`/api/scheduling/${v.rec.id}/ics`}><Icon name="download" /> .ics</a>
                          <Link className="btn btn-sm" href={`/scheduling/${v.rec.id}`}>Open <Icon name="arrowRight" /></Link>
                        </div>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            ) : <Card><Empty icon="calendar" title="No events in this range" message="Change the filters or create the first event for your class or school." /></Card>}
          </div>

          <div className="stack">
            <Card>
              <CardHeader title={canCreate ? "Create an event" : "Request an event"} subtitle={canCreate ? "Class events are direct. Whole-school events need an administrator." : "Your request goes to a school administrator for review."} />
              <form action={formAction}>
                <div className="card-body">
                  <Field label="Title" htmlFor="title" required><input id="title" name="title" required maxLength={160} placeholder="e.g. Biology review session" /></Field>
                  <div className="form-grid">
                    <Field label="Type" htmlFor="type"><select id="type" name="type" defaultValue="event">{["event", "meeting", "deadline", "exam", "holiday", "conference", "other"].map((t) => <option key={t} value={t}>{t}</option>)}</select></Field>
                    <Field label="Audience" htmlFor="visibility"><select id="visibility" name="visibility" defaultValue={defaultVisibility}><option value="private">Only me</option><option value="class">One class</option><option value="school">{canAdmin ? "Whole school" : "Whole school (request)"}</option></select></Field>
                  </div>
                  <Field label="Class" htmlFor="class_id" hint="Required for a class event.">
                    <select id="class_id" name="class_id" defaultValue="">
                      <option value="">No class</option>
                      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <div className="form-grid">
                    <Field label="Starts" htmlFor="starts_at" required><input id="starts_at" name="starts_at" type="datetime-local" required /></Field>
                    <Field label="Ends" htmlFor="ends_at"><input id="ends_at" name="ends_at" type="datetime-local" /></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Repeat" htmlFor="recurrence"><select id="recurrence" name="recurrence" defaultValue="none"><option value="none">One time</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
                    <Field label="Repeat until" htmlFor="recurrence_until"><input id="recurrence_until" name="recurrence_until" type="date" /></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Location" htmlFor="location"><input id="location" name="location" maxLength={240} placeholder="Room 204 or Online" /></Field>
                    <Field label="Time zone" htmlFor="timezone"><input id="timezone" name="timezone" defaultValue={user.school_timezone || "School time"} maxLength={80} /></Field>
                  </div>
                  <Field label="Details" htmlFor="body"><textarea id="body" name="body" rows={3} maxLength={6000} placeholder="What should people bring or prepare?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name={canCreate ? "plus" : "send"} /> {canCreate ? "Create event" : "Send request"}</button>
                </div>
              </form>
            </Card>

            <Card>
              <CardHeader title="How scheduling works" />
              <div className="card-body small stack-sm">
                <p className="muted" style={{ margin: 0 }}>Staff can create class events directly. Whole-school events need an administrator. Students and families can request an event.</p>
                <p className="tiny muted" style={{ margin: 0 }}>Conflicts are checked against other events for the same class or the whole school. Recurring events expand in the list and in the .ics export.</p>
                <Link href="/calendar" className="btn btn-sm"><Icon name="calendar" /> Open the calendar view</Link>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "requests" ? (
        <div className="stack">
          <Card>
            <CardHeader title="Schedule requests" subtitle={canAdmin ? "Approve or reject requests from your school." : "Requests you can see for your classes."} />
            {requests.length ? (
              <div className="list">
                {requests.map((r) => {
                  const meta = parseMeta(r.meta);
                  return (
                    <div key={r.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name={r.status === "pending" ? "clock" : r.status === "approved" ? "checkCircle" : "close"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 7 }}>
                          <strong>{r.title}</strong>
                          <Badge tone={r.status === "pending" ? "amber" : r.status === "approved" ? "green" : "red"}>{r.status}</Badge>
                          <Badge>{meta.type || "event"}</Badge>
                          {meta.class_id ? <Badge tone="blue">{className.get(meta.class_id) || "Class"}</Badge> : <Badge tone="purple">Whole school</Badge>}
                        </div>
                        <div className="small muted" style={{ marginTop: 3 }}>
                          {meta.requester_name || "Requester"} · {meta.starts_at ? formatDateTime(meta.starts_at) : "No time"} {meta.location ? `· ${meta.location}` : ""}
                        </div>
                        {r.body ? <p className="small" style={{ margin: "6px 0 0" }}>{r.body}</p> : null}
                        {meta.decision_note ? <p className="tiny muted" style={{ margin: "4px 0 0" }}>Decision note: {meta.decision_note}</p> : null}
                        {canAdmin && r.status === "pending" ? (
                          <div className="row wrap" style={{ gap: 8, marginTop: 8, alignItems: "flex-end" }}>
                            <form action={decideScheduleRequest} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                              <input type="hidden" name="request_id" value={r.id} />
                              <input type="hidden" name="decision" value="approved" />
                              <input name="note" placeholder="Optional note" aria-label="Approval note" style={{ minWidth: 150 }} />
                              <button className="btn btn-sm btn-primary" type="submit">Approve</button>
                            </form>
                            <form action={decideScheduleRequest} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                              <input type="hidden" name="request_id" value={r.id} />
                              <input type="hidden" name="decision" value="rejected" />
                              <input name="note" placeholder="Reason" aria-label="Rejection reason" style={{ minWidth: 150 }} />
                              <button className="btn btn-sm btn-danger" type="submit">Reject</button>
                            </form>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="bell" title="No schedule requests" message="Requests from students, families and staff will appear here." />}
          </Card>
        </div>
      ) : null}

      {tab === "terms" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Academic terms" subtitle="Terms and breaks for the school year." />
            {terms.length ? (
              <div className="list">
                {terms.map((t) => {
                  const meta = parseMeta(t.meta);
                  return (
                    <div key={t.id} className="list-item">
                      <div className="list-icon"><Icon name="bookOpen" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 7 }}><strong>{t.title}</strong><Badge tone={t.status === "active" ? "green" : "default"}>{t.status}</Badge><Badge>{meta.term_type || "Term"}</Badge></div>
                        <div className="small muted">{meta.start_date || "—"} to {meta.end_date || "—"}</div>
                        {t.body ? <p className="small" style={{ margin: "4px 0 0" }}>{t.body}</p> : null}
                      </div>
                      {canAdmin && t.status === "active" ? <form action={archiveAcademicTerm}><input type="hidden" name="term_id" value={t.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form> : null}
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="bookOpen" title="No academic terms" message={canAdmin ? "Add the first term for your school." : "Terms will appear when an administrator adds them."} />}
          </Card>
          {canAdmin ? (
            <Card>
              <CardHeader title="Add an academic term" subtitle="Visible to the whole school." />
              <form action={createAcademicTerm}>
                <div className="card-body">
                  <Field label="Term name" htmlFor="term_title" required><input id="term_title" name="title" required maxLength={140} placeholder="Fall Term 2026" /></Field>
                  <div className="form-grid">
                    <Field label="Start date" htmlFor="term_start" required><input id="term_start" name="start_date" type="date" required /></Field>
                    <Field label="End date" htmlFor="term_end" required><input id="term_end" name="end_date" type="date" required /></Field>
                  </div>
                  <Field label="Type" htmlFor="term_type"><select id="term_type" name="term_type" defaultValue="Term"><option>Term</option><option>Semester</option><option>Quarter</option><option>Break</option><option>Holiday</option></select></Field>
                  <Field label="Notes" htmlFor="term_body"><textarea id="term_body" name="body" rows={2} maxLength={2000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save term</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "deadlines" ? (
        <Card>
          <CardHeader title="Deadline planning" subtitle="Assignment due dates in the selected range. Add a private planning block to your schedule." />
          {assignments.length ? (
            <div className="list">
              {assignments.map((a) => (
                <div key={a.id} className="list-item">
                  <div className="list-icon"><Icon name="assignments" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 7 }}><strong>{a.title}</strong><Badge tone="amber">{className.get(a.class_id) || "Class"}</Badge></div>
                    <div className="small muted">Due {a.due_at ? formatDateTime(a.due_at) : "—"}</div>
                  </div>
                  <form action={planAssignmentDeadline}><input type="hidden" name="assignment_id" value={a.id} /><button className="btn btn-sm" type="submit"><Icon name="planner" /> Plan</button></form>
                </div>
              ))}
            </div>
          ) : <Empty icon="assignments" title="No deadlines in this range" message="Published assignments with due dates appear here." />}
        </Card>
      ) : null}
    </div>
  );
}
