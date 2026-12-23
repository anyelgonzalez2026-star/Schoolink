import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

function cell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await requireUser();
  if (!user.school_id) return new Response("Forbidden", { status: 403 });
  if (!["admin", "principal", "it_admin"].includes(user.role)) return new Response("Forbidden", { status: 403 });
  const rows = await all<{
    id: string; agent_name: string; user_name: string; goal: string; status: string;
    approval_status: string; approved_by_name: string | null; created_at: string; finished_at: string | null;
  }>(
    `SELECT r.id, a.name AS agent_name, u.name AS user_name, r.goal, r.status, r.approval_status,
       ab.name AS approved_by_name, r.created_at, r.finished_at
     FROM agent_runs r JOIN agents a ON a.id = r.agent_id JOIN users u ON u.id = r.user_id
     LEFT JOIN users ab ON ab.id = r.approved_by
     WHERE a.school_id = ? ORDER BY r.created_at DESC`,
    user.school_id
  );
  const header = ["run_id", "agent", "requester", "goal", "status", "approval_status", "decided_by", "created_at", "finished_at"];
  const body = rows.map((row) => [
    row.id, row.agent_name, row.user_name, row.goal, row.status, row.approval_status,
    row.approved_by_name || "", row.created_at, row.finished_at || "",
  ]);
  const csv = [header, ...body].map((row) => row.map(cell).join(",")).join("\r\n");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-agent-safety-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
