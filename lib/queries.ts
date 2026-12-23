import { all, one } from "./db";
import type { SessionUser } from "./auth";
import { isSchoolAdmin } from "./auth";

export type ClassRow = {
  id: string; school_id: string; teacher_id: string; teacher_name: string; name: string; subject: string;
  section: string | null; room: string | null; term: string | null; period: string | null; join_code: string;
  color: string; archived: number; created_at: string; student_count: number; my_role: string;
};

export async function classesFor(user: SessionUser): Promise<ClassRow[]> {
  if (user.role === "district_admin" || !user.school_id) return [];
  const staffView = ["admin", "principal", "librarian", "counselor", "it_admin"].includes(user.role) ? 1 : 0;
  const parentView = user.role === "parent" ? 1 : 0;
  return all<ClassRow>(
    `SELECT c.*, t.name AS teacher_name,
       (SELECT COUNT(*) FROM enrollments e2 WHERE e2.class_id = c.id AND e2.role = 'student') AS student_count,
       CASE WHEN c.teacher_id = ? THEN 'teacher'
            ELSE COALESCE((SELECT e.role FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ?), 'observer') END AS my_role
     FROM classes c JOIN users t ON t.id = c.teacher_id
     WHERE c.archived = 0 AND c.school_id = ? AND (
       c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ?)
       OR ? = 1
       OR (? = 1 AND EXISTS (
         SELECT 1 FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id
         WHERE e.class_id = c.id AND pl.parent_id = ? AND pl.status = 'verified'))
     )
     ORDER BY c.name`,
    user.id, user.id, user.school_id, user.id, user.id, staffView, parentView, user.id
  );
}

export type AssignmentRow = {
  id: string; class_id: string; school_id: string; title: string; instructions: string; type: string;
  points: number; due_at: string | null; rubric: string | null; status: string; allow_late: number;
  created_at: string; class_name: string; class_color: string; submission_status?: string | null;
  my_grade?: number | null; submission_id?: string | null; graded_count?: number; submitted_count?: number;
  student_count?: number; teacher_name?: string;
};

const assignmentSelect = `
  SELECT a.*, c.name AS class_name, c.color AS class_color, t.name AS teacher_name,
    (SELECT COUNT(*) FROM submissions s2 WHERE s2.assignment_id = a.id AND s2.status = 'graded') AS graded_count,
    (SELECT COUNT(*) FROM submissions s3 WHERE s3.assignment_id = a.id) AS submitted_count,
    (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = a.class_id AND e.role = 'student') AS student_count
  FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users t ON t.id = c.teacher_id
`;

export async function assignmentsFor(user: SessionUser, limit = 100): Promise<AssignmentRow[]> {
  if (user.role === "district_admin" || !user.school_id) return [];
  if (user.role === "student") {
    const rows = await all<AssignmentRow>(
      `${assignmentSelect}
       WHERE a.school_id = ? AND EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = a.class_id AND e.user_id = ? AND e.status = 'enrolled')
       ORDER BY (a.due_at IS NULL), a.due_at LIMIT ?`,
      user.school_id, user.id, limit
    );
    const subs = rows.length
      ? await all<{ assignment_id: string; id: string; status: string; grade: number | null }>(
        `SELECT assignment_id, id, status, grade FROM submissions
         WHERE student_id = ? AND assignment_id IN (${rows.map(() => "?").join(",")})`,
        user.id, ...rows.map((a) => a.id)
      )
      : [];
    const byAssignment = new Map(subs.map((sub) => [sub.assignment_id, sub]));
    return rows.map((a) => {
      const sub = byAssignment.get(a.id);
      return { ...a, submission_status: sub?.status ?? null, submission_id: sub?.id ?? null, my_grade: sub?.grade ?? null };
    });
  }
  if (user.role === "parent") {
    const childIds = (await all<{ id: string }>(
      "SELECT student_id as id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
    )).map((r) => r.id);
    if (!childIds.length) return [];
    const rows = await all<AssignmentRow>(
      `${assignmentSelect}
       WHERE a.school_id = ? AND EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = a.class_id AND e.user_id IN (${childIds.map(() => "?").join(",")}))
       ORDER BY (a.due_at IS NULL), a.due_at LIMIT ?`,
      user.school_id, ...childIds, limit
    );
    const subs = rows.length
      ? await all<{ assignment_id: string; id: string; status: string; grade: number | null }>(
        `SELECT DISTINCT ON (s.assignment_id) s.assignment_id, s.id, s.status, s.grade
         FROM submissions s JOIN parent_links pl ON pl.student_id = s.student_id
         WHERE s.assignment_id IN (${rows.map(() => "?").join(",")}) AND pl.parent_id = ? AND pl.status = 'verified'
         ORDER BY s.assignment_id, s.id DESC`,
        ...rows.map((a) => a.id), user.id
      )
      : [];
    const byAssignment = new Map(subs.map((sub) => [sub.assignment_id, sub]));
    return rows.map((a) => {
      const sub = byAssignment.get(a.id);
      return { ...a, submission_status: sub?.status ?? null, submission_id: sub?.id ?? null, my_grade: sub?.grade ?? null };
    });
  }
  return all<AssignmentRow>(
    `${assignmentSelect}
     WHERE a.school_id = ? AND (? = 1 OR c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = a.class_id AND e.user_id = ? AND e.role IN ('co_teacher')))
     ORDER BY (a.due_at IS NULL), a.due_at DESC LIMIT ?`,
    user.school_id, isSchoolAdmin(user) ? 1 : 0, user.id, user.id, limit
  );
}

