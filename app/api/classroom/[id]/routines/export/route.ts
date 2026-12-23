import { NextRequest, NextResponse } from "next/server";
import { all, one } from "@/lib/db";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import {
  CLASSROOM_ROUTINE_APP,
  ROUTINE_CATEGORIES,
  ROUTINE_STATUSES,
  parseRoutineMeta,
  routineAudienceLabel,
} from "@/lib/classroom-routines";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await context.params;
  if (!user.school_id) return NextResponse.json({ error: "No school membership." }, { status: 403 });
  const cls = await one<{ id: string; school_id: string; teacher_id: string }>(
    "SELECT id, school_id, teacher_id FROM classes WHERE id = ?", id
  );
  if (!cls || cls.school_id !== user.school_id) {
    return NextResponse.json({ error: "Class not found." }, { status: 403 });
  }
  const coTeacher = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", id, user.id
  );
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Class staff access required." }, { status: 403 });
  }

  const q = (request.nextUrl.searchParams.get("q") || "").trim();
  const rawCategory = request.nextUrl.searchParams.get("category") || "";
  const category = ROUTINE_CATEGORIES.includes(rawCategory as (typeof ROUTINE_CATEGORIES)[number]) ? rawCategory : "";
  const rawStatus = request.nextUrl.searchParams.get("status") || "";
  const status = ROUTINE_STATUSES.includes(rawStatus as (typeof ROUTINE_STATUSES)[number]) ? rawStatus : "";
  const where = ["r.app = ?", "r.school_id = ?", "r.meta::jsonb ->> 'class_id' = ?"];
  const args: unknown[] = [CLASSROOM_ROUTINE_APP, user.school_id, id];
  if (q) {
    where.push("(r.title ILIKE ? OR r.body ILIKE ? OR r.subtitle ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) { where.push("r.subtitle = ?"); args.push(category); }
  if (status) { where.push("r.status = ?"); args.push(status); }

  const rows = await all<{
    id: string; title: string; subtitle: string | null; body: string | null; status: string;
    visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta,
       r.created_at, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC
     LIMIT 2000`,
    ...args
  );

  const lines = [
    ["id", "title", "category", "when", "audience", "status", "pinned", "owner", "updated_at", "instructions"].map(csvCell).join(","),
    ...rows.map((row) => {
      const meta = parseRoutineMeta(row.meta);
      return [
        row.id, row.title, meta.category || row.subtitle || "Other", meta.schedule || "",
        routineAudienceLabel(row.visibility), row.status, meta.pinned ? "yes" : "no",
        row.owner_name || "", row.updated_at, (row.body || "").replace(/\s+/g, " ").slice(0, 300),
      ].map(csvCell).join(",");
    }),
  ];
  return new NextResponse(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="class-routines-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
