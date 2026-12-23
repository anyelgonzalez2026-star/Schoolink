import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { createNoteAction, toggleNotePinAction } from "@/app/actions/productivity";
import {
  deleteNoteRevisionAction, deleteNoteWithSharesAction, revokeNoteShareAction, saveNoteWithRevisionAction, shareNoteAction,
} from "@/app/actions/notes-extra";
import { PageHeader, Card, CardHeader, Empty, Alert, Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, truncate } from "@/lib/utils";

export const metadata = { title: "Notes" };

type Note = {
  id: string; owner_id: string; title: string; body: string | null; meta: string | null;
  updated_at: string; shared_by_name?: string;
};
type Share = { id: string; subtitle: string | null; created_at: string; meta: string | null };
type Revision = { id: string; subtitle: string | null; body: string | null; created_at: string };

export default async function NotesPage({ searchParams }: { searchParams: Promise<{ note?: string; q?: string; saved?: string; shared?: string; revoked?: string; revision?: string; deleted?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const q = (sp.q || "").toLowerCase();

  const ownedNotes = user.school_id
    ? await all<Note>("SELECT id, owner_id, title, body, meta, updated_at FROM records WHERE app = 'notes' AND school_id = ? AND owner_id = ? AND status = 'active' ORDER BY updated_at DESC", user.school_id, user.id)
    : [];
  const shareRows = user.school_id
    ? await all<{ share_id: string; note_id: string; shared_by_name: string }>(
      `SELECT s.id AS share_id, s.title AS note_id, u.name AS shared_by_name
       FROM records s JOIN users u ON u.id = s.owner_id
       WHERE s.app = 'note_share' AND s.school_id = ? AND s.status = 'active'
         AND (s.meta::jsonb ->> 'user_id') = ? ORDER BY s.created_at DESC`,
      user.school_id, user.id
    )
    : [];
  const sharedIds = [...new Set(shareRows.map((row) => row.note_id))];
  const sharedNotes = sharedIds.length
    ? (await all<Note>(
      `SELECT id, owner_id, title, body, meta, updated_at FROM records
       WHERE app = 'notes' AND school_id = ? AND status = 'active' AND id IN (${sharedIds.map(() => "?").join(",")})`,
      user.school_id, ...sharedIds
    )).map((note) => ({ ...note, shared_by_name: shareRows.find((row) => row.note_id === note.id)?.shared_by_name || "School member" }))
    : [];
  const seen = new Set<string>();
  let notes = [...ownedNotes, ...sharedNotes].filter((note) => {
    if (seen.has(note.id)) return false;
    seen.add(note.id);
    return true;
  });
  if (q) notes = notes.filter((note) => note.title.toLowerCase().includes(q) || (note.body || "").toLowerCase().includes(q));
  notes = [...notes].sort((a, b) => {
    const pa = safeMeta(a.meta).pinned ? 1 : 0;
    const pb = safeMeta(b.meta).pinned ? 1 : 0;
    return pb - pa;
  });
  const selected = notes.find((note) => note.id === sp.note) || notes[0];
  const meta = selected ? safeMeta(selected.meta) : {};
  const canManage = !!selected && selected.owner_id === user.id;
  const recipients = canManage && user.school_id
    ? await all<{ id: string; name: string }>("SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id <> ? ORDER BY name LIMIT 100", user.school_id, user.id)
    : [];
  const shares = canManage && selected
    ? await all<Share>("SELECT id, subtitle, created_at, meta FROM records WHERE app = 'note_share' AND school_id = ? AND owner_id = ? AND title = ? AND status = 'active' ORDER BY created_at DESC", user.school_id, user.id, selected.id)
    : [];
  const revisions = canManage && selected
    ? await all<Revision>("SELECT id, subtitle, body, created_at FROM records WHERE app = 'note_revision' AND school_id = ? AND owner_id = ? AND title = ? ORDER BY created_at DESC LIMIT 8", user.school_id, user.id, selected.id)
    : [];
  const colors = ["#ffffff", "#fff7e6", "#eef7ff", "#eefbf2", "#fdeff4", "#f4efff"];

  return (
    <div className="fade-in">
      <PageHeader eyebrow="Quick capture" title="Notes" subtitle="Fast private notes, read-only sharing with school members, and saved version history." />
      {sp.saved ? <div className="mb-2"><Alert tone="success">Note saved. The previous version was kept when the content changed.</Alert></div> : null}
      {sp.shared ? <div className="mb-2"><Alert tone="success">Note shared read-only and the recipient was notified.</Alert></div> : null}
      {sp.revoked ? <div className="mb-2"><Alert tone="success">Note access revoked.</Alert></div> : null}
      {sp.revision ? <div className="mb-2"><Alert tone="success">Old note version removed.</Alert></div> : null}
      {sp.deleted ? <div className="mb-2"><Alert tone="success">Note deleted.</Alert></div> : null}

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: 16, alignItems: "start" }}>
        <div className="stack">
          <Card>
            <form action={createNoteAction} className="card-body row" style={{ gap: 6 }}>
              <input name="title" placeholder="New note title" aria-label="New note title" required />
              <button className="btn btn-primary btn-sm" type="submit" aria-label="Create note"><Icon name="plus" /></button>
            </form>
          </Card>
          <Card>
            <div className="card-head">
              <h2>{notes.length} note{notes.length === 1 ? "" : "s"}</h2>
              <form action="/notes" className="row" style={{ gap: 4 }}>
                <input name="q" defaultValue={sp.q || ""} placeholder="Search" aria-label="Search notes" style={{ width: 96, fontSize: 11 }} />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>
              </form>
            </div>
            <div className="list" style={{ maxHeight: "58vh", overflowY: "auto" }}>
              {notes.map((note) => {
                const m = safeMeta(note.meta);
                return (
                  <Link key={note.id} href={`/notes?note=${note.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", background: selected?.id === note.id ? "var(--blue-soft)" : undefined }}>
                    <div style={{ width: 9, height: 9, borderRadius: 3, background: m.color || "#fff", border: "1px solid var(--line-strong)", marginTop: 5, flex: "none" }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="row" style={{ gap: 4 }}>{m.pinned ? <Icon name="star" size={11} /> : null}<span className="title truncate">{note.title}</span></div>
                      <div className="sub truncate">{note.shared_by_name ? `Shared by ${note.shared_by_name}` : truncate(note.body || "Empty note", 45)}</div>
                      <div className="tiny muted">{formatDateTime(note.updated_at)}</div>
                    </div>
                  </Link>
                );
              })}
              {!notes.length ? <Empty icon="notes" title="No notes" message={q ? "No note matches this search." : "Create a quick note."} /> : null}
            </div>
          </Card>
        </div>

        <div className="stack">
          {selected ? (
            <Card style={{ background: meta.color || "var(--surface)" }}>
              <div className="card-head">
                <div className="row wrap">
                  <Badge tone={meta.pinned ? "amber" : selected.shared_by_name ? "blue" : "default"}>
                    {meta.pinned ? "Pinned" : selected.shared_by_name ? "Shared with you" : "Private note"}
                  </Badge>
                  <span className="tiny muted">Updated {formatDateTime(selected.updated_at)}</span>
                </div>
                {canManage ? (
                  <div className="row">
                    <form action={toggleNotePinAction}><input type="hidden" name="note_id" value={selected.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {meta.pinned ? "Unpin" : "Pin"}</button></form>
                    <form action={deleteNoteWithSharesAction}><input type="hidden" name="note_id" value={selected.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete</button></form>
                  </div>
                ) : <Badge tone="blue">Read only</Badge>}
              </div>
              {canManage ? (
                <form action={saveNoteWithRevisionAction}>
                  <div className="card-body stack-sm">
                    <input type="hidden" name="note_id" value={selected.id} />
                    <input name="title" defaultValue={selected.title} aria-label="Note title" style={{ fontSize: 20, fontWeight: 650, border: 0, background: "transparent", padding: "2px 0" }} />
                    <textarea name="body" defaultValue={selected.body || ""} rows={18} placeholder="Write anything…" style={{ border: 0, background: "transparent", resize: "vertical", fontSize: 14, lineHeight: 1.65 }} />
                    <div>
                      <label>Colour</label>
                      <div className="row" style={{ gap: 7 }}>
                        {colors.map((color) => (
                          <label key={color} style={{ margin: 0, cursor: "pointer" }}>
                            <input type="radio" name="color" value={color} defaultChecked={(meta.color || "#ffffff") === color} style={{ display: "none" }} />
                            <span className="swatch" style={{ display: "block", background: color, width: 26, height: 26 }} />
                          </label>
                        ))}
                      </div>
                    </div>
                    <div className="row-between wrap">
                      <label className="check" style={{ margin: 0 }}><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin this note</label>
                      <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save note</button>
                    </div>
                  </div>
                </form>
              ) : (
                <div className="card-body stack-sm">
                  <h2 style={{ margin: 0, fontSize: 22 }}>{selected.title}</h2>
                  <p className="small muted" style={{ margin: 0 }}>Shared read-only by {selected.shared_by_name}. Only the owner can edit it.</p>
                  <div className="small" style={{ whiteSpace: "pre-wrap", lineHeight: 1.7 }}>{selected.body || "Empty note."}</div>
                </div>
              )}
            </Card>
          ) : (
            <Card><Empty icon="notes" title="Select or create a note" message="Private notes stay with you. Shared notes are read-only." /></Card>
          )}

          {selected && canManage ? (
            <div className="grid grid-wide">
              <Card>
                <CardHeader title="Share this note" subtitle="One school member at a time. They can read it but cannot edit it." />
                <div className="card-body stack-sm">
                  <form action={shareNoteAction} className="row wrap" style={{ gap: 6 }}>
                    <input type="hidden" name="note_id" value={selected.id} />
                    <select name="user_id" required defaultValue="" aria-label="Person to share with" style={{ flex: 1, minWidth: 180 }}>
                      <option value="" disabled>Choose a school member</option>
                      {recipients.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                    </select>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="share" /> Share</button>
                  </form>
                  {shares.length ? (
                    <div className="stack-sm">
                      {shares.map((share) => (
                        <div key={share.id} className="row-between">
                          <span className="small"><strong>{share.subtitle || "School member"}</strong><span className="tiny muted"> · {formatDateTime(share.created_at)}</span></span>
                          <form action={revokeNoteShareAction}><input type="hidden" name="share_id" value={share.id} /><button className="btn btn-sm btn-ghost" type="submit">Revoke</button></form>
                        </div>
                      ))}
                    </div>
                  ) : <p className="small muted" style={{ margin: 0 }}>This note is not shared yet.</p>}
                </div>
              </Card>
              <Card>
                <CardHeader title="Version history" subtitle={`${revisions.length} saved version${revisions.length === 1 ? "" : "s"}`} />
                {revisions.length ? (
                  <div className="list">
                    {revisions.map((revision) => (
                      <div key={revision.id} className="list-item">
                        <div className="list-icon"><Icon name="activity" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="title tiny">Earlier version · {revision.subtitle || "Untitled note"}</div>
                          <div className="sub truncate">{truncate(revision.body || "Empty", 70)}</div>
                          <div className="tiny muted">{formatDateTime(revision.created_at)}</div>
                        </div>
                        <form action={deleteNoteRevisionAction}>
                          <input type="hidden" name="revision_id" value={revision.id} />
                          <button className="icon-btn" type="submit" aria-label="Delete old version" title="Delete old version"><Icon name="trash" size={14} /></button>
                        </form>
                      </div>
                    ))}
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>The next edit will keep the current content here.</p></div>}
              </Card>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function safeMeta(raw: string | null): { pinned?: boolean; color?: string } {
  try { return JSON.parse(raw || "{}"); } catch { return {}; }
}
