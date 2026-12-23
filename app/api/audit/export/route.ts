import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type AuditRow = {
  id: string;
  created_at: string;
  action: string;
  target: string | null;
  meta: string | null;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: string | null;
};

function csvCell(value: unknown): string {
  let text = String(value ?? "").replace(/\r?\n/g, " ");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isSchoolAdmin(user) || !user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const params = new URL(request.url).searchParams;
  const q = (params.get("q") || "").trim().slice(0, 120);
  const action = (params.get("action") || "").trim().slice(0, 120);
  const actor = (params.get("actor") || "").trim().slice(0, 120);
  const target = (params.get("target") || "").trim().slice(0, 120);
  const from = (params.get("from") || "").trim().slice(0, 10);
  const to = (params.get("to") || "").trim().slice(0, 10);

  const where = ["al.school_id = ?"];
  const args: unknown[] = [user.school_id];
  if (q) {
    where.push("(lower(al.action) LIKE ? OR lower(coalesce(al.target, '')) LIKE ? OR lower(coalesce(al.meta, '')) LIKE ? OR lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ?)");
    const like = `%${q.toLowerCase()}%`;
    args.push(like, like, like, like, like);
  }
  if (action) { where.push("lower(al.action) LIKE ?"); args.push(`%${action.toLowerCase()}%`); }
  if (actor) {
    where.push("(lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ?)");
    const like = `%${actor.toLowerCase()}%`;
    args.push(like, like);
  }
  if (target) { where.push("lower(coalesce(al.target, '')) LIKE ?"); args.push(`%${target.toLowerCase()}%`); }
  if (from) { where.push("al.created_at >= ?"); args.push(`${from}T00:00:00.000Z`); }
  if (to) { where.push("al.created_at <= ?"); args.push(`${to}T23:59:59.999Z`); }

  const rows = await all<AuditRow>(
    `SELECT al.id, al.created_at, al.action, al.target, al.meta,
            u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
     FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
     WHERE ${where.join(" AND ")}
     ORDER BY al.created_at DESC, al.id DESC LIMIT 5000`,
    ...args
  );

  const header = ["id", "created_at", "actor_name", "actor_email", "actor_role", "action", "target", "meta"];
  const lines = [
    header.map(csvCell).join(","),
    ...rows.map((row) => [row.id, row.created_at, row.actor_name, row.actor_email, row.actor_role, row.action, row.target, row.meta].map(csvCell).join(",")),
  ];
  await logAudit(user.id, user.school_id, "audit.export", "audit_history", {
    q, action, actor, target, from, to, rows: rows.length,
  });
  const filename = `schoolink-audit-history-${new Date().toISOString().slice(0, 10)}.csv`;
  return new NextResponse(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
