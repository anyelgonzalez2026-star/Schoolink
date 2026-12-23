import { NextResponse } from "next/server";
import { requireUser, canAccessClass, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseDocMeta } from "@/lib/docs-tools";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""').slice(0, 1000)}"`;
}

export async function GET() {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Staff only." }, { status: 403 });
  const rows = await all<{
    id: string; owner_id: string; title: string; visibility: string; meta: string | null;
    updated_at: string; owner_name: string;
  }>(
    `SELECT r.id, r.owner_id, r.title, r.visibility, r.meta, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'studio' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    user.school_id
  );
  const visible = [];
  for (const row of rows) {
    if (row.owner_id === user.id || isSchoolAdmin(user) || row.visibility === "school") {
      visible.push(row);
      continue;
    }
    const classId = String(parseDocMeta(row.meta).class_id || "");
    if (row.visibility === "class" && classId && (await canAccessClass(user, classId))) visible.push(row);
  }
  const lines = [["id", "title", "owner", "visibility", "pinned", "archived", "updated_at"].map(cell).join(",")];
  for (const row of visible) {
    const meta = parseDocMeta(row.meta);
    lines.push([row.id, row.title, row.owner_name, row.visibility, meta.pinned === true, meta.archived === true, row.updated_at].map(cell).join(","));
  }
  await logAudit(user.id, user.school_id, "studio.export", "studio", { rows: visible.length });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-studio-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
