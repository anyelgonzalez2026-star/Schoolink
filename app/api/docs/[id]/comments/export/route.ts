import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";

function cell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in required.", { status: 401 });
  const { id } = await context.params;
  const doc = await one<{ id: string; school_id: string; owner_id: string; title: string }>(
    "SELECT id, school_id, owner_id, title FROM docs WHERE id = ?", id
  );
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  if (!user.school_id || doc.school_id !== user.school_id) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only the owner can export review comments." }, { status: 403 });
  }
  const rows = await all<{ id: string; body: string | null; status: string; meta: string | null; created_at: string; name: string }>(
    `SELECT r.id, r.body, r.status, r.meta, r.created_at, u.name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'doc_comment' AND r.school_id = ? AND (r.meta::jsonb ->> 'doc_id') = ? ORDER BY r.created_at`,
    doc.school_id, id
  );
  const csv = [
    ["Document", "Comment author", "Comment", "Status", "Pinned", "Review note", "Created"],
    ...rows.map((row) => {
      let meta: { pinned?: boolean; review_note?: string } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      return [doc.title, row.name, row.body || "", row.status, meta.pinned ? "yes" : "no", meta.review_note || "", row.created_at];
    }),
  ].map((row) => row.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="document-${id}-comments.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
