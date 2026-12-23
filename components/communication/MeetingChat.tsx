"use client";

import { useEffect, useRef, useState } from "react";
import { removeMeetingMessage } from "@/app/actions/communication";
import { getMeetingChat, sendMeetingChat } from "@/app/actions/meetings";
import { Icon } from "@/components/icons";
import { Avatar } from "@/components/ui";
import { timeAgo } from "@/lib/utils";

type Msg = { id: string; body: string; created_at: string; owner_id: string; name: string };

export function MeetingChat({ meetingId, initial, currentUserId, canModerate }: { meetingId: string; initial: Msg[]; currentUserId: string; canModerate: boolean }) {
  const [messages, setMessages] = useState<Msg[]>(initial);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  async function refresh() {
    try {
      const next = await getMeetingChat(meetingId);
      if (Array.isArray(next)) setMessages(next);
    } catch {}
  }

  useEffect(() => {
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [meetingId]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!body.trim()) return;
    setSending(true);
    setError("");
    const result = await sendMeetingChat(meetingId, body);
    setSending(false);
    if (!result.ok) { setError(result.error || "Could not send the message."); return; }
    setBody("");
    await refresh();
  }

  return (
    <div className="card" id="chat">
      <div className="card-head"><div><h2>Meeting chat</h2><div className="sub">Messages are saved for the meeting record. Updates every 5 seconds.</div></div><span className="badge">{messages.length}</span></div>
      <div ref={listRef} style={{ padding: 14, maxHeight: 300, overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
        {messages.length === 0 ? <p className="small muted">No chat messages yet. Say hello.</p> : messages.map((m) => {
          const mine = m.owner_id === currentUserId;
          return (
            <div key={m.id} className={`chat-msg ${mine ? "mine" : ""}`}>
              {!mine ? <Avatar name={m.name} size="sm" /> : null}
              <div>
                <div className="chat-bubble">{m.body}</div>
                <div className="chat-meta">{mine ? "You" : m.name} · {timeAgo(m.created_at)}
                  {canModerate ? (
                    <form action={removeMeetingMessage} style={{ display: "inline", marginLeft: 6 }}>
                      <input type="hidden" name="record_id" value={m.id} />
                      <button type="submit" className="btn-link" style={{ color: "var(--red)", fontSize: 10 }}>remove</button>
                    </form>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <form onSubmit={send} className="chat-input">
        <input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a chat message…" aria-label="Meeting chat message" maxLength={3000} />
        <button className="btn btn-primary" type="submit" disabled={sending} aria-label="Send chat message"><Icon name="send" /></button>
      </form>
      {error ? <div className="card-foot" style={{ color: "var(--red)" }}>{error}</div> : null}
    </div>
  );
}
