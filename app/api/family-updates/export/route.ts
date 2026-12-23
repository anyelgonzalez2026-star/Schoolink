import { NextRequest, NextResponse } from "next/server";
import { all } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { FAMILY_UPDATE_CATEGORIES, parseFamilyMeta, type FamilyUpdateRow } from "@/lib/family-updates";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!user.school_id) return NextResponse.json({ error: "No school membership." }, { status: 403 });
  if (!isStaff(user) && user.role !== "parent") {
    return NextResponse.json({ error: "Family updates are not available to this role." }, { status: 403 });
  }
  const q = (request.nextUrl.searchParams.get("family_q") || "").trim();
  const status = ["draft", "published", "archived"].includes(String(request.nextUrl.searchParams.get("family_status") || ""))
    ? String(request.nextUrl.searchParams.get("family_status"))
    : "";
  const category = (FAMILY_UPDATE_CATEGORIES as readonly string[]).includes(String(request.nextUrl.searchParams.get("family_category") || ""))
    ? String(request.nextUrl.searchParams.get("family_category"))
    : "";
  const classId = (request.nextUrl.searchParams.get("family_class") || "").trim();

  const where = ["r.app = 'family_update'", "r.school_id = ?"];
  const args: unknown[] = [user.school_id];
  if (user.role === "parent") {
    where.push("r.status = 'published'");
    where.push(`(r.visibility = 'school' OR (r.meta::jsonb ->> 'class_id') IN (
      SELECT e.class_id FROM parent_links pl JOIN enrollments e ON e.user_id = pl.student_id
      WHERE pl.parent_id = ? AND pl.status = 'verified' AND e.role = 'student'
    ))`);
    args.push(user.id);
  } else if (!isSchoolAdmin(user)) {
    where.push(`(r.owner_id = ? OR (r.status = 'published' AND (
      r.visibility = 'school' OR (r.meta::jsonb ->> 'class_id') IN (
        SELECT c.id FROM classes c WHERE c.teacher_id = ?
        UNION SELECT e.class_id FROM enrollments e WHERE e.user_id = ? AND e.role = 'co_teacher'
      )
    )))`);
    args.push(user.id, user.id, user.id);
  }
  if (status && user.role !== "parent") { where.push("r.status = ?"); args.push(status); }
  if (category) { where.push("r.subtitle = ?"); args.push(category); }
  if (classId) { where.push("(r.meta::jsonb ->> 'class_id') = ?"); args.push(classId); }
  if (q) {
    where.push("(r.title ILIKE ? OR r.body ILIKE ? OR COALESCE(u.name, '') ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = await all<FamilyUpdateRow & { ack_count: number }>(
    `SELECT r.*, u.name AS owner_name,
       (SELECT COUNT(*)::int FROM record_responses rr WHERE rr.record_id = r.id) AS ack_count
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY r.updated_at DESC LIMIT 500`,
    ...args
  );

  const header = ["id", "title", "category", "audience", "class", "status", "priority", "author", "published_at", "notified_at", "acknowledgements", "updated_at"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of rows) {
    const meta = parseFamilyMeta(row.meta);
    lines.push([
      row.id, row.title, meta.category || row.subtitle || "General",
      row.visibility === "school" ? "school" : "class", meta.class_name || meta.class_id || "",
      row.status, meta.priority || "normal", row.owner_name || "", meta.published_at || "",
      meta.notified_at || "", Number(row.ack_count) || 0, row.updated_at,
    ].map(csvCell).join(","));
  }

  return new NextResponse(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="family-updates-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
