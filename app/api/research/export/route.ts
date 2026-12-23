import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string; title: string; subtitle: string | null; status: string; visibility: string;
  meta: string | null; owner_id: string; owner_name: string; updated_at: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "parent" || user.role === "district_admin") {
    return NextResponse.json({ error: "Research reports are for school students and staff." }, { status: 403 });
  }
  const staff = isStaff(user) ? 1 : 0;
  const rows = await all<Row>(
    `SELECT r.id, r.title, r.subtitle, r.status, r.visibility, r.meta, r.owner_id, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'research' AND r.school_id = ?
       AND (r.owner_id = ? OR (r.visibility = 'school' AND ? = 1))
     ORDER BY r.updated_at DESC LIMIT 500`,
    user.school_id, user.id, staff
  );
  const header = ["Title", "Owner", "Subject", "Status", "Visibility", "Progress", "Sources", "Updated"];
  const lines = rows.map((row) => {
    let meta: { progress?: number; sources?: unknown[]; subject?: string } = {};
    try { meta = JSON.parse(row.meta || "{}") as typeof meta; } catch {}
    return [
      row.title, row.owner_name, meta.subject || row.subtitle || "", row.status, row.visibility,
      Number(meta.progress || 0), Array.isArray(meta.sources) ? meta.sources.length : 0, row.updated_at,
    ];
  });
  const csv = [header, ...lines].map((line) => line.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "research.report.export", "csv", { rows: rows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-research-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