export async function classById(id: string) {
  return one<ClassRow & { teacher_name: string }>(
    `SELECT c.*, t.name AS teacher_name, (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id AND e.role = 'student') AS student_count, 'observer' AS my_role
     FROM classes c JOIN users t ON t.id = c.teacher_id WHERE c.id = ?`, id
  );
}

export async function roster(classId: string) {
  return all<{ enrollment_id: string; id: string; name: string; email: string; role: string; avatar_color: string; grade_level: string | null }>(
    `SELECT e.id AS enrollment_id, u.id, u.name, u.email, e.role, u.avatar_color, u.grade_level
     FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.status = 'enrolled'
     ORDER BY e.role DESC, u.name`, classId
  );
}

export async function upcomingEvents(user: SessionUser, limit = 6) {
  if (!user.school_id) {
    if (user.role !== "district_admin" || user.membership_status !== "verified" || !user.district_id) return [];
    return all<Record<string, string>>(
      `SELECT e.*, s.name AS school_name FROM events e JOIN schools s ON s.id = e.school_id
       WHERE s.district_id = ? AND e.starts_at > ? ORDER BY e.starts_at LIMIT ?`,
      user.district_id, new Date(Date.now() - 3600000).toISOString(), limit
    );
  }
  return all<Record<string, string>>(
    `SELECT e.*, s.name AS school_name FROM events e JOIN schools s ON s.id = e.school_id
     WHERE e.school_id = ? AND e.starts_at > ? AND (e.audience = 'school'
       OR EXISTS (SELECT 1 FROM enrollments en WHERE en.class_id = e.class_id AND en.user_id = ?)
       OR ? = 1)
     ORDER BY e.starts_at LIMIT ?`,
    user.school_id, new Date(Date.now() - 3600000).toISOString(), user.id,
    ["admin", "principal", "counselor", "it_admin"].includes(user.role) ? 1 : 0, limit
  );
}

export async function recentNotifications(userId: string, limit = 7) {
  return all<Record<string, string>>("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?", userId, limit);
}

export async function childSummary(parentId: string) {
  const kids = await all<{ id: string; name: string; avatar_color: string; grade_level: string; school_name: string }>(
    `SELECT u.id, u.name, u.avatar_color, u.grade_level, s.name AS school_name
     FROM parent_links pl JOIN users u ON u.id = pl.student_id LEFT JOIN schools s ON s.id = u.school_id
     WHERE pl.parent_id = ? AND pl.status = 'verified'`, parentId
  );
  if (!kids.length) return [];
  const ids = kids.map((k) => k.id);
  const marks = ids.map(() => "?").join(",");
  const [averages, missingRows, attendanceRows] = await Promise.all([
    all<{ student_id: string; avg: number | null }>(
      `SELECT s.student_id, AVG(grade * 100.0 / NULLIF((SELECT points FROM assignments a WHERE a.id = s.assignment_id),0)) as avg
       FROM submissions s WHERE s.student_id IN (${marks}) AND s.status = 'graded' GROUP BY s.student_id`,
      ...ids
    ),
    all<{ user_id: string; c: number }>(
      `SELECT e.user_id, COUNT(*) as c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id IN (${marks})
       WHERE a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = e.user_id)
       GROUP BY e.user_id`,
      ...ids, new Date().toISOString()
    ),
    all<{ student_id: string; present: number; total: number }>(
      `SELECT student_id, SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as present, COUNT(*) as total
       FROM attendance WHERE student_id IN (${marks}) GROUP BY student_id`,
      ...ids
    ),
  ]);
  const avgBy = new Map(averages.map((r) => [r.student_id, r.avg]));
  const missingBy = new Map(missingRows.map((r) => [r.user_id, r.c]));
  const attendanceBy = new Map(attendanceRows.map((r) => [r.student_id, r]));
  return kids.map((k) => {
    const avg = avgBy.get(k.id);
    const att = attendanceBy.get(k.id);
    return {
      ...k,
      average: avg != null ? Math.round(avg) : null,
      missing: missingBy.get(k.id) ?? 0,
      attendance: att && att.total ? Math.round((att.present / att.total) * 100) : null,
    };
  });
}

