import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = { id: string; title: string; body: string | null; meta: string | null; created_at: string; updated_at: string; owner_name: string };

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isStaff(user)) return NextResponse.json({ error: "Staff access is required." }, { status: 403 });
  const rows = await all<Row>(
    `SELECT r.id, r.title, r.body, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'report_schedule' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1)
     ORDER BY r.created_at DESC`,
    user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
  );
  const header = ["Schedule", "Owner", "Report type", "Frequency", "Range", "Class", "Term", "Note", "Last generated", "Created"];
  const lines = rows.map((row) => {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(row.meta || "{}") as Record<string, unknown>; } catch {}
    const filters = (meta.filters || {}) as { range?: string; class_id?: string; term?: string };
    return [
      row.title, row.owner_name, String(meta.report_type || ""), String(meta.frequency || ""),
      filters.range || "", filters.class_id || "", filters.term || "", row.body || "",
      String(meta.last_generated || ""), row.created_at,
    ].map(csv).join(",");
  });
  await logAudit(user.id, user.school_id, "report.schedules.export", "csv", { rows: rows.length });
  return new NextResponse(`\uFEFF${[header.map(csv).join(","), ...lines].join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-report-schedules-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
