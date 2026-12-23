import { isStaff, requireUser } from "@/lib/auth";
import { all, audit } from "@/lib/db";
import { kindByKey, parsePlayMeta } from "@/lib/play-wave13";

function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map((cell) => {
    const text = String(cell ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(",")).join("\n");
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) return new Response("Forbidden", { status: 403 });
  const url = new URL(request.url);
  const kind = kindByKey((url.searchParams.get("tab") || "").slice(0, 30));
  if (!kind || !kind.verbs.includes("report")) return new Response("This game record type has no report.", { status: 404 });
  const id = (url.searchParams.get("id") || "").slice(0, 120);
  const rows = await all<{ id: string; title: string; body: string | null; meta: string | null; status: string; created_at: string; owner_name: string }>(
    `SELECT r.id, r.title, r.body, r.meta, r.status, r.created_at, u.name AS owner_name
       FROM records r LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.app = ? AND r.school_id = ? AND (? = '' OR r.id = ?) ORDER BY r.created_at DESC LIMIT 500`,
    kind.app, user.school_id, id, id
  );
  const body: unknown[][] = [["id", "title", "mode", "audience", "grade", "status", "review", "labels", "owner", "created_at"]];
  for (const row of rows) {
    const meta = parsePlayMeta(row.meta);
    body.push([row.id, row.title, meta.mode, meta.audience, meta.grade, row.status, meta.review?.status || "", (meta.labels || []).join("; "), row.owner_name || "", row.created_at]);
  }
  await audit(user.id, user.school_id, `game.${kind.kind}.report`, id || kind.app, { count: rows.length });
  return new Response(csv(body), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="game-${kind.kind}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
