import Link from "next/link";
import { notFound } from "next/navigation";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import { one } from "@/lib/db";
import { PageHeader, Card, Badge } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import type { BoardData, BoardStroke } from "@/components/productivity/types";

export const metadata = { title: "Shared whiteboard" };

function strokesOf(raw: string | null): BoardStroke[] {
  try {
    const data = JSON.parse(raw || "{}") as BoardData;
    if (!Array.isArray(data.strokes)) return [];
    return data.strokes.filter((stroke) =>
      stroke && typeof stroke.color === "string" && Number.isFinite(stroke.size) && Array.isArray(stroke.points) &&
      stroke.points.length > 1 && stroke.points.every((point) => Array.isArray(point) && point.length === 2 && point.every((value) => Number.isFinite(value)))
    ).slice(0, 2000);
  } catch { return []; }
}

export default async function SharedWhiteboardPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  if (!user.school_id) notFound();
  const board = await one<{ id: string; school_id: string; owner_id: string; title: string; meta: string | null; updated_at: string; owner_name: string }>(
    `SELECT b.id, b.school_id, b.owner_id, b.title, b.meta, b.updated_at, u.name AS owner_name
     FROM records b JOIN users u ON u.id = b.owner_id
     WHERE b.id = ? AND b.app = 'whiteboard' AND b.school_id = ? AND b.status = 'active'`,
    id, user.school_id
  );
  if (!board) notFound();
  const shared = board.owner_id === user.id || isSchoolAdmin(user) || !!(await one(
    `SELECT 1 FROM records WHERE app = 'whiteboard_share' AND school_id = ? AND status = 'active'
       AND title = ? AND (meta::jsonb ->> 'user_id') = ?`,
    user.school_id, board.id, user.id
  ));
  if (!shared) notFound();
  const strokes = strokesOf(board.meta);

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/whiteboard">Whiteboard</Link><Icon name="chevron-right" size={12} /><span>{board.title}</span>
      </div>
      <PageHeader
        eyebrow="Read-only board"
        title={board.title}
        subtitle={`Owned by ${board.owner_name} · updated ${formatDateTime(board.updated_at)}`}
        actions={<div className="row wrap"><a className="btn btn-sm" href={`/api/whiteboard/${board.id}/export`}><Icon name="download" /> Export SVG</a><Link className="btn btn-sm" href="/whiteboard"><Icon name="whiteboard" /> Back to my boards</Link></div>}
      />
      <Card>
        <div className="card-head"><h2>Shared canvas</h2><Badge tone="blue">View only</Badge></div>
        <div className="card-body">
          <div style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
            <svg viewBox="0 0 1000 1000" role="img" aria-label={`Whiteboard drawing: ${board.title}`} style={{ display: "block", width: "100%", height: "auto", aspectRatio: "1 / 1", backgroundImage: "linear-gradient(#e8eef7 1px, transparent 1px), linear-gradient(90deg, #e8eef7 1px, transparent 1px)", backgroundSize: "24px 24px" }}>
              <title>{board.title}</title>
              {strokes.map((stroke, index) => (
                <polyline
                  key={index}
                  points={stroke.points.map(([x, y]) => `${x * 1000},${y * 1000}`).join(" ")}
                  fill="none"
                  stroke={stroke.erase ? "#ffffff" : stroke.color}
                  strokeWidth={Math.max(1, stroke.size)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            </svg>
          </div>
          <p className="small muted" style={{ margin: "10px 0 0" }}>{strokes.length} stroke{strokes.length === 1 ? "" : "s"}. This shared copy cannot be edited. Only the owner can change the board.</p>
        </div>
      </Card>
    </div>
  );
}
