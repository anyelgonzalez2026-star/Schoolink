import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";

export type Range = "30" | "90" | "term";
export type AnalyticsFilters = { range: Range; classId: string; childId: string; term: string };

export type ClassMetric = {
  id: string;
  name: string;
  subject: string | null;
  term: string | null;
  teacher_name: string;
  students: number;
  att_total: number;
  att_present: number;
  avg_grade: number | null;
  missing: number;
  messages: number;
  reviews: number;
  assessments: number;
  expected: number;
  submitted: number;
  assessment_avg: number | null;
};

export type StudentMetric = {
  average: number | null;
  graded: number;
  att_total: number;
  att_present: number;
  missing: number;
  attempts: number;
  assessment_avg: number | null;
  reviews: number;
  lessons: number;
  reading: number;
};

export type DistrictMetric = {
  id: string;
  name: string;
  city: string | null;
  students: number;
  staff: number;
  classes: number;
  att_total: number;
  att_present: number;
  average: number | null;
  missing: number;
  messages: number;
};

export type TrendPoint = { week: string; grade: number | null; attendance: number | null; messages: number; reviews: number };

export type ScheduleMeta = {
  report_type?: string;
  frequency?: string;
  note?: string;
  filters?: { range?: string; class_id?: string; term?: string };
  last_generated?: string | null;
  runs?: Array<{ at: string; by: string; snapshot_id?: string }>;
};

export function parseFilters(sp: Record<string, string | undefined>): AnalyticsFilters {
  const range: Range = sp.range === "30" || sp.range === "term" ? sp.range : "90";
  return {
    range,
    classId: (sp.class || "").slice(0, 80),
    childId: (sp.child || "").slice(0, 80),
    term: (sp.term || "").slice(0, 80),
  };
}

export function rangeInfo(range: Range) {
  const days = range === "30" ? 30 : range === "90" ? 90 : 0;
  const since = days ? new Date(Date.now() - days * 86400000) : null;
  return {
    days,
    sinceIso: since ? since.toISOString() : "1900-01-01T00:00:00.000Z",
    sinceDate: since ? since.toISOString().slice(0, 10) : "1900-01-01",
    label: range === "30" ? "Last 30 days" : range === "term" ? "Term records" : "Last 90 days",
  };
}

export function mean(values: Array<number | null | undefined>): number | null {
  const numbers = values.filter((v): v is number => v != null && Number.isFinite(v));
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
}

export function pct(part: number, total: number): number | null {
  return total > 0 ? Math.round((Number(part) / Number(total)) * 100) : null;
}

export function parseScheduleMeta(value: string | null | undefined): ScheduleMeta {
  if (!value) return {};
  try { return JSON.parse(value) as ScheduleMeta; } catch { return {}; }
}

export async function authorizedClasses(user: SessionUser): Promise<Array<{ id: string; name: string; subject: string | null; term: string | null; teacher_name: string; students: number }>> {
  if (!user.school_id || user.role === "district_admin") return [];
  const broad = ["admin", "principal", "counselor", "it_admin", "librarian"].includes(user.role);
  return all(
    `SELECT c.id, c.name, c.subject, c.term, t.name AS teacher_name,
       (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id AND e.role = 'student' AND e.status IN ('enrolled','active')) AS students
     FROM classes c JOIN users t ON t.id = c.teacher_id
     WHERE c.school_id = ? AND c.archived = 0 AND (
       ? = 1 OR c.teacher_id = ?
       OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.role IN ('co_teacher','teacher'))
     )
     ORDER BY c.name`,
    user.school_id, broad ? 1 : 0, user.id, user.id
  );
}

