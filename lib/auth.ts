import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { createHmac, randomBytes } from "node:crypto";
import { db, one, all, now, uid, run } from "./db";
import { isPreviewHost } from "./preview";

export const SESSION_COOKIE = "schoolink_session";
export const ROLES = [
  "student", "teacher", "parent", "principal", "admin", "librarian", "counselor",
  "it_admin", "substitute", "assistant", "district_admin",
] as const;
export type Role = (typeof ROLES)[number];

export { ROLE_LABELS } from "./role-labels";

export type SessionUser = {
  id: string;
  auth_user_id?: string | null;
  email: string;
  name: string;
  role: Role;
  school_id: string | null;
  district_id: string | null;
  status: string;
  avatar_color: string;
  phone: string | null;
  grade_level: string | null;
  subjects: string | null;
  grades_taught: string | null;
  locale: string;
  theme: string;
  text_size: number;
  reduced_motion: number;
  preview_only?: boolean;
  membership_status?: string;
  requested_school_id?: string | null;
  requested_school_name?: string | null;
  requested_at?: string | null;
  onboarded_at?: string | null;
  bio: string | null;
  created_at: string;
  school_name?: string | null;
  school_timezone?: string | null;
  school_color?: string | null;
  district_name?: string | null;
};

export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const row = await one<SessionUser>(
    `SELECT u.*, s.name as school_name, s.timezone as school_timezone, s.primary_color as school_color,
            d.name as district_name
     FROM sessions se
     JOIN users u ON u.id = se.user_id
     LEFT JOIN schools s ON s.id = u.school_id
     LEFT JOIN districts d ON d.id = u.district_id
     WHERE se.token = ? AND se.expires_at > ?`,
    token, new Date().toISOString()
  );
  if (!row || row.status !== "active") return null;
  // Defense in depth: an unverified school membership never carries a school or district scope,
  // even if a stale school_id was left on the row. RLS applies the same rule in SQL.
  if (row.membership_status !== "verified") {
    row.school_id = null;
    row.district_id = null;
    row.school_name = null;
    row.school_timezone = null;
    row.school_color = null;
    row.district_name = null;
  }
  if (row.preview_only) {
    const host = (await headers()).get("host") || "";
    if (!isPreviewHost(host)) return null;
  }
  return row;
});

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (user.status !== "active") redirect("/pending");
  return user;
}

/** School membership is verified by a school administrator, never by sign-up alone. */
export function isVerifiedMember(user: SessionUser | null): boolean {
  if (!user) return false;
  if (user.membership_status !== "verified") return false;
  return !!user.school_id || user.role === "district_admin";
}

/** Routes that use private school data require a verified school membership. */
export async function requireMember(): Promise<SessionUser> {
  const user = await requireUser();
  if (!isVerifiedMember(user)) redirect("/onboarding?school=required");
  return user;
}

export const MEMBERSHIP_LABELS: Record<string, string> = {
  unverified: "No school yet",
  pending: "Pending school approval",
  verified: "Verified member",
  rejected: "Request not approved",
};

/** A stable, non-reversible reference for a session row. Never render the raw token. */
export function sessionReference(token: string): string {
  const secret = process.env.SCHOOLINK_SECRET;
  if (!secret) throw new Error("SCHOOLINK_SECRET is not configured.");
  return createHmac("sha256", secret).update(`session-ref.${token}`).digest("base64url");
}

export async function issueSession(
  userId: string,
  userAgent?: string
): Promise<{ token: string; expires: string }> {
  const token = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + 30 * 86400000).toISOString();
  await run(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)",
    token, userId, now(), expires, userAgent ?? null
  );
  return { token, expires };
}

export async function createSession(userId: string, userAgent?: string): Promise<string> {
  const { token, expires } = await issueSession(userId, userAgent);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(expires),
  });
  return token;
}

export async function clearSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await run("DELETE FROM sessions WHERE token = ?", token);
  jar.delete(SESSION_COOKIE);
}

export async function logAudit(
  actorId: string | null,
  schoolId: string | null,
  action: string,
  target: string,
  meta?: unknown
): Promise<void> {
  await run(
    "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"), schoolId, actorId, action, target, meta ? JSON.stringify(meta) : null, now()
  );
}

