import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import {
  assessmentAnalysis, attendanceBreakdown, classMetrics, districtMetrics, engagementSummary,
  parentChildren, parseFilters, pct, rangeInfo, recentAttempts, recentGrades, schoolMetrics,
  studentMetrics, trendSeries,
} from "@/components/analytics/data";

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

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
  const url = new URL(request.url);
  const type = (url.searchParams.get("type") || "class").slice(0, 30);
  const filters = parseFilters({
    range: url.searchParams.get("range") || undefined,
    class: url.searchParams.get("class") || undefined,
    term: url.searchParams.get("term") || undefined,
    child: url.searchParams.get("child") || undefined,
  });
  const stamp = new Date().toISOString().slice(0, 10);
  const info = rangeInfo(filters.range);

  if (user.role === "student") {
    if (type !== "student") return new Response("Forbidden", { status: 403 });
    const [metrics, grades, attempts] = await Promise.all([
      studentMetrics(user.id, filters),
      recentGrades(user.id, filters),
      recentAttempts(user.id, filters),
    ]);
    const rows: unknown[][] = [
      ["Schoolink student analytics", user.name, info.label],
      ["Metric", "Value"],
      ["Average grade", metrics.average != null ? `${Math.round(metrics.average)}%` : ""],
      ["Graded submissions", metrics.graded],
      ["Attendance", pct(metrics.att_present, metrics.att_total) != null ? `${pct(metrics.att_present, metrics.att_total)}%` : ""],
      ["Missing work", metrics.missing],
      ["Assessment average", metrics.assessment_avg != null ? `${Math.round(metrics.assessment_avg)}%` : ""],
      ["Study reviews", metrics.reviews],
      ["Lessons completed", metrics.lessons],
      ["Reading updates", metrics.reading],
      [],
      ["Recent grades", "Class", "Score", "Points", "Graded at", "Feedback"],
      ...grades.map((g) => [g.title, g.class_name, g.grade, g.points, g.graded_at, g.feedback || ""]),
      [],
      ["Recent assessments", "Score", "Max", "Submitted at"],
      ...attempts.map((a) => [a.title, a.score, a.max_score, a.submitted_at]),
    ];
    return response(csv(rows), `schoolink-student-analytics-${stamp}.csv`);
  }

  if (user.role === "parent") {
    if (type !== "family") return new Response("Forbidden", { status: 403 });
    const children = await parentChildren(user);
    const visible = children.filter((c) => !filters.childId || c.id === filters.childId);
    const rows: unknown[][] = [["Schoolink family analytics", info.label], ["Child", "Grade level", "Average", "Attendance", "Missing", "Assessment average", "Study reviews"]];
    for (const child of visible) {
      const m = await studentMetrics(child.id, filters);
      rows.push([
        child.name, child.grade_level || "",
        m.average != null ? `${Math.round(m.average)}%` : "",
        pct(m.att_present, m.att_total) != null ? `${pct(m.att_present, m.att_total)}%` : "",
        m.missing,
        m.assessment_avg != null ? `${Math.round(m.assessment_avg)}%` : "",
        m.reviews,
      ]);
    }
    return response(csv(rows), `schoolink-family-analytics-${stamp}.csv`);
  }

  if (user.role === "district_admin") {
    if (type !== "district") return new Response("Forbidden", { status: 403 });
    const rows = await districtMetrics(user, filters);
    const body: unknown[][] = [["Schoolink district analytics", info.label], ["School", "City", "Students", "Staff", "Classes", "Attendance", "Average grade", "Missing work", "Messages"]];
    for (const r of rows) {
      body.push([r.name, r.city || "", r.students, r.staff, r.classes, pct(r.att_present, r.att_total) != null ? `${pct(r.att_present, r.att_total)}%` : "", r.average != null ? `${Math.round(r.average)}%` : "", r.missing, r.messages]);
    }
    return response(csv(body), `schoolink-district-analytics-${stamp}.csv`);
  }

  if (!isStaff(user) || !user.school_id) return new Response("Forbidden", { status: 403 });
  if (type === "school" && !isSchoolAdmin(user)) return new Response("Forbidden", { status: 403 });

  const classes = await classMetrics(user, filters);
  const classIds = classes.map((c) => c.id);

  if (type === "class" || type === "attendance") {
    const rows: unknown[][] = [["Schoolink class analytics", info.label], ["Class", "Teacher", "Students", "Attendance", "Average grade", "Missing work", "Submission rate", "Messages", "Study reviews", "Assessments"]];
    for (const c of classes) {
      rows.push([
        c.name, c.teacher_name, c.students,
        pct(c.att_present, c.att_total) != null ? `${pct(c.att_present, c.att_total)}%` : "",
        c.avg_grade != null ? `${Math.round(c.avg_grade)}%` : "",
        c.missing,
        pct(c.submitted, c.expected) != null ? `${pct(c.submitted, c.expected)}%` : "",
        c.messages, c.reviews, c.assessments,
      ]);
    }
    return response(csv(rows), `schoolink-${type}-analytics-${stamp}.csv`);
  }

  if (type === "school") {
    const school = await schoolMetrics(user, filters);
    const rows: unknown[][] = [
      ["Schoolink school analytics", info.label],
      ["Metric", "Value"],
      ["Students", school?.students ?? 0],
      ["Staff", school?.staff ?? 0],
      ["Classes", school?.classes ?? 0],
      ["Attendance", pct(school?.att_present ?? 0, school?.att_total ?? 0) != null ? `${pct(school?.att_present ?? 0, school?.att_total ?? 0)}%` : ""],
      ["Average grade", school?.average != null ? `${Math.round(school.average)}%` : ""],
      ["Missing work", school?.missing ?? 0],
      ["Messages", school?.messages ?? 0],
      ["Study reviews", school?.reviews ?? 0],
      ["Files", school?.files ?? 0],
      ["Storage bytes", school?.storage ?? 0],
      ["Assessments", school?.assessments ?? 0],
      [],
      ["Class", "Students", "Attendance", "Average grade", "Missing work"],
      ...classes.map((c) => [c.name, c.students, pct(c.att_present, c.att_total) != null ? `${pct(c.att_present, c.att_total)}%` : "", c.avg_grade != null ? `${Math.round(c.avg_grade)}%` : "", c.missing]),
    ];
    return response(csv(rows), `schoolink-school-analytics-${stamp}.csv`);
  }

  if (type === "assessments") {
    const rows = await assessmentAnalysis(classIds, filters);
    const body: unknown[][] = [["Schoolink assessment analytics", info.label], ["Assessment", "Attempts", "Average", "Best", "Lowest"]];
    for (const r of rows) body.push([r.title, r.attempts, r.average != null ? `${Math.round(r.average)}%` : "", r.best != null ? `${Math.round(r.best)}%` : "", r.lowest != null ? `${Math.round(r.lowest)}%` : ""]);
    return response(csv(body), `schoolink-assessment-analytics-${stamp}.csv`);
  }

  if (type === "engagement") {
    const [summary, breakdown] = await Promise.all([engagementSummary(classIds, filters), attendanceBreakdown(classIds, filters)]);
    const rows: unknown[][] = [
      ["Schoolink engagement analytics", info.label],
      ["Metric", "Value"],
      ["Messages", summary.messages],
      ["Study reviews", summary.reviews],
      ["Class files", summary.files],
      ["Class events", summary.events],
      [],
      ["Attendance status", "Count"],
      ...breakdown.map((b) => [b.status, b.count]),
    ];
    return response(csv(rows), `schoolink-engagement-analytics-${stamp}.csv`);
  }

  if (type === "trend") {
    const rows = await trendSeries(classIds, filters);
    const body: unknown[][] = [["Schoolink trend analytics", info.label], ["Week", "Average grade", "Attendance", "Messages", "Study reviews"]];
    for (const r of rows) body.push([r.week, r.grade != null ? `${Math.round(r.grade)}%` : "", r.attendance != null ? `${Math.round(r.attendance)}%` : "", r.messages, r.reviews]);
    return response(csv(body), `schoolink-trend-analytics-${stamp}.csv`);
  }

  return new Response("Unknown export type", { status: 400 });
}