export async function classMetrics(user: SessionUser, filters: AnalyticsFilters): Promise<ClassMetric[]> {
  const classes = await authorizedClasses(user);
  const selected = classes.filter((c) => (!filters.term || c.term === filters.term) && (!filters.classId || c.id === filters.classId));
  if (!selected.length) return [];
  const ids = selected.map((c) => c.id);
  const marks = ids.map(() => "?").join(",");
  const { sinceIso, sinceDate } = rangeInfo(filters.range);
  const rows = await all<ClassMetric>(
    `SELECT c.id, c.name, c.subject, c.term, t.name AS teacher_name,
       (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id AND e.role = 'student' AND e.status IN ('enrolled','active')) AS students,
       (SELECT COUNT(*) FROM attendance a WHERE a.class_id = c.id AND a.date >= ?) AS att_total,
       (SELECT COUNT(*) FROM attendance a WHERE a.class_id = c.id AND a.date >= ? AND a.status IN ('present','late')) AS att_present,
       (SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          WHERE a.class_id = c.id AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?) AS avg_grade,
       (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
          WHERE a.class_id = c.id AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (
            SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)) AS missing,
       (SELECT COUNT(*) FROM messages m JOIN threads th ON th.id = m.thread_id WHERE th.class_id = c.id AND m.created_at >= ?) AS messages,
       (SELECT COUNT(*) FROM card_reviews cr WHERE cr.created_at >= ? AND cr.user_id IN (
          SELECT user_id FROM enrollments WHERE class_id = c.id AND role = 'student')) AS reviews,
       (SELECT COUNT(*) FROM quizzes q WHERE q.class_id = c.id AND q.school_id = ?) AS assessments,
       (SELECT COALESCE(SUM((SELECT COUNT(*) FROM enrollments e WHERE e.class_id = a.class_id AND e.role = 'student')),0)
          FROM assignments a WHERE a.class_id = c.id AND a.due_at IS NOT NULL AND a.due_at >= ?) AS expected,
       (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          WHERE a.class_id = c.id AND s.status IN ('submitted','graded') AND s.submitted_at >= ?) AS submitted,
       (SELECT AVG(at.score * 100.0 / NULLIF(at.max_score,0)) FROM attempts at JOIN quizzes q ON q.id = at.quiz_id
          WHERE q.class_id = c.id AND at.status = 'submitted' AND at.submitted_at >= ?) AS assessment_avg
     FROM classes c JOIN users t ON t.id = c.teacher_id
     WHERE c.id IN (${marks}) ORDER BY c.name`,
    sinceDate, sinceDate, sinceIso, new Date().toISOString(), sinceDate, sinceIso, sinceIso,
    user.school_id, sinceDate, sinceIso, sinceIso, ...ids
  );
  return rows;
}

