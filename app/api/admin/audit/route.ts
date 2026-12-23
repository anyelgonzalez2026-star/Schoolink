import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type AuditRow = {
  id: string;
  created_at: string;
  action: string;
  target: string;
  meta: string | null;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: string | null;
};

function csvCell(value: unknown): string {
  let text = String(value ?? "").replace(/\r?\n/g, " ");
  // Prevent spreadsheet formula injection from actor names or free-form audit details.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isSchoolAdmin(user) || !user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const params = new URL(request.url).searchParams;
  const action = (params.get("action") || "").trim().toLowerCase();
  const actor = (params.get("actor") || "").trim().toLowerCase();
  const target = (params.get("target") || "").trim().toLowerCase();
  const from = (params.get("from") || "").trim();
  const to = (params.get("to") || "").trim();

  const where = ["al.school_id = ?"];
  const args: unknown[] = [user.school_id];
  if (action) { where.push("lower(al.action) LIKE ?"); args.push(`%${action}%`); }
  if (actor) { where.push("(lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ?)"); args.push(`%${actor}%`, `%${actor}%`); }
  if (target) { where.push("lower(coalesce(al.target, '')) LIKE ?"); args.push(`%${target}%`); }
  if (from) { where.push("al.created_at >= ?"); args.push(`${from}T00:00:00.000Z`); }
  if (to) { where.push("al.created_at <= ?"); args.push(`${to}T23:59:59.999Z`); }

  const rows = await all<AuditRow>(
    `SELECT al.id, al.created_at, al.action, al.target, al.meta,
            u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
     FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
     WHERE ${where.join(" AND ")}
     ORDER BY al.created_at DESC LIMIT 5000`,
    ...args
  );

  const header = ["id", "created_at", "actor_name", "actor_email", "actor_role", "action", "target", "meta"];
  const lines = [
    header.map(csvCell).join(","),
    ...rows.map((row) => [row.id, row.created_at, row.actor_name, row.actor_email, row.actor_role, row.action, row.target, row.meta].map(csvCell).join(",")),
  ];
  await logAudit(user.id, user.school_id, "audit.export", "audit_log", { action, actor, target, from, to, rows: rows.length });
  const filename = `schoolink-audit-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
