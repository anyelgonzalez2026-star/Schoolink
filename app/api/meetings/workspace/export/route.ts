import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseMeetingMeta, topicByKey } from "@/lib/meetings-wave13";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) {
    return new Response("Forbidden", { status: 403 });
  }
  const url = new URL(request.url);
  const topic = topicByKey(url.searchParams.get("topic"));
  if (!topic) return new Response("Unknown topic", { status: 400 });
  const rows = await all<{ id: string; title: string; subtitle: string | null; status: string; meta: string | null; updated_at: string; owner_name: string | null }>(
    `SELECT r.id, r.title, r.subtitle, r.status, r.meta, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC`,
    topic.app, user.school_id
  );
  const header = ["id", "title", "subtitle", "status", "owner", "pinned", "labels", "shared_with", "review", "updated_at"];
  const lines = [header.join(",")];
  for (const row of rows) {
    const meta = parseMeetingMeta(row.meta);
    lines.push([
      row.id, row.title, row.subtitle || "", row.status, row.owner_name || "",
      meta.pinned ? "yes" : "no", (meta.labels || []).join("; "), (meta.shared_with || []).join("; "),
      meta.review?.status || "", row.updated_at,
    ].map(csvCell).join(","));
  }
  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="meetings-${topic.key}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
