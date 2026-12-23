import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !["teacher", "assistant", "substitute", "admin", "principal", "it_admin"].includes(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const rows = await all<{
    id: string; owner_id: string; title: string; subtitle: string | null; status: string; visibility: string;
    meta: string | null; owner_name: string; created_at: string;
  }>(
    `SELECT r.id, r.owner_id, r.title, r.subtitle, r.status, r.visibility, r.meta, u.name AS owner_name, r.created_at
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'assignment_template' AND r.school_id = ? ORDER BY r.created_at DESC`, user.school_id
  );
  const visible = rows.filter((row) => {
    if (row.owner_id === user.id || isSchoolAdmin(user)) return true;
    let meta: { shared_with?: string[] } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    return (meta.shared_with || []).includes(user.id);
  });
  return csvResponse(
    ["Template", "Type", "Points", "Status", "Sharing", "Shared staff", "Review note", "Owner", "Created"],
    visible.map((row) => {
      let meta: { points?: number; shared_with?: string[]; review_note?: string } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      return [row.title, row.subtitle || "", meta.points || 100, row.status, row.visibility,
        (meta.shared_with || []).length, meta.review_note || "", row.owner_name, row.created_at];
    }),
    "assignment-templates.csv"
  );
}
