import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  archiveMeetingChatMessage,
  clearRaisedHands,
  closeSafetyIncident,
  editMeetingChatMessage,
  notifyMeetingMinutes,
  notifySafetyIncident,
  pinMeetingChatMessage,
  pinMeetingMinutes,
  reviewMeetingChat,
  reviewMeetingMinutes,
  reviewMeetingSafetySettings,
  reviewSafetyIncident,
  saveBreakoutDetails,
  saveMeetingMinutes,
  saveParticipantControl,
  saveSafetyIncident,
  shareMeetingMinutes,
  shareSafetyIncident,
} from "@/app/actions/meetings-extra2";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";
import {
  getAttendance,
  getBreakouts,
  getMeetingSettings,
  isMeetingHost,
  meetingAccess,
  parseJson,
} from "@/lib/meetings";

export const metadata = { title: "Meeting controls" };

type RecordRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};
type AttendanceRow = { id: string; owner_id: string; subtitle: string | null; meta: string | null; created_at: string };

export default async function MeetingControlsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const meeting = await meetingAccess(user, id);
  if (!meeting) notFound();
  const host = isMeetingHost(user, meeting);
  const q = (query.q || "").toLowerCase();
  const settings = await getMeetingSettings(id);
  const attendance = await getAttendance(id);

  const controls = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting_control' AND title = ? ORDER BY subtitle",
    id
  );
  const controlByUser = new Map(controls.map((row) => [row.owner_id, row]));
  const breakouts = await getBreakouts(id);
  const chat = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting-chat' AND title = ? AND status <> 'archived' ORDER BY created_at DESC LIMIT 100",
    id
  );
  const archivedChat = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting-chat' AND title = ? AND status = 'archived' ORDER BY updated_at DESC LIMIT 30",
    id
  );
  const chatReview = await one<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting_chat_review' AND title = ? ORDER BY updated_at DESC LIMIT 1",
    id
  );
  const minutes = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting_minutes' AND title = ? ORDER BY updated_at DESC",
    id
  );
  const visibleMinutes = host
    ? minutes
    : minutes.filter((row) => {
      const meta = parseJson<{ shared_with?: string[] }>(row.meta, {});
      return row.status !== "draft" && (meta.shared_with || []).includes(user.id);
    });
  const safety = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting_safety_incident' AND meta::jsonb->>'meeting_id' = ? AND school_id = ? ORDER BY created_at DESC",
    id, meeting.school_id
  );
  const safetyReview = await one<RecordRow>(
    "SELECT * FROM records WHERE app = 'meeting_safety_review' AND title = ? ORDER BY updated_at DESC LIMIT 1",
    id
  );
  const audit = host
    ? await all<{ action: string; actor_name: string | null; created_at: string; target: string }>(
      `SELECT l.action, u.name AS actor_name, l.created_at, l.target FROM audit_logs l
       LEFT JOIN users u ON u.id = l.actor_id
       WHERE l.school_id = ? AND (l.target = ? OR l.action LIKE 'meeting.control.%' OR l.action LIKE 'meeting.chat.%'
         OR l.action LIKE 'meeting.minutes.%' OR l.action LIKE 'meeting.safety.%' OR l.action LIKE 'meeting.breakout.%')
       ORDER BY l.created_at DESC LIMIT 40`,
      meeting.school_id, id
    )
    : [];
  const searchMatch = (text: (string | null)[]) => !q || text.some((value) => (value || "").toLowerCase().includes(q));
  const filteredParticipants = attendance.filter((row) => searchMatch([row.subtitle]));
  const filteredChat = chat.filter((row) => searchMatch([row.body, row.subtitle]));
  const filteredMinutes = visibleMinutes.filter((row) => searchMatch([row.subtitle, row.body]));
  const filteredSafety = safety.filter((row) => searchMatch([row.title, row.body, row.subtitle]));
  const filteredBreakouts = breakouts.filter((row) => searchMatch([row.subtitle, row.body]));
  const myControl = controlByUser.get(user.id);
  const myControlMeta = parseJson<{ muted?: boolean; hand_raised?: boolean; room_role?: string }>(myControl?.meta, {});
  const nameById = new Map(attendance.map((row) => [row.owner_id, row.subtitle || "Participant"]));

  function participantCard(row: AttendanceRow) {
    const control = controlByUser.get(row.owner_id);
    const meta = parseJson<{ muted?: boolean; hand_raised?: boolean; room_role?: string; review_note?: string }>(control?.meta, {});
    return (
      <div key={row.id} className="card card-pad" style={{ boxShadow: "none" }}>
        <div className="row-between" style={{ alignItems: "flex-start", gap: 8 }}>
          <div className="row" style={{ gap: 8, minWidth: 0 }}>
            <Avatar name={row.subtitle || "Participant"} size="sm" />
            <div style={{ minWidth: 0 }}>
              <strong className="small">{row.subtitle || "Participant"}{row.owner_id === user.id ? " (you)" : ""}</strong>
              <div className="tiny muted">
                {meta.room_role === "cohost" ? "Co-host" : "Participant"}
                {meta.muted ? " · muted" : ""}
                {meta.hand_raised ? " · hand raised" : ""}
              </div>
            </div>
          </div>
          <Badge tone={meta.hand_raised ? "amber" : meta.muted ? "default" : "green"}>{meta.hand_raised ? "Hand" : meta.muted ? "Muted" : "Active"}</Badge>
        </div>
        {host && row.owner_id !== user.id ? (
          <form action={saveParticipantControl} className="stack-sm mt-2">
            <input type="hidden" name="meeting_id" value={id} />
            <input type="hidden" name="user_id" value={row.owner_id} />
            <label className="check"><input type="checkbox" name="muted" defaultChecked={meta.muted} /> Mute state</label>
            <label className="check"><input type="checkbox" name="hand_raised" defaultChecked={meta.hand_raised} /> Hand raised</label>
            <select name="room_role" defaultValue={meta.room_role || "participant"} aria-label="Room role">
              <option value="participant">Participant</option>
              <option value="cohost">Co-host</option>
            </select>
            <input name="review_note" defaultValue={meta.review_note || ""} placeholder="Moderation note (optional)" aria-label="Moderation note" />
            <button className="btn btn-sm" type="submit"><Icon name="users" /> Save control</button>
          </form>
        ) : null}
        {meta.review_note ? <div className="tiny muted mt-1">Note: {meta.review_note}</div> : null}
      </div>
    );
  }

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/meetings">Meetings</Link><Icon name="chevron-right" size={12} /><Link href={`/meetings/${id}`}>{meeting.title}</Link><Icon name="chevron-right" size={12} /><span>Controls</span></div>
      <PageHeader
        eyebrow="Meeting operations"
        title="Meeting controls"
        subtitle={`${formatDateTime(meeting.starts_at)} · ${host ? "Host view" : "Participant view"}`}
        actions={<div className="row wrap"><Link className="btn btn-sm" href={`/meetings/${id}`}><Icon name="meetings" /> Room</Link>{host ? <a className="btn btn-sm" href={`/api/meetings/${id}/controls/report?type=participants`}><Icon name="download" /> CSV report</a> : null}</div>}
      />
      {query.saved ? <div className="mb-2"><Alert tone="success">Meeting control saved.</Alert></div> : null}
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      <div className="alert alert-info mb-3">
        <Icon name="info" />
        <div>These controls are server-enforced text operations. Video and audio streaming still need an SFU/TURN service and remain disabled.</div>
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card id="participants">
            <CardHeader
              title="Participant controls"
              subtitle={`${attendance.length} joined · ${controls.filter((row) => parseJson<{ hand_raised?: boolean }>(row.meta, {}).hand_raised).length} hand${controls.filter((row) => parseJson<{ hand_raised?: boolean }>(row.meta, {}).hand_raised).length === 1 ? "" : "s"} raised`}
              action={host ? (
                <form action={clearRaisedHands}><input type="hidden" name="meeting_id" value={id} /><button className="btn btn-sm" type="submit">Clear hands</button></form>
              ) : null}
            />
            <div className="card-body stack-sm">
              <form action={`/meetings/${id}/controls`} method="get" className="row wrap" style={{ gap: 6 }}>
                <input name="q" defaultValue={query.q || ""} placeholder="Search participants and records" aria-label="Search meeting controls" style={{ width: "100%", maxWidth: 260, minWidth: 0 }} />
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                {query.q ? <Link className="btn btn-sm btn-ghost" href={`/meetings/${id}/controls`}>Clear</Link> : null}
              </form>
              {filteredParticipants.length ? filteredParticipants.map(participantCard) : <Empty icon="users" title="No joined participants" message="Attendance appears after a participant joins." />}
            </div>
          </Card>

          <Card id="chat">
            <CardHeader title="Chat moderation" subtitle={`${filteredChat.length} active message${filteredChat.length === 1 ? "" : "s"} · ${archivedChat.length} archived`} />
            <div className="card-body stack-sm">
              {filteredChat.length ? filteredChat.map((message) => {
                const meta = parseJson<{ edited_at?: string; pinned?: boolean }>(message.meta, {});
                const mine = message.owner_id === user.id;
                return (
                  <div key={message.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between" style={{ gap: 8 }}>
                      <div className="small"><strong>{message.subtitle || "Participant"}</strong> <span className="tiny muted">· {timeAgo(message.created_at)}{meta.edited_at ? " · edited" : ""}{meta.pinned ? " · pinned" : ""}</span></div>
                      <Badge>{message.status}</Badge>
                    </div>
                    <div className="small" style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{message.body}</div>
                    {(mine || host) ? (
                      <form action={editMeetingChatMessage} className="row wrap mt-1" style={{ gap: 4 }}>
                        <input type="hidden" name="meeting_id" value={id} />
                        <input type="hidden" name="message_id" value={message.id} />
                        <input name="body" defaultValue={message.body || ""} style={{ flex: 1, minWidth: 140 }} aria-label="Edit message" />
                        <button className="btn btn-sm" type="submit">Save edit</button>
                      </form>
                    ) : null}
                    {host ? (
                      <div className="row wrap mt-1" style={{ gap: 4 }}>
                        <form action={pinMeetingChatMessage}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="message_id" value={message.id} /><button className="btn btn-sm btn-ghost" type="submit">{meta.pinned ? "Unpin" : "Pin"}</button></form>
                        <form action={archiveMeetingChatMessage}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="message_id" value={message.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form>
                      </div>
                    ) : null}
                  </div>
                );
              }) : <Empty icon="notes" title="No chat messages" message="Chat messages appear when participants send them." />}
              {host ? (
                <form action={reviewMeetingChat} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={id} />
                  <Field label="Moderation review" htmlFor="chat-review"><textarea id="chat-review" name="review_note" rows={2} defaultValue={chatReview?.body || ""} placeholder="Record the moderation decision." /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="check" /> Save chat review</button>
                </form>
              ) : chatReview?.body ? <div className="small muted">Moderator note: {chatReview.body}</div> : null}
              {archivedChat.length ? <div className="tiny muted">{archivedChat.length} archived message(s) are retained for the host history and report.</div> : null}
            </div>
          </Card>

          <Card id="minutes">
            <CardHeader title="Attendance and notes" subtitle={`${attendance.length} attended · ${filteredMinutes.length} minute record${filteredMinutes.length === 1 ? "" : "s"}`} />
            <div className="card-body stack-sm">
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Participant</th><th>Role</th><th>Joined</th></tr></thead>
                  <tbody>{attendance.map((row) => {
                    const meta = parseJson<{ role?: string }>(row.meta, {});
                    return <tr key={row.id}><td>{row.subtitle || nameById.get(row.owner_id) || "Participant"}</td><td className="small">{String(meta.role || "member").replace("_", " ")}</td><td className="small">{formatDateTime(row.created_at)}</td></tr>;
                  })}</tbody>
                </table>
              </div>
              {host ? (
                <form action={saveMeetingMinutes} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={id} />
                  <Field label="Minutes title" htmlFor="minutes-title"><input id="minutes-title" name="title" required maxLength={160} placeholder="Decisions and next steps" /></Field>
                  <Field label="Minutes" htmlFor="minutes-body"><textarea id="minutes-body" name="body" rows={4} required maxLength={8000} placeholder="Record the meeting minutes." /></Field>
                  <label className="check"><input type="checkbox" name="pinned" /> Pin these minutes</label>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save minutes</button>
                </form>
              ) : null}
              {filteredMinutes.length ? filteredMinutes.map((row) => {
                const meta = parseJson<{ shared_with?: string[]; review_note?: string; pinned?: boolean; notified_at?: string }>(row.meta, {});
                return (
                  <div key={row.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between" style={{ gap: 8 }}>
                      <strong className="small">{row.subtitle || "Meeting minutes"}{meta.pinned ? " · pinned" : ""}</strong>
                      <Badge tone={row.status === "reviewed" ? "green" : row.status === "shared" ? "blue" : "default"}>{row.status}</Badge>
                    </div>
                    <div className="small" style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{row.body}</div>
                    <div className="tiny muted">Shared with {(meta.shared_with || []).length} · {meta.notified_at ? "attendees notified" : "not yet notified"}{meta.review_note ? ` · review: ${meta.review_note}` : ""}</div>
                    {host ? (
                      <details style={{ marginTop: 4 }}>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit minutes</summary>
                        <form action={saveMeetingMinutes} className="stack-sm mt-1">
                          <input type="hidden" name="meeting_id" value={id} />
                          <input type="hidden" name="minutes_id" value={row.id} />
                          <input name="title" defaultValue={row.subtitle || ""} aria-label="Minutes title" required />
                          <textarea name="body" defaultValue={row.body || ""} rows={3} aria-label="Minutes body" required />
                          <label className="check"><input type="checkbox" name="pinned" defaultChecked={meta.pinned} /> Pin</label>
                          <button className="btn btn-sm" type="submit">Save changes</button>
                        </form>
                      </details>
                    ) : null}
                    {host ? (
                      <div className="stack-sm mt-1">
                        <form action={shareMeetingMinutes} className="row wrap" style={{ gap: 4 }}>
                          <input type="hidden" name="meeting_id" value={id} />
                          <input type="hidden" name="minutes_id" value={row.id} />
                          <select name="target_user_id" aria-label="Share minutes with" required>
                            <option value="">Share with…</option>
                            {attendance.filter((item) => item.owner_id !== user.id).map((item) => <option key={item.id} value={item.owner_id}>{item.subtitle || "Participant"}</option>)}
                          </select>
                          <button className="btn btn-sm" type="submit">Share</button>
                        </form>
                        <div className="row wrap" style={{ gap: 4 }}>
                          <form action={notifyMeetingMinutes}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="minutes_id" value={row.id} /><button className="btn btn-sm" type="submit">Notify attendees</button></form>
                          <form action={pinMeetingMinutes}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="minutes_id" value={row.id} /><button className="btn btn-sm btn-ghost" type="submit">{meta.pinned ? "Unpin" : "Pin"}</button></form>
                        </div>
                        <form action={reviewMeetingMinutes} className="row wrap" style={{ gap: 4 }}>
                          <input type="hidden" name="meeting_id" value={id} />
                          <input type="hidden" name="minutes_id" value={row.id} />
                          <input name="review_note" placeholder="Review note" aria-label="Minutes review note" required />
                          <button className="btn btn-sm" type="submit">Review</button>
                        </form>
                      </div>
                    ) : null}
                  </div>
                );
              }) : <p className="small muted">No minutes are shared with you yet.</p>}
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card id="breakouts">
            <CardHeader title="Breakout spaces" subtitle={`${filteredBreakouts.length} room${filteredBreakouts.length === 1 ? "" : "s"}`} />
            <div className="card-body stack-sm">
              {filteredBreakouts.length ? filteredBreakouts.map((room) => {
                const meta = parseJson<{ members?: string[]; review_note?: string }>(room.meta, {});
                return (
                  <div key={room.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between"><strong className="small">{room.subtitle || "Breakout room"}</strong><Badge tone={room.status === "closed" ? "default" : "green"}>{room.status}</Badge></div>
                    <div className="tiny muted">{(meta.members || []).map((member) => nameById.get(member) || "Participant").join(", ") || "No members"}</div>
                    {host ? (
                      <form action={saveBreakoutDetails} className="stack-sm mt-1">
                        <input type="hidden" name="meeting_id" value={id} />
                        <input type="hidden" name="breakout_id" value={room.id} />
                        <input name="name" defaultValue={room.subtitle || ""} aria-label="Breakout name" required />
                        <select name="status" defaultValue={room.status} aria-label="Breakout status"><option value="open">Open</option><option value="closed">Closed</option></select>
                        <div className="tiny muted">Members</div>
                        {attendance.map((item) => <label key={item.id} className="check"><input type="checkbox" name="members" value={item.owner_id} defaultChecked={(meta.members || []).includes(item.owner_id)} /> {item.subtitle || "Participant"}</label>)}
                        <input name="review_note" defaultValue={meta.review_note || ""} placeholder="Review note (optional)" aria-label="Breakout review note" />
                        <button className="btn btn-sm" type="submit">Save room</button>
                      </form>
                    ) : null}
                  </div>
                );
              }) : <Empty icon="users" title="No breakout spaces" message="The host can create and edit breakout spaces in the room." />}
            </div>
          </Card>

          <Card id="safety">
            <CardHeader title="Meeting safety" subtitle={host ? "Incidents and safety decisions are host-only." : "Your room safety state."} />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Waiting room</span><Badge tone={settings.waiting_room ? "green" : "default"}>{settings.waiting_room ? "On" : "Off"}</Badge></div>
              <div className="row-between small"><span>Room lock</span><Badge tone={settings.locked ? "red" : "green"}>{settings.locked ? "Locked" : "Open"}</Badge></div>
              {!host ? <div className="small muted">Your control state: {myControlMeta.muted ? "muted" : "unmuted"} · {myControlMeta.room_role === "cohost" ? "co-host" : "participant"} · {myControlMeta.hand_raised ? "hand raised" : "hand down"}</div> : null}
              {host ? (
                <form action={saveSafetyIncident} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={id} />
                  <Field label="Safety record title" htmlFor="safety-title"><input id="safety-title" name="title" required maxLength={180} placeholder="e.g. Unapproved recording" /></Field>
                  <Field label="Details" htmlFor="safety-details"><textarea id="safety-details" name="details" rows={3} required maxLength={4000} /></Field>
                  <select name="severity" defaultValue="medium" aria-label="Severity"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
                  <select name="assigned_to" aria-label="Assign follow-up"><option value="">No assignee</option>{attendance.filter((item) => item.owner_id !== user.id).map((item) => <option key={item.id} value={item.owner_id}>{item.subtitle || "Participant"}</option>)}</select>
                  <button className="btn btn-sm btn-danger" type="submit"><Icon name="warning" /> Record incident</button>
                </form>
              ) : null}
              {filteredSafety.length ? filteredSafety.map((row) => {
                const meta = parseJson<{ review_note?: string; shared_with?: string[]; notified_at?: string; severity?: string; assigned_to?: string }>(row.meta, {});
                return (
                  <div key={row.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <div className="row-between"><strong className="small">{row.title}</strong><Badge tone={row.subtitle?.startsWith("high") ? "red" : "amber"}>{meta.severity || "medium"}</Badge></div>
                    <div className="tiny muted">{row.status} · {timeAgo(row.created_at)}{meta.notified_at ? " · admins notified" : ""}</div>
                    <div className="small" style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{row.body}</div>
                    {meta.review_note ? <div className="tiny muted">Review: {meta.review_note}</div> : null}
                    {host ? (
                      <details style={{ marginTop: 4 }}>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit safety record</summary>
                        <form action={saveSafetyIncident} className="stack-sm mt-1">
                          <input type="hidden" name="meeting_id" value={id} />
                          <input type="hidden" name="incident_id" value={row.id} />
                          <input name="title" defaultValue={row.title} aria-label="Safety title" required />
                          <textarea name="details" defaultValue={row.body || ""} rows={2} aria-label="Safety details" required />
                          <select name="severity" defaultValue={meta.severity || "medium"} aria-label="Severity"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
                          <select name="assigned_to" defaultValue={(meta as { assigned_to?: string }).assigned_to || ""} aria-label="Assign follow-up"><option value="">No assignee</option>{attendance.filter((item) => item.owner_id !== user.id).map((item) => <option key={item.id} value={item.owner_id}>{item.subtitle || "Participant"}</option>)}</select>
                          <button className="btn btn-sm" type="submit">Save incident</button>
                        </form>
                      </details>
                    ) : null}
                    {host ? (
                      <div className="stack-sm mt-1">
                        <form action={reviewSafetyIncident} className="row wrap" style={{ gap: 4 }}>
                          <input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="incident_id" value={row.id} />
                          <input name="review_note" placeholder="Review note" aria-label="Safety review note" required />
                          <button className="btn btn-sm" type="submit">Review</button>
                        </form>
                        <div className="row wrap" style={{ gap: 4 }}>
                          <form action={shareSafetyIncident}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="incident_id" value={row.id} /><button className="btn btn-sm" type="submit">Share with admins</button></form>
                          <form action={notifySafetyIncident}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="incident_id" value={row.id} /><button className="btn btn-sm" type="submit">Notify admins</button></form>
                          <form action={closeSafetyIncident}><input type="hidden" name="meeting_id" value={id} /><input type="hidden" name="incident_id" value={row.id} /><input type="hidden" name="status" value="closed" /><button className="btn btn-sm btn-ghost" type="submit">Close</button></form>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              }) : <p className="small muted">No safety records.</p>}
              {host ? (
                <form action={reviewMeetingSafetySettings} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={id} />
                  <Field label="Safety settings review" htmlFor="safety-review"><textarea id="safety-review" name="review_note" rows={2} defaultValue={safetyReview?.body || ""} placeholder="Confirm the room controls for this meeting." /></Field>
                  <button className="btn btn-sm" type="submit">Save settings review</button>
                </form>
              ) : null}
            </div>
          </Card>

          {host ? (
            <Card>
              <CardHeader title="Control history" subtitle="Recent audited meeting changes." />
              <div className="card-body stack-sm">
                {audit.length ? audit.map((entry, index) => (
                  <div key={`${entry.created_at}-${index}`} className="tiny"><strong>{entry.action.replace("meeting.", "")}</strong> · {entry.actor_name || "System"} · {timeAgo(entry.created_at)}</div>
                )) : <p className="small muted">No control history yet.</p>}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
