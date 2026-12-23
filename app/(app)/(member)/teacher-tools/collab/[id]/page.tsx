import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { addCollabReply, resolveCollabNote, deleteCollabNote } from "@/app/actions/teacher-tools";
import { Alert, Avatar, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

type Note = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type Meta = { class_id?: string | null; shared_with?: string[] };
type Reply = { id: string; user_id: string | null; data: string | null; created_at: string; name: string | null; avatar_color: string | null };

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, rec: Note, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = metaOf(rec.meta);
  if ((meta.shared_with || []).includes(user.id)) return true;
  return rec.visibility === "class" && !!meta.class_id && classIds.has(meta.class_id);
}

export default async function CollabNotePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string; replied?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  const query = await searchParams;
  const rec = await one<Note>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'teacher_collab'`, id
  );
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  if (!rec || !canRead(user, rec, classIds)) notFound();
  const meta = metaOf(rec.meta);
  const manage = rec.owner_id === user.id || isSchoolAdmin(user);
  const replies = await all<Reply>(
    `SELECT rr.id, rr.user_id, rr.data, rr.created_at, u.name, u.avatar_color
     FROM record_responses rr LEFT JOIN users u ON u.id = rr.user_id
     WHERE rr.record_id = ? ORDER BY rr.created_at ASC`, rec.id
  );
  const history = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, rec.id
  );
  const staff = await all<{ id: string; name: string }>(
    `SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id IN (${[rec.owner_id, ...(meta.shared_with || [])].map(() => "?").join(",")})`,
    user.school_id, rec.owner_id, ...(meta.shared_with || [])
  );
  const names = new Map(staff.map((s) => [s.id, s.name]));
  const className = meta.class_id ? classRows.find((c) => c.id === meta.class_id)?.name : "";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools?tab=collab">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>{rec.title}</span></div>
      <PageHeader
        eyebrow="Teacher collaboration"
        title={rec.title}
        subtitle={`${className || "Staff note"} · ${replies.length} repl${replies.length === 1 ? "y" : "ies"} · updated ${timeAgo(rec.updated_at)}`}
        actions={<div className="row wrap"><Badge tone={rec.status === "resolved" ? "green" : "amber"}>{rec.status}</Badge>{manage ? <form action={resolveCollabNote}><input type="hidden" name="note_id" value={rec.id} /><button className="btn btn-sm" type="submit">{rec.status === "resolved" ? "Reopen note" : "Mark resolved"}</button></form> : null}</div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Note updated.</Alert></div> : null}
      {query.replied ? <div className="mb-2"><Alert tone="success">Reply added. Shared staff were notified.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Note" subtitle={`Started by ${rec.owner_name}`} />
            <div className="card-body"><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{rec.body || "No note body."}</p></div>
          </Card>

          <Card>
            <CardHeader title="Replies" subtitle={`${replies.length} saved repl${replies.length === 1 ? "y" : "ies"}`} />
            {replies.length ? (
              <div className="list">
                {replies.map((r) => {
                  let data: { body?: string; author_name?: string } = {};
                  try { data = JSON.parse(r.data || "{}") as { body?: string; author_name?: string }; } catch { data = {}; }
                  return (
                    <div key={r.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <Avatar name={r.name || data.author_name || "Staff"} color={r.avatar_color} size="sm" />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row-between"><strong className="small">{r.name || data.author_name || "Staff"}</strong><span className="tiny muted">{timeAgo(r.created_at)}</span></div>
                        <p className="small" style={{ whiteSpace: "pre-wrap", margin: "4px 0 0" }}>{data.body || "No reply text."}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No replies yet.</p></div>}
            <form action={addCollabReply}>
              <div className="card-body stack-sm">
                <input type="hidden" name="note_id" value={rec.id} />
                <Field label="Add a reply" htmlFor="collab_reply" required><textarea id="collab_reply" name="body" rows={3} required maxLength={5000} placeholder="Share a decision, question, or handoff." /></Field>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="send" /> Post reply</button>
              </div>
            </form>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Access" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{rec.owner_name}</strong></div>
              <div className="row-between"><span>Class</span><span>{className || "No class"}</span></div>
              <div className="row-between"><span>Status</span><Badge tone={rec.status === "resolved" ? "green" : "amber"}>{rec.status}</Badge></div>
              <div className="row-between"><span>Shared staff</span><span>{meta.shared_with?.length || 0}</span></div>
              <div className="row wrap">{(meta.shared_with || []).map((sid) => <Badge key={sid}>{names.get(sid) || "Staff"}</Badge>)}</div>
              <div className="row-between"><span>Created</span><span>{formatDateTime(rec.created_at)}</span></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="History" />
            {history.length ? <div className="list">{history.map((h, i) => <div key={`${h.created_at}-${i}`} className="list-item"><div style={{ flex: 1 }}><div className="title" style={{ fontSize: 13 }}>{h.action.replaceAll("_", " ")}</div><div className="sub">{h.actor_name || "System"} · {timeAgo(h.created_at)}</div></div></div>)}</div> : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No history yet.</p></div>}
          </Card>
          {manage ? <Card><div className="card-body"><form action={deleteCollabNote}><input type="hidden" name="note_id" value={rec.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete note</button></form></div></Card> : null}
        </div>
      </div>
    </div>
  );
}
