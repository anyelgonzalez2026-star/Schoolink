import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = { id: string; owner_id: string; owner_name: string; title: string; body: string | null; status: string; meta: string | null; created_at: string };

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function meta(value: string | null): { scheduled_at?: string; minutes?: number; set_title?: string; note?: string } {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required." }, { status: 403 });
  }
  const owners = user.role === "parent"
    ? (await all<{ id: string }>("SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id)).map((row) => row.id)
    : [user.id];
  if (!owners.length) {
    return new NextResponse("\uFEFFOwner,Status,Title,Scheduled,Minutes,Set,Note,Created\r\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "private, no-store" } });
  }
  const rows = await all<Row>(
    `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.body, r.status, r.meta, r.created_at
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'study_session' AND r.school_id = ? AND r.owner_id IN (${owners.map(() => "?").join(",")})
     ORDER BY r.created_at DESC LIMIT 1000`,
    user.school_id, ...owners
  );
  const header = ["Owner", "Status", "Title", "Scheduled", "Minutes", "Set", "Note", "Created"];
  const lines = [
    header.map(csv).join(","),
    ...rows.map((row) => {
      const data = meta(row.meta);
      return [row.owner_name, row.status, row.title, data.scheduled_at || "", data.minutes || 25, data.set_title || "", data.note || row.body || "", row.created_at].map(csv).join(",");
    }),
  ];
  await logAudit(user.id, user.school_id, "study.sessions.export", "csv", { rows: rows.length, scope: user.role });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-study-sessions-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
