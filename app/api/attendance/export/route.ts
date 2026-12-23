import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[\",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(csvEscape).join(","), ...rows.map((r) => r.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const params = new URL(request.url).searchParams;
  const classId = String(params.get("classId") || "").slice(0, 80);
  if (!classId) return NextResponse.json({ error: "Choose a class" }, { status: 400 });
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", classId
  );
  if (!cls || cls.school_id !== user.school_id) return NextResponse.json({ error: "Class not found" }, { status: 404 });
  const coTeacher = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id
  );
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "You can export attendance only for classes you teach" }, { status: 403 });
  }

  const q = String(params.get("q") || "").trim().slice(0, 80).toLowerCase();
  const sort = ["name", "rate_desc", "rate_asc"].includes(String(params.get("sort"))) ? String(params.get("sort")) : "name";
  const rows = await all<{
    id: string; name: string; grade_level: string | null;
    present: number | string; late: number | string; absent: number | string; excused: number | string; recorded: number | string;
  }>(
    `SELECT u.id, u.name, u.grade_level,
       SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
       SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late,
       SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
       SUM(CASE WHEN a.status = 'excused' THEN 1 ELSE 0 END) AS excused,
       COUNT(a.id) AS recorded
     FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN attendance a ON a.class_id = e.class_id AND a.student_id = u.id
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     GROUP BY u.id, u.name, u.grade_level
     ORDER BY u.name`, classId
  );

  const report = rows
    .map((row) => {
      const present = Number(row.present) || 0;
      const late = Number(row.late) || 0;
      const absent = Number(row.absent) || 0;
      const excused = Number(row.excused) || 0;
      const recorded = Number(row.recorded) || 0;
      return {
        name: row.name,
        grade: row.grade_level || "",
        present,
        late,
        absent,
        excused,
        recorded,
        rate: recorded ? Math.round(((present + late) / recorded) * 100) : "",
      };
    })
    .filter((row) => !q || row.name.toLowerCase().includes(q) || row.grade.toLowerCase().includes(q))
    .sort((a, b) => {
      if (sort === "rate_desc") return (Number(b.rate) || -1) - (Number(a.rate) || -1) || a.name.localeCompare(b.name);
      if (sort === "rate_asc") return (Number(a.rate) || 101) - (Number(b.rate) || 101) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });

  const filenameBase = cls.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 40) || "class";
  return csvResponse(
    ["Student", "Grade", "Present", "Late", "Absent", "Excused", "Recorded days", "Attendance rate %"],
    report.map((row) => [row.name, row.grade, row.present, row.late, row.absent, row.excused, row.recorded, row.rate]),
    `attendance-${filenameBase}.csv`
  );
}
