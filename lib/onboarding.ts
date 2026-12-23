import { one, run, uid, now } from "./db";
import { notify } from "./notify";

export const PRIVILEGED_ROLES = new Set(["admin", "principal", "it_admin"]);

export type MembershipStatus = "unverified" | "pending" | "verified" | "rejected";

export type InviteRow = {
  id: string;
  role: string;
  email: string | null;
  school_id: string;
  used_by: string | null;
};

/**
 * A personal invitation from a school administrator is the only sign-up path
 * that can activate a school membership immediately. A school name or shared
 * code never grants membership.
 */
export async function resolveInvite(
  invite: string,
  schoolId: string,
  role: string,
  email: string
): Promise<{ ok: boolean; row: InviteRow | null }> {
  if (!invite || !schoolId) return { ok: false, row: null };
  const row = await one<InviteRow>(
    "SELECT id, role, email, school_id, used_by FROM invites WHERE upper(code) = ?",
    invite.trim().toUpperCase()
  );
  const ok =
    !!row &&
    row.school_id === schoolId &&
    !row.used_by &&
    row.role === role &&
    (!row.email || row.email.toLowerCase() === email.toLowerCase());
  return { ok, row: row || null };
}

export async function consumeInvite(row: InviteRow | null, userId: string): Promise<void> {
  if (!row) return;
  await run("UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_by IS NULL", userId, now(), row.id);
}

export type NewProfile = {
  userId: string;
  authUserId: string | null;
  email: string;
  name: string;
  role: string;
  schoolId: string;
  schoolName: string;
  active: boolean;
  membershipStatus?: MembershipStatus;
  requestedSchoolId?: string | null;
  requestedSchoolName?: string | null;
  inviteAttempted: string;
  phone?: string;
  gradeLevel?: string;
  subjects?: string;
  gradesTaught?: string;
  childEmail?: string;
  oauthProvider?: string | null;
};

const COLORS = ["#2563eb", "#0e7490", "#7c3aed", "#c2410c", "#15803d"];

/** Inserts the Schoolink account after the Supabase Auth identity exists. */
export async function insertProfile(profile: NewProfile): Promise<void> {
  const createdAt = now();
  const membership: MembershipStatus =
    profile.membershipStatus ?? (profile.active ? "verified" : "pending");
  const verified = membership === "verified";
  const requestedSchoolId = verified ? null : profile.requestedSchoolId ?? (profile.schoolId || null);
  const requestedSchoolName =
    verified ? null : profile.requestedSchoolName ?? (profile.schoolId ? profile.schoolName || null : null);
  let districtId: string | null = null;
  if (verified && profile.schoolId) {
    const school = await one<{ district_id: string | null }>(
      "SELECT district_id FROM schools WHERE id = ?",
      profile.schoolId
    );
    districtId = school?.district_id ?? null;
  }
  await run(
    `INSERT INTO users (id, auth_user_id, email, password_hash, name, role, school_id, district_id, phone,
       grade_level, subjects, grades_taught, status, avatar_color, created_at, verified_at, oauth_provider,
       membership_status, requested_school_id, requested_school_name, requested_at, onboarded_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    profile.userId,
    profile.authUserId,
    profile.email,
    "supabase-auth",
    profile.name,
    profile.role,
    verified ? profile.schoolId : null,
    districtId,
    profile.phone || null,
    profile.gradeLevel || null,
    profile.subjects || null,
    profile.gradesTaught || null,
    "active",
    COLORS[Math.floor(Math.random() * COLORS.length)],
    createdAt,
    verified ? createdAt : null,
    profile.oauthProvider ?? null,
    membership,
    requestedSchoolId,
    requestedSchoolName,
    membership === "unverified" ? null : createdAt,
    null
  );
}

/** Requests, notifications and family links that follow a new profile. */
export async function afterProfileCreated(profile: NewProfile & { inviteRow: InviteRow | null }): Promise<void> {
  await consumeInvite(profile.inviteRow, profile.userId);
  const membership: MembershipStatus =
    profile.membershipStatus ?? (profile.active ? "verified" : "pending");
  const schoolIdForRequest = profile.requestedSchoolId ?? (profile.schoolId || null);

  if (membership !== "verified") {
    await run(
      "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
      uid("vr_"),
      schoolIdForRequest,
      profile.userId,
      "school_membership",
      JSON.stringify({
        role: profile.role,
        invite_attempted: profile.inviteAttempted || null,
        requested_school_id: schoolIdForRequest,
        requested_school_name: profile.requestedSchoolName || profile.schoolName || null,
      }),
      "pending",
      now()
    );
    if (schoolIdForRequest) {
      const admins = await one<{ ids: string }>(
        `SELECT string_agg(id, ',') AS ids FROM users
         WHERE school_id = ? AND membership_status = 'verified' AND role IN ('admin','principal') AND status = 'active'`,
        schoolIdForRequest
      );
      if (admins?.ids) {
        await notify(admins.ids.split(",").filter(Boolean), {
          category: "security",
          title: "New school membership request",
          body: `${profile.name} requested ${profile.role.replace("_", " ")} access at ${profile.schoolName || "your school"}.`,
          link: "/admin?tab=requests",
          priority: "high",
        });
      }
    }
  }

  const linkSchoolId = membership === "verified" ? profile.schoolId : schoolIdForRequest;
  if (profile.role === "parent" && profile.childEmail && linkSchoolId) {
    const child = await one<{ id: string }>(
      "SELECT id FROM users WHERE lower(email) = ? AND role = 'student' AND status = 'active' AND membership_status = 'verified' AND school_id = ?",
      profile.childEmail.toLowerCase(),
      linkSchoolId
    );
    if (child) {
      await run(
        "INSERT INTO parent_links (id, parent_id, student_id, status, created_at) VALUES (?,?,?,?,?) ON CONFLICT (parent_id, student_id) DO NOTHING",
        uid("pl_"),
        profile.userId,
        child.id,
        "pending",
        now()
      );
      await run(
        "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
        uid("vr_"),
        linkSchoolId,
        profile.userId,
        "parent_link",
        JSON.stringify({ student_id: child.id, student_email: profile.childEmail }),
        "pending",
        now()
      );
    } else {
      await run(
        "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
        uid("vr_"),
        linkSchoolId,
        profile.userId,
        "parent_link",
        JSON.stringify({ child_email: profile.childEmail }),
        "pending",
        now()
      );
    }
    // An active parent still needs a separate family-link decision from the school.
    const parentAdmins = await one<{ ids: string }>(
      `SELECT string_agg(id, ',') AS ids FROM users
       WHERE school_id = ? AND membership_status = 'verified' AND role IN ('admin','principal') AND status = 'active'`,
      linkSchoolId
    );
    if (parentAdmins?.ids) {
      await notify(parentAdmins.ids.split(",").filter(Boolean), {
        category: "security",
        title: "New family link request",
        body: `${profile.name} asked to link to ${profile.childEmail}. Verify the relationship before releasing student records.`,
        link: "/admin?tab=requests",
        priority: "high",
      });
    }
  }
}
