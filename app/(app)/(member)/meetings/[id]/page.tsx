import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { saveMeetingNote } from "@/app/actions/communication";
import {
  cancelMeetingRequest,
  createBreakoutRoom,
  decideMeetingParticipant,
  deleteBreakoutRoom,
  removeMeetingParticipant,
  requestMeetingAccess,
  saveMeetingSettings,
} from "@/app/actions/meetings";
import { MeetingRoomChat } from "@/components/meetings/MeetingRoomChat";
import { MeetingStage } from "@/components/meetings/MeetingStage";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";
import {
  getAttendance,
  getBreakouts,
  getMeetingSettings,
  getParticipant,
  getPendingParticipants,
  isMeetingHost,
  parseJson,
  type BreakoutRow,
  type ParticipantRow,
} from "@/lib/meetings";

export const metadata = { title: "Meeting room" };

type EventRow = {
  id: string; school_id: string; class_id: string | null; title: string; description: string | null;
  starts_at: string; ends_at: string | null; location: string | null; audience: string; created_by: string | null;
  type: string; created_at: string; host_name: string | null; class_name: string | null;
};

type NoteRow = { id: string; subtitle: string | null; body: string | null; updated_at: string; owner_id: string };
type ChatRow = { id: string; body: string; created_at: string; owner_id: string; subtitle: string | null };

