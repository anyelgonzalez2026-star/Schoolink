import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { WhiteboardClient } from "@/components/productivity/WhiteboardClient";
import { PageHeader, Card, CardHeader, Empty, Badge, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";
import { revokeWhiteboardShareAction, shareWhiteboardAction } from "@/app/actions/whiteboard-extra";
import type { BoardData } from "@/components/productivity/types";

export const metadata = { title: "Whiteboard" };

const EMPTY: BoardData = { strokes: [] };

type BoardRow = { id: string; owner_id: string; title: string; meta: string | null; updated_at: string };
type SharedBoard = { share_id: string; board_id: string; title: string; owner_name: string; updated_at: string };

export default async function WhiteboardPage({ searchParams }: { searchParams: Promise<{ board?: string; new?: string; shared?: string; revoked?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const boards = user.school_id
    ? await all<BoardRow>(
      "SELECT id, owner_id, title, meta, updated_at FROM records WHERE app = 'whiteboard' AND school_id = ? AND (owner_id = ? OR ? = 1) AND status = 'active' ORDER BY updated_at DESC",
      user.school_id, user.id, ["admin", "principal"].includes(user.role) ? 1 : 0
    )
    : [];
  const sharedBoards = user.school_id
    ? await all<SharedBoard>(
      `SELECT s.id AS share_id, b.id AS board_id, b.title, b.updated_at, u.name AS owner_name
       FROM records s JOIN records b ON b.id = s.title AND b.app = 'whiteboard'
       JOIN users u ON u.id = b.owner_id
       WHERE s.app = 'whiteboard_share' AND s.school_id = ? AND s.status = 'active'
         AND (s.meta::jsonb ->> 'user_id') = ? AND b.status = 'active'
       ORDER BY b.updated_at DESC`,
      user.school_id, user.id
    )
    : [];
  const selected = sp.new ? undefined : (boards.find((board) => board.id === sp.board) || boards[0]);
  let data = EMPTY;
  if (selected) { try { data = { ...EMPTY, ...(JSON.parse(selected.meta || "{}") as BoardData) }; } catch {} }
  const canManage = !!selected && selected.owner_id === user.id;
  const recipients = canManage && user.school_id
    ? await all<{ id: string; name: string }>("SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id <> ? ORDER BY name LIMIT 100", user.school_id, user.id)
    : [];
  const shares = canManage && selected
    ? await all<{ id: string; subtitle: string | null; created_at: string }>(
      "SELECT id, subtitle, created_at FROM records WHERE app = 'whiteboard_share' AND school_id = ? AND owner_id = ? AND title = ? AND status = 'active' ORDER BY created_at DESC",
      user.school_id, user.id, selected.id
    )
    : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Collaboration canvas"
        title="Whiteboard"
        subtitle="Sketch ideas, explain a concept, or run a class brainstorm. Boards save to your workspace and can be shared read-only."
        actions={<Link href="/whiteboard?new=1" className="btn btn-sm btn-primary"><Icon name="plus" /> New board</Link>}
      />
      {sp.shared ? <div className="mb-2"><Alert tone="success">Board shared read-only and the recipient was notified.</Alert></div> : null}
      {sp.revoked ? <div className="mb-2"><Alert tone="success">Board access revoked.</Alert></div> : null}

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 16, alignItems: "start" }}>
        <div className="stack">
          <Card>
            <div className="card-head"><h2>My boards</h2><Badge>{boards.length}</Badge></div>
            <div className="list">
              {boards.map((board) => (
                <Link key={board.id} href={`/whiteboard?board=${board.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", background: selected?.id === board.id ? "var(--blue-soft)" : undefined }}>
                  <div className="list-icon"><Icon name="whiteboard" /></div>
                  <div style={{ minWidth: 0 }}><div className="title truncate">{board.title}</div><div className="sub">{formatDate(board.updated_at)}</div></div>
                </Link>
              ))}
              {!boards.length ? <div className="card-body"><Empty icon="whiteboard" title="No boards" message="Create a board to draw." /></div> : null}
            </div>
          </Card>
          <Card>
            <div className="card-head"><h2>Shared with me</h2><Badge>{sharedBoards.length}</Badge></div>
            <div className="list">
              {sharedBoards.map((board) => (
                <Link key={board.share_id} href={`/whiteboard/view/${board.board_id}`} className="list-item" style={{ textDecoration: "none", color: "inherit" }}>
                  <div className="list-icon"><Icon name="eye" /></div>
                  <div style={{ minWidth: 0 }}><div className="title truncate">{board.title}</div><div className="sub">{board.owner_name} · {formatDate(board.updated_at)}</div></div>
                </Link>
              ))}
              {!sharedBoards.length ? <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No read-only boards are shared with you.</p></div> : null}
            </div>
          </Card>
        </div>
        <div className="stack">
          <div>
            <WhiteboardClient id={selected?.id || null} initialTitle={selected?.title || "Untitled board"} initialData={data} />
          </div>
          {selected ? (
            <Card>
              <CardHeader
                title="Board sharing"
                subtitle={canManage ? "Share a read-only copy view. The recipient cannot edit the board." : "Only the owner can share this board."}
                action={<Link className="btn btn-sm" href={`/whiteboard/view/${selected.id}`}><Icon name="eye" /> Read-only view</Link>}
              />
              <div className="card-body stack-sm">
                {canManage ? (
                  <form action={shareWhiteboardAction} className="row wrap" style={{ gap: 6 }}>
                    <input type="hidden" name="board_id" value={selected.id} />
                    <select name="user_id" required defaultValue="" aria-label="Person to share with" style={{ flex: 1, minWidth: 180 }}>
                      <option value="" disabled>Choose a school member</option>
                      {recipients.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                    </select>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="share" /> Share</button>
                  </form>
                ) : null}
                {shares.length ? shares.map((share) => (
                  <div key={share.id} className="row-between">
                    <span className="small"><strong>{share.subtitle || "School member"}</strong><span className="tiny muted"> · {formatDateTime(share.created_at)}</span></span>
                    {canManage ? <form action={revokeWhiteboardShareAction}><input type="hidden" name="share_id" value={share.id} /><button className="btn btn-sm btn-ghost" type="submit">Revoke</button></form> : null}
                  </div>
                )) : <p className="small muted" style={{ margin: 0 }}>This board is not shared yet.</p>}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
