import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";

function cell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) return new Response("Forbidden", { status: 403 });
  const rows = await all<{ title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; updated_at: string }>(
    "SELECT title, subtitle, body, status, meta, updated_at FROM records WHERE app = 'game_library' AND school_id = ? ORDER BY updated_at DESC LIMIT 300",
    user.school_id
  );
  const body: unknown[][] = [["Library", "Subject", "Grade band", "Games", "Status", "Description", "Updated"]];
  for (const row of rows) {
    let meta: { grade_band?: string; game_ids?: string[] } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    body.push([row.title, row.subtitle || "General", meta.grade_band || "", Array.isArray(meta.game_ids) ? meta.game_ids.length : 0, row.status, row.body || "", row.updated_at]);
  }
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(body.map((row) => row.map(cell).join(",")).join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-game-libraries-${stamp}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
