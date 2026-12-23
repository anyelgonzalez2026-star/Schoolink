import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { acknowledgeAnnouncement, flagMessage, moderateMessage, sendMessage } from "@/app/actions/communication";
import { updateThreadSubjectAction } from "@/app/actions/connect-extra";
import { MarkThreadRead } from "@/components/communication/MarkThreadRead";
import { Alert, Avatar, Badge, Card, CardHeader, Empty } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Conversation" };

function MessageBody({ body }: { body: string }) {
  const lines = body.split("\n");
  return (
    <>
      {lines.map((line, i) => {
        const isFile = /^\/api\/files\/[A-Za-z0-9_-]+$/.test(line.trim());
        const isUrl = /^https?:\/\//.test(line.trim());
        if (isFile) return <div key={i}><a href={line.trim()} style={{ color: "inherit", textDecoration: "underline", fontWeight: 600 }}>Open attachment</a></div>;
        if (isUrl) return <div key={i}><a href={line.trim()} target="_blank" rel="noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>{line.trim()}</a></div>;
        return <div key={i}>{line || <br />}</div>;
      })}
    </>
  );
}

export default async function ThreadPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; flagged?: string; ack?: string; saved?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const thread = await one<{ id: string; school_id: string; subject: string; type: string; class_id: string | null; created_by: string | null; created_at: string }>(
    "SELECT * FROM threads WHERE id = ?", id
  );
  if (!thread || !user.school_id || thread.school_id !== user.school_id) notFound();
  const membership = await one<{ last_read_at: string | null }>("SELECT last_read_at FROM thread_members WHERE thread_id = ? AND user_id = ?", id, user.id);
  if (!membership) notFound();
  const messages = await all<{ id: string; sender_id: string; body: string; flagged: number; created_at: string; name: string; avatar_color: string; role: string }>(
    `SELECT m.id, m.sender_id, m.body, m.flagged, m.created_at, u.name, u.avatar_color, u.role
     FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.thread_id = ? ORDER BY m.created_at ASC LIMIT 300`, id
  );
  const members = await all<{ id: string; name: string; role: string; avatar_color: string }>(
    `SELECT u.id, u.name, u.role, u.avatar_color FROM thread_members tm JOIN users u ON u.id = tm.user_id
     WHERE tm.thread_id = ? ORDER BY u.name`, id
  );
  const threadClass = thread.class_id ? await one<{ id: string; name: string; teacher_id: string }>("SELECT id, name, teacher_id FROM classes WHERE id = ?", thread.class_id) : undefined;
  const ackRecord = thread.type === "announcement"
    ? await one<{ id: string; status: string }>(
      "SELECT id, status FROM records WHERE app = 'announcement_meta' AND title = ? AND school_id = ?",
      thread.id, user.school_id
    )
    : undefined;
  const ackRequired = ackRecord?.status === "ack_required";
  const acks = ackRecord && ackRequired
    ? await all<{ user_id: string; created_at: string; name: string; role: string }>(
      `SELECT rr.user_id, rr.created_at, u.name, u.role FROM record_responses rr
       JOIN users u ON u.id = rr.user_id WHERE rr.record_id = ? ORDER BY rr.created_at`, ackRecord.id
    )
    : [];
  const myAck = acks.some((a) => a.user_id === user.id);
  const ackMembers = members.filter((m) => m.id !== thread.created_by);
  const outstanding = ackMembers.filter((m) => !acks.some((a) => a.user_id === m.id));
  const files = await all<{ id: string; name: string }>(
    `SELECT id, name FROM files WHERE school_id = ? AND deleted_at IS NULL
     AND (owner_id = ? OR visibility = 'school' OR ? = 1 OR class_id = ?)
     ORDER BY created_at DESC LIMIT 30`,
    user.school_id, user.id, ["admin", "principal", "it_admin"].includes(user.role) ? 1 : 0, thread.class_id || ""
  );
  const canModerate = isSchoolAdmin(user) || thread.created_by === user.id || threadClass?.teacher_id === user.id;
  const canEditSubject = isStaff(user) && canModerate;
  const readOnly = thread.type === "announcement" && !isStaff(user);
  const canReply = !readOnly;

  return (
    <div className="fade-in">
      <MarkThreadRead threadId={thread.id} />
      <div className="crumbs"><Link href="/connect">Connect</Link><Icon name="chevron-right" size={12} /><span>{thread.subject}</span></div>
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.flagged ? <div className="mb-2"><Alert tone="success">Reported. A school administrator will review this conversation.</Alert></div> : null}
      {query.ack ? <div className="mb-2"><Alert tone="success">Your acknowledgement was recorded.</Alert></div> : null}
      {query.saved === "subject" ? <div className="mb-2"><Alert tone="success">Conversation subject updated.</Alert></div> : null}
      <div className="grid grid-wide">
        <Card>
          <div className="card-head">
            <div>
              <div className="row wrap" style={{ gap: 7 }}>
                <h1 style={{ fontSize: 18 }}>{thread.subject}</h1>
                {thread.type === "announcement" ? <Badge tone="amber">Announcement</Badge> : null}
                {thread.type === "class" ? <Badge tone="blue">Class conversation</Badge> : null}
                {thread.type === "group" ? <Badge tone="purple">Group</Badge> : null}
                {thread.type === "direct" ? <Badge>Direct</Badge> : null}
              </div>
              <div className="small muted" style={{ marginTop: 3 }}>
                {members.length} member{members.length === 1 ? "" : "s"}{threadClass ? ` · ${threadClass.name}` : ""} · started {formatDateTime(thread.created_at)}
              </div>
            </div>
            <Link href="/connect" className="btn btn-sm">All messages</Link>
          </div>
          {canEditSubject ? (
            <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
              <form action={updateThreadSubjectAction} className="row wrap" style={{ gap: 6 }}>
                <input type="hidden" name="thread_id" value={thread.id} />
                <input name="subject" defaultValue={thread.subject} maxLength={160} required aria-label="Conversation subject" style={{ flex: "1 1 240px" }} />
                <button className="btn btn-sm" type="submit"><Icon name="save" /> Save subject</button>
              </form>
            </div>
          ) : null}
          {thread.type === "announcement" ? (
            <div className="card-body" style={{ paddingBottom: 0 }}>
              <Alert tone={readOnly ? "info" : "warn"} title={readOnly ? "Official school announcement" : "Official announcement"}>
                {readOnly ? "Only school staff can post in this thread. You can still report a concern." : "This thread is an official announcement. Keep replies appropriate for the whole audience."}
              </Alert>
              {ackRequired ? (
                <div className="card card-pad" style={{ marginTop: 10, background: "var(--surface-2)" }}>
                  <div className="row-between wrap" style={{ gap: 10 }}>
                    <div>
                      <strong className="small">Acknowledgement required</strong>
                      <div className="tiny muted">{acks.length} of {ackMembers.length} recipients acknowledged.</div>
                    </div>
                    {myAck ? (
                      <Badge tone="green"><Icon name="checkCircle" size={11} /> Acknowledged</Badge>
                    ) : thread.created_by === user.id ? (
                      <Badge tone="amber">You posted this</Badge>
                    ) : (
                      <form action={acknowledgeAnnouncement}>
                        <input type="hidden" name="thread_id" value={thread.id} />
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="checkCircle" /> I have read this</button>
                      </form>
                    )}
                  </div>
                  {canModerate && outstanding.length ? (
                    <p className="tiny muted" style={{ margin: "8px 0 0" }}>
                      Not yet acknowledged: {outstanding.slice(0, 10).map((m) => m.name).join(", ")}{outstanding.length > 10 ? ` and ${outstanding.length - 10} more` : ""}.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="chat">
            {messages.length ? messages.map((m) => {
              const mine = m.sender_id === user.id;
              return (
                <div key={m.id} className={`chat-msg ${mine ? "mine" : ""}`}>
                  {!mine ? <Avatar name={m.name} color={m.avatar_color} size="sm" /> : null}
                  <div style={{ minWidth: 0 }}>
                    <div className="chat-bubble">
                      <MessageBody body={m.body} />
                      {m.flagged ? <div className="tiny" style={{ marginTop: 6, opacity: 0.85 }}>⚑ Reported for review</div> : null}
                    </div>
                    <div className="chat-meta">
                      {mine ? "You" : m.name} · {ROLE_LABELS[m.role] || m.role} · {timeAgo(m.created_at)}
                    </div>
                    {!mine || canModerate ? (
                      <div className="row" style={{ gap: 4, marginTop: 3 }}>
                        {!mine && !m.flagged ? (
                          <form action={flagMessage}>
                            <input type="hidden" name="message_id" value={m.id} />
                            <button className="btn-link tiny" type="submit">Report concern</button>
                          </form>
                        ) : null}
                        {canModerate ? (
                          <>
                            {m.flagged ? (
                              <form action={moderateMessage}>
                                <input type="hidden" name="message_id" value={m.id} />
                                <input type="hidden" name="action" value="clear" />
                                <button className="btn-link tiny" type="submit" style={{ color: "var(--green)" }}>Clear flag</button>
                              </form>
                            ) : null}
                            <form action={moderateMessage}>
                              <input type="hidden" name="message_id" value={m.id} />
                              <input type="hidden" name="action" value="remove" />
                              <button className="btn-link tiny" type="submit" style={{ color: "var(--red)" }}>Remove</button>
                            </form>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            }) : <Empty icon="connect" title="No messages yet" message="Send the first message to start this conversation." />}
          </div>
          {canReply ? (
            <form action={sendMessage} className="chat-input" style={{ flexDirection: "column", alignItems: "stretch" }}>
              <input type="hidden" name="thread_id" value={thread.id} />
              <div className="row" style={{ alignItems: "flex-end" }}>
                <textarea name="body" rows={1} placeholder="Write a message…" required maxLength={5000} aria-label="Message" />
                <button className="btn btn-primary" type="submit" aria-label="Send message"><Icon name="send" /></button>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <select name="file_id" defaultValue="" aria-label="Attach a file" style={{ fontSize: 11.5, padding: "5px 8px", maxWidth: 260 }}>
                  <option value="">No attachment</option>
                  {files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
                <span className="tiny muted">Messages are moderated under school policy.</span>
              </div>
            </form>
          ) : (
            <div className="card-foot"><Icon name="lock" size={12} /> This announcement is read-only. Contact school staff to respond.</div>
          )}
        </Card>

        <div className="stack">
          <Card>
            <CardHeader title="Members" subtitle="Everyone in this thread" />
            <div className="list">
              {members.map((m) => (
                <div key={m.id} className="list-item" style={{ alignItems: "center" }}>
                  <Avatar name={m.name} color={m.avatar_color} size="sm" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title truncate">{m.name}{m.id === user.id ? " (you)" : ""}</div>
                    <div className="sub">{ROLE_LABELS[m.role] || m.role}</div>
                  </div>
                  {m.role === "parent" ? <Badge tone="amber">Guardian</Badge> : null}
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Safeguarding" />
            <div className="card-body small stack-sm">
              <p className="muted" style={{ margin: 0 }}>Adult–student conversations are limited to staff who teach the student. Parents are linked only after school verification.</p>
              <p className="muted" style={{ margin: 0 }}>Reported messages notify school administrators. Moderators can remove a message; the action is recorded in the audit log.</p>
              <Link href="/settings" className="btn btn-sm">Privacy settings</Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
