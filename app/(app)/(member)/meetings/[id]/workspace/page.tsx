import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { formatDateTime, timeAgo } from "@/lib/utils";
import { isMeetingHost, meetingAccess, parseJson } from "@/lib/meetings";
import {
  addMeetingActionItem,
  addMeetingAgendaItem,
  addMeetingCoordination,
  addMeetingDecision,
  closeMeetingCoordination,
  completeMeetingActionItem,
  deleteMeetingAgendaItem,
  moveMeetingAgendaItem,
  respondToMeetingCoordination,
} from "@/app/actions/meetings-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Meeting workspace" };

type EventInfo = { host_name: string | null; class_name: string | null };
type AgendaRow = { id: string; title: string; subtitle: string | null; body: string | null; meta: string | null };
type CoordinationRow = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null };
type ResponseRow = { title: string; owner_id: string; subtitle: string | null; body: string | null; updated_at: string; meta: string | null };
type DecisionRow = { id: string; title: string; subtitle: string | null; body: string | null; created_at: string };
type ActionRow = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string };
type MemberRow = { id: string; name: string; role: string };

function metaOf(raw: string | null): Record<string, unknown> {
  return parseJson<Record<string, unknown>>(raw, {});
}

function responseTone(value: string): "green" | "red" | "blue" | "default" {
  if (value === "available") return "green";
  if (value === "unavailable") return "red";
  if (value === "done") return "blue";
  return "default";
}

