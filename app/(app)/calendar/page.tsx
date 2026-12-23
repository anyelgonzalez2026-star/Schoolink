import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor, assignmentsFor } from "@/lib/queries";
import { createEvent } from "@/app/actions/communication";
import { saveCalendarViewAction, deleteCalendarViewAction, shareCalendarViewAction } from "@/app/actions/calendar-extra";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { accessibleClassIds, canViewSchedule, eventEnd, occurrenceDates, parseMeta, type ScheduleRecord } from "@/components/scheduling/data";

export const metadata = { title: "Calendar" };

type Ev = {
  id: string; title: string; description: string | null; starts_at: string; ends_at: string | null;
  location: string | null; class_id: string | null; audience: string; type: string; class_name: string | null;
  source?: "event" | "schedule";
};

function eventHref(e: Ev): string {
  if (e.source === "schedule") return `/scheduling/${e.id}`;
  return e.type === "meeting" ? `/meetings/${e.id}` : "/events";
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string; created?: string; error?: string; view?: string; type?: string; class?: string; q?: string; saved?: string; shared_view?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const view = params.view === "agenda" ? "agenda" : "month";
  const typeFilter = ["all", "event", "meeting", "deadline"].includes(String(params.type || "")) ? String(params.type) : "all";
  const classFilter = String(params.class || "");
  const query = String(params.q || "").trim().slice(0, 100);
  const queryLower = query.toLowerCase();
  const now = new Date();
  const requested = params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const [year, monthNumber] = requested.split("-").map(Number);
  const monthIndex = Math.min(11, Math.max(0, (monthNumber || 1) - 1));
  const first = new Date(year, monthIndex, 1);
  const gridStart = new Date(year, monthIndex, 1 - first.getDay());
  const gridEnd = new Date(year, monthIndex, 1 - first.getDay() + 42);
  const classes = await classesFor(user);
  const staffView = ["admin", "principal", "counselor", "it_admin"].includes(user.role);
  const rangeStart = view === "agenda" ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : gridStart;
  const rangeEnd = view === "agenda" ? new Date(now.getTime() + 60 * 86400000) : gridEnd;
  const rawEvents = user.school_id && user.role !== "district_admin"
    ? await all<Ev>(
      `SELECT e.id, e.title, e.description, e.starts_at, e.ends_at, e.location, e.class_id, e.audience, e.type, c.name AS class_name
       FROM events e LEFT JOIN classes c ON c.id = e.class_id
       WHERE e.school_id = ? AND e.starts_at >= ? AND e.starts_at < ?
       ORDER BY e.starts_at ASC`,
      user.school_id, rangeStart.toISOString(), rangeEnd.toISOString()
    )
    : [];
  const events: Ev[] = [];
  for (const e of rawEvents) {
    if (staffView || e.audience === "school" || (e.class_id ? await canAccessClass(user, e.class_id) : false)) events.push(e);
  }
  const scheduleRaw = user.school_id && user.role !== "district_admin"
    ? await all<ScheduleRecord>(
      "SELECT * FROM records WHERE app = 'schedule_event' AND school_id = ? AND status != 'cancelled'",
      user.school_id
    )
    : [];
  const scheduleClassIds = await accessibleClassIds(user);
  const classNameById = new Map(classes.map((c) => [c.id, c.name]));
  for (const rec of scheduleRaw) {
    if (!canViewSchedule(user, rec, scheduleClassIds)) continue;
    const meta = parseMeta(rec.meta);
    const startMs = new Date(meta.starts_at || 0).getTime();
    const duration = Math.max(0, (eventEnd(meta)?.getTime() || startMs + 3600000) - startMs);
    for (const occurrence of occurrenceDates(meta, rangeStart, rangeEnd)) {
      events.push({
        id: rec.id,
        title: rec.title,
        description: rec.body,
        starts_at: occurrence.toISOString(),
        ends_at: new Date(occurrence.getTime() + Math.max(0, duration)).toISOString(),
        location: meta.location || null,
        class_id: meta.class_id || null,
        audience: rec.visibility,
        type: meta.type || "event",
        class_name: meta.class_id ? classNameById.get(meta.class_id) || "Class" : null,
        source: "schedule",
      });
    }
  }
  const filteredEvents = events.filter((e) => {
    if (classFilter && e.class_id !== classFilter) return false;
    if (queryLower && !`${e.title} ${e.description || ""} ${e.location || ""}`.toLowerCase().includes(queryLower)) return false;
    if (typeFilter === "all" || typeFilter === "deadline") return true;
    return e.type === typeFilter;
  });
  const assignments = user.role !== "district_admin"
    ? (await assignmentsFor(user, 200)).filter((a) => a.due_at && new Date(a.due_at) >= rangeStart && new Date(a.due_at) < rangeEnd
      && (!classFilter || a.class_id === classFilter) && (typeFilter === "all" || typeFilter === "deadline")
      && (!queryLower || `${a.title} ${a.class_name || ""}`.toLowerCase().includes(queryLower)))
    : [];
  type SavedView = { id: string; title: string; visibility: string; owner_id: string; meta: { month?: string; view?: string; type?: string; class_id?: string | null; q?: string; shared_with?: string[] } };
  const savedViewRows = user.school_id
    ? await all<{ id: string; title: string; visibility: string; owner_id: string; meta: string | null }>(
      "SELECT id, title, visibility, owner_id, meta FROM records WHERE app = 'calendar_view' AND school_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 100",
      user.school_id
    )
    : [];
  const savedViews: SavedView[] = savedViewRows.flatMap((row) => {
    let meta: SavedView["meta"] = {};
    try { meta = JSON.parse(row.meta || "{}") as SavedView["meta"]; } catch { return []; }
    const shared = Array.isArray(meta.shared_with) && meta.shared_with.includes(user.id);
    if (row.owner_id !== user.id && !shared) return [];
    return [{ id: row.id, title: row.title, visibility: row.visibility, owner_id: row.owner_id, meta }];
  });
  const savedViewHref = (item: SavedView) => {
    const search = new URLSearchParams();
    if (item.meta.month) search.set("month", item.meta.month);
    search.set("view", item.meta.view === "agenda" ? "agenda" : "month");
    if (item.meta.type && item.meta.type !== "all") search.set("type", item.meta.type);
    if (item.meta.class_id) search.set("class", item.meta.class_id);
    if (item.meta.q) search.set("q", item.meta.q);
    return `/calendar?${search.toString()}`;
  };
  const byDay = new Map<string, Array<{ label: string; href: string; tone: string }>>();
  for (const e of filteredEvents) {
    const k = keyOf(new Date(e.starts_at));
    const list = byDay.get(k) || [];
    list.push({ label: e.title, href: eventHref(e), tone: e.class_id ? "amber" : e.type === "meeting" ? "green" : "" });
    byDay.set(k, list);
  }
  for (const a of assignments) {
    if (!a.due_at) continue;
    const k = keyOf(new Date(a.due_at));
    const list = byDay.get(k) || [];
    list.push({ label: `Due: ${a.title}`, href: `/assignments/${a.id}`, tone: "green" });
    byDay.set(k, list);
  }
  const upcoming = filteredEvents.filter((e) => (e.ends_at || e.starts_at) >= now.toISOString()).slice(0, 5);
  const agendaItems = [
    ...filteredEvents.map((e) => ({ key: `${e.id}-${e.starts_at}`, date: e.starts_at, label: e.title, href: eventHref(e), kind: e.source === "schedule" ? "Scheduled event" : e.type === "meeting" ? "Meeting" : e.class_id ? "Class event" : "School event", ics: e.source === "schedule" ? `/api/scheduling/${e.id}/ics` : `/api/events/${e.id}/ics` })),
    ...assignments.map((a) => ({ key: a.id, date: a.due_at || "", label: `Due: ${a.title}`, href: `/assignments/${a.id}`, kind: "Deadline", ics: "" })),
  ].filter((item) => item.date && new Date(item.date) >= new Date(now.getFullYear(), now.getMonth(), now.getDate())).sort((a, b) => a.date.localeCompare(b.date));
  const agendaGroups = new Map<string, typeof agendaItems>();
  for (const item of agendaItems) {
    const key = keyOf(new Date(item.date));
    const list = agendaGroups.get(key) || [];
    list.push(item);
    agendaGroups.set(key, list);
  }
  const prev = new Date(year, monthIndex - 1, 1);
  const next = new Date(year, monthIndex + 1, 1);
  const monthLink = (d: Date) => `/calendar?month=${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const days: Date[] = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
  const canCreate = isStaff(user);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Schedule"
        title="Calendar"
        subtitle="School events, class activities, assignment deadlines, and meetings in one view."
        actions={
          <div className="row">
            <Link href="/calendar/scheduling" className="btn btn-sm"><Icon name="calendar" /> Scheduling workspace</Link>
            <Link href="/api/calendar/ics" className="btn btn-sm"><Icon name="download" /> Export .ics</Link>
            <Link href={monthLink(new Date())} className="btn btn-sm">Today</Link>
          </div>
        }
      />
      {params.created ? <div className="mb-2"><Alert tone="success">Event created.</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "view" ? "Calendar view saved." : params.saved === "view-shared" ? "Calendar view shared and the recipient was notified." : "Calendar view archived."}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="row wrap mb-2" style={{ gap: 8 }}>
        <Link className={`btn btn-sm ${view === "month" ? "btn-primary" : ""}`} href={`/calendar?month=${requested}&view=month`}>Month</Link>
        <Link className={`btn btn-sm ${view === "agenda" ? "btn-primary" : ""}`} href={`/calendar?month=${requested}&view=agenda`}>Agenda</Link>
        <form action="/calendar" method="get" className="row wrap" style={{ gap: 8 }}>
          <input type="hidden" name="month" value={requested} />
          <input type="hidden" name="view" value={view} />
          <select name="type" defaultValue={typeFilter} aria-label="Filter calendar type">
            <option value="all">All items</option>
            <option value="event">Events</option>
            <option value="meeting">Meetings</option>
            <option value="deadline">Deadlines</option>
          </select>
          <select name="class" defaultValue={classFilter} aria-label="Filter calendar class">
            <option value="">All classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input name="q" defaultValue={query} placeholder="Search calendar" aria-label="Search calendar" style={{ width: 170 }} />
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Apply</button>
        </form>
        <span className="tiny muted" style={{ alignSelf: "center" }}>Times in {user.school_timezone || "school time"}</span>
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          {view === "month" ? (
          <Card>
            <div className="card-head" style={{ flexWrap: "wrap", gap: 10 }}>
              <div className="row">
                <Link href={monthLink(prev)} className="icon-btn" aria-label="Previous month"><Icon name="chevron-left" /></Link>
                <h2 style={{ fontSize: 17, minWidth: 180, textAlign: "center" }}>{MONTHS[monthIndex]} {year}</h2>
                <Link href={monthLink(next)} className="icon-btn" aria-label="Next month"><Icon name="chevron-right" /></Link>
              </div>
              <div className="row" style={{ gap: 10 }}>
                <span className="tiny muted"><span className="dot" style={{ background: "var(--blue)" }} /> School</span>
                <span className="tiny muted"><span className="dot" style={{ background: "#d97706" }} /> Class</span>
                <span className="tiny muted"><span className="dot" style={{ background: "var(--green)" }} /> Deadline</span>
              </div>
            </div>
            <div className="card-body" style={{ padding: 12 }}>
              <div className="cal" role="grid" aria-label="Month calendar">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <div key={d} className="cal-head">{d}</div>)}
                {days.map((day) => {
                  const inMonth = day.getMonth() === monthIndex;
                  const isToday = keyOf(day) === keyOf(now);
                  const items = byDay.get(keyOf(day)) || [];
                  return (
                    <div key={day.toISOString()} className={`cal-day ${inMonth ? "" : "out"} ${isToday ? "today" : ""}`} role="gridcell">
                      <div className="cal-num">{monthIndex !== day.getMonth() && day.getDate() === 1 ? `${MONTHS[day.getMonth()].slice(0, 3)} 1` : day.getDate()}</div>
                      <span className="cal-mobile-dot" style={{ display: items.length ? undefined : "none" }} />
                      {items.slice(0, 2).map((it, i) => (
                        <Link key={i} href={it.href} className={`cal-event ${it.tone}`} title={it.label}>{it.label}</Link>
                      ))}
                      {items.length > 2 ? <span className="tiny muted">+{items.length - 2} more</span> : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </Card>
          ) : (
            <Card>
              <CardHeader title="Agenda" subtitle="Events and deadlines for the next 60 days" />
              {agendaGroups.size ? (
                <div className="list">
                  {[...agendaGroups.entries()].map(([key, items]) => (
                    <div key={key} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div style={{ width: 52, flex: "none", textAlign: "center", background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: "4px 0" }}>
                        <div className="tiny muted">{new Date(`${key}T12:00:00`).toLocaleDateString("en-US", { month: "short" })}</div>
                        <div style={{ fontWeight: 700 }}>{new Date(`${key}T12:00:00`).getDate()}</div>
                        <div className="tiny muted">{new Date(`${key}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" })}</div>
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {items.map((item) => (
                          <div key={item.key} className="row-between small" style={{ padding: "3px 0", gap: 8 }}>
                            <Link href={item.href} className="truncate" style={{ color: "var(--text)" }}>{item.label}</Link>
                            <span className="row" style={{ gap: 6, flex: "none" }}>
                              <Badge>{item.kind}</Badge>
                              {item.ics ? <a className="btn-link tiny" href={item.ics} aria-label={`Download ${item.label}`}><Icon name="download" size={11} /> .ics</a> : null}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : <p className="small muted" style={{ padding: 14, margin: 0 }}>No events or deadlines match this filter.</p>}
            </Card>
          )}

          <Card>
            <CardHeader title="Coming up" subtitle="Next scheduled activities" />
            <div className="list">
              {upcoming.length ? upcoming.map((e) => (
                <Link key={`${e.id}-${e.starts_at}`} href={eventHref(e)} className="list-item" style={{ textDecoration: "none", color: "inherit" }}>
                  <div style={{ width: 44, flex: "none", textAlign: "center", background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: "4px 0" }}>
                    <div className="tiny muted">{new Date(e.starts_at).toLocaleDateString("en-US", { month: "short" })}</div>
                    <div style={{ fontWeight: 700 }}>{new Date(e.starts_at).getDate()}</div>
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="title truncate">{e.title}</div>
                    <div className="sub">{formatDateTime(e.starts_at)} · {e.class_name || "Whole school"} · {e.location || "Online"}</div>
                  </div>
                  <Badge tone={e.type === "meeting" ? "green" : e.class_id ? "amber" : "blue"}>{e.type === "meeting" ? "Meeting" : e.class_id ? "Class" : "School"}</Badge>
                </Link>
              )) : <p className="small muted" style={{ padding: 14, margin: 0 }}>No upcoming events this month.</p>}
            </div>
          </Card>
        </div>

        <div className="stack">
          {canCreate ? (
            <Card>
              <CardHeader title="Add an event" subtitle={isSchoolAdmin(user) ? "Whole-school or class event." : "Class event for a class you teach."} />
              <form action={createEvent}>
                <input type="hidden" name="return_to" value="/calendar" />
                <div className="card-body">
                  <Field label="Title" htmlFor="title" required><input id="title" name="title" required /></Field>
                  <Field label="Class" htmlFor="class_id">
                    <select id="class_id" name="class_id" defaultValue="">
                      <option value="">{isSchoolAdmin(user) ? "Whole school" : "Select a class"}</option>
                      {classes.filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Starts" htmlFor="starts_at" required><input id="starts_at" name="starts_at" type="datetime-local" required /></Field>
                  <Field label="Ends" htmlFor="ends_at"><input id="ends_at" name="ends_at" type="datetime-local" /></Field>
                  <Field label="Location" htmlFor="location"><input id="location" name="location" placeholder="Main Hall or Online" /></Field>
                  <Field label="Details" htmlFor="description"><textarea id="description" name="description" rows={3} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create event</button>
                </div>
              </form>
            </Card>
          ) : null}
          {savedViews.length ? (
            <Card>
              <CardHeader title="Saved views" subtitle="Reusable filters, including views shared with you." />
              <div className="list">
                {savedViews.map((item) => (
                  <div key={item.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="calendar" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row-between" style={{ gap: 6 }}>
                        <Link href={savedViewHref(item)} className="title truncate" style={{ color: "var(--text)" }}>{item.title}</Link>
                        <Badge>{item.owner_id === user.id ? item.visibility : "shared"}</Badge>
                      </div>
                      <div className="sub">{item.meta.month || "Current month"} · {item.meta.view || "month"} · {item.meta.type || "all"}{item.meta.q ? ` · ${item.meta.q}` : ""}</div>
                      {item.owner_id === user.id ? (
                        <details style={{ marginTop: 6 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Manage view</summary>
                          <form action={shareCalendarViewAction} className="row wrap" style={{ gap: 5, marginTop: 6 }}>
                            <input type="hidden" name="view_id" value={item.id} />
                            <input name="email" type="email" placeholder="name@school.edu" aria-label={`Share ${item.title}`} required style={{ minWidth: 180 }} />
                            <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                          </form>
                          <form action={deleteCalendarViewAction} style={{ marginTop: 5 }}>
                            <input type="hidden" name="view_id" value={item.id} />
                            <button className="btn btn-sm btn-ghost" type="submit"><Icon name="trash" /> Archive view</button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Save this view" subtitle="Keep the current month, filters and search ready for later." />
            <form action={saveCalendarViewAction}>
              <div className="card-body stack-sm">
                <input type="hidden" name="month" value={requested} />
                <input type="hidden" name="view" value={view} />
                <input type="hidden" name="type" value={typeFilter} />
                <input type="hidden" name="class_id" value={classFilter} />
                <input type="hidden" name="q" value={query} />
                <Field label="View name" htmlFor="view-name" required><input id="view-name" name="name" placeholder="e.g. My class deadlines" required maxLength={90} /></Field>
                {isStaff(user) ? (
                  <Field label="Who can see it" htmlFor="view-visibility">
                    <select id="view-visibility" name="visibility" defaultValue="private">
                      <option value="private">Private to me</option>
                      <option value="school">Shareable with my school</option>
                    </select>
                  </Field>
                ) : null}
                <button className="btn btn-sm" type="submit"><Icon name="save" /> Save calendar view</button>
                <p className="hint">A view stores filters only, not event data. Sharing a view notifies the selected person.</p>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Calendar sources" />
            <div className="card-body small stack-sm">
              <div className="row-between"><span>School events</span><Badge tone="green">Included</Badge></div>
              <div className="row-between"><span>Class events</span><Badge tone="green">Included</Badge></div>
              <div className="row-between"><span>Assignment deadlines</span><Badge tone="green">Included</Badge></div>
              <div className="row-between"><span>Google Calendar sync</span><Badge>Not connected</Badge></div>
              <p className="tiny muted">Use the .ics export to add these dates to an external calendar. Sync requires a connected calendar account.</p>
              <Link href="/api/calendar/ics" className="btn btn-sm"><Icon name="download" /> Download calendar</Link>
            </div>
          </Card>
          <Card>
            <CardHeader title="Legend" />
            <div className="card-body small stack-sm">
              <div className="row"><span className="dot" style={{ background: "var(--blue)" }} /> School-wide event</div>
              <div className="row"><span className="dot" style={{ background: "#d97706" }} /> Class event</div>
              <div className="row"><span className="dot" style={{ background: "var(--green)" }} /> Meeting or assignment deadline</div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
