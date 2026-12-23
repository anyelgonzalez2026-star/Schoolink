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
  const doc = await one<{ id: string; school_id: string; owner_id: string; title: string; visibility: string }>(
    "SELECT id, school_id, owner_id, title, visibility FROM docs WHERE id = ?", id
  );
  if (!doc) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  if (!user.school_id || doc.school_id !== user.school_id) return NextResponse.json({ error: "Document not found." }, { status: 404 });
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only the owner can export document permissions." }, { status: 403 });
  }
  const shares = await all<{ name: string; email: string; permission: string; status: string; updated_at: string }>(
    `SELECT u.name, u.email, r.body AS permission, r.status, r.updated_at FROM records r
     JOIN users u ON u.id = (r.meta::jsonb ->> 'user_id')
     WHERE r.app = 'doc_share' AND r.school_id = ? AND (r.meta::jsonb ->> 'doc_id') = ? ORDER BY u.name`,
    doc.school_id, id
  );
  const csv = [
    ["Document", "Access", "Person", "Email", "Permission", "Status", "Updated"],
    [doc.title, doc.visibility, "Owner", "", "owner", "active", ""],
    ...shares.map((share) => [doc.title, doc.visibility, share.name, share.email, share.permission, share.status, share.updated_at]),
  ].map((row) => row.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="document-${id}-permissions.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
