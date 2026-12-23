import Link from "next/link";
import { requireUser, isSchoolAdmin, isStaff, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { createMeeting } from "@/app/actions/communication";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseMeetingSettings } from "@/lib/meetings";

export const metadata = { title: "Meetings" };

type MeetingRow = {
  id: string; title: string; description: string | null; starts_at: string; ends_at: string | null;
  class_id: string | null; audience: string; created_by: string | null; host_name: string | null; class_name: string | null;
};

async function canSee(user: Awaited<ReturnType<typeof requireUser>>, m: MeetingRow) {
  if (!user.school_id || user.role === "district_admin") return false;
  if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return true;
  if (m.class_id) return await canAccessClass(user, m.class_id);
  return m.audience === "school";
}

export default async function MeetingsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const rawRows = user.school_id
    ? await all<MeetingRow>(
      `SELECT e.id, e.title, e.description, e.starts_at, e.ends_at, e.class_id, e.audience, e.created_by,
        u.name AS host_name, c.name AS class_name
       FROM events e LEFT JOIN users u ON u.id = e.created_by LEFT JOIN classes c ON c.id = e.class_id
       WHERE e.type = 'meeting' AND e.school_id = ? ORDER BY e.starts_at ASC`,
      user.school_id
    )
    : [];
  const rows = (await Promise.all(rawRows.map(async (m) => ({ m, visible: await canSee(user, m) }))))
    .filter((entry) => entry.visible)
    .map((entry) => entry.m);
  const counts = new Map(
    (user.school_id
      ? await all<{ title: string; c: number }>("SELECT title, COUNT(*) as c FROM records WHERE app = 'meeting-attendance' AND school_id = ? GROUP BY title", user.school_id)
      : []).map((r) => [r.title, r.c])
  );
  const settingsByMeeting = new Map(
    (user.school_id
      ? await all<{ title: string; meta: string | null }>("SELECT title, meta FROM records WHERE app = 'meeting_settings' AND school_id = ?", user.school_id)
      : []).map((row) => [row.title, parseMeetingSettings(row.meta)])
  );
  const waitingByMeeting = new Map(
    (user.school_id
      ? await all<{ title: string; c: number }>("SELECT title, COUNT(*)::int AS c FROM records WHERE app = 'meeting_participant' AND school_id = ? AND status = 'waiting' GROUP BY title", user.school_id)
      : []).map((row) => [row.title, Number(row.c)])
  );
  const nowIso = new Date().toISOString();
  const upcoming = rows.filter((m) => (m.ends_at || m.starts_at) >= nowIso);
  const past = rows.filter((m) => (m.ends_at || m.starts_at) < nowIso).reverse();
  const classes = (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user));
  const canSchedule = isStaff(user);

  function meetingCard(m: MeetingRow, isPast = false) {
    const meetingSettings = settingsByMeeting.get(m.id);
    const waiting = waitingByMeeting.get(m.id) || 0;
    return (
      <Card key={m.id}>
        <div className="card-body">
          <div className="row" style={{ gap: 14, alignItems: "flex-start" }}>
            <div style={{ width: 58, flex: "none", textAlign: "center", background: "var(--blue-soft)", border: "1px solid var(--line)", borderRadius: 10, padding: "7px 0" }}>
              <div className="tiny muted" style={{ textTransform: "uppercase", letterSpacing: ".06em" }}>{new Date(m.starts_at).toLocaleDateString("en-US", { month: "short" })}</div>
              <div style={{ fontWeight: 700, fontSize: 21, lineHeight: 1.1 }}>{new Date(m.starts_at).getDate()}</div>
              <div className="tiny muted">{new Date(m.starts_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</div>
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row wrap" style={{ gap: 7 }}>
                <strong style={{ fontSize: 15 }}>{m.title}</strong>
                {m.class_id ? <Badge tone="blue">{m.class_name || "Class"}</Badge> : <Badge tone="purple">School</Badge>}
                {isPast ? <Badge>Past</Badge> : <Badge tone="green">Upcoming</Badge>}
                {meetingSettings?.locked ? <Badge tone="red"><Icon name="lock" size={11} /> Locked</Badge> : null}
                {meetingSettings?.waiting_room ? <Badge tone="amber">Waiting room</Badge> : null}
                {waiting ? <Badge tone="amber">{waiting} waiting</Badge> : null}
              </div>
              <div className="small muted" style={{ marginTop: 2 }}>{formatDateTime(m.starts_at)} – {m.ends_at ? new Date(m.ends_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "—"} · {m.host_name || "School staff"}</div>
              {m.description ? <p className="small" style={{ margin: "6px 0 0" }}>{m.description}</p> : null}
              <div className="row wrap" style={{ marginTop: 9, gap: 8 }}>
                <span className="tiny muted"><Icon name="directory" size={12} /> {counts.get(m.id) || 0} joined</span>
                <span className="tiny muted"><Icon name="screen" size={12} /> Online room</span>
              </div>
            </div>
            <Link href={`/meetings/${m.id}`} className="btn btn-primary btn-sm">{isPast ? "View room" : "Join room"}</Link>
            {(m.created_by === user.id || isSchoolAdmin(user)) ? <Link href={`/meetings/${m.id}/history`} className="btn btn-sm" title="Meeting history"><Icon name="activity" /> History</Link> : null}
            <a href={`/api/meetings/${m.id}/ics`} className="btn btn-sm" title="Download calendar file" aria-label={`Add ${m.title} to calendar`}><Icon name="calendar" /> Calendar</a>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Online rooms"
        title="Meetings"
        subtitle="Virtual classrooms, family conferences, and staff meetings with waiting-room controls, local media preview, chat, attendance, notes, breakouts, and saved captions."
        actions={<span className="badge badge-blue"><Icon name="meetings" size={12} /> {upcoming.length} upcoming</span>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="alert alert-warn mb-3">
        <Icon name="info" />
        <div><strong>Video scope:</strong> this deployment provides a local camera, microphone, and screen preview. Video and audio between participants need a WebRTC signalling and TURN media service, which is not configured. Waiting-room decisions, chat, notes, attendance, breakouts, and browser captions you choose to save are real. The app does not pretend that remote video is connected.</div>
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          <div className="row-between"><h2 style={{ fontSize: 15 }}>Upcoming meetings</h2><span className="badge">{upcoming.length}</span></div>
          {upcoming.length ? upcoming.map((m) => meetingCard(m)) : <Card><Empty icon="meetings" title="No upcoming meetings" message={canSchedule ? "Schedule a class meeting or family conference below." : "Your teachers have not scheduled a meeting yet."} /></Card>}
          <div className="row-between mt-2"><h2 style={{ fontSize: 15 }}>Past meetings</h2><span className="badge">{past.length}</span></div>
          {past.length ? past.slice(0, 8).map((m) => meetingCard(m, true)) : <Card><div className="card-body small muted">No past meetings.</div></Card>}
        </div>
        <div className="stack">
          {canSchedule ? (
            <Card>
              <CardHeader title="Schedule a meeting" subtitle="Everyone with access gets an in-app notification." />
              <form action={createMeeting}>
                <div className="card-body">
                  <Field label="Title" htmlFor="title" required><input id="title" name="title" required placeholder="e.g. Biology review session" /></Field>
                  <Field label="Class" htmlFor="class_id" hint={isSchoolAdmin(user) ? "Leave empty for a whole-school meeting." : "Choose a class you teach."}>
                    <select id="class_id" name="class_id" defaultValue="">
                      <option value="">{isSchoolAdmin(user) ? "Whole school" : "Select a class"}</option>
                      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Start" htmlFor="starts_at" required><input id="starts_at" name="starts_at" type="datetime-local" required /></Field>
                  <Field label="Duration (minutes)" htmlFor="duration"><select id="duration" name="duration" defaultValue="30"><option>20</option><option>30</option><option>45</option><option>60</option><option>90</option></select></Field>
                  <Field label="Agenda" htmlFor="description"><textarea id="description" name="description" rows={3} placeholder="What will the meeting cover?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="meetings" /> Schedule meeting</button>
                </div>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Meeting safety" />
            <div className="card-body small stack-sm">
              <div className="row" style={{ gap: 7 }}><Icon name="shield" size={14} /><span>Only verified school members can join.</span></div>
              <div className="row" style={{ gap: 7 }}><Icon name="lock" size={14} /><span>Waiting rooms are staff-controlled.</span></div>
              <div className="row" style={{ gap: 7 }}><Icon name="comment" size={14} /><span>Chat and notes stay with the school.</span></div>
              <div className="row" style={{ gap: 7 }}><Icon name="warning" size={14} /><span>Remote video is not enabled. Use a school-approved conferencing service where required.</span></div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
