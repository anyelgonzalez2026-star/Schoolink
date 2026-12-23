import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";

export type FamilyApp = "comm_record" | "family_engagement" | "message_preference";

export type FamilyRow = {
  id: string;
  school_id: string;
  app: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

export function metaOf(row: { meta: string | null }): Record<string, unknown> {
  try { return JSON.parse(row.meta || "{}") as Record<string, unknown>; } catch { return {}; }
}

export async function taughtStudentIds(user: SessionUser & { school_id: string }): Promise<string[]> {
  if (isSchoolAdmin(user)) {
    const rows = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'",
      user.school_id
    );
    return rows.map((row) => row.id);
  }
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT e.user_id AS id
     FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE c.school_id = ? AND c.archived = 0 AND e.status = 'enrolled' AND e.role = 'student'
       AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments ce WHERE ce.class_id = c.id AND ce.user_id = ? AND ce.role = 'co_teacher'
       ))`,
    user.school_id, user.id, user.id
  );
  return rows.map((row) => row.id);
}

export async function verifiedGuardianIds(studentId: string, schoolId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT pl.parent_id AS id FROM parent_links pl JOIN users p ON p.id = pl.parent_id
     WHERE pl.student_id = ? AND pl.status = 'verified' AND p.school_id = ? AND p.status = 'active'`,
    studentId, schoolId
  );
  return rows.map((row) => row.id);
}

export async function canUseStudent(user: SessionUser & { school_id: string }, studentId: string): Promise<boolean> {
  if (!studentId) return false;
  const student = await one<{ id: string }>(
    "SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'student' AND status = 'active'",
    studentId, user.school_id
  );
  if (!student) return false;
  if (isSchoolAdmin(user)) return true;
  return (await taughtStudentIds(user)).includes(studentId);
}

export async function familyAccessFor(user: SessionUser): Promise<{ studentIds: string[]; staff: boolean; admin: boolean }> {
  if (!user.school_id) return { studentIds: [], staff: false, admin: false };
  if (user.role === "parent") {
    const rows = await all<{ student_id: string }>(
      "SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'",
      user.id
    );
    return { studentIds: rows.map((row) => row.student_id), staff: false, admin: false };
  }
  if (!isStaff(user)) return { studentIds: [], staff: false, admin: false };
  const staff = user as SessionUser & { school_id: string };
  return { studentIds: await taughtStudentIds(staff), staff: true, admin: isSchoolAdmin(user) };
}

export function canReadFamilyRow(
  user: SessionUser,
  access: { studentIds: string[]; staff: boolean; admin: boolean },
  row: { owner_id: string; status: string; meta: string | null }
): boolean {
  if (access.admin) return true;
  const meta = metaOf(row);
  const studentId = String(meta.student_id || "");
  if (access.staff) {
    if (row.owner_id === user.id) return true;
    const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
    if (shared.includes(user.id)) return true;
    return !!studentId && access.studentIds.includes(studentId);
  }
  if (user.role === "parent") {
    if (row.status === "draft" || row.status === "archived") return false;
    if (!studentId || !access.studentIds.includes(studentId)) return false;
    return meta.shared_with_family === true;
  }
  return false;
}

export async function verifiedFamilyLinks(schoolId: string): Promise<Array<{
  id: string; parent_name: string; parent_email: string; student_name: string; status: string; created_at: string;
}>> {
  return all(
    `SELECT pl.id, p.name AS parent_name, p.email AS parent_email, s.name AS student_name, pl.status, pl.created_at
     FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
     WHERE p.school_id = ? AND s.school_id = ? ORDER BY p.name, s.name`,
    schoolId, schoolId
  );
}