export async function schoolMetrics(user: SessionUser, filters: AnalyticsFilters) {
  if (!user.school_id) return null;
  const { sinceIso, sinceDate } = rangeInfo(filters.range);
  return one<{
    students: number; staff: number; classes: number; att_total: number; att_present: number;
    average: number | null; missing: number; messages: number; reviews: number; files: number;
    storage: number; assessments: number; submissions: number; expected: number;
  }>(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'student' AND status = 'active') AS students,
       (SELECT COUNT(*) FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active') AS staff,
       (SELECT COUNT(*) FROM classes WHERE school_id = ? AND archived = 0) AS classes,
       (SELECT COUNT(*) FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = ? AND a.date >= ?) AS att_total,
       (SELECT COUNT(*) FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = ? AND a.date >= ? AND a.status IN ('present','late')) AS att_present,
       (SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          WHERE a.school_id = ? AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?) AS average,
       (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
          WHERE a.school_id = ? AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (
            SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)) AS missing,
       (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.school_id = ? AND m.created_at >= ?) AS messages,
       (SELECT COUNT(*) FROM card_reviews cr WHERE cr.created_at >= ? AND cr.user_id IN (
          SELECT id FROM users WHERE school_id = ? AND role = 'student')) AS reviews,
       (SELECT COUNT(*) FROM files WHERE school_id = ? AND deleted_at IS NULL) AS files,
       (SELECT COALESCE(SUM(size),0) FROM files WHERE school_id = ? AND deleted_at IS NULL) AS storage,
       (SELECT COUNT(*) FROM quizzes WHERE school_id = ?) AS assessments,
       (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.school_id = ? AND s.submitted_at >= ?) AS submissions,
       (SELECT COALESCE(SUM((SELECT COUNT(*) FROM enrollments e WHERE e.class_id = a.class_id AND e.role = 'student')),0)
          FROM assignments a WHERE a.school_id = ? AND a.due_at IS NOT NULL AND a.due_at >= ?) AS expected`,
    user.school_id, user.school_id, user.school_id, user.school_id, sinceDate,
    user.school_id, sinceDate, user.school_id, sinceIso, user.school_id, new Date().toISOString(), sinceDate,
    user.school_id, sinceIso, sinceIso, user.school_id, user.school_id, user.school_id, user.school_id, user.school_id, sinceIso,
    user.school_id, sinceDate
  );
}

export async function studentMetrics(studentId: string, filters: AnalyticsFilters): Promise<StudentMetric> {
  const { sinceIso, sinceDate } = rangeInfo(filters.range);
  const row = await one<StudentMetric>(
    `SELECT
       (SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          WHERE s.student_id = ? AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?) AS average,
       (SELECT COUNT(*) FROM submissions s WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ?) AS graded,
       (SELECT COUNT(*) FROM attendance WHERE student_id = ? AND date >= ?) AS att_total,
       (SELECT COUNT(*) FROM attendance WHERE student_id = ? AND date >= ? AND status IN ('present','late')) AS att_present,
       (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
          WHERE a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (
            SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)) AS missing,
       (SELECT COUNT(*) FROM attempts WHERE user_id = ? AND status = 'submitted' AND submitted_at >= ?) AS attempts,
       (SELECT AVG(score * 100.0 / NULLIF(max_score,0)) FROM attempts WHERE user_id = ? AND status = 'submitted' AND submitted_at >= ?) AS assessment_avg,
       (SELECT COUNT(*) FROM card_reviews WHERE user_id = ? AND created_at >= ?) AS reviews,
       (SELECT COUNT(*) FROM lesson_progress WHERE user_id = ? AND status = 'completed' AND updated_at >= ?) AS lessons,
       (SELECT COUNT(*) FROM reading_progress WHERE user_id = ? AND updated_at >= ?) AS reading`,
    studentId, sinceIso, studentId, sinceIso, studentId, sinceDate, studentId, sinceDate,
    studentId, new Date().toISOString(), sinceDate, studentId, studentId, sinceIso, studentId, sinceIso,
    studentId, sinceIso, studentId, sinceIso, studentId, sinceIso
  );
  return row ?? { average: null, graded: 0, att_total: 0, att_present: 0, missing: 0, attempts: 0, assessment_avg: null, reviews: 0, lessons: 0, reading: 0 };
}

export async function parentChildren(user: SessionUser) {
  return all<{ id: string; name: string; grade_level: string | null; avatar_color: string; school_name: string | null }>(
    `SELECT u.id, u.name, u.grade_level, u.avatar_color, s.name AS school_name
     FROM parent_links pl JOIN users u ON u.id = pl.student_id LEFT JOIN schools s ON s.id = u.school_id
     WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name`,
    user.id
  );
}

export async function districtMetrics(user: SessionUser, filters: AnalyticsFilters): Promise<DistrictMetric[]> {
  if (!user.district_id) return [];
  const { sinceIso, sinceDate } = rangeInfo(filters.range);
  return all<DistrictMetric>(
    `SELECT s.id, s.name, s.city,
       (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'student' AND u.status = 'active') AS students,
       (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role NOT IN ('student','parent') AND u.status = 'active') AS staff,
       (SELECT COUNT(*) FROM classes c WHERE c.school_id = s.id AND c.archived = 0) AS classes,
       (SELECT COUNT(*) FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = s.id AND a.date >= ?) AS att_total,
       (SELECT COUNT(*) FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = s.id AND a.date >= ? AND a.status IN ('present','late')) AS att_present,
       (SELECT AVG(sub.grade * 100.0 / NULLIF(a.points,0)) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id
          WHERE a.school_id = s.id AND sub.status = 'graded' AND a.points > 0 AND sub.graded_at >= ?) AS average,
       (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student'
          WHERE a.school_id = s.id AND a.due_at < ? AND a.due_at >= ? AND NOT EXISTS (
            SELECT 1 FROM submissions sub WHERE sub.assignment_id = a.id AND sub.student_id = e.user_id)) AS missing,
       (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.school_id = s.id AND m.created_at >= ?) AS messages
     FROM schools s WHERE s.district_id = ? ORDER BY s.name`,
    sinceDate, sinceDate, sinceIso, new Date().toISOString(), sinceDate, sinceIso, user.district_id
  );
}

export async function recentGrades(studentId: string, filters: AnalyticsFilters) {
  const { sinceIso } = rangeInfo(filters.range);
  return all<{ id: string; title: string; class_name: string; grade: number; points: number; feedback: string | null; graded_at: string }>(
    `SELECT s.id, a.title, c.name AS class_name, s.grade, a.points, s.feedback, s.graded_at
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
     WHERE s.student_id = ? AND s.status = 'graded' AND s.graded_at >= ? ORDER BY s.graded_at DESC LIMIT 12`,
    studentId, sinceIso
  );
}

export async function recentAttempts(studentId: string, filters: AnalyticsFilters) {
  const { sinceIso } = rangeInfo(filters.range);
  return all<{ id: string; title: string; score: number; max_score: number; submitted_at: string }>(
    `SELECT at.id, q.title, at.score, at.max_score, at.submitted_at FROM attempts at JOIN quizzes q ON q.id = at.quiz_id
     WHERE at.user_id = ? AND at.status = 'submitted' AND at.submitted_at >= ? ORDER BY at.submitted_at DESC LIMIT 12`,
    studentId, sinceIso
  );
}

export async function studentClasses(studentId: string) {
  return all<{ id: string; name: string; teacher_name: string; subject: string | null }>(
    `SELECT c.id, c.name, t.name AS teacher_name, c.subject FROM enrollments e
     JOIN classes c ON c.id = e.class_id JOIN users t ON t.id = c.teacher_id
     WHERE e.user_id = ? AND e.role = 'student' AND c.archived = 0 ORDER BY c.name`,
    studentId
  );
}

export async function trendSeries(classIds: string[], filters: AnalyticsFilters): Promise<TrendPoint[]> {
  if (!classIds.length) return [];
  const { sinceIso, sinceDate } = rangeInfo(filters.range);
  const marks = classIds.map(() => "?").join(",");
  const grades = await all<{ week: string; value: number | null }>(
    `SELECT to_char(date_trunc('week', s.graded_at), 'YYYY-MM-DD') AS week, AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS value
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.class_id IN (${marks}) AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?
     GROUP BY 1 ORDER BY 1`,
    ...classIds, sinceIso
  );
  const attendance = await all<{ week: string; value: number | null }>(
    `SELECT to_char(date_trunc('week', a.date), 'YYYY-MM-DD') AS week,
       SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*),0) AS value
     FROM attendance a WHERE a.class_id IN (${marks}) AND a.date >= ? GROUP BY 1 ORDER BY 1`,
    ...classIds, sinceDate
  );
  const engagement = await all<{ week: string; messages: number; reviews: number }>(
    `SELECT week, SUM(messages) AS messages, SUM(reviews) AS reviews FROM (
       SELECT to_char(date_trunc('week', m.created_at), 'YYYY-MM-DD') AS week, COUNT(*) AS messages, 0 AS reviews
       FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.class_id IN (${marks}) AND m.created_at >= ? GROUP BY 1
       UNION ALL
       SELECT to_char(date_trunc('week', cr.created_at), 'YYYY-MM-DD') AS week, 0 AS messages, COUNT(*) AS reviews
       FROM card_reviews cr WHERE cr.created_at >= ? AND cr.user_id IN (
         SELECT user_id FROM enrollments WHERE class_id IN (${marks}) AND role = 'student') GROUP BY 1
     ) x GROUP BY week ORDER BY week`,
    ...classIds, sinceIso, sinceIso, ...classIds
  );
  const weeks = [...new Set([...grades, ...attendance, ...engagement].map((r) => r.week))].sort();
  return weeks.map((week) => ({
    week,
    grade: grades.find((r) => r.week === week)?.value ?? null,
    attendance: attendance.find((r) => r.week === week)?.value ?? null,
    messages: Number(engagement.find((r) => r.week === week)?.messages ?? 0),
    reviews: Number(engagement.find((r) => r.week === week)?.reviews ?? 0),
  }));
}

export async function attendanceBreakdown(classIds: string[], filters: AnalyticsFilters) {
  if (!classIds.length) return [];
  const { sinceDate } = rangeInfo(filters.range);
  const marks = classIds.map(() => "?").join(",");
  return all<{ status: string; count: number }>(
    `SELECT status, COUNT(*)::int AS count FROM attendance WHERE class_id IN (${marks}) AND date >= ? GROUP BY status ORDER BY count DESC`,
    ...classIds, sinceDate
  );
}

export async function gradeDistribution(classIds: string[], filters: AnalyticsFilters) {
  if (!classIds.length) return [];
  const { sinceIso } = rangeInfo(filters.range);
  const marks = classIds.map(() => "?").join(",");
  return all<{ bucket: string; count: number }>(
    `SELECT bucket, COUNT(*)::int AS count FROM (
       SELECT CASE
         WHEN s.grade * 100.0 / NULLIF(a.points,0) >= 90 THEN 'A · 90–100%'
         WHEN s.grade * 100.0 / NULLIF(a.points,0) >= 80 THEN 'B · 80–89%'
         WHEN s.grade * 100.0 / NULLIF(a.points,0) >= 70 THEN 'C · 70–79%'
         WHEN s.grade * 100.0 / NULLIF(a.points,0) >= 60 THEN 'D · 60–69%'
         ELSE 'F · below 60%' END AS bucket
       FROM submissions s JOIN assignments a ON a.id = s.assignment_id
       WHERE a.class_id IN (${marks}) AND s.status = 'graded' AND a.points > 0 AND s.graded_at >= ?
     ) x GROUP BY bucket`,
    ...classIds, sinceIso
  );
}

export async function assessmentAnalysis(classIds: string[], filters: AnalyticsFilters) {
  if (!classIds.length) return [];
  const { sinceIso } = rangeInfo(filters.range);
  const marks = classIds.map(() => "?").join(",");
  return all<{ id: string; title: string; attempts: number; average: number | null; best: number | null; lowest: number | null }>(
    `SELECT q.id, q.title, COUNT(at.id)::int AS attempts,
       AVG(at.score * 100.0 / NULLIF(at.max_score,0)) AS average,
       MAX(at.score * 100.0 / NULLIF(at.max_score,0)) AS best,
       MIN(at.score * 100.0 / NULLIF(at.max_score,0)) AS lowest
     FROM quizzes q LEFT JOIN attempts at ON at.quiz_id = q.id AND at.status = 'submitted' AND at.submitted_at >= ?
     WHERE q.class_id IN (${marks}) GROUP BY q.id HAVING COUNT(at.id) > 0 ORDER BY q.title`,
    sinceIso, ...classIds
  );
}

export async function engagementSummary(classIds: string[], filters: AnalyticsFilters) {
  if (!classIds.length) return { messages: 0, reviews: 0, files: 0, events: 0 };
  const { sinceIso } = rangeInfo(filters.range);
  const marks = classIds.map(() => "?").join(",");
  const row = await one<{ messages: number; reviews: number; files: number; events: number }>(
    `SELECT
       (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id WHERE t.class_id IN (${marks}) AND m.created_at >= ?) AS messages,
       (SELECT COUNT(*) FROM card_reviews cr WHERE cr.created_at >= ? AND cr.user_id IN (
          SELECT user_id FROM enrollments WHERE class_id IN (${marks}) AND role = 'student')) AS reviews,
       (SELECT COUNT(*) FROM files WHERE class_id IN (${marks}) AND deleted_at IS NULL AND created_at >= ?) AS files,
       (SELECT COUNT(*) FROM events WHERE class_id IN (${marks}) AND starts_at >= ?) AS events`,
    ...classIds, sinceIso, sinceIso, ...classIds, ...classIds, sinceIso, ...classIds, sinceIso
  );
  return row ?? { messages: 0, reviews: 0, files: 0, events: 0 };
}

export async function savedAnalytics(user: SessionUser) {
  if (!user.school_id) return { schedules: [], snapshots: [], notes: [] };
  const staff = isStaff(user) ? 1 : 0;
  const admin = isSchoolAdmin(user) ? 1 : 0;
  const [schedules, snapshots, notes] = await Promise.all([
    all<{ id: string; title: string; body: string | null; meta: string | null; owner_name: string; created_at: string }>(
      `SELECT r.id, r.title, r.body, r.meta, u.name AS owner_name, r.created_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'report_schedule' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1)
       ORDER BY r.created_at DESC LIMIT 20`,
      user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
    ),
    all<{ id: string; title: string; body: string | null; meta: string | null; owner_name: string; created_at: string }>(
      `SELECT r.id, r.title, r.body, r.meta, u.name AS owner_name, r.created_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'analytics_snapshot' AND r.school_id = ? AND (r.owner_id = ? OR (? = 1 AND r.visibility = 'school') OR ? = 1)
       ORDER BY r.created_at DESC LIMIT 20`,
      user.school_id, user.id, staff, admin
    ),
    all<{ id: string; title: string; body: string | null; meta: string | null; owner_name: string; created_at: string }>(
      `SELECT r.id, r.title, r.body, r.meta, u.name AS owner_name, r.created_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'analytics_note' AND r.school_id = ? AND (r.owner_id = ? OR (? = 1 AND r.visibility = 'school') OR ? = 1)
       ORDER BY r.created_at DESC LIMIT 20`,
      user.school_id, user.id, staff, admin
    ),
  ]);
  return { schedules, snapshots, notes };
}

export function canUseAnalytics(user: SessionUser): boolean {
  return !!user.school_id && (isStaff(user) || user.role === "student" || user.role === "parent");
}