export async function studentSnapshot(studentId: string, schoolId: string | null = null) {
  const avg = await one<{ avg: number | null; graded: number }>(
    "SELECT AVG(grade * 100.0 / NULLIF((SELECT points FROM assignments a WHERE a.id = s.assignment_id),0)) as avg, COUNT(*) as graded FROM submissions s WHERE s.student_id = ? AND s.status = 'graded'", studentId
  );
  const missing = await one<{ c: number }>(
    `SELECT COUNT(*) as c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
     WHERE a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
    studentId, new Date().toISOString(), studentId
  );
  const att = await one<{ present: number; total: number }>(
    "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as present, COUNT(*) as total FROM attendance WHERE student_id = ?", studentId
  );
  const dueCards = await one<{ c: number }>(
    `SELECT COUNT(*) as c FROM cards ca JOIN study_sets ss ON ss.id = ca.set_id
     WHERE ca.due_at <= ? AND ss.owner_id = ?
       AND (ss.school_id IS NULL OR ? IS NULL OR ss.school_id = ?)`, new Date().toISOString(), studentId, schoolId, schoolId
  );
  return {
    average: avg?.avg != null ? Math.round(avg.avg) : null,
    graded: avg?.graded ?? 0,
    missing: missing?.c ?? 0,
    attendance: att && att.total ? Math.round((att.present / att.total) * 100) : null,
    dueCards: dueCards?.c ?? 0,
  };
}

export async function unreadMessages(userId: string) {
  const row = await one<{ c: number }>(
    `SELECT COUNT(*) as c FROM messages m JOIN thread_members tm ON tm.thread_id = m.thread_id AND tm.user_id = ?
     WHERE m.sender_id != ? AND (tm.last_read_at IS NULL OR m.created_at > tm.last_read_at)`, userId, userId
  );
  return row?.c ?? 0;
}

export async function storageUsed(schoolId: string) {
  const row = await one<{ bytes: number }>("SELECT COALESCE(SUM(size),0) as bytes FROM files WHERE school_id = ? AND deleted_at IS NULL", schoolId);
  return row?.bytes ?? 0;
}

export async function schoolCounts(schoolId: string) {
  const [students, staff, classes, requests] = await Promise.all([
    one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'", schoolId),
    one<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active'", schoolId),
    one<{ c: number }>("SELECT COUNT(*) as c FROM classes WHERE school_id = ? AND archived = 0", schoolId),
    one<{ c: number }>("SELECT COUNT(*) as c FROM verification_requests WHERE school_id = ? AND status = 'pending'", schoolId),
  ]);
  return { students: students?.c ?? 0, staff: staff?.c ?? 0, classes: classes?.c ?? 0, requests: requests?.c ?? 0 };
}

export async function myThreads(user: SessionUser) {
  return all<{ id: string; subject: string; type: string; class_id: string | null; last_message: string | null; last_at: string | null; unread: number; names: string | null }>(
    `SELECT t.id, t.subject, t.type, t.class_id,
       (SELECT body FROM messages m WHERE m.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message,
       (SELECT created_at FROM messages m WHERE m.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_at,
       (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.sender_id != ? AND (tm.last_read_at IS NULL OR m.created_at > tm.last_read_at)) AS unread,
       (SELECT string_agg(u.name, ', ') FROM thread_members tm2 JOIN users u ON u.id = tm2.user_id WHERE tm2.thread_id = t.id AND u.id != ?) AS names
     FROM threads t JOIN thread_members tm ON tm.thread_id = t.id AND tm.user_id = ?
     ORDER BY COALESCE(last_at, t.created_at) DESC`, user.id, user.id, user.id
  );
}

export async function agentsFor(user: SessionUser) {
  if (!user.school_id) return [];
  return all<Record<string, unknown>>(
    `SELECT * FROM agents WHERE school_id = ? AND status = 'active' AND (system = 1 OR owner_id = ? OR visibility = 'school') ORDER BY system DESC, name`,
    user.school_id, user.id
  );
}

export async function schoolPeople(schoolId: string, search?: string, role?: string) {
  const clauses = ["school_id = ?", "status = 'active'"];
  const params: unknown[] = [schoolId];
  if (role) { clauses.push("role = ?"); params.push(role); }
  if (search) { clauses.push("(lower(name) LIKE ? OR lower(email) LIKE ?)"); params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`); }
  return all<{ id: string; name: string; email: string; role: string; avatar_color: string; grade_level: string | null; subjects: string | null }>(
    `SELECT id, name, email, role, avatar_color, grade_level, subjects FROM users WHERE ${clauses.join(" AND ")} ORDER BY role, name`, ...params
  );
}
