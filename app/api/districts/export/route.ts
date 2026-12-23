import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string; name: string; city: string | null; timezone: string; verified: number;
  students: number; staff: number; classes: number; present: number; attendance: number; average: number | null;
};

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "district_admin" || !user.district_id) return NextResponse.json({ error: "District administrator access is required." }, { status: 403 });
  const rows = await all<Row>(
    `SELECT s.id, s.name, s.city, s.timezone, s.verified,
       (SELECT COUNT(*)::int FROM users u WHERE u.school_id = s.id AND u.role = 'student' AND u.status = 'active') AS students,
       (SELECT COUNT(*)::int FROM users u WHERE u.school_id = s.id AND u.role NOT IN ('student','parent') AND u.status = 'active') AS staff,
       (SELECT COUNT(*)::int FROM classes c WHERE c.school_id = s.id AND c.archived = 0) AS classes,
       (SELECT COUNT(*)::int FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = s.id AND a.status IN ('present','late')) AS present,
       (SELECT COUNT(*)::int FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = s.id) AS attendance,
       (SELECT AVG(sub.grade * 100.0 / NULLIF(a.points, 0)) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id
          WHERE a.school_id = s.id AND sub.status = 'graded') AS average
     FROM schools s WHERE s.district_id = ? ORDER BY s.name`,
    user.district_id
  );
  const header = ["School", "City", "Time zone", "Verified", "Students", "Staff", "Classes", "Attendance present", "Attendance records", "Average grade"];
  const lines = rows.map((row) => [
    row.name, row.city || "", row.timezone, row.verified ? "yes" : "no", row.students, row.staff,
    row.classes, row.present, row.attendance, row.average != null ? Math.round(row.average) : "",
  ].map(csv).join(","));
  await logAudit(user.id, null, "district.report.export", user.district_id, { schools: rows.length });
  return new NextResponse(`\uFEFF${[header.map(csv).join(","), ...lines].join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-district-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
