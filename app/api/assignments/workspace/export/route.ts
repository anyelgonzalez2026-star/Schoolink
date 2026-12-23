import { NextResponse } from "next/server";
import { isSchoolAdmin, isStaff, logAudit, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { ASSIGNMENT_TOPICS, parseAssignmentMeta, topicByKey } from "@/lib/assignment-tools";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""').slice(0, 2000)}"`;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Staff only." }, { status: 403 });
  const url = new URL(request.url);
  const key = url.searchParams.get("topic") || "";
  const topic = key ? topicByKey(key) : undefined;
  const topics = topic ? [topic] : ASSIGNMENT_TOPICS;
  const appMarks = topics.map(() => "?").join(",");

  const rows = await all<{
    id: string; app: string; title: string; body: string | null; visibility: string; owner_id: string;
    meta: string | null; created_at: string; updated_at: string; owner_name: string;
  }>(
    `SELECT r.id, r.app, r.title, r.body, r.visibility, r.owner_id, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app IN (${appMarks}) AND r.status = 'active'
     ORDER BY r.updated_at DESC LIMIT 1000`,
    user.school_id, ...topics.map((item) => item.app)
  );

  const visible = rows.filter((row) => {
    if (row.owner_id === user.id || isSchoolAdmin(user)) return true;
    const meta = parseAssignmentMeta(row.meta);
    return (meta.shared_with || []).includes(user.id);
  });

  const header = ["id", "topic", "title", "owner", "class", "assignment", "student", "due_at", "points", "policy", "labels", "shared_with", "review", "review_note", "updated_at"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of visible) {
    const meta = parseAssignmentMeta(row.meta);
    const label = ASSIGNMENT_TOPICS.find((item) => item.app === row.app)?.plural || row.app;
    lines.push([
      row.id, label, row.title, row.owner_name, meta.class_id || "", meta.assignment_id || "",
      meta.student_name || "", meta.due_at || "", meta.points ?? "", meta.policy || "",
      (meta.labels || []).join(" "), (meta.shared_with || []).join(" "),
      meta.review?.status || "", meta.review?.note || "", row.updated_at,
    ].map(csvCell).join(","));
  }
  await logAudit(user.id, user.school_id, "assign.workspace.export", topic?.app || "all", { rows: visible.length });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-assignments-${topic?.key || "all"}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
