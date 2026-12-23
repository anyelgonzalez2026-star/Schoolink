import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { parseClassMeta, TOOLKIT_TOPICS } from "@/lib/classroom-tools";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

async function canManageClass(userId: string, schoolId: string, role: string, classId: string) {
  const cls = await one<{ id: string; school_id: string; teacher_id: string }>(
    "SELECT id, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0",
    classId
  );
  if (!cls || cls.school_id !== schoolId) return false;
  if (cls.teacher_id === userId) return true;
  if (["admin", "principal"].includes(role)) return true;
  return !!await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled' AND role IN ('co_teacher','teacher')",
    classId, userId
  );
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Classroom reports are for school staff only" }, { status: 403 });
  }
  const url = new URL(request.url);
  const classId = (url.searchParams.get("class_id") || "").slice(0, 80);
  const topicKey = (url.searchParams.get("topic") || "").slice(0, 30);
  if (!classId) return NextResponse.json({ error: "A class is required" }, { status: 400 });
  if (!(await canManageClass(user.id, user.school_id, user.role, classId))) {
    return NextResponse.json({ error: "Only the class teaching team or a school administrator can export this report" }, { status: 403 });
  }
  const topic = TOOLKIT_TOPICS.find((item) => item.key === topicKey);
  if (!topic) return NextResponse.json({ error: "Unknown classroom report type" }, { status: 400 });
  const rows = await all<{
    id: string; app: string; title: string; subtitle: string | null; body: string | null;
    status: string; owner_id: string; owner_name: string | null; meta: string | null; updated_at: string;
  }>(
    `SELECT r.id, r.app, r.title, r.subtitle, r.body, r.status, r.owner_id, u.name AS owner_name, r.meta, r.updated_at
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app = ? AND (r.meta::jsonb ->> 'class_id') = ?
     ORDER BY r.updated_at DESC LIMIT 1000`,
    user.school_id, topic.app, classId
  );
  const csvRows = rows.map((row) => {
    const meta = parseClassMeta(row.meta);
    return [
      row.id,
      topic.label,
      row.title,
      row.subtitle || "",
      row.status,
      row.owner_name || row.owner_id,
      (meta.labels || []).join(" "),
      (meta.shared_with || []).length,
      meta.shared_audience || "",
      meta.review?.status || "",
      meta.review?.note || "",
      meta.review?.reviewer_name || "",
      row.updated_at,
    ];
  });
  await logAudit(user.id, user.school_id, `${topic.audit}.report.export`, classId, {
    topic: topic.key,
    rows: csvRows.length,
  });
  const csv = buildCsv(
    ["ID", "Type", "Title", "Subtitle", "Status", "Owner", "Labels", "Shared staff", "Audience", "Review", "Review note", "Reviewer", "Updated"],
    csvRows
  );
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-classroom-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
