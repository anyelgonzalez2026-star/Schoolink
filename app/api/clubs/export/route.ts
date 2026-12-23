import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = { id: string; title: string; subtitle: string | null; status: string; meta: string | null; advisor_name: string; updated_at: string };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function parse(meta: string | null): { members?: string[]; officers?: Array<{ name?: string; position?: string }>; advisor?: string; meeting?: string; capacity?: number } {
  try { return JSON.parse(meta || "{}"); } catch { return {}; }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin" || !isStaff(user)) {
    return NextResponse.json({ error: "Only school staff can export the club report." }, { status: 403 });
  }
  const rows = await all<Row>(
    `SELECT r.id, r.title, r.subtitle, r.status, r.meta, u.name AS advisor_name, r.updated_at
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'clubs' AND r.school_id = ? ORDER BY r.title`,
    user.school_id
  );
  const header = ["Club", "Advisor", "Meeting", "Members", "Capacity", "Officers", "Status", "Updated"];
  const lines = rows.map((row) => {
    const meta = parse(row.meta);
    return [
      row.title, meta.advisor || row.advisor_name, meta.meeting || row.subtitle || "",
      meta.members?.length || 0, meta.capacity || "", (meta.officers || []).map((officer) => `${officer.name || ""} (${officer.position || ""})`).join("; "),
      row.status, row.updated_at,
    ];
  });
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "club.report.export", "csv", { rows: lines.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-clubs-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
