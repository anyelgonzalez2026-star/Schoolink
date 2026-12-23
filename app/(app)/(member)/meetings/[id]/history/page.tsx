import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { formatDateTime, timeAgo } from "@/lib/utils";
import {
  getAttendance,
  getBreakouts,
  getMeetingSettings,
  isMeetingHost,
  parseJson,
} from "@/lib/meetings";
import { Avatar, Badge, Card, CardHeader, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Meeting history" };

type EventRow = {
  id: string; school_id: string; class_id: string | null; title: string; description: string | null;
  starts_at: string; ends_at: string | null; location: string | null; audience: string; type: string;
  created_by: string | null; created_at: string; host_name: string | null; class_name: string | null;
};
type NoteRow = { id: string; subtitle: string | null; body: string | null; updated_at: string; owner_id: string };
type DecisionRow = { action: string; actor_name: string | null; created_at: string; target: string };
type WorkspaceRow = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string };

export default async function MeetingHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const event = user.school_id && user.role !== "district_admin"
    ? await one<EventRow>(
      `SELECT e.*, u.name AS host_name, c.name AS class_name FROM events e
       LEFT JOIN users u ON u.id = e.created_by LEFT JOIN classes c ON c.id = e.class_id
       WHERE e.id = ? AND e.type = 'meeting' AND e.school_id = ?`,
      id, user.school_id
    )
    : undefined;
  if (!event || !isMeetingHost(user, event)) notFound();

  const settings = await getMeetingSettings(event.id);
  const attendance = await getAttendance(event.id);
  const breakouts = await getBreakouts(event.id);
  const notes = await all<NoteRow>(
    "SELECT id, subtitle, body, updated_at, owner_id FROM records WHERE app = 'meeting-note' AND title = ? ORDER BY updated_at ASC",
    event.id
  );
  const [agenda, coordination, workspaceDecisions, workspaceActions] = await Promise.all([
    all<WorkspaceRow>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? AND status = 'active'",
      event.id, event.school_id
    ),
    all<WorkspaceRow>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      event.id, event.school_id
    ),
    all<WorkspaceRow>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_decision' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      event.id, event.school_id
    ),
    all<WorkspaceRow>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_action' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      event.id, event.school_id
    ),
  ]);
  const chatCount = await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'meeting-chat' AND title = ?", event.id
  );
  const pending = await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'meeting_participant' AND title = ? AND status = 'waiting'", event.id
  );
  const decisions = await all<DecisionRow>(
    `SELECT l.action, l.created_at, l.target, u.name AS actor_name FROM audit_logs l
     LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.school_id = ? AND (l.target = ? OR l.target IN (
       SELECT id FROM records WHERE app = 'meeting_participant' AND title = ?
       UNION SELECT id FROM records WHERE app = 'meeting_settings' AND title = ?
       UNION SELECT id FROM records WHERE app = 'breakout_room' AND title = ?
       UNION SELECT id FROM records WHERE app IN ('meeting_agenda','meeting_coordination','meeting_decision','meeting_action') AND meta::jsonb ->> 'meeting_id' = ?
     )) AND l.action LIKE 'meeting.%'
     ORDER BY l.created_at DESC LIMIT 60`,
    event.school_id, event.id, event.id, event.id, event.id, event.id
  );
  const ended = event.ends_at && new Date(event.ends_at).getTime() < Date.now();

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/meetings">Meetings</Link><Icon name="chevron-right" size={12} /><Link href={`/meetings/${event.id}`}>{event.title}</Link><Icon name="chevron-right" size={12} /><span>History</span></div>
      <PageHeader
        eyebrow="Host record"
        title="Meeting history"
        subtitle={`${event.title} · ${formatDateTime(event.starts_at)} · Host: ${event.host_name || "School staff"}`}
        actions={
          <div className="row wrap">
            <a className="btn btn-sm" href={`/api/meetings/${event.id}/history/export`}><Icon name="download" /> CSV</a>
            <a className="btn btn-sm" href={`/api/meetings/${event.id}/record/export`}><Icon name="download" /> Full record CSV</a>
            <Link className="btn btn-sm" href={`/meetings/${event.id}/workspace`}><Icon name="list" /> Workspace</Link>
            <Link className="btn btn-sm" href={`/meetings/${event.id}`}><Icon name="meetings" /> Open room</Link>
          </div>
        }
      />

      <div className="grid grid-4 mb-3">
        <Stat label="Attendance" value={attendance.length} hint="Saved join records" icon="directory" tone={attendance.length ? "green" : "blue"} />
        <Stat label="Shared notes" value={notes.length} hint="Written by participants" icon="notes" tone="blue" />
        <Stat label="Chat messages" value={Number(chatCount?.c || 0)} hint={settings.chat_enabled ? "Chat was enabled" : "Chat was disabled"} icon="comment" tone="purple" />
        <Stat label="Waiting" value={Number(pending?.c || 0)} hint={ended ? "Meeting has ended" : "Current room queue"} icon="clock" tone={Number(pending?.c || 0) ? "amber" : "green"} />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Attendance record" subtitle="Only this meeting's saved attendance is shown." action={<Badge tone={ended ? "default" : "green"}>{ended ? "Ended" : "Upcoming or live"}</Badge>} />
            {attendance.length ? (
              <TableWrap>
                <table className="data">
                  <thead><tr><th>Participant</th><th>Role</th><th>Joined</th></tr></thead>
                  <tbody>
                    {attendance.map((row) => {
                      const meta = parseJson<{ role?: string; joined_at?: string }>(row.meta, {});
                      return (
                        <tr key={row.id}>
                          <td><div className="row" style={{ gap: 8 }}><Avatar name={row.subtitle || "Participant"} size="sm" /><strong className="small">{row.subtitle || "Participant"}</strong></div></td>
                          <td className="small">{ROLE_LABELS[meta.role || ""] || String(meta.role || "participant").replace("_", " ")}</td>
                          <td className="small">{formatDateTime(meta.joined_at || row.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            ) : <div className="card-body"><Empty icon="directory" title="No attendance recorded" message="Nobody joined this meeting." /></div>}
          </Card>

          <Card>
            <CardHeader title="Coordination record" subtitle="Agenda, decisions and follow-up saved in the meeting workspace." />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Agenda items</span><Badge tone="blue">{agenda.length}</Badge></div>
              <div className="row-between"><span>Coordination items</span><Badge>{coordination.length}</Badge></div>
              <div className="row-between"><span>Decisions</span><Badge tone="purple">{workspaceDecisions.length}</Badge></div>
              <div className="row-between"><span>Open actions</span><Badge tone={workspaceActions.some((item) => item.status !== "done") ? "amber" : "green"}>{workspaceActions.filter((item) => item.status !== "done").length}</Badge></div>
              {agenda.length ? <><div className="divider" />{agenda.map((item) => <div key={item.id}><strong>{item.title}</strong><div className="tiny muted">{item.subtitle || "Host"}</div></div>)}</> : null}
              {workspaceDecisions.length ? <><div className="divider" />{workspaceDecisions.slice(0, 5).map((item) => <div key={item.id}><strong>{item.title}</strong><div className="tiny muted">{item.subtitle || "Host"} · {timeAgo(item.created_at)}</div></div>)}</> : null}
              {workspaceActions.length ? <><div className="divider" />{workspaceActions.slice(0, 5).map((item) => {
                const meta = parseJson<{ assignee_name?: string; due_at?: string }>(item.meta, {});
                return <div key={item.id} className="row-between"><span>{item.title}</span><span className="tiny muted">{meta.assignee_name || item.subtitle || "Unassigned"}{meta.due_at ? ` · ${String(meta.due_at).slice(0, 10)}` : ""} · {item.status}</span></div>;
              })}</> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Host decisions and safety events" subtitle="Waiting-room, settings, breakouts, chat moderation and join records." />
            {decisions.length ? (
              <div className="list">
                {decisions.map((entry, index) => (
                  <div key={`${entry.created_at}-${index}`} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name={entry.action.includes("deny") || entry.action.includes("remove") ? "lock" : "shield"} /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title tiny">{entry.action.replaceAll(".", " · ")}</div>
                      <div className="sub">{entry.actor_name || "System"} · {timeAgo(entry.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No meeting decisions recorded.</p></div>}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Meeting record" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Class</span><strong>{event.class_name || "Whole school"}</strong></div>
              <div className="row-between"><span>Starts</span><span>{formatDateTime(event.starts_at)}</span></div>
              <div className="row-between"><span>Ends</span><span>{event.ends_at ? formatDateTime(event.ends_at) : "—"}</span></div>
              <div className="row-between"><span>Waiting room</span><Badge>{settings.waiting_room ? "On" : "Off"}</Badge></div>
              <div className="row-between"><span>Chat</span><Badge>{settings.chat_enabled ? "On" : "Off"}</Badge></div>
              <div className="row-between"><span>Breakout rooms</span><Badge>{breakouts.length}</Badge></div>
              <div className="row-between"><span>Room lock</span><Badge>{settings.locked ? "Locked" : "Open"}</Badge></div>
              {event.description ? <><div className="divider" /><p style={{ margin: 0 }}>{event.description}</p></> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Shared notes" subtitle="Notes stay scoped to this meeting and school." />
            {notes.length ? (
              <div className="card-body stack-sm">
                {notes.map((note) => (
                  <div key={note.id} className="comment">
                    <Avatar name={note.subtitle || "Participant"} size="sm" />
                    <div style={{ minWidth: 0 }}>
                      <div className="small"><strong>{note.subtitle || "Participant"}</strong> <span className="tiny muted">· {timeAgo(note.updated_at)}</span></div>
                      <div className="small" style={{ whiteSpace: "pre-wrap" }}>{note.body}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No shared notes.</p></div>}
          </Card>

          <Card>
            <CardHeader title="History boundary" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Only the host or a school administrator can read this record. Other participants do not see the host history.</p>
              <p style={{ margin: 0 }}>The record keeps saved attendance, notes, settings and audit decisions. It does not contain recorded audio or video.</p>
              <p style={{ margin: 0 }}>Captions and transcripts are saved separately by their owner and are not included in this export.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
