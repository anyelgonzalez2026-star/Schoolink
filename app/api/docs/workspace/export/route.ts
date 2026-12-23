import { NextResponse } from "next/server";
import { requireUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { kindByKey, parseDocMeta, docMetaList, docMetaReview } from "@/lib/docs-tools";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""').slice(0, 2000)}"`;
}

export async function GET(request: Request) {
  const user = await requireUser();
  const url = new URL(request.url);
  const kind = kindByKey(url.searchParams.get("kind") || "collab");
  if (!kind) return NextResponse.json({ error: "Unknown workspace type." }, { status: 400 });
  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Staff only." }, { status: 403 });

  const rows = await all<{
    id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
    status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
  }>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    kind.app, user.school_id
  );

  const visible = rows.filter((row) => {
    if (row.owner_id === user.id || isSchoolAdmin(user) || row.visibility === "school") return true;
    const meta = parseDocMeta(row.meta);
    return docMetaList(meta.shared_with).includes(user.id);
  });

  const header = ["id", "title", "subtitle", "owner", "status", "visibility", "review", "review_note", "created_at", "updated_at"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of visible) {
    const review = docMetaReview(parseDocMeta(row.meta).review);
    lines.push([
      row.id, row.title, row.subtitle, row.owner_name, row.status, row.visibility,
      review?.status || "", review?.note || "", row.created_at, row.updated_at,
    ].map(csvCell).join(","));
  }
  await logAudit(user.id, user.school_id, "docs.workspace.export", kind.app, { rows: visible.length });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${kind.key}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
