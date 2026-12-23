import { NextRequest } from "next/server";
import { isStaff, logAudit, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { csvCell, parseSchedMeta, stringList, topicByKey } from "@/lib/scheduling-tools";

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) {
    return new Response("Forbidden", { status: 403 });
  }
  const topic = topicByKey(request.nextUrl.searchParams.get("topic") || "");
  if (!topic) return new Response("Unknown scheduling area", { status: 404 });
  if (topic.adminOnly && user.role !== "admin" && user.role !== "principal") {
    return new Response("Forbidden", { status: 403 });
  }
  const q = (request.nextUrl.searchParams.get("q") || "").trim().slice(0, 120);
  const rows = await all<{ id: string; title: string; body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string }>(
    `SELECT id, title, body, status, visibility, meta, created_at, updated_at FROM records
     WHERE app = ? AND school_id = ? ${q ? "AND (title ILIKE ? OR body ILIKE ?)" : ""} ORDER BY updated_at DESC LIMIT 1000`,
    ...(q ? [topic.app, user.school_id, `%${q}%`, `%${q}%`] : [topic.app, user.school_id])
  );
  const header = ["id", "title", "date", "start", "end", "timezone", "repeat", "class", "location", "labels", "status", "visibility", "shared_with", "notes", "updated_at"];
  const lines = [header.join(",")];
  for (const row of rows) {
    const meta = parseSchedMeta(row.meta);
    lines.push([
      row.id, row.title, meta.date || "", meta.start_time || "", meta.end_time || "", meta.timezone || "",
      meta.repeat || "none", meta.class_name || "", meta.location || "", stringList(meta.labels).join("; "),
      row.status, row.visibility, stringList(meta.shared_with).join("; "), row.body || "", row.updated_at,
    ].map(csvCell).join(","));
  }
  await logAudit(user.id, user.school_id, "calendar.sched.report", topic.app, { topic: topic.key, rows: rows.length, q });
  return new Response(`${lines.join("\n")}\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${topic.key}-schedule-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