export default async function MeetingWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const meeting = await meetingAccess(user, id);
  if (!meeting) notFound();
  const info = await one<EventInfo>(
    `SELECT u.name AS host_name, c.name AS class_name FROM events e
     LEFT JOIN users u ON u.id = e.created_by LEFT JOIN classes c ON c.id = e.class_id
     WHERE e.id = ?`,
    meeting.id
  );
  const host = isMeetingHost(user, meeting);

  const [agendaRaw, coordination, decisions, actions, responses, members] = await Promise.all([
    all<AgendaRow>(
      "SELECT id, title, subtitle, body, meta FROM records WHERE app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? AND status = 'active'",
      meeting.id, meeting.school_id
    ),
    all<CoordinationRow>(
      "SELECT id, title, subtitle, body, status, meta FROM records WHERE app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    all<DecisionRow>(
      "SELECT id, title, subtitle, body, created_at FROM records WHERE app = 'meeting_decision' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    all<ActionRow>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_action' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    all<ResponseRow>(
      "SELECT title, owner_id, subtitle, body, updated_at, meta FROM records WHERE app = 'meeting_coordination_response' AND school_id = ? AND title IN (SELECT id FROM records WHERE app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ?)",
      meeting.school_id, meeting.id, meeting.school_id
    ),
    all<MemberRow>(
      "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' ORDER BY name ASC LIMIT 200",
      meeting.school_id
    ),
  ]);

  const agenda = agendaRaw.map((item) => ({ ...item, position: Number(metaOf(item.meta).position) || 0 }))
    .sort((a, b) => a.position - b.position);
  const responsesByItem = new Map<string, ResponseRow[]>();
  for (const response of responses) {
    const list = responsesByItem.get(response.title) || [];
    list.push(response);
    responsesByItem.set(response.title, list);
  }
  const openActions = actions.filter((item) => item.status !== "done");
  const doneActions = actions.filter((item) => item.status === "done");

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/meetings">Meetings</Link><Icon name="chevron-right" size={12} />
        <Link href={`/meetings/${meeting.id}`}>{meeting.title}</Link><Icon name="chevron-right" size={12} />
        <span>Workspace</span>
      </div>
      <PageHeader
        eyebrow={info?.class_name || "Meeting planning"}
        title="Meeting workspace"
        subtitle={`${meeting.title} · ${formatDateTime(meeting.starts_at)} · Host: ${info?.host_name || "School staff"}`}
        actions={
          <div className="row wrap">
            <Link href={`/meetings/${meeting.id}`} className="btn btn-sm"><Icon name="meetings" /> Open room</Link>
            {host ? <a href={`/api/meetings/${meeting.id}/record/export`} className="btn btn-sm"><Icon name="download" /> Record CSV</a> : null}
            {host ? <Link href={`/meetings/${meeting.id}/history`} className="btn btn-sm"><Icon name="activity" /> History</Link> : null}
          </div>
        }
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Meeting workspace saved.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Agenda"
              subtitle={agenda.length ? `${agenda.length} ordered item${agenda.length === 1 ? "" : "s"}` : "Build the meeting order before people join."}
              action={<Badge tone="blue">{agenda.length}</Badge>}
            />
            <div className="list">
              {agenda.length ? agenda.map((item, index) => (
                <div key={item.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon" style={{ fontVariantNumeric: "tabular-nums" }}>{index + 1}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{item.title}</div>
                    <div className="sub">Presenter: {item.subtitle || "Unassigned"}</div>
                    {item.body ? <p className="small" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{item.body}</p> : null}
                  </div>
                  {host ? (
                    <div className="row" style={{ gap: 5 }}>
                      <form action={moveMeetingAgendaItem}>
                        <input type="hidden" name="meeting_id" value={meeting.id} />
                        <input type="hidden" name="item_id" value={item.id} />
                        <input type="hidden" name="direction" value="up" />
                        <button className="btn btn-sm" type="submit" aria-label={`Move ${item.title} up`} disabled={index === 0}>↑</button>
                      </form>
                      <form action={moveMeetingAgendaItem}>
                        <input type="hidden" name="meeting_id" value={meeting.id} />
                        <input type="hidden" name="item_id" value={item.id} />
                        <input type="hidden" name="direction" value="down" />
                        <button className="btn btn-sm" type="submit" aria-label={`Move ${item.title} down`} disabled={index === agenda.length - 1}>↓</button>
                      </form>
                      <form action={deleteMeetingAgendaItem}>
                        <input type="hidden" name="meeting_id" value={meeting.id} />
                        <input type="hidden" name="item_id" value={item.id} />
                        <button className="btn btn-sm" type="submit" aria-label={`Remove ${item.title}`}><Icon name="trash" size={13} /></button>
                      </form>
                    </div>
                  ) : null}
                </div>
              )) : <Empty icon="list" title="No agenda yet" message={host ? "Add the first item below." : "The host has not published an agenda."} />}
            </div>
            {host ? (
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={addMeetingAgendaItem} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={meeting.id} />
                  <Field label="Agenda title" htmlFor="agenda-title" required><input id="agenda-title" name="title" required maxLength={180} /></Field>
                  <div className="grid grid-2">
                    <Field label="Presenter" htmlFor="agenda-presenter">
                      <select id="agenda-presenter" name="presenter_id" defaultValue={user.id}>
                        {members.map((member) => <option key={member.id} value={member.id}>{member.name} · {ROLE_LABELS[member.role] || member.role}</option>)}
                      </select>
                    </Field>
                    <Field label="Notes" htmlFor="agenda-body"><input id="agenda-body" name="body" maxLength={1200} placeholder="Optional detail" /></Field>
                  </div>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Add agenda item</button>
                </form>
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHeader title="Coordination and availability" subtitle="Tasks and availability questions with one saved response per person." />
            <div className="list">
              {coordination.length ? coordination.map((item) => {
                const meta = metaOf(item.meta);
                const itemResponses = responsesByItem.get(item.id) || [];
                const mine = itemResponses.find((response) => response.owner_id === user.id);
                const due = String(meta.due_at || "");
                return (
                  <div key={item.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name={item.subtitle === "availability" ? "calendar" : "checkCircle"} /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="small">{item.title}</strong>
                        <Badge tone={item.status === "open" ? "green" : "default"}>{item.status === "open" ? "Open" : "Closed"}</Badge>
                        <Badge>{item.subtitle === "availability" ? "Availability" : "Task"}</Badge>
                        {due ? <span className="tiny muted"><Icon name="clock" size={11} /> Due {due.slice(0, 10)}</span> : null}
                      </div>
                      {item.body ? <div className="sub">{item.body}</div> : null}
                      <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                        {itemResponses.length ? itemResponses.map((response) => (
                          <Badge key={response.owner_id} tone={responseTone(response.subtitle || "")}>{response.owner_id === user.id ? "You" : "Member"}: {response.subtitle || "response"}</Badge>
                        )) : <span className="tiny muted">No responses yet.</span>}
                      </div>
                      {item.status === "open" ? (
                        <form action={respondToMeetingCoordination} className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          <input type="hidden" name="meeting_id" value={meeting.id} />
                          <input type="hidden" name="item_id" value={item.id} />
                          <select name="response" defaultValue={mine?.subtitle || "available"} aria-label={`Your response to ${item.title}`}>
                            <option value="available">Available</option>
                            <option value="unavailable">Unavailable</option>
                            <option value="done">Done</option>
                          </select>
                          <input name="note" defaultValue={mine?.body || ""} maxLength={500} placeholder="Optional note" aria-label={`Response note for ${item.title}`} />
                          <button className="btn btn-sm" type="submit">Save response</button>
                        </form>
                      ) : null}
                      {host && item.status === "open" ? (
                        <form action={closeMeetingCoordination} style={{ marginTop: 5 }}>
                          <input type="hidden" name="meeting_id" value={meeting.id} />
                          <input type="hidden" name="item_id" value={item.id} />
                          <button className="btn-link tiny" type="submit">Close item</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                );
              }) : <Empty icon="checkCircle" title="No coordination items" message={host ? "Add a pre-meeting task or availability question." : "The host has not asked for coordination yet."} />}
            </div>
            {host ? (
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={addMeetingCoordination} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={meeting.id} />
                  <Field label="Coordination title" htmlFor="coord-title" required><input id="coord-title" name="title" required maxLength={180} /></Field>
                  <div className="grid grid-2">
                    <Field label="Kind" htmlFor="coord-kind">
                      <select id="coord-kind" name="kind" defaultValue="task"><option value="task">Task</option><option value="availability">Availability</option></select>
                    </Field>
                    <Field label="Due date" htmlFor="coord-due"><input id="coord-due" name="due_at" type="date" /></Field>
                  </div>
                  <Field label="Details" htmlFor="coord-body"><textarea id="coord-body" name="body" rows={2} maxLength={1200} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Add coordination item</button>
                </form>
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHeader title="Decisions" subtitle="A shared record of what the meeting decided." action={<Badge tone="purple">{decisions.length}</Badge>} />
            <div className="list">
              {decisions.length ? decisions.map((decision) => (
                <div key={decision.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="badgeCheck" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{decision.title}</div>
                    <div className="sub">{decision.subtitle || "Host"} · {timeAgo(decision.created_at)}</div>
                    {decision.body ? <p className="small" style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{decision.body}</p> : null}
                  </div>
                </div>
              )) : <Empty icon="badgeCheck" title="No decisions recorded" message={host ? "Record a decision below." : "The host has not recorded a decision."} />}
            </div>
            {host ? (
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={addMeetingDecision} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={meeting.id} />
                  <Field label="Decision" htmlFor="decision-title" required><input id="decision-title" name="title" required maxLength={220} /></Field>
                  <Field label="Rationale or detail" htmlFor="decision-body"><textarea id="decision-body" name="body" rows={2} maxLength={2000} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Record decision</button>
                </form>
              </div>
            ) : null}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Action items" subtitle={`${openActions.length} open · ${doneActions.length} done`} />
            <div className="list">
              {actions.length ? actions.map((item) => {
                const meta = metaOf(item.meta);
                const assigneeId = String(meta.assignee_id || "");
                const canUpdate = assigneeId === user.id || host;
                const due = String(meta.due_at || "");
                const done = item.status === "done";
                return (
                  <div key={item.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name={done ? "checkCircle" : "target"} /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title" style={{ textDecoration: done ? "line-through" : undefined }}>{item.title}</div>
                      <div className="sub">{item.subtitle || "Unassigned"}{due ? ` · due ${due.slice(0, 10)}` : ""}</div>
                      {item.body ? <p className="tiny muted" style={{ margin: "3px 0 0", whiteSpace: "pre-wrap" }}>{item.body}</p> : null}
                      <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                        <Badge tone={done ? "green" : "amber"}>{done ? "Done" : "Open"}</Badge>
                        {canUpdate ? (
                          <form action={completeMeetingActionItem}>
                            <input type="hidden" name="meeting_id" value={meeting.id} />
                            <input type="hidden" name="item_id" value={item.id} />
                            <input type="hidden" name="status" value={done ? "open" : "done"} />
                            <button className="btn-link tiny" type="submit">{done ? "Reopen" : "Mark done"}</button>
                          </form>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              }) : <Empty icon="target" title="No action items" message={host ? "Assign follow-up work below." : "No follow-up work assigned."} />}
            </div>
            {host ? (
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={addMeetingActionItem} className="stack-sm">
                  <input type="hidden" name="meeting_id" value={meeting.id} />
                  <Field label="Action" htmlFor="action-title" required><input id="action-title" name="title" required maxLength={220} /></Field>
                  <Field label="Assignee" htmlFor="action-assignee" required>
                    <select id="action-assignee" name="assignee_id" required defaultValue="">
                      <option value="">Choose an active member</option>
                      {members.map((member) => <option key={member.id} value={member.id}>{member.name} · {ROLE_LABELS[member.role] || member.role}</option>)}
                    </select>
                  </Field>
                  <Field label="Due date" htmlFor="action-due"><input id="action-due" name="due_at" type="date" /></Field>
                  <Field label="Detail" htmlFor="action-body"><textarea id="action-body" name="body" rows={2} maxLength={1600} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="send" /> Assign action</button>
                </form>
              </div>
            ) : null}
          </Card>

          <Card>
            <CardHeader title="Workspace boundary" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Only people who can access this meeting can read this workspace. Agenda, decisions and action forms are host-only.</p>
              <p style={{ margin: 0 }}>Coordination responses and action completion are saved per person. The host-only CSV includes the meeting record and stays scoped to this school.</p>
              <p style={{ margin: 0 }}>This workspace does not add remote video. Camera and microphone previews remain local until a WebRTC and TURN service is configured.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
