import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  buildTeacherCsv,
  canReadTeacherRecord,
  isTeacherToolApp,
  labelsOf,
  parseTeacherMeta,
  reviewMeta,
  shareCount,
  TEACHER_APP_LABELS,
  type TeacherRecordLike,
} from "@/lib/teacher-workspace";

function day(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Teacher Tools reports are for school staff only" }, { status: 403 });
  }
  const url = new URL(request.url);
  const app = url.searchParams.get("app") || "";
  if (!isTeacherToolApp(app)) return NextResponse.json({ error: "Unknown teacher record type" }, { status: 400 });
  const q = (url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 200);
  const rows = await all<TeacherRecordLike & { owner_name: string | null }>(
    `SELECT r.id, r.school_id, r.app, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta,
            r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app = ?
     ORDER BY r.updated_at DESC LIMIT 1000`,
    user.school_id, app
  );
  const visible: Array<TeacherRecordLike & { owner_name: string | null }> = [];
  for (const row of rows) {
    if (!(await canReadTeacherRecord(user, row))) continue;
    if (q) {
      const meta = parseTeacherMeta(row.meta);
      const haystack = [row.title, row.subtitle, row.body, row.owner_name, meta.class_id, meta.objectives, meta.notes]
        .map((value) => String(value || "").toLowerCase());
      if (!haystack.some((value) => value.includes(q))) continue;
    }
    visible.push(row);
  }
  const header = ["ID", "Title", "Type", "Status", "Visibility", "Owner", "Shared staff", "Labels", "Review", "Reviewer", "Updated"];
  const csvRows = visible.map((row) => {
    const review = reviewMeta(row);
    return [
      row.id,
      row.title,
      TEACHER_APP_LABELS[app],
      row.status,
      row.visibility,
      row.owner_name || "",
      shareCount(row),
      labelsOf(row).join(" "),
      review.status,
      review.reviewer,
      row.updated_at || "",
    ];
  });
  await logAudit(user.id, user.school_id, `${app}.report.export`, "csv", { rows: csvRows.length, scoped: user.role !== "admin" });
  const csv = buildTeacherCsv(header, csvRows);
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${app}-report-${day()}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