export default async function MeetingRoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ joined?: string; waiting?: string; error?: string; saved?: string; approved?: string; denied?: string; removed?: string; breakout?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const event = user.school_id && user.role !== "district_admin"
    ? await one<EventRow>(
      `SELECT e.*, u.name AS host_name, c.name AS class_name FROM events e
       LEFT JOIN users u ON u.id = e.created_by LEFT JOIN classes c ON c.id = e.class_id
       WHERE e.id = ? AND e.type = 'meeting' AND e.school_id = ?`,
      id, user.school_id
    )
    : undefined;
  if (!event) notFound();
  const meetingId = event.id;
  const meetingSchoolId = event.school_id;
  const staffView = ["admin", "principal", "counselor", "it_admin"].includes(user.role);
  const allowed = staffView || (event.class_id ? await canAccessClass(user, event.class_id) : event.audience === "school");
  if (!allowed) notFound();

  const settings = await getMeetingSettings(meetingId);
  const attendance = await getAttendance(meetingId);
  const myAttendance = attendance.find((row) => row.owner_id === user.id);
  const participant = await getParticipant(meetingId, user.id);
  const pending = await getPendingParticipants(meetingId);
  const breakouts = await getBreakouts(meetingId);
  const notes = await all<NoteRow>(
    "SELECT id, subtitle, body, updated_at, owner_id FROM records WHERE app = 'meeting-note' AND title = ? ORDER BY updated_at DESC",
    meetingId
  );
  const chat = settings.chat_enabled
    ? (await all<ChatRow>(
      "SELECT id, body, created_at, owner_id, subtitle FROM records WHERE app = 'meeting-chat' AND title = ? AND status <> 'archived' ORDER BY created_at ASC LIMIT 200",
      meetingId
    )).map((message) => ({ ...message, name: message.subtitle || "Participant" }))
    : [];
  const transcript = await one<{ body: string | null; updated_at: string }>(
    "SELECT body, updated_at FROM records WHERE app = 'meeting_transcript' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  const latestSafety = await one<{ body: string | null; updated_at: string }>(
    "SELECT body, updated_at FROM records WHERE app = 'meeting_safety' AND title = ? ORDER BY updated_at DESC LIMIT 1",
    meetingId
  );
  const safety = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT l.action, u.name AS actor_name, l.created_at FROM audit_logs l
     LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.school_id = ? AND (l.target = ? OR l.target IN (
       SELECT id FROM records WHERE app = 'meeting_participant' AND title = ?
       UNION SELECT id FROM records WHERE app = 'meeting_settings' AND title = ?
       UNION SELECT id FROM records WHERE app = 'breakout_room' AND title = ?
     ))
     ORDER BY l.created_at DESC LIMIT 12`,
    meetingSchoolId, meetingId, meetingId, meetingId, meetingId
  );
  const host = isMeetingHost(user, event);
  const joined = !!myAttendance;
  const waiting = participant?.status === "waiting";
  const denied = participant?.status === "denied" || participant?.status === "removed";
  const ends = event.ends_at ? new Date(event.ends_at) : null;

  function participantName(ownerId: string): string {
    return attendance.find((row) => row.owner_id === ownerId)?.subtitle || "Participant";
  }

  function pendingCard() {
    if (!host) return null;
    return (
      <Card id="host">
        <CardHeader
          title="Waiting room requests"
          subtitle={pending.length ? `${pending.length} waiting for your decision` : "Nobody is waiting."}
          action={<Badge tone={pending.length ? "amber" : "green"}>{pending.length}</Badge>}
        />
        <div className="list">
          {pending.length ? pending.map((request: ParticipantRow) => {
            const meta = parseJson<{ role?: string }>(request.meta, {});
            return (
              <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <Avatar name={request.subtitle || "Participant"} size="sm" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title">{request.subtitle || "Participant"}</div>
                  <div className="sub">{String(meta.role || "member").replace("_", " ")} · waiting {timeAgo(request.created_at)}</div>
                  <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                    <form action={decideMeetingParticipant}>
                      <input type="hidden" name="meeting_id" value={meetingId} />
                      <input type="hidden" name="participant_id" value={request.id} />
                      <input type="hidden" name="decision" value="approved" />
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Admit</button>
                    </form>
                    <form action={decideMeetingParticipant}>
                      <input type="hidden" name="meeting_id" value={meetingId} />
                      <input type="hidden" name="participant_id" value={request.id} />
                      <input type="hidden" name="decision" value="denied" />
                      <button className="btn btn-sm" type="submit">Decline</button>
                    </form>
                  </div>
                </div>
              </div>
            );
          }) : <Empty icon="users" title="No join requests" message="People who need admission appear here while the waiting room is on." />}
        </div>
      </Card>
    );
  }

  function hostSettingsCard() {
    if (!host) return null;
    return (
      <Card>
        <CardHeader title="Host controls" subtitle="These settings are saved and enforced by the server." />
        <form action={saveMeetingSettings}>
          <input type="hidden" name="meeting_id" value={meetingId} />
          <div className="card-body stack-sm">
            <label className="check"><input type="checkbox" name="waiting_room" defaultChecked={settings.waiting_room} /> Waiting room — admit people manually</label>
            <label className="check"><input type="checkbox" name="mute_on_entry" defaultChecked={settings.mute_on_entry} /> Ask participants to mute on entry</label>
            <label className="check"><input type="checkbox" name="locked" defaultChecked={settings.locked} /> Lock the room to new join requests</label>
            <label className="check"><input type="checkbox" name="chat_enabled" defaultChecked={settings.chat_enabled} /> Allow meeting chat</label>
            <label className="check"><input type="checkbox" name="captions_enabled" defaultChecked={settings.captions_enabled} /> Allow browser captions and transcript saving</label>
            <div className="alert alert-info tiny">
              <Icon name="info" /> Locking blocks new requests but does not remove people already in the room. Captions are local browser speech recognition; the school does not receive audio.
            </div>
            <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save host controls</button>
          </div>
        </form>
      </Card>
    );
  }

  function breakoutCard() {
    return (
      <Card id="breakouts">
        <CardHeader title="Breakout rooms" subtitle={`${breakouts.length} room${breakouts.length === 1 ? "" : "s"} · assignments are saved`} />
        <div className="card-body stack-sm">
          {breakouts.length ? breakouts.map((room: BreakoutRow) => {
            const meta = parseJson<{ members?: string[] }>(room.meta, {});
            const members = (meta.members || []).map(participantName);
            const mine = (meta.members || []).includes(user.id);
            return (
              <div key={room.id} className="card card-pad" style={{ boxShadow: "none", borderColor: mine ? "var(--blue)" : undefined }}>
                <div className="row-between">
                  <strong className="small">{room.subtitle || "Breakout room"}{mine ? " · You are assigned" : ""}</strong>
                  {host ? (
                    <form action={deleteBreakoutRoom}>
                      <input type="hidden" name="meeting_id" value={meetingId} />
                      <input type="hidden" name="breakout_id" value={room.id} />
                      <button className="btn-link" type="submit" style={{ color: "var(--red)", fontSize: 11 }}>remove</button>
                    </form>
                  ) : null}
                </div>
                <div className="tiny muted">{members.length ? members.join(", ") : "No members assigned"}</div>
              </div>
            );
          }) : <p className="small muted" style={{ margin: 0 }}>No breakout rooms yet.</p>}

          {host ? (
            <>
              <div className="divider" />
              <form action={createBreakoutRoom} className="stack-sm">
                <input type="hidden" name="meeting_id" value={meetingId} />
                <Field label="Room name" htmlFor="breakout_name" required>
                  <input id="breakout_name" name="name" required maxLength={100} placeholder="e.g. Group A — discussion" />
                </Field>
                <div className="field">
                  <span className="label">Assign participants</span>
                  {attendance.length ? (
                    <div className="grid grid-2" style={{ gap: 3 }}>
                      {attendance.map((row) => (
                        <label key={row.id} className="check">
                          <input type="checkbox" name="members" value={row.owner_id} /> {row.subtitle || "Participant"}{row.owner_id === user.id ? " (you)" : ""}
                        </label>
                      ))}
                    </div>
                  ) : <p className="small muted">Join the room before assigning breakout groups.</p>}
                </div>
                <button className="btn btn-sm" type="submit"><Icon name="users" /> Create breakout room</button>
              </form>
            </>
          ) : null}
        </div>
      </Card>
    );
  }

  function attendanceCard() {
    return (
      <Card>
        <CardHeader title="Attendance" subtitle={`${attendance.length} joined`} />
        <div className="list">
          {attendance.length ? attendance.map((row) => (
            <div key={row.id} className="list-item" style={{ alignItems: "center" }}>
              <Avatar name={row.subtitle || "Participant"} size="sm" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="title">{row.subtitle || "Participant"}{row.owner_id === user.id ? " (you)" : ""}</div>
                <div className="sub">{String(parseJson<{ role?: string }>(row.meta, {}).role || "participant").replace("_", " ")} · {timeAgo(row.created_at)}</div>
              </div>
              {host && row.owner_id !== user.id ? (
                <form action={removeMeetingParticipant}>
                  <input type="hidden" name="meeting_id" value={meetingId} />
                  <input type="hidden" name="participant_id" value={row.id} />
                  <button className="btn-link" type="submit" style={{ color: "var(--red)", fontSize: 11 }}>remove</button>
                </form>
              ) : null}
            </div>
          )) : <Empty title="No attendance yet" icon="attendance" message="Joining records attendance." />}
        </div>
      </Card>
    );
  }

  function safetyCard() {
    return (
      <Card>
        <CardHeader title="Meeting safety" subtitle="Server-enforced controls and recent decisions." />
        <div className="card-body stack-sm small">
          <div className="row-between"><span>Waiting room</span><Badge tone={settings.waiting_room ? "green" : "default"}>{settings.waiting_room ? "On" : "Off"}</Badge></div>
          <div className="row-between"><span>Room lock</span><Badge tone={settings.locked ? "red" : "green"}>{settings.locked ? "Locked" : "Open"}</Badge></div>
          <div className="row-between"><span>Chat</span><Badge tone={settings.chat_enabled ? "green" : "default"}>{settings.chat_enabled ? "On" : "Off"}</Badge></div>
          <div className="row-between"><span>Captions</span><Badge tone={settings.captions_enabled ? "green" : "default"}>{settings.captions_enabled ? "Allowed" : "Off"}</Badge></div>
          {latestSafety?.body ? <div className="tiny muted">Latest change: {latestSafety.body}</div> : null}
          <div className="divider" />
          {safety.length ? safety.map((entry, index) => (
            <div key={`${entry.created_at}-${index}`} className="tiny">
              <strong>{entry.action.replace("meeting.", "")}</strong> · {entry.actor_name || "System"} · {timeAgo(entry.created_at)}
            </div>
          )) : <p className="tiny muted" style={{ margin: 0 }}>No safety decisions logged yet.</p>}
        </div>
      </Card>
    );
  }

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/meetings">Meetings</Link><Icon name="chevron-right" size={12} /><span>{event.title}</span></div>
      <PageHeader
        eyebrow={event.class_name || "School meeting"}
        title={event.title}
        subtitle={`${formatDateTime(event.starts_at)}${ends ? ` – ${ends.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""} · Host: ${event.host_name || "School staff"}`}
        actions={
          <div className="row wrap">
            <a href={`/api/meetings/${meetingId}/ics`} className="btn btn-sm"><Icon name="calendar" /> Add to calendar</a>
            <Link href={`/meetings/${meetingId}/workspace`} className="btn btn-sm"><Icon name="list" /> Workspace</Link>
            <Link href={`/meetings/${meetingId}/controls`} className="btn btn-sm"><Icon name="settings" /> Controls</Link>
            {host ? <Link href={`/meetings/${meetingId}/history`} className="btn btn-sm"><Icon name="activity" /> History</Link> : null}
            {joined ? <Link href="/meetings" className="btn">Leave room</Link> : <Badge tone={settings.locked ? "red" : waiting ? "amber" : "blue"}>{settings.locked ? "Locked" : waiting ? "Waiting room" : "Not joined"}</Badge>}
          </div>
        }
      />
      <div className="alert alert-warn mb-3">
        <Icon name="info" />
        <div><strong>Local media only.</strong> Participant-to-participant video, audio, and screen sharing need a WebRTC signalling and TURN media service, which is not configured. Camera, microphone, and screen previews stay on this device. Chat, notes, attendance, waiting-room decisions, breakouts, and transcripts you choose to save are real.</div>
      </div>
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Host controls saved.</Alert></div> : null}
      {query.approved ? <div className="mb-2"><Alert tone="success">Participant admitted. Attendance was recorded.</Alert></div> : null}
      {query.denied ? <div className="mb-2"><Alert tone="success">Join request declined and the requester was notified.</Alert></div> : null}
      {query.removed ? <div className="mb-2"><Alert tone="success">Participant removed from the room.</Alert></div> : null}
      {query.breakout ? <div className="mb-2"><Alert tone="success">Breakout assignment updated.</Alert></div> : null}

      {!joined ? (
        <div className="grid grid-wide">
          <div className="stack">
            {waiting ? (
              <Card>
                <CardHeader title="Waiting for the host" subtitle="Your request is saved. The host must admit you." action={<Badge tone="amber">Waiting</Badge>} />
                <div className="card-body">
                  <div className="row wrap mb-2" style={{ gap: 8 }}>
                    <Badge tone="blue">{attendance.length} in the room</Badge>
                    <Badge>{event.audience === "school" ? "Whole school" : "Class meeting"}</Badge>
                  </div>
                  {event.description ? <p className="small">{event.description}</p> : null}
                  <p className="small muted">The host was notified. This page does not join you until they admit you.</p>
                  <form action={cancelMeetingRequest}>
                    <input type="hidden" name="meeting_id" value={meetingId} />
                    <button className="btn btn-sm" type="submit">Cancel request</button>
                  </form>
                </div>
              </Card>
            ) : denied ? (
              <Card>
                <CardHeader title="Access was not granted" subtitle="The host declined or removed this participant." action={<Badge tone="red">Not admitted</Badge>} />
                <div className="card-body">
                  <p className="small muted">You can ask again if the host changes the room settings.</p>
                  <form action={requestMeetingAccess}>
                    <input type="hidden" name="meeting_id" value={meetingId} />
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Ask to join again</button>
                  </form>
                </div>
              </Card>
            ) : (
              <Card>
                <CardHeader
                  title={settings.locked ? "This room is locked" : "Waiting room"}
                  subtitle={settings.locked ? "The host is not accepting new join requests." : host ? "You are the host. Join to open the room." : settings.waiting_room ? "The host decides when you enter." : "The host allows direct entry."}
                />
                <div className="card-body">
                  <div className="row wrap mb-2" style={{ gap: 8 }}>
                    <Badge tone={settings.locked ? "red" : "green"}>{settings.locked ? "Locked" : "Room ready"}</Badge>
                    <Badge tone="blue">{attendance.length} joined</Badge>
                    <Badge>{event.audience === "school" ? "Whole school" : "Class meeting"}</Badge>
                  </div>
                  {event.description ? <p className="small">{event.description}</p> : null}
                  <div className="alert alert-info mb-2">
                    Joining records attendance. {settings.waiting_room && !host ? "The host must admit you first." : "Your camera remains off until you start the local preview."}
                  </div>
                  {!settings.locked || host ? (
                    <form action={requestMeetingAccess}>
                      <input type="hidden" name="meeting_id" value={meetingId} />
                      <button className="btn btn-primary btn-lg" type="submit"><Icon name="meetings" /> {settings.waiting_room && !host ? "Ask to join" : "Join meeting"}</button>
                    </form>
                  ) : <p className="small muted">Ask the host to unlock the room.</p>}
                </div>
              </Card>
            )}
            {pendingCard()}
          </div>
          <div className="stack">
            {hostSettingsCard()}
            {breakoutCard()}
            {safetyCard()}
          </div>
        </div>
      ) : (
        <div className="grid grid-wide">
          <div className="stack">
            <div className="row-between">
              <Badge tone="green"><span className="dot" style={{ background: "#22c55e" }} /> In room · attendance saved</Badge>
              <span className="small muted"><Icon name="directory" size={13} /> {attendance.length} joined</span>
            </div>
            <MeetingStage meetingId={meetingId} muteOnEntry={settings.mute_on_entry} captionsEnabled={settings.captions_enabled} />
            {settings.chat_enabled ? (
              <MeetingRoomChat meetingId={meetingId} initial={chat} currentUserId={user.id} canModerate={host} />
            ) : (
              <Card><div className="card-body small muted"><Icon name="lock" size={13} /> The host turned off meeting chat.</div></Card>
            )}
            <Card id="notes">
              <CardHeader title="Shared meeting notes" subtitle="Everyone with meeting access can add a note. Notes are saved with the meeting." />
              <div className="card-body">
                <form action={saveMeetingNote}>
                  <input type="hidden" name="meeting_id" value={meetingId} />
                  <Field label={`Your note (${user.name})`} htmlFor="body" hint="You can edit your own note at any time.">
                    <textarea id="body" name="body" rows={4} placeholder="Key points, decisions, next steps…" defaultValue={notes.find((note) => note.owner_id === user.id)?.body || ""} maxLength={6000} />
                  </Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save note</button>
                </form>
                <div className="divider" />
                <div className="stack-sm">
                  {notes.length ? notes.map((note) => (
                    <div key={note.id} className="comment">
                      <Avatar name={note.subtitle || "Participant"} size="sm" />
                      <div style={{ minWidth: 0 }}>
                        <div className="small"><strong>{note.subtitle || "Participant"}</strong> <span className="tiny muted">· {timeAgo(note.updated_at)}</span></div>
                        <div className="small" style={{ whiteSpace: "pre-wrap" }}>{note.body}</div>
                      </div>
                    </div>
                  )) : <p className="small muted">No notes yet.</p>}
                </div>
              </div>
            </Card>
            {transcript?.body ? (
              <Card>
                <CardHeader title="Your saved transcript" subtitle={`Saved ${timeAgo(transcript.updated_at)} from browser captions`} />
                <div className="card-body">
                  <div className="small" style={{ whiteSpace: "pre-wrap", maxHeight: 220, overflowY: "auto" }}>{transcript.body}</div>
                </div>
              </Card>
            ) : null}
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Meeting details" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Date</span><strong>{formatDateTime(event.starts_at)}</strong></div>
                <div className="row-between"><span>Host</span><span>{event.host_name || "School staff"}</span></div>
                <div className="row-between"><span>Class</span><span>{event.class_name || "Whole school"}</span></div>
                <div className="row-between"><span>Room</span><span>{event.location || "Schoolink Meetings"}</span></div>
                <div className="row-between"><span>Your role</span><span>{ROLE_LABELS[user.role]}</span></div>
                <div className="row-between"><span>Attendance</span><Badge tone="green">Recorded</Badge></div>
                {event.description ? <><div className="divider" /><p style={{ margin: 0 }}>{event.description}</p></> : null}
              </div>
            </Card>
            {pendingCard()}
            {hostSettingsCard()}
            {breakoutCard()}
            {attendanceCard()}
            {safetyCard()}
          </div>
        </div>
      )}
    </div>
  );
}
