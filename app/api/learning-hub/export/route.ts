import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all, audit } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  canReadLearningRecord,
  csv,
  parseJsonObject,
  stringList,
  topicByKey,
  type LearningRecord,
} from "@/lib/student-learning-tools";

export async function GET(request: Request) {
  const user = await requireUser();
  if (!user.school_id) return new Response("Forbidden", { status: 403 });
  const url = new URL(request.url);
  const topic = topicByKey((url.searchParams.get("topic") || "").slice(0, 40));

  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((cls) => cls.id));
  const classNames = new Map(classRows.map((cls) => [cls.id, cls.name]));
  const childIds = user.role === "parent"
    ? new Set((await all<{ id: string }>(
        "SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
      )).map((row) => row.id))
    : new Set<string>();

  const rows = await all<LearningRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    topic.app, user.school_id
  );

  const scoped = rows.filter((record) => {
    const meta = parseJsonObject(record.meta);
    if (user.role === "parent") {
      if (!meta.student_id || !childIds.has(meta.student_id)) return false;
      return meta.audience === "families" || meta.audience === "class";
    }
    if (isStaff(user) || isSchoolAdmin(user)) return canReadLearningRecord(user, record, classIds);
    return canReadLearningRecord(user, record, classIds);
  });

  const body: unknown[][] = [["id", "title", "topic", "owner", "class", "audience", "status", "review", "labels", "shared_with", "updated_at"]];
  for (const record of scoped) {
    const meta = parseJsonObject(record.meta);
    body.push([
      record.id,
      record.title,
      topic.label,
      record.owner_name || record.owner_id,
      meta.class_id ? classNames.get(meta.class_id) || meta.class_id : "",
      meta.audience || "private",
      record.status,
      meta.review?.status || "",
      (meta.labels || []).join(" "),
      stringList(meta.shared_with).join(" "),
      record.updated_at,
    ]);
  }

  await audit(user.id, user.school_id, `learning.${topic.key}.report`, `learning_${topic.key}_export`, { rows: scoped.length }).catch(() => {});
  return new Response(csv(body), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="learning-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
