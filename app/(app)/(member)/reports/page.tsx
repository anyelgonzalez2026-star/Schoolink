import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor, storageUsed } from "@/lib/queries";
import { createReportSchedule, deleteReportSchedule, generateReportSchedule } from "@/app/actions/reports";
import { updateReportSchedule } from "@/app/actions/reports-extra";
import { PageHeader, Stat, Card, CardHeader, Badge, Empty, TableWrap, Progress, Field, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Reports" };
const REPORT_TYPES = ["school", "attendance", "grades", "assessments"] as const;

type ClassRow = {
  id: string; name: string; subject: string | null; term: string | null; teacher_name: string;
  students: number; att_total: number; att_present: number; avg_grade: number | null; missing: number;
};

type DistrictRow = {
  id: string; name: string; city: string | null; students: number; staff: number; classes: number;
  attendance: number | null; average: number | null; missing: number;
};

type ScheduleRow = {
  id: string; owner_id: string; owner_name: string; title: string; body: string | null;
  meta: string | null; created_at: string; updated_at: string;
};

type ScheduleMeta = {
  report_type?: string; frequency?: string; note?: string;
  filters?: { range?: string; term?: string; class_id?: string };
  last_generated?: string | null;
};

function normalizeRange(value: string | undefined): "30" | "90" | "term" {
  return value === "30" || value === "term" ? value : "90";
}

function rangeLabel(range: string): string {
  if (range === "30") return "Last 30 days";
  if (range === "term") return "Term records";
  return "Last 90 days";
}

function mean(values: Array<number | null | undefined>): number | null {
  const numbers = values.filter((v): v is number => v != null && Number.isFinite(v));
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
}

function parseSchedule(value: string | null): ScheduleMeta {
  if (!value) return {};
  try { return JSON.parse(value) as ScheduleMeta; } catch { return {}; }
}

function BarChart({ data, suffix = "" }: { data: Array<{ label: string; value: number }>; suffix?: string }) {
  const width = 680;
  const rowH = 34;
  const height = Math.max(60, data.length * rowH + 12);
  const max = Math.max(1, ...data.map((d) => d.value));
  const labelW = 190;
  const valueW = 64;
  const barW = width - labelW - valueW - 12;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label="Bar chart">
      {data.map((d, i) => {
        const y = i * rowH + 6;
        const w = Math.max(2, (d.value / max) * barW);
        return (
          <g key={`${d.label}-${i}`}>
            <text x={0} y={y + 15} fontSize="11" fill="var(--text-2)">{d.label.length > 27 ? `${d.label.slice(0, 26)}…` : d.label}</text>
            <rect x={labelW} y={y + 3} width={barW} height={16} rx={5} fill="var(--line)" opacity="0.55" />
            <rect x={labelW} y={y + 3} width={w} height={16} rx={5} fill={i % 3 === 0 ? "#2563eb" : i % 3 === 1 ? "#0e7490" : "#6d28d9"} />
            <text x={width} y={y + 15} fontSize="11" textAnchor="end" fill="var(--text-2)" fontWeight="600">{Math.round(d.value)}{suffix}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Donut({ value, label, detail }: { value: number; label: string; detail?: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
      <div className="ring" style={{ "--p": v, width: 80, height: 80 } as React.CSSProperties} data-label={`${v}%`} />
      <div><strong className="small">{label}</strong><div className="tiny muted">{detail || "Role-scoped measure"}</div></div>
    </div>
  );
}

function Delta({ value, suffix = "", invert = false }: { value: number | null; suffix?: string; invert?: boolean }) {
  if (value == null) return <span className="tiny muted">No baseline</span>;
  const rounded = Math.round(value * 10) / 10;
  const positive = invert ? rounded < 0 : rounded > 0;
  const negative = invert ? rounded > 0 : rounded < 0;
  return <Badge tone={positive ? "green" : negative ? "red" : "default"}>{rounded > 0 ? "+" : ""}{rounded}{suffix}</Badge>;
}

function ReportFilters({
  range, term, classId, termOptions, classOptions, childId, childOptions, report, reportOptions,
}: {
  range: string; term: string; classId: string;
  termOptions?: string[]; classOptions?: Array<{ id: string; name: string }>;
  childId?: string; childOptions?: Array<{ id: string; name: string }>;
  report?: string; reportOptions?: Array<{ value: string; label: string }>;
}) {
  return (
    <Card className="mb-3">
      <form method="get" className="card-body">
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, alignItems: "end" }}>
          <Field label="Date range" htmlFor="range">
            <select id="range" name="range" defaultValue={range}>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="term">Term records</option>
            </select>
          </Field>
          {reportOptions ? (
            <Field label="Report type" htmlFor="report">
              <select id="report" name="report" defaultValue={report || "all"}>
                {reportOptions.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
              </select>
            </Field>
          ) : null}
          {termOptions ? (
            <Field label="Term" htmlFor="term">
              <select id="term" name="term" defaultValue={term}>
                <option value="">All terms</option>
                {termOptions.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
          ) : null}
          {classOptions ? (
            <Field label="Class" htmlFor="class">
              <select id="class" name="class" defaultValue={classId}>
                <option value="">All authorized classes</option>
                {classOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          ) : null}
          {childOptions ? (
            <Field label="Child" htmlFor="child">
              <select id="child" name="child" defaultValue={childId || ""}>
                <option value="">All verified children</option>
                {childOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          ) : null}
          <div className="row">
            <button className="btn btn-primary btn-sm" type="submit"><Icon name="filter" /> Apply filters</button>
            <Link href="/reports" className="btn btn-sm">Reset</Link>
          </div>
        </div>
      </form>
    </Card>
  );
}

function ExportLinks({ range, term, classId, childId }: { range: string; term: string; classId: string; childId?: string }) {
  const query = (type: string) => {
    const p = new URLSearchParams({ type, range });
    if (term) p.set("term", term);
    if (classId) p.set("class", classId);
    if (childId) p.set("child", childId);
    return `/api/reports/export?${p.toString()}`;
  };
  return (
    <div className="row wrap">
      <a className="btn btn-sm" href={query("school")}><Icon name="download" /> Class summary</a>
      <a className="btn btn-sm" href={query("attendance")}><Icon name="download" /> Attendance</a>
      <a className="btn btn-sm" href={query("grades")}><Icon name="download" /> Grades</a>
      <a className="btn btn-sm" href={query("assessments")}><Icon name="download" /> Assessments</a>
    </div>
  );
}

export default async function ReportsPage({ searchParams }: {
  searchParams: Promise<{ range?: string; term?: string; class?: string; child?: string; report?: string; scheduled?: string; deleted?: string; updated?: string; error?: string; q?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const range = normalizeRange(sp.range);
  const term = (sp.term || "").slice(0, 80);
  const classFilter = (sp.class || "").slice(0, 80);
  const childFilter = (sp.child || "").slice(0, 80);
  const report = ["all", "school", "attendance", "grades", "assessments"].includes(sp.report || "") ? String(sp.report) : "all";
  const days = range === "30" ? 30 : range === "90" ? 90 : 0;
  const since = days ? new Date(Date.now() - days * 86400000).toISOString() : null;
  const sinceDate = since ? since.slice(0, 10) : "1900-01-01";
  const sinceIso = since || "1900-01-01T00:00:00.000Z";
  const nowIso = new Date().toISOString();

  if (user.role === "student") {
    const enrolled = await classesFor(user);
    const termOptions = [...new Set(enrolled.map((c) => c.term).filter((t): t is string => !!t))].sort().reverse();
    const classes = enrolled.filter((c) => (!term || c.term === term) && (!classFilter || c.id === classFilter));
    const classIds = classes.map((c) => c.id);
    const progress = await Promise.all(classes.map(async (c) => {
      const grade = await one<{ avg: number | null; graded: number }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg, COUNT(s.id) AS graded
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.class_id = ? AND s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ?`,
        c.id, user.id, sinceIso
      );
      const attendance = await one<{ present: number; total: number }>(
        "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE class_id = ? AND student_id = ? AND date >= ?",
        c.id, user.id, sinceDate
      );
      const missing = await one<{ c: number }>(
        `SELECT COUNT(*) AS c FROM assignments a
         WHERE a.class_id = ? AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (
           SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
        c.id, nowIso, sinceDate, user.id
      );
      return {
        ...c,
        average: grade?.avg != null ? Math.round(grade.avg) : null,
        graded: grade?.graded ?? 0,
        attendance: attendance?.total ? Math.round((attendance.present / attendance.total) * 100) : null,
        missing: missing?.c ?? 0,
      };
    }));
    const totalMissing = progress.reduce((n, c) => n + c.missing, 0);
    const totalGraded = progress.reduce((n, c) => n + c.graded, 0);
    const average = mean(progress.map((c) => c.average));
    const attendanceValues = await one<{ present: number; total: number }>(
      classIds.length
        ? `SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE student_id = ? AND date >= ? AND class_id IN (${classIds.map(() => "?").join(",")})`
        : "SELECT 0 AS present, 0 AS total",
      ...(classIds.length ? [user.id, sinceDate, ...classIds] : [])
    );
    const attendanceRate = attendanceValues?.total ? Math.round((attendanceValues.present / attendanceValues.total) * 100) : null;
    const grades = classIds.length ? await all<{ id: string; title: string; class_name: string; grade: number; points: number; feedback: string | null; graded_at: string }>(
      `SELECT s.id, a.title, c.name AS class_name, s.grade, a.points, s.feedback, s.graded_at
       FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
       WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ? AND a.class_id IN (${classIds.map(() => "?").join(",")})
       ORDER BY s.graded_at DESC LIMIT 10`,
      user.id, sinceIso, ...classIds
    ) : [];
    const attempts = classIds.length ? await all<{ id: string; title: string; score: number; max_score: number; submitted_at: string }>(
      `SELECT at.id, q.title, at.score, at.max_score, at.submitted_at FROM attempts at JOIN quizzes q ON q.id = at.quiz_id
       WHERE at.user_id = ? AND at.submitted_at >= ? AND (q.class_id IS NULL OR q.class_id IN (${classIds.map(() => "?").join(",")}))
       ORDER BY at.submitted_at DESC LIMIT 10`,
      user.id, sinceIso, ...classIds
    ) : [];
    const reviews = (await one<{ c: number }>("SELECT COUNT(*) AS c FROM card_reviews WHERE user_id = ? AND created_at >= ?", user.id, sinceIso))?.c ?? 0;
    const exportQuery = new URLSearchParams({ type: "student", range });
    if (term) exportQuery.set("term", term);
    if (classFilter) exportQuery.set("class", classFilter);
    return (
      <div className="fade-in">
        <PageHeader eyebrow="My reports" title="My progress report" subtitle={`${rangeLabel(range)} · only your own records and classes you are enrolled in.`}
          actions={<a className="btn btn-sm" href={`/api/reports/export?${exportQuery.toString()}`}><Icon name="download" /> Export my CSV</a>} />
        <ReportFilters range={range} term={term} classId={classFilter} termOptions={termOptions} classOptions={enrolled.map((c) => ({ id: c.id, name: c.name }))} />
        <div className="grid grid-4 mb-3">
          <Stat label="Average grade" value={average != null ? `${Math.round(average)}%` : "—"} hint={`${totalGraded} graded submissions`} icon="progress" tone="green" />
          <Stat label="Attendance" value={attendanceRate != null ? `${attendanceRate}%` : "—"} hint="Present or late" icon="attendance" />
          <Stat label="Missing work" value={totalMissing} hint="Past due and not submitted" icon="warning" tone={totalMissing ? "red" : "blue"} />
          <Stat label="Study reviews" value={reviews} hint={rangeLabel(range)} icon="study" tone="purple" />
        </div>
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Class progress" subtitle="Your grades, attendance and missing work in each class" />
              <TableWrap>
                <table className="data">
                  <thead><tr><th>Class</th><th className="num">Average</th><th className="num">Attendance</th><th className="num">Missing</th></tr></thead>
                  <tbody>
                    {progress.map((c) => (
                      <tr key={c.id}>
                        <td><strong>{c.name}</strong><div className="tiny muted">{c.teacher_name}</div></td>
                        <td className="num">{c.average != null ? `${c.average}%` : "—"}</td>
                        <td className="num">{c.attendance != null ? `${c.attendance}%` : "—"}</td>
                        <td className="num">{c.missing}</td>
                      </tr>
                    ))}
                    {!progress.length ? <tr><td colSpan={4}><Empty icon="classroom" title="No classes match these filters" /></td></tr> : null}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
            <Card>
              <CardHeader title="Recent grades" subtitle="Teacher feedback is included" />
              <TableWrap>
                <table className="data">
                  <thead><tr><th>Assignment</th><th>Class</th><th>Score</th><th>Feedback</th></tr></thead>
                  <tbody>
                    {grades.map((g) => (
                      <tr key={g.id}>
                        <td><strong>{g.title}</strong><div className="tiny muted">{formatDate(g.graded_at)}</div></td>
                        <td>{g.class_name}</td>
                        <td><Badge tone={g.points && g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge></td>
                        <td className="small muted">{g.feedback || "—"}</td>
                      </tr>
                    ))}
                    {!grades.length ? <tr><td colSpan={4}><Empty icon="progress" title="No graded work in this range" /></td></tr> : null}
                  </tbody>
                </table>
              </TableWrap>
            </Card>
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Assessment results" />
              <div className="card-body stack">
                {attempts.map((a) => (
                  <div key={a.id}>
                    <div className="row-between small"><span className="truncate">{a.title}</span><Badge tone={a.max_score && a.score / a.max_score >= 0.7 ? "green" : "amber"}>{a.score}/{a.max_score}</Badge></div>
                    <Progress value={a.max_score ? (a.score / a.max_score) * 100 : 0} tone={a.max_score && a.score / a.max_score >= 0.7 ? "green" : "amber"} />
                    <div className="tiny muted">{formatDate(a.submitted_at)}</div>
                  </div>
                ))}
                {!attempts.length ? <p className="small muted">No assessments submitted in this range.</p> : null}
              </div>
            </Card>
            <Card>
              <CardHeader title="What this report protects" />
              <div className="card-body small muted">
                <p>This report only reads your own submissions, attendance, attempts and reviews. It never lists another student.</p>
                <div className="divider" />
                <div className="row-between small"><span>School isolation</span><Badge tone="green">On</Badge></div>
                <div className="row-between small"><span>Own records only</span><Badge tone="green">On</Badge></div>
              </div>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  if (user.role === "parent") {
    const children = await all<{ id: string; name: string; grade_level: string | null; avatar_color: string; school_name: string | null }>(
      `SELECT u.id, u.name, u.grade_level, u.avatar_color, s.name AS school_name
       FROM parent_links pl JOIN users u ON u.id = pl.student_id LEFT JOIN schools s ON s.id = u.school_id
       WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name`, user.id
    );
    const visible = children.filter((c) => !childFilter || c.id === childFilter);
    const rows = await Promise.all(visible.map(async (child) => {
      const grade = await one<{ avg: number | null }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ?`, child.id, sinceIso
      );
      const attendance = await one<{ present: number; total: number }>(
        "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE student_id = ? AND date >= ?", child.id, sinceDate
      );
      const missing = await one<{ c: number }>(
        `SELECT COUNT(*) AS c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
         WHERE a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
        child.id, nowIso, sinceDate, child.id
      );
      const grades = await all<{ id: string; title: string; class_name: string; grade: number; points: number; graded_at: string }>(
        `SELECT s.id, a.title, c.name AS class_name, s.grade, a.points, s.graded_at
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
         WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ? ORDER BY s.graded_at DESC LIMIT 5`, child.id, sinceIso
      );
      return {
        child,
        average: grade?.avg != null ? Math.round(grade.avg) : null,
        attendance: attendance?.total ? Math.round((attendance.present / attendance.total) * 100) : null,
        missing: missing?.c ?? 0,
        grades,
      };
    }));
    const query = new URLSearchParams({ type: "family", range });
    if (childFilter) query.set("child", childFilter);
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Family reports" title="Family progress report" subtitle={`${rangeLabel(range)} · only children with a verified family link.`}
          actions={<a className="btn btn-sm" href={`/api/reports/export?${query.toString()}`}><Icon name="download" /> Export family CSV</a>} />
        <ReportFilters range={range} term={term} classId={classFilter} childId={childFilter} childOptions={children.map((c) => ({ id: c.id, name: c.name }))} />
        {!rows.length ? <Card><Empty icon="lock" title="No verified children" message="Your school must verify the family link before reports appear." /></Card> : null}
        <div className="grid grid-2">
          {rows.map((row) => (
            <Card key={row.child.id}>
              <CardHeader title={row.child.name} subtitle={`${row.child.grade_level || "Student"} · ${row.child.school_name || "School"}`}
                action={<Badge tone={row.missing ? "amber" : "green"}>{row.missing ? `${row.missing} missing` : "Up to date"}</Badge>} />
              <div className="card-body">
                <div className="grid grid-3 mb-2">
                  <Stat label="Average" value={row.average != null ? `${row.average}%` : "—"} icon="progress" tone="green" />
                  <Stat label="Attendance" value={row.attendance != null ? `${row.attendance}%` : "—"} icon="attendance" />
                  <Stat label="Missing" value={row.missing} icon="warning" tone={row.missing ? "amber" : "blue"} />
                </div>
                <h3 style={{ fontSize: 13, marginBottom: 7 }}>Recent grades</h3>
                {row.grades.length ? row.grades.map((g) => (
                  <div key={g.id} className="row-between small" style={{ padding: "5px 0", borderBottom: "1px solid var(--line)" }}>
                    <span className="truncate">{g.title}<span className="tiny muted" style={{ display: "block" }}>{g.class_name} · {formatDate(g.graded_at)}</span></span>
                    <Badge tone={g.points && g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge>
                  </div>
                )) : <p className="small muted">No grades in this range.</p>}
                <div className="form-actions"><Link className="btn btn-sm" href="/progress">Full progress</Link><Link className="btn btn-sm" href="/connect">Message teacher</Link></div>
              </div>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (user.role === "district_admin") {
    if (!user.district_id) return <Card><Empty icon="school" title="No district assigned" /></Card>;
    const district = await one<{ id: string; name: string }>("SELECT id, name FROM districts WHERE id = ?", user.district_id);
    const schools = await all<{ id: string; name: string; city: string | null }>("SELECT id, name, city FROM schools WHERE district_id = ? ORDER BY name", user.district_id);
    const rows: DistrictRow[] = await Promise.all(schools.map(async (s) => {
      const students = (await one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'", s.id))?.c ?? 0;
      const staff = (await one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active'", s.id))?.c ?? 0;
      const classes = (await one<{ c: number }>("SELECT COUNT(*) as c FROM classes WHERE school_id = ? AND archived = 0", s.id))?.c ?? 0;
      const att = await one<{ p: number; t: number }>(
        `SELECT SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t
         FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = ? AND a.date >= ?`, s.id, sinceDate
      );
      const avg = await one<{ v: number | null }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) as v FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id WHERE a.school_id = ? AND s.status = 'graded' AND s.graded_at >= ?`, s.id, sinceIso
      );
      const missing = (await one<{ c: number }>(
        `SELECT COUNT(*) as c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
         WHERE a.school_id = ? AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)`,
        s.id, nowIso, sinceDate
      ))?.c ?? 0;
      return { ...s, students, staff, classes, attendance: att && att.t ? Math.round((att.p / att.t) * 100) : null, average: avg?.v != null ? Math.round(avg.v) : null, missing };
    }));
    const totals = rows.reduce((a, r) => ({ students: a.students + r.students, staff: a.staff + r.staff, classes: a.classes + r.classes, missing: a.missing + r.missing }), { students: 0, staff: 0, classes: 0, missing: 0 });
    const attTotals = await one<{ p: number; t: number }>(
      `SELECT SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t
       FROM attendance a JOIN classes c ON c.id = a.class_id JOIN schools s ON s.id = c.school_id WHERE s.district_id = ? AND a.date >= ?`, user.district_id, sinceDate
    );
    const average = mean(rows.map((r) => r.average));
    const query = new URLSearchParams({ type: "district", range });
    return (
      <div className="fade-in">
        <PageHeader eyebrow="District analytics" title="District reports" subtitle={`${district?.name || "District"} · ${rangeLabel(range)} · aggregate data only. Private classroom messages and student-level grades stay with each school.`}
          actions={<a className="btn btn-sm" href={`/api/reports/export?${query.toString()}`}><Icon name="download" /> Export district CSV</a>} />
        <ReportFilters range={range} term={term} classId={classFilter} />
        <div className="grid grid-4 mb-3">
          <Stat label="Schools" value={rows.length} hint="In this district" icon="school" />
          <Stat label="Students" value={totals.students} hint="Active records" icon="users" tone="green" />
          <Stat label="Staff" value={totals.staff} hint="Teachers and staff" icon="directory" tone="purple" />
          <Stat label="Attendance" value={attTotals && attTotals.t ? `${Math.round((attTotals.p / attTotals.t) * 100)}%` : "—"} hint="Present or late" icon="attendance" tone="amber" />
        </div>
        <Card className="mb-3">
          <CardHeader title="School comparison" subtitle="Aggregated school-level performance. No student names are exposed." />
          <TableWrap>
            <table className="data">
              <thead><tr><th>School</th><th className="num">Students</th><th className="num">Staff</th><th className="num">Classes</th><th className="num">Attendance</th><th className="num">Average grade</th><th className="num">Missing work</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong><div className="tiny muted">{r.city}</div></td>
                    <td className="num">{r.students}</td><td className="num">{r.staff}</td><td className="num">{r.classes}</td>
                    <td className="num">{r.attendance != null ? `${r.attendance}%` : "—"}</td>
                    <td className="num">{r.average != null ? `${r.average}%` : "—"}</td><td className="num">{r.missing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
        <div className="grid grid-2">
          <Card><CardHeader title="Enrollment by school" /><div className="card-body"><BarChart data={rows.map((r) => ({ label: r.name, value: r.students }))} /></div></Card>
          <Card><CardHeader title="Average grade by school" /><div className="card-body"><BarChart data={rows.map((r) => ({ label: r.name, value: r.average ?? 0 }))} suffix="%" /></div></Card>
        </div>
        <p className="tiny muted" style={{ marginTop: 14 }}>District average {average != null ? `${Math.round(average)}%` : "—"} · generated {formatDateTime(nowIso)}. No student-level rows are available to district accounts.</p>
      </div>
    );
  }

  if (!isStaff(user) || !user.school_id) {
    return <Card><Empty icon="lock" title="Reports are not available for this role" message="Ask a school administrator for access." /></Card>;
  }

  const school = await one<{ name: string; storage_limit_mb: number }>("SELECT name, storage_limit_mb FROM schools WHERE id = ?", user.school_id);
  const restrictToTeacher = ["teacher", "assistant", "substitute"].includes(user.role);
  const allClasses = await all<ClassRow>(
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
    sinceDate, sinceDate, sinceIso, nowIso, sinceDate, user.school_id, restrictToTeacher ? 1 : 0, user.id, user.id
  );
  const termOptions = [...new Set(allClasses.map((c) => c.term).filter((t): t is string => !!t))].sort().reverse();
  const classes = allClasses.filter((c) => (!term || c.term === term) && (!classFilter || c.id === classFilter));
  const classIds = classes.map((c) => c.id);
  const gradeRows = classIds.length ? await all<{ pct: number }>(
    `SELECT s.grade * 100.0 / NULLIF(a.points,0) AS pct FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?`,
    ...classIds, sinceIso
  ) : [];
  const buckets = [
    { label: "A · 90–100%", min: 90, value: 0 },
    { label: "B · 80–89%", min: 80, value: 0 },
    { label: "C · 70–79%", min: 70, value: 0 },
    { label: "D · 60–69%", min: 60, value: 0 },
    { label: "F · below 60%", min: 0, value: 0 },
  ];
  for (const g of gradeRows) {
    if (g.pct == null) continue;
    const b = buckets.find((x) => g.pct >= x.min);
    if (b) b.value += 1;
  }
  const assessmentScope = restrictToTeacher
    ? `q.class_id IN (${classIds.map(() => "?").join(",")})`
    : `(q.class_id IS NULL OR q.class_id IN (${classIds.map(() => "?").join(",")}))`;
  const assessments = classIds.length ? await all<{ id: string; title: string; attempts: number; average: number }>(
    `SELECT q.id, q.title, COUNT(at.id) AS attempts, AVG(at.score * 100.0 / NULLIF(at.max_score,0)) AS average
     FROM quizzes q LEFT JOIN attempts at ON at.quiz_id = q.id AND at.status = 'submitted' AND at.submitted_at >= ?
     WHERE q.school_id = ? AND ${assessmentScope}
     GROUP BY q.id HAVING COUNT(at.id) > 0 ORDER BY q.title`,
    sinceIso, user.school_id, ...classIds
  ) : [];
  const totalAttendance = classes.reduce((a, c) => ({ p: a.p + Number(c.att_present), t: a.t + Number(c.att_total) }), { p: 0, t: 0 });
  const totalMissing = classes.reduce((a, c) => a + Number(c.missing), 0);
  const totalStudents = classes.reduce((a, c) => a + Number(c.students), 0);
  const average = mean(gradeRows.map((g) => g.pct));
  const attendanceRate = totalAttendance.t ? Math.round((totalAttendance.p / totalAttendance.t) * 100) : null;
  const expected = classIds.length ? (await one<{ c: number }>(
    `SELECT COALESCE(SUM((SELECT COUNT(*) FROM enrollments e WHERE e.class_id = a.class_id AND e.role = 'student')),0) AS c
     FROM assignments a WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND a.due_at IS NOT NULL AND a.due_at >= ?`,
    ...classIds, sinceDate
  ))?.c ?? 0 : 0;
  const submittedCount = classIds.length ? (await one<{ c: number }>(
    `SELECT COUNT(*) as c FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND s.status IN ('submitted','graded') AND s.submitted_at >= ? AND a.due_at >= ?`,
    ...classIds, sinceIso, sinceDate
  ))?.c ?? 0 : 0;
  const submissionRate = expected ? Math.round((submittedCount / expected) * 100) : null;
  const messageCount = classIds.length ? (await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.class_id IN (${classIds.map(() => "?").join(",")}) AND m.created_at >= ?`,
    ...classIds, sinceIso
  ))?.c ?? 0 : 0;
  const reviewCount = classIds.length ? (await one<{ c: number }>(
    `SELECT COUNT(*) AS c FROM card_reviews cr WHERE cr.created_at >= ? AND cr.user_id IN (SELECT user_id FROM enrollments WHERE class_id IN (${classIds.map(() => "?").join(",")}))`,
    sinceIso, ...classIds
  ))?.c ?? 0 : 0;
  const engagement = Number(messageCount) + Number(reviewCount);
  const storageBytes = await storageUsed(user.school_id);
  const storageMb = Math.round(storageBytes / 1024 / 1024);

  let previous: { average: number | null; attendance: number | null; missing: number | null; engagement: number | null } = {
    average: null, attendance: null, missing: null, engagement: null,
  };
  if (range !== "term" && classIds.length) {
    const prevStart = new Date(Date.parse(sinceIso) - (range === "30" ? 30 : 90) * 86400000).toISOString();
    const prevStartDate = prevStart.slice(0, 10);
    const prevGrades = await all<{ pct: number }>(
      `SELECT s.grade * 100.0 / NULLIF(a.points,0) AS pct FROM submissions s JOIN assignments a ON a.id = s.assignment_id
       WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ? AND s.graded_at < ?`,
      ...classIds, prevStart, sinceIso
    );
    const prevAtt = await one<{ p: number; t: number }>(
      `SELECT SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) AS p, COUNT(*) AS t
       FROM attendance a WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND a.date >= ? AND a.date < ?`,
      ...classIds, prevStartDate, sinceDate
    );
    const prevMissing = await one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
       WHERE a.class_id IN (${classIds.map(() => "?").join(",")}) AND a.due_at >= ? AND a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)`,
      ...classIds, prevStart, sinceIso
    );
    const prevMessages = await one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.class_id IN (${classIds.map(() => "?").join(",")}) AND m.created_at >= ? AND m.created_at < ?`,
      ...classIds, prevStart, sinceIso
    );
    const prevReviews = await one<{ c: number }>(
      `SELECT COUNT(*) AS c FROM card_reviews cr WHERE cr.created_at >= ? AND cr.created_at < ? AND cr.user_id IN (SELECT user_id FROM enrollments WHERE class_id IN (${classIds.map(() => "?").join(",")}))`,
      prevStart, sinceIso, ...classIds
    );
    previous = {
      average: mean(prevGrades.map((g) => g.pct)),
      attendance: prevAtt?.t ? Math.round((Number(prevAtt.p) / Number(prevAtt.t)) * 100) : null,
      missing: Number(prevMissing?.c ?? 0),
      engagement: Number(prevMessages?.c ?? 0) + Number(prevReviews?.c ?? 0),
    };
  }

  const scheduleSearch = (sp.q || "").trim().slice(0, 120);
  const schedules = await all<ScheduleRow>(
    `SELECT r.id, r.owner_id, r.title, r.body, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'report_schedule' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1) ORDER BY r.created_at DESC`,
    user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
  );
  const visibleSchedules = scheduleSearch
    ? schedules.filter((s) => `${s.title} ${s.body || ""} ${s.owner_name}`.toLowerCase().includes(scheduleSearch.toLowerCase()))
    : schedules;

  const filterParams = new URLSearchParams({ range });
  if (term) filterParams.set("term", term);
  if (classFilter) filterParams.set("class", classFilter);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Analytics and reporting"
        title="Reports"
        subtitle={`${school?.name || "School"} · ${rangeLabel(range)} · ${restrictToTeacher ? "Your authorized classes" : "Whole-school aggregates"}. Report data respects school boundaries and role permissions.`}
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/reports/insights"><Icon name="progress" /> Progress insights</Link><a className="btn btn-sm btn-primary" href={`/api/reports/export?type=${report === "all" ? "school" : report}&${filterParams.toString()}`}><Icon name="download" /> Export CSV</a></div>}
      />
      {sp.scheduled ? <div className="mb-2"><Alert tone="success">Report schedule saved. It runs in-app only until an email provider is configured.</Alert></div> : null}
      {sp.deleted ? <div className="mb-2"><Alert tone="success">Report schedule removed.</Alert></div> : null}
      {sp.updated ? <div className="mb-2"><Alert tone="success">Report schedule updated.</Alert></div> : null}
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      <ReportFilters range={range} term={term} classId={classFilter} termOptions={termOptions} classOptions={allClasses.map((c) => ({ id: c.id, name: c.name }))} report={report} reportOptions={[
        { value: "all", label: "All metrics" },
        { value: "school", label: "Class summary" },
        { value: "attendance", label: "Attendance" },
        { value: "grades", label: "Grades" },
        { value: "assessments", label: "Assessments" },
      ]} />

      <div className="grid grid-4 mb-3">
        <Stat label="Students" value={totalStudents} hint="In reported classes" icon="users" />
        <Stat label="Attendance" value={attendanceRate != null ? `${attendanceRate}%` : "—"} hint={<Delta value={attendanceRate != null && previous.attendance != null ? attendanceRate - previous.attendance : null} suffix=" pts" />} icon="attendance" tone="green" />
        <Stat label="Average grade" value={average != null ? `${Math.round(average)}%` : "—"} hint={<Delta value={average != null && previous.average != null ? average - previous.average : null} suffix=" pts" />} icon="progress" tone="purple" />
        <Stat label="Missing work" value={totalMissing} hint={<Delta value={previous.missing != null ? totalMissing - previous.missing : null} suffix="" invert />} icon="warning" tone={totalMissing ? "red" : "blue"} />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Class performance" subtitle="Aggregated class measures. No individual students are listed." />
            <TableWrap>
              <table className="data">
                <thead><tr><th>Class</th><th>Teacher</th><th className="num">Students</th><th>Attendance</th><th className="num">Average</th><th className="num">Missing</th></tr></thead>
                <tbody>
                  {classes.map((c) => {
                    const att = c.att_total ? Math.round((Number(c.att_present) / Number(c.att_total)) * 100) : null;
                    return (
                      <tr key={c.id}>
                        <td><strong>{c.name}</strong><div className="tiny muted">{c.subject} · {c.term || "No term"}</div></td>
                        <td className="small">{c.teacher_name}</td>
                        <td className="num">{c.students}</td>
                        <td style={{ minWidth: 120 }}>{att != null ? <><div className="row-between tiny"><span>{att}%</span></div><Progress value={att} tone={att >= 90 ? "green" : att >= 75 ? "blue" : "amber"} /></> : <span className="tiny muted">No data</span>}</td>
                        <td className="num">{c.avg_grade != null ? `${Math.round(c.avg_grade)}%` : "—"}</td>
                        <td className="num">{c.missing}</td>
                      </tr>
                    );
                  })}
                  {!classes.length ? <tr><td colSpan={6}><Empty icon="reports" title="No classes match these filters" message="Change the term or class filter, or create a class." /></td></tr> : null}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          {(report === "all" || report === "school" || report === "grades" || report === "assessments") ? (
            <div className="grid grid-2">
              {(report === "all" || report === "school" || report === "grades") ? (
                <Card>
                  <CardHeader title="Grade distribution" subtitle={`${gradeRows.length} graded submissions`} />
                  <div className="card-body"><BarChart data={buckets.map((b) => ({ label: b.label, value: b.value }))} /></div>
                </Card>
              ) : null}
              {(report === "all" || report === "assessments") ? (
                <Card>
                  <CardHeader title="Assessment averages" subtitle="Submitted attempts in this range" />
                  <div className="card-body">
                    {assessments.length ? (
                      <div className="stack-sm">
                        {assessments.map((a) => (
                          <div key={a.id}>
                            <div className="row-between small"><span className="truncate">{a.title}</span><strong>{a.average != null ? `${Math.round(a.average)}%` : "—"}</strong></div>
                            <Progress value={a.average || 0} tone={(a.average || 0) >= 80 ? "green" : (a.average || 0) >= 60 ? "blue" : "amber"} />
                            <div className="tiny muted">{a.attempts} attempt{a.attempts === 1 ? "" : "s"}</div>
                          </div>
                        ))}
                      </div>
                    ) : <Empty icon="assess" title="No assessment attempts" message="Results appear after students submit an assessment in this range." />}
                  </div>
                </Card>
              ) : null}
            </div>
          ) : null}

          <Card>
            <CardHeader title="Report schedules" subtitle="In-app only. No email or push provider is configured, so Schoolink does not claim delivery." />
            <div className="card-body">
              <div className="row wrap mb-2" style={{ gap: 6 }}>
                <form method="get" className="row" style={{ gap: 6 }}>
                  <input name="q" defaultValue={scheduleSearch} placeholder="Search schedules" aria-label="Search report schedules" style={{ width: 210 }} />
                  <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                </form>
                <a className="btn btn-sm" href="/api/reports/schedules/export"><Icon name="download" /> Schedule CSV</a>
                {scheduleSearch ? <Link className="btn btn-sm" href="/reports">Clear</Link> : null}
              </div>
              <form action={createReportSchedule} className="form-grid" style={{ marginBottom: 14 }}>
                <input type="hidden" name="range" value={range} />
                <input type="hidden" name="term" value={term} />
                <input type="hidden" name="class_id" value={classFilter} />
                <Field label="Report" htmlFor="schedule-type">
                  <select id="schedule-type" name="report_type" defaultValue={report === "all" ? "school" : report}>
                    <option value="school">Class summary</option>
                    <option value="attendance">Attendance</option>
                    <option value="grades">Grades</option>
                    <option value="assessments">Assessments</option>
                  </select>
                </Field>
                <Field label="Frequency" htmlFor="schedule-frequency">
                  <select id="schedule-frequency" name="frequency" defaultValue="weekly"><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
                </Field>
                <Field label="Note" htmlFor="schedule-note"><input id="schedule-note" name="note" placeholder="Who is this report for?" maxLength={500} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save schedule</button>
              </form>
              {visibleSchedules.length ? (
                <div className="stack-sm">
                  {visibleSchedules.map((s) => {
                    const meta = parseSchedule(s.meta);
                    return (
                      <div key={s.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="reports" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="title">{s.title}</div>
                          <div className="sub">{meta.note || "In-app report"} · owner {s.owner_name}</div>
                          <div className="tiny muted" style={{ marginTop: 2 }}>
                            Last generated: {meta.last_generated ? formatDateTime(meta.last_generated) : "Never"} · created {formatDate(s.created_at)}
                          </div>
                        </div>
                        <div className="stack-sm" style={{ alignItems: "flex-end" }}>
                          <div className="row" style={{ gap: 4 }}>
                            <form action={generateReportSchedule}>
                              <input type="hidden" name="schedule_id" value={s.id} />
                              <button className="btn btn-sm" type="submit">Generate</button>
                            </form>
                            <form action={deleteReportSchedule}>
                              <input type="hidden" name="schedule_id" value={s.id} />
                              <button className="btn btn-sm btn-ghost" type="submit" aria-label="Delete schedule" title="Delete schedule"><Icon name="trash" size={14} /></button>
                            </form>
                          </div>
                          <details>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit</summary>
                            <form action={updateReportSchedule} className="stack-sm" style={{ marginTop: 6, minWidth: 210 }}>
                              <input type="hidden" name="schedule_id" value={s.id} />
                              <select name="report_type" defaultValue={REPORT_TYPES.includes(meta.report_type as (typeof REPORT_TYPES)[number]) ? meta.report_type : "school"} aria-label="Report type">
                                <option value="school">Class summary</option><option value="attendance">Attendance</option><option value="grades">Grades</option><option value="assessments">Assessments</option>
                              </select>
                              <select name="frequency" defaultValue={meta.frequency === "monthly" ? "monthly" : "weekly"} aria-label="Frequency"><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
                              <input name="note" defaultValue={meta.note || ""} maxLength={500} placeholder="Schedule note" aria-label="Schedule note" />
                              <button className="btn btn-sm" type="submit">Save changes</button>
                            </form>
                          </details>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <p className="small muted">{scheduleSearch ? "No schedules match this search." : "No schedules yet. A schedule generates an in-app download; it does not send email."}</p>}
            </div>
          </Card>
        </div>

        <div className="stack">
          {(report === "all" || report === "school" || report === "attendance") ? (
          <Card>
            <CardHeader title="Engagement" />
            <div className="card-body stack">
              <Donut value={attendanceRate ?? 0} label="Attendance rate" detail={`${totalAttendance.p} present or late records`} />
              <div className="divider" />
              <div className="row-between small"><span>Submission rate</span><strong>{submissionRate != null ? `${submissionRate}%` : "—"}</strong></div>
              <Progress value={submissionRate || 0} tone={(submissionRate || 0) >= 80 ? "green" : "amber"} />
              <div className="row-between small"><span>Messages in class threads</span><strong>{Number(messageCount)}</strong></div>
              <div className="row-between small"><span>Study card reviews</span><strong>{Number(reviewCount)}</strong></div>
              <div className="row-between small"><span>Engagement actions</span><strong>{engagement}</strong></div>
              <div className="row-between small"><span>Vs previous period</span><Delta value={previous.engagement != null ? engagement - previous.engagement : null} /></div>
              <div className="row-between small"><span>Assessments with results</span><strong>{assessments.length}</strong></div>
            </div>
          </Card>
          ) : null}
          <Card>
            <CardHeader title="Trend analysis" subtitle={`Current ${rangeLabel(range).toLowerCase()} compared with the previous window`} />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Average grade</span><Delta value={average != null && previous.average != null ? average - previous.average : null} suffix=" pts" /></div>
              <div className="row-between small"><span>Attendance</span><Delta value={attendanceRate != null && previous.attendance != null ? attendanceRate - previous.attendance : null} suffix=" pts" /></div>
              <div className="row-between small"><span>Missing work</span><Delta value={previous.missing != null ? totalMissing - previous.missing : null} invert /></div>
              <div className="row-between small"><span>Engagement</span><Delta value={previous.engagement != null ? engagement - previous.engagement : null} /></div>
              <p className="tiny muted" style={{ margin: 0 }}>{range === "term" ? "Trend needs a rolling 30 or 90 day range. Select one to compare periods." : "A dash means there is no earlier baseline for this measure."}</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Export reports" subtitle="CSV exports follow the same role and filter checks as this page." />
            <div className="card-body"><ExportLinks range={range} term={term} classId={classFilter} /></div>
          </Card>
          <Card>
            <CardHeader title="Storage" />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>School storage used</span><strong>{storageMb} MB</strong></div>
              <Progress value={Math.min(100, (storageMb / (school?.storage_limit_mb || 10240)) * 100)} label={`of ${school?.storage_limit_mb || 10240} MB`} />
              <p className="tiny muted">Storage is a live total, not filtered by the report date range.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Report scope" />
            <div className="card-body small muted">
              <p>{restrictToTeacher ? "You see data for classes you teach or co-teach." : "You see whole-school aggregates. Private conversations and individual student records stay behind their own permissions."}</p>
              <p>CSV exports contain aggregates only. District exports never include student-level grades.</p>
              <div className="pill-row"><Badge tone="blue">Role-scoped</Badge><Badge tone="green">School-isolated</Badge><Badge>No message content</Badge></div>
            </div>
          </Card>
        </div>
      </div>
      <p className="tiny muted" style={{ marginTop: 18 }}>Showing data for {isSchoolAdmin(user) ? school?.name : user.school_name}. Report generated {formatDate(nowIso)}.</p>
    </div>
  );
}
