import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { one } from "@/lib/db";
import type { BoardData, BoardStroke } from "@/components/productivity/types";

export const runtime = "nodejs";

function escapeXml(value: string): string {
  const entities: Record<string, string> = { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" };
  return value.replace(/[<>&"']/g, (char) => entities[char] || char);
}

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

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { id } = await context.params;
  const board = await one<{ id: string; owner_id: string; title: string; meta: string | null }>(
    "SELECT id, owner_id, title, meta FROM records WHERE id = ? AND app = 'whiteboard' AND school_id = ? AND status = 'active'",
    id, user.school_id
  );
  if (!board) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const allowed = board.owner_id === user.id || isSchoolAdmin(user) || !!(await one(
    `SELECT 1 FROM records WHERE app = 'whiteboard_share' AND school_id = ? AND status = 'active'
       AND title = ? AND (meta::jsonb ->> 'user_id') = ?`,
    user.school_id, board.id, user.id
  ));
  if (!allowed) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const strokes = strokesOf(board.meta);
  const title = escapeXml(board.title.slice(0, 120));
  const content = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" width="1000" height="1000">',
    `<title>${title}</title>`,
    '<rect width="1000" height="1000" fill="#ffffff"/>',
    ...strokes.map((stroke) => `<polyline points="${stroke.points.map(([x, y]) => `${x * 1000},${y * 1000}`).join(" ")}" fill="none" stroke="${escapeXml(stroke.color)}" stroke-width="${Math.max(1, stroke.size)}" stroke-linecap="round" stroke-linejoin="round"/>`),
    "</svg>",
  ].join("\n");
  const filename = `${board.title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "whiteboard"}.svg`;
  return new NextResponse(content, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
