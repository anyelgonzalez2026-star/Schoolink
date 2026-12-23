import { isSchoolAdmin, requireUser } from "@/lib/auth";
import { all, now, run, uid } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  assessStringList,
  assessTopicByKey,
  canReadAssessRecord,
  csv,
  isAssessStaff,
  parseAssessMeta,
  type AssessRecord,
} from "@/lib/assess-wave13";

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
  if (!isAssessStaff(user)) return new Response("Forbidden", { status: 403 });
  const url = new URL(request.url);
  const topic = assessTopicByKey((url.searchParams.get("topic") || "").slice(0, 30));
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((cls) => cls.id));
  const classNames = new Map(classRows.map((cls) => [cls.id, cls.name]));
  const rows = await all<AssessRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    topic.app,
    user.school_id
  );
  const scoped = rows.filter((record) => canReadAssessRecord(user, record, classIds));
  const header = ["id", "title", "type", "owner", "class", "visibility", "status", "review", "shared_with", "updated_at"];
  const body: unknown[][] = [header];
  const isAdmin = isSchoolAdmin(user);
  for (const record of scoped) {
    const meta = parseAssessMeta(record.meta);
    body.push([
      record.id,
      record.title,
      topic.label,
      record.owner_name || record.owner_id,
      meta.class_id ? classNames.get(String(meta.class_id)) || String(meta.class_id) : "",
      record.visibility,
      record.status,
      String((meta.review as { status?: string } | null)?.status || ""),
      assessStringList(meta.shared_with).length,
      record.updated_at,
    ]);
  }
  await run(
    "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"),
    user.school_id,
    user.id,
    `assess.${topic.key}.report`,
    `assess_${topic.key}_export`,
    JSON.stringify({ rows: scoped.length, topic: topic.key, admin: isAdmin }),
    now()
  ).catch(() => ({ changes: 0 }));
  return response(csv(body), `assess-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv`);
}