const STAFF = new Set(["teacher", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"]);

export function isStaff(user: SessionUser | null): boolean {
  return !!user && isVerifiedMember(user) && STAFF.has(user.role);
}
export function isSchoolAdmin(user: SessionUser | null): boolean {
  return !!user && isVerifiedMember(user) && ["admin", "principal"].includes(user.role);
}
export function isTeacher(user: SessionUser | null): boolean {
  return !!user && isVerifiedMember(user) && ["teacher", "assistant", "substitute"].includes(user.role);
}
export function isDistrictAdmin(user: SessionUser | null): boolean {
  return user?.role === "district_admin" && isVerifiedMember(user);
}
export function isParent(user: SessionUser | null): boolean {
  return user?.role === "parent";
}
export function isStudent(user: SessionUser | null): boolean {
  return user?.role === "student";
}


/** Returns true when the user may open the class workspace. */
export async function canAccessClass(user: SessionUser, classId: string): Promise<boolean> {
  if (!isVerifiedMember(user)) return false;
  const cls = await one<{ id: string; school_id: string; teacher_id: string }>(
    "SELECT id, school_id, teacher_id FROM classes WHERE id = ?", classId
  );
  if (!cls) return false;
  if (user.role === "district_admin") return false;
  if (!user.school_id || cls.school_id !== user.school_id) return false;
  if (["admin", "principal", "counselor", "it_admin", "librarian"].includes(user.role)) return true;
  if (cls.teacher_id === user.id) return true;
  if (isStaff(user)) {
    const co = await one(
      "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role IN ('co_teacher','teacher')", classId, user.id
    );
    if (co) return true;
    if (user.role === "assistant") return false;
  }
  const enrolled = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", classId, user.id
  );
  if (enrolled && (user.role === "student" || isStaff(user))) return true;
  if (user.role === "parent") {
    const child = await one<{ id: string }>(
      `SELECT e.user_id as id FROM enrollments e
       JOIN parent_links pl ON pl.student_id = e.user_id AND pl.parent_id = ? AND pl.status = 'verified'
       WHERE e.class_id = ? LIMIT 1`, user.id, classId
    );
    if (child) return true;
  }
  return false;
}

/** Student records are only visible to the student, verified guardians, and staff in the same school. */
export async function canAccessStudent(user: SessionUser, studentId: string): Promise<boolean> {
  if (user.id === studentId) return true;
  if (user.role === "district_admin") return false;
  if (user.role === "parent") {
    return !!(await one(
      "SELECT 1 FROM parent_links WHERE parent_id = ? AND student_id = ? AND status = 'verified'", user.id, studentId
    ));
  }
  if (!isStaff(user) || !user.school_id) return false;
  const student = await one<{ school_id: string }>("SELECT school_id FROM users WHERE id = ? AND role = 'student'", studentId);
  return !!student && student.school_id === user.school_id;
}

/** Messaging safeguards: students may only message school staff and classmates; adults need a legitimate link. */
export async function canMessage(user: SessionUser, otherId: string): Promise<boolean> {
  const other = await one<{ id: string; role: string; school_id: string }>(
    "SELECT id, role, school_id FROM users WHERE id = ?", otherId
  );
  if (!other) return false;
  if (other.id === user.id) return false;
  if (!user.school_id || other.school_id !== user.school_id) return false;
  if (user.role === "student" && other.role === "parent") return false;
  if (user.role === "parent" && other.role === "student") return false;
  if (user.role === "parent" && !["teacher", "assistant", "principal", "admin", "counselor"].includes(other.role)) return false;
  if (other.role === "parent" && !["teacher", "assistant", "principal", "admin", "counselor"].includes(user.role)) return false;
  return true;
}

export async function classRole(
  user: SessionUser,
  classId: string
): Promise<"teacher" | "student" | "parent" | "observer" | null> {
  const cls = await one<{ teacher_id: string }>("SELECT teacher_id FROM classes WHERE id = ?", classId);
  if (!cls) return null;
  if (cls.teacher_id === user.id) return "teacher";
  const en = await one<{ role: string }>("SELECT role FROM enrollments WHERE class_id = ? AND user_id = ?", classId, user.id);
  if (en?.role === "student") return "student";
  if (en?.role === "co_teacher") return "teacher";
  if (user.role === "parent") return "parent";
  if (isStaff(user)) return "observer";
  return null;
}

export async function schoolUserIds(schoolId: string, roles?: string[]): Promise<SessionUser[]> {
  if (roles?.length) {
    return all<SessionUser>(
      `SELECT * FROM users WHERE school_id = ? AND role IN (${roles.map(() => "?").join(",")})`,
      schoolId, ...roles
    );
  }
  return all<SessionUser>("SELECT * FROM users WHERE school_id = ?", schoolId);
}

export async function childrenOf(parentId: string) {
  return all<SessionUser>(
    `SELECT u.* FROM parent_links pl JOIN users u ON u.id = pl.student_id
     WHERE pl.parent_id = ? AND pl.status = 'verified'`, parentId
  );
}

export async function verifySession(token: string): Promise<SessionUser | null> {
  const row = await one<SessionUser>(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`,
    token, new Date().toISOString()
  );
  return row ?? null;
}

export { db };
