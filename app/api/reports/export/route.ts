import { NextResponse } from "next/server";
import { getCurrentUser, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  // Prevent spreadsheet formula injection from user-supplied names.
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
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

function rangeWindow(range: string) {
  const days = range === "30" ? 30 : range === "90" ? 90 : 0;
  const since = days ? new Date(Date.now() - days * 86400000).toISOString() : null;
  return {
    range: range === "30" || range === "term" ? range : "90",
    since,
    sinceDate: since ? since.slice(0, 10) : "1900-01-01",
    sinceIso: since || "1900-01-01T00:00:00.000Z",
    label: range === "30" ? "last-30-days" : range === "term" ? "selected-term" : "last-90-days",
  };
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const type = params.get("type") || "school";
  const window = rangeWindow(params.get("range") || "90");
  const term = (params.get("term") || "").slice(0, 80);
  const classFilter = (params.get("class") || "").slice(0, 80);
  const childFilter = (params.get("child") || "").slice(0, 80);
  const nowIso = new Date().toISOString();
  let header: string[] = [];
  let rows: Array<Array<string | number>> = [];
  let filename = `schoolink-${type}-report-${window.label}.csv`;

  if (user.role === "district_admin") {
    if (type !== "district") return NextResponse.json({ error: "District accounts can export district reports only" }, { status: 403 });
    if (!user.district_id) return NextResponse.json({ error: "No district" }, { status: 403 });
    const schools = await all<{ id: string; name: string; city: string | null }>(
      "SELECT id, name, city FROM schools WHERE district_id = ? ORDER BY name", user.district_id
    );
    header = ["School", "City", "Students", "Staff", "Classes", "Attendance %", "Average grade %", "Missing work"];
    rows = await Promise.all(schools.map(async (s) => {
      const students = (await one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'", s.id))?.c ?? 0;
      const staff = (await one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active'", s.id))?.c ?? 0;
      const classes = (await one<{ c: number }>("SELECT COUNT(*) as c FROM classes WHERE school_id = ? AND archived = 0", s.id))?.c ?? 0;
      const att = await one<{ p: number; t: number }>(
        `SELECT SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t
         FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = ? AND a.date >= ?`, s.id, window.sinceDate
      );
      const avg = await one<{ v: number | null }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) as v FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id WHERE a.school_id = ? AND s.status = 'graded' AND s.graded_at >= ?`, s.id, window.sinceIso
      );
      const missing = (await one<{ c: number }>(
        `SELECT COUNT(*) as c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
         WHERE a.school_id = ? AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)`,
        s.id, nowIso, window.sinceDate
      ))?.c ?? 0;
      return [s.name, s.city || "", students, staff, classes, att?.t ? Math.round((att.p / att.t) * 100) : "", avg?.v != null ? Math.round(avg.v) : "", missing];
    }));
    filename = `schoolink-district-report-${window.label}.csv`;
    return csvResponse(header, rows, filename);
  }

  if (user.role === "student") {
    if (type !== "student") return NextResponse.json({ error: "Students can export their own report only" }, { status: 403 });
    if (!user.school_id) return NextResponse.json({ error: "No school" }, { status: 403 });
    const classes = await all<{ id: string; name: string; term: string | null; teacher_name: string }>(
      `SELECT c.id, c.name, c.term, t.name AS teacher_name FROM classes c JOIN users t ON t.id = c.teacher_id
       WHERE c.archived = 0 AND c.school_id = ? AND EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ?)
       ORDER BY c.name`, user.school_id, user.id
    );
    const visible = classes.filter((c) => (!term || c.term === term) && (!classFilter || c.id === classFilter));
    header = ["Class", "Teacher", "Term", "Average grade %", "Attendance %", "Missing work"];
    rows = await Promise.all(visible.map(async (c) => {
      const grade = await one<{ avg: number | null }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.class_id = ? AND s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ?`, c.id, user.id, window.sinceIso
      );
      const att = await one<{ p: number; t: number }>(
        "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t FROM attendance WHERE class_id = ? AND student_id = ? AND date >= ?",
        c.id, user.id, window.sinceDate
      );
      const missing = (await one<{ c: number }>(
        `SELECT COUNT(*) AS c FROM assignments a WHERE a.class_id = ? AND a.due_at < ? AND a.due_at >= ?
         AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
        c.id, nowIso, window.sinceDate, user.id
      ))?.c ?? 0;
      return [c.name, c.teacher_name, c.term || "", grade?.avg != null ? Math.round(grade.avg) : "", att?.t ? Math.round((att.p / att.t) * 100) : "", missing];
    }));
    filename = `schoolink-my-report-${window.label}.csv`;
    return csvResponse(header, rows, filename);
  }

  if (user.role === "parent") {
    if (type !== "family") return NextResponse.json({ error: "Parents can export family reports only" }, { status: 403 });
    const children = await all<{ id: string; name: string; grade_level: string | null; school_name: string | null }>(
      `SELECT u.id, u.name, u.grade_level, s.name AS school_name FROM parent_links pl
       JOIN users u ON u.id = pl.student_id LEFT JOIN schools s ON s.id = u.school_id
       WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name`, user.id
    );
    if (childFilter && !children.some((c) => c.id === childFilter)) {
      return NextResponse.json({ error: "Child not found" }, { status: 403 });
    }
    const visible = children.filter((c) => !childFilter || c.id === childFilter);
    header = ["Child", "School", "Grade level", "Average grade %", "Attendance %", "Missing work"];
    rows = await Promise.all(visible.map(async (child) => {
      const grade = await one<{ avg: number | null }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ?`, child.id, window.sinceIso
      );
      const att = await one<{ p: number; t: number }>(
        "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t FROM attendance WHERE student_id = ? AND date >= ?",
        child.id, window.sinceDate
      );
      const missing = (await one<{ c: number }>(
        `SELECT COUNT(*) AS c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
         WHERE a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
        child.id, nowIso, window.sinceDate, child.id
      ))?.c ?? 0;
      return [child.name, child.school_name || "", child.grade_level || "", grade?.avg != null ? Math.round(grade.avg) : "", att?.t ? Math.round((att.p / att.t) * 100) : "", missing];
    }));
    filename = `schoolink-family-report-${window.label}.csv`;
    return csvResponse(header, rows, filename);
  }

  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!["school", "attendance", "grades", "assessments"].includes(type)) return NextResponse.json({ error: "Unsupported report" }, { status: 400 });

  const restrictToTeacher = ["teacher", "assistant", "substitute"].includes(user.role);
  const classes = await all<{ id: string; name: string; subject: string | null; term: string | null; teacher_name: string; students: number; att_total: number; att_present: number; avg_grade: number | null; missing: number }>(
    `SELECT c.id, c.name, c.subject, c.term, t.name AS teacher_name,
       (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id AND e.role = 'student') AS students,
       (SELECT COUNT(*) FROM attendance a WHERE a.class_id = c.id AND a.date >= ?) AS att_total,
       (SELECT COUNT(*) FROM attendance a WHERE a.class_id = c.id AND a.date >= ? AND a.status IN ('present','late')) AS att_present,
       (SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          WHERE a.class_id = c.id AND s.status = 'graded' AND s.graded_at >= ?) AS avg_grade,
       (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
          WHERE a.class_id = c.id AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)) AS missing
     FROM classes c JOIN users t ON t.id = c.teacher_id
     WHERE c.school_id = ? AND c.archived = 0 AND (? = 0 OR c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments ce WHERE ce.class_id = c.id AND ce.user_id = ? AND ce.role = 'co_teacher'))
     ORDER BY c.name`,
    window.sinceDate, window.sinceDate, window.sinceIso, nowIso, window.sinceDate, user.school_id, restrictToTeacher ? 1 : 0, user.id, user.id
  );
  const visible = classes.filter((c) => (!term || c.term === term) && (!classFilter || c.id === classFilter));

  if (type === "school") {
    header = ["Class", "Subject", "Term", "Teacher", "Students", "Attendance %", "Average grade %", "Missing work"];
    rows = visible.map((c) => [
      c.name, c.subject || "", c.term || "", c.teacher_name, c.students,
      c.att_total ? Math.round((c.att_present / c.att_total) * 100) : "",
      c.avg_grade != null ? Math.round(c.avg_grade) : "", c.missing,
    ]);
  } else if (type === "attendance") {
    header = ["Class", "Term", "Present", "Late", "Absent", "Excused", "Records", "Attendance %"];
    rows = await Promise.all(visible.map(async (c) => {
      const att = await one<{ present: number; late: number; absent: number; excused: number; total: number }>(
        `SELECT SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present,
           SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) AS late,
           SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent,
           SUM(CASE WHEN status = 'excused' THEN 1 ELSE 0 END) AS excused,
           COUNT(*) AS total
         FROM attendance WHERE class_id = ? AND date >= ?`, c.id, window.sinceDate
      );
      return [c.name, c.term || "", Number(att?.present ?? 0), Number(att?.late ?? 0), Number(att?.absent ?? 0), Number(att?.excused ?? 0), Number(att?.total ?? 0), att?.total ? Math.round(((Number(att.present) + Number(att.late)) / Number(att.total)) * 100) : ""];
    }));
  } else if (type === "grades") {
    header = ["Class", "Term", "Graded", "Average %", "A", "B", "C", "D", "F", "Missing"];
    rows = await Promise.all(visible.map(async (c) => {
      const grade = await one<{ graded: number; avg: number | null; a: number; b: number; c: number; d: number; f: number }>(
        `SELECT COUNT(*) AS graded, AVG(pct) AS avg,
           SUM(CASE WHEN pct >= 90 THEN 1 ELSE 0 END) AS a,
           SUM(CASE WHEN pct >= 80 AND pct < 90 THEN 1 ELSE 0 END) AS b,
           SUM(CASE WHEN pct >= 70 AND pct < 80 THEN 1 ELSE 0 END) AS c,
           SUM(CASE WHEN pct >= 60 AND pct < 70 THEN 1 ELSE 0 END) AS d,
           SUM(CASE WHEN pct < 60 THEN 1 ELSE 0 END) AS f
         FROM (SELECT s.grade * 100.0 / NULLIF(a.points,0) AS pct
           FROM submissions s JOIN assignments a ON a.id = s.assignment_id
           WHERE a.class_id = ? AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?) x`,
        c.id, window.sinceIso
      );
      return [c.name, c.term || "", Number(grade?.graded ?? 0), grade?.avg != null ? Math.round(grade.avg) : "", Number(grade?.a ?? 0), Number(grade?.b ?? 0), Number(grade?.c ?? 0), Number(grade?.d ?? 0), Number(grade?.f ?? 0), c.missing];
    }));
  } else {
    header = ["Assessment", "Class", "Attempts", "Average %", "Last submitted"];
    type AssessmentRow = { title: string; class_name: string; attempts: number; average: number | null; last_at: string | null };
    const ids = visible.map((c) => c.id);
    const assessmentScope = restrictToTeacher
      ? `q.class_id IN (${ids.map(() => "?").join(",")})`
      : `(q.class_id IS NULL OR q.class_id IN (${ids.map(() => "?").join(",")}))`;
    const assessmentRows = ids.length ? await all<AssessmentRow>(
      `SELECT q.title, COALESCE(c.name, 'All classes') AS class_name, COUNT(at.id) AS attempts,
         AVG(at.score * 100.0 / NULLIF(at.max_score,0)) AS average, MAX(at.submitted_at) AS last_at
       FROM quizzes q LEFT JOIN attempts at ON at.quiz_id = q.id AND at.status = 'submitted' AND at.submitted_at >= ?
       LEFT JOIN classes c ON c.id = q.class_id
       WHERE q.school_id = ? AND ${assessmentScope}
       GROUP BY q.id, q.title, c.name HAVING COUNT(at.id) > 0 ORDER BY q.title`,
      window.sinceIso, user.school_id, ...ids
    ) : [];
    rows = assessmentRows.map((row) => [row.title, row.class_name, Number(row.attempts), row.average != null ? Math.round(row.average) : "", row.last_at || ""]);
  }

  filename = `schoolink-${type}-report-${window.label}.csv`;
  return csvResponse(header, rows, filename);
}
