import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = { id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; owner_name: string; updated_at: string };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin" || !isStaff(user)) {
    return NextResponse.json({ error: "A school staff account is required for the career resource report." }, { status: 403 });
  }
  const rows = await all<Row>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.meta, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'career' AND r.school_id = ? AND r.visibility = 'school'
       AND COALESCE(r.meta::jsonb ->> 'kind', '') = 'resource'
       AND COALESCE(r.meta::jsonb ->> 'archived', 'false') <> 'true'
     ORDER BY r.updated_at DESC LIMIT 500`,
    user.school_id
  );
  const header = ["Title", "Pathway", "Description", "URL", "Owner", "Updated"];
  const lines = rows.map((row) => {
    let meta: { url?: string; pathway?: string } = {};
    try { meta = JSON.parse(row.meta || "{}") as typeof meta; } catch {}
    return [row.title, meta.pathway || row.subtitle || "", row.body || "", meta.url || "", row.owner_name, row.updated_at];
  });
  const csv = [header, ...lines].map((line) => line.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "career.report.export", "csv", { rows: rows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-career-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
