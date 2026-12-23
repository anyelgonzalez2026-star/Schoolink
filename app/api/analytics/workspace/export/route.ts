import { isDistrictAdmin, isStaff, requireUser } from "@/lib/auth";
import { all, now, run, uid } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  canReadAnalyticsRecord,
  csv,
  parseJsonObject,
  stringList,
  topicByKey,
  type AnalyticsRecord,
} from "@/lib/analytics-tools";

function response(body: string, filename: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isStaff(user) && !isDistrictAdmin(user)) {
    return new Response("Forbidden", { status: 403 });
  }
  const url = new URL(request.url);
  const topic = topicByKey((url.searchParams.get("topic") || "").slice(0, 30));
  if (topic.districtOnly && !isDistrictAdmin(user)) return new Response("Forbidden", { status: 403 });
  if (!topic.districtOnly && !isStaff(user)) return new Response("Forbidden", { status: 403 });

  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((cls) => cls.id));
  const rows = await all<AnalyticsRecord>(
    topic.districtOnly
      ? `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
         WHERE r.app = ? AND r.school_id IS NULL AND (r.meta::jsonb ->> 'district_id') = ? ORDER BY r.updated_at DESC LIMIT 500`
      : `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
         WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    topic.app,
    ...(topic.districtOnly ? [user.district_id] : [user.school_id])
  );

  const scoped = rows.filter((record) => canReadAnalyticsRecord(user, record, classIds));
  const header = ["id", "title", "type", "owner", "class", "visibility", "status", "review", "shared_with", "updated_at"];
  const body: unknown[][] = [header];
  const classNames = new Map(classRows.map((cls) => [cls.id, cls.name]));
  for (const record of scoped) {
    const meta = parseJsonObject(record.meta);
    body.push([
      record.id,
      record.title,
      topic.label,
      record.owner_name || record.owner_id,
      meta.class_id ? classNames.get(String(meta.class_id)) || String(meta.class_id) : "",
      record.visibility,
      record.status,
      String((meta.review as { status?: string } | null)?.status || ""),
      stringList(meta.shared_with).length,
      record.updated_at,
    ]);
  }

  await run("INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"),
    topic.districtOnly ? null : user.school_id,
    user.id,
    `analytics.${topic.key}.report`,
    `analytics_${topic.key}_export`,
    JSON.stringify({ rows: scoped.length, topic: topic.key }),
    now()
  ).catch(() => ({ changes: 0 }));

  return response(csv(body), `analytics-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv`);
}
