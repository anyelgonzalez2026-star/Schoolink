"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomBytes } from "node:crypto";
import { db, one, all, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, isStaff, logAudit, ROLES, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { adminSetPassword } from "@/lib/supabase-auth";
import { resetStore } from "@/app/(app)/(member)/admin/reset-store";

async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator or principal can do this.");
  return user as SessionUser & { school_id: string };
}

async function assertSameSchool(schoolId: string, targetUserId: string) {
  const target = await one<{ id: string; school_id: string; name: string; status: string; role: string; auth_user_id: string | null }>(
    "SELECT id, school_id, name, status, role, auth_user_id FROM users WHERE id = ?", targetUserId
  );
  if (!target || target.school_id !== schoolId) throw new Error("That account does not belong to your school.");
  return target;
}

const POLICY_AUDIENCES = ["all", "staff", "students", "parents"] as const;
const POLICY_STATUSES = ["draft", "published", "archived"] as const;
const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

function policyMeta(value: string | null): { version: number; effective_date: string } {
  try {
    const parsed = JSON.parse(value || "{}");
    return {
      version: Math.max(1, Number(parsed.version) || 1),
      effective_date: typeof parsed.effective_date === "string" ? parsed.effective_date : "",
    };
  } catch {
    return { version: 1, effective_date: "" };
  }
}

async function notifyPolicyAudience(admin: SessionUser & { school_id: string }, policy: { title: string; subtitle: string | null; visibility: string }) {
  const roles = policy.visibility === "staff" ? STAFF_ROLES
    : policy.visibility === "students" ? ["student"]
      : policy.visibility === "parents" ? ["parent"] : null;
  const rows = roles
    ? await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN (${roles.map(() => "?").join(",")})`,
      admin.school_id, ...roles
    )
    : await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", admin.school_id);
  await notify(rows.map((r) => r.id).filter((id) => id !== admin.id), {
    category: "policy",
    title: `School policy: ${policy.title}`,
    body: policy.subtitle || "A school policy was published or updated.",
    link: "/admin?tab=policies",
  });
}

export async function decideVerificationRequest(formData: FormData) {
  const admin = await requireAdmin();
  const requestId = String(formData.get("request_id") || "");
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const req = await one<{ id: string; school_id: string; user_id: string; type: string; payload: string | null; status: string }>(
    "SELECT id, school_id, user_id, type, payload, status FROM verification_requests WHERE id = ?", requestId
  );
  // A newly added school has no staff yet. The administrator who reviewed and created
  // that tenant may decide its first membership requests only while the school still has
  // no verified admin or principal of its own (never automatically).
  const sponsored = req && req.type === "school_membership" && req.school_id !== admin.school_id
    ? await one(
      `SELECT sr.id FROM school_requests sr
       WHERE sr.reviewed_by = ? AND sr.created_school_id = ? AND sr.status = 'approved' AND sr.type = 'add'
         AND NOT EXISTS (
           SELECT 1 FROM users u
           WHERE u.school_id = ? AND u.membership_status = 'verified' AND u.status = 'active' AND u.role IN ('admin','principal')
         )
       LIMIT 1`,
      admin.id, req.school_id, req.school_id
    )
    : null;
  if (!req || (req.school_id !== admin.school_id && !sponsored)) throw new Error("Request not found in your school.");
  if (req.status !== "pending") throw new Error("This request was already decided.");
  const scopeSchoolId = req.school_id;
  const target = await one<{ id: string; school_id: string | null; requested_school_id: string | null; status: string; role: string }>(
    "SELECT id, school_id, requested_school_id, status, role FROM users WHERE id = ?", req.user_id
  );
  if (!target) throw new Error("The requester account was not found.");
  if (target.school_id && target.school_id !== scopeSchoolId) throw new Error("That account belongs to another school.");
  if (target.requested_school_id && target.requested_school_id !== scopeSchoolId) throw new Error("That request belongs to another school.");
  const school = await one<{ district_id: string | null }>("SELECT district_id FROM schools WHERE id = ?", scopeSchoolId);
  let payload: Record<string, unknown> = {};
  try { payload = req.payload ? JSON.parse(req.payload) : {}; } catch { payload = {}; }

  if (!["parent_link", "school_membership"].includes(req.type)) throw new Error("Unsupported verification request type.");
  if (decision === "approved" && req.type === "parent_link") {
    let studentId = String(payload.student_id || "");
    if (!studentId && payload.student_email) {
      const student = await one<{ id: string }>(
        "SELECT id FROM users WHERE lower(email) = ? AND role = 'student' AND school_id = ?",
        String(payload.student_email).toLowerCase(), scopeSchoolId
      );
      studentId = student?.id || "";
    }
    if (!studentId) throw new Error("No matching student account was found for this parent link.");
    const student = await assertSameSchool(scopeSchoolId, studentId);
    if (student.role !== "student") throw new Error("The linked account is not a student.");
    await db.prepare(
      `INSERT INTO parent_links (id, parent_id, student_id, status, verified_by, created_at)
       VALUES (?,?,?,?,?,?)
       ON CONFLICT(parent_id, student_id) DO UPDATE SET status = 'verified', verified_by = excluded.verified_by`
    ).run(uid("pl_"), req.user_id, studentId, "verified", admin.id, now());
  }
  // Only school-membership approval grants a school scope. A parent-link approval never verifies membership.
  if (decision === "approved" && req.type === "school_membership") {
    await db.prepare(
      `UPDATE users SET status = 'active', membership_status = 'verified',
         school_id = COALESCE(school_id, ?), district_id = COALESCE(?, district_id),
         requested_school_id = NULL, requested_school_name = NULL, requested_at = NULL,
         verified_at = COALESCE(verified_at, ?), onboarded_at = COALESCE(onboarded_at, ?)
       WHERE id = ?`
    ).run(req.school_id, school?.district_id ?? null, now(), now(), req.user_id);
  }
  if (decision === "rejected" && req.type === "school_membership") {
    await db.prepare(
      "UPDATE users SET membership_status = 'rejected' WHERE id = ? AND membership_status = 'pending'"
    ).run(req.user_id);
    // A rejected member cannot keep a pending family-link request alive.
    await db.prepare(
      "UPDATE verification_requests SET status = 'rejected', decided_by = ?, decided_at = ? WHERE user_id = ? AND type = 'parent_link' AND status = 'pending'"
    ).run(admin.id, now(), req.user_id);
  }
  await db.prepare("UPDATE verification_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(decision, admin.id, now(), requestId);
  const approved = decision === "approved";
  if (req.type === "parent_link") {
    await notify([req.user_id], {
      category: "family",
      title: approved ? "Family link verified" : "Family link not approved",
      body: approved ? "Your school verified your link to a student. Authorized records are now available." : "Your school did not approve this family link.",
      link: approved ? "/progress" : "/onboarding",
      priority: "high",
    });
  } else {
    await notify([req.user_id], {
      category: "security",
      title: approved ? "Your school membership is verified" : "Your Schoolink membership request was not approved",
      body: approved ? "Your school workspace is now open. Family links still follow the school's verification rules." : "You can keep using your personal account and request another school in onboarding.",
      link: approved ? "/dashboard" : "/onboarding",
      priority: "high",
    });
  }
  await logAudit(admin.id, scopeSchoolId, `verification.${decision}`, requestId, { userId: req.user_id, type: req.type, reviewed_by_sponsor: req.school_id !== admin.school_id });
  revalidatePath("/admin");
  redirect(`/admin?decided=${decision}`);
}

export async function verifyParentLink(formData: FormData) {
  const admin = await requireAdmin();
  const parentId = String(formData.get("parent_id") || "");
  const studentEmail = String(formData.get("student_email") || "").trim().toLowerCase();
  const parent = await assertSameSchool(admin.school_id, parentId);
  if (parent.role !== "parent") throw new Error("Choose a parent or guardian account.");
  const student = await one<{ id: string; role: string }>(
    "SELECT id, role FROM users WHERE lower(email) = ? AND school_id = ?", studentEmail, admin.school_id
  );
  if (!student || student.role !== "student") throw new Error("No student in your school matches that email.");
  await db.prepare(
    `INSERT INTO parent_links (id, parent_id, student_id, status, verified_by, created_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(parent_id, student_id) DO UPDATE SET status = 'verified', verified_by = excluded.verified_by`
  ).run(uid("pl_"), parentId, student.id, "verified", admin.id, now());
  if (parent.status !== "active") {
    await db.prepare("UPDATE users SET status = 'active', verified_at = ? WHERE id = ?").run(now(), parentId);
  }
  await notify([parentId], { category: "family", title: "Family link verified", body: "Your school verified your link to a student. Authorized records are now available.", link: "/progress", priority: "high" });
  await logAudit(admin.id, admin.school_id, "parent_link.verify", parentId, { studentId: student.id });
  revalidatePath("/admin");
}

export async function revokeParentLink(formData: FormData) {
  const admin = await requireAdmin();
  const linkId = String(formData.get("link_id") || "");
  const link = await one<{ id: string; parent_id: string; student_id: string }>(
    `SELECT pl.id, pl.parent_id, pl.student_id FROM parent_links pl JOIN users u ON u.id = pl.parent_id
     WHERE pl.id = ? AND u.school_id = ?`, linkId, admin.school_id
  );
  if (!link) throw new Error("Family link not found.");
  await db.prepare("DELETE FROM parent_links WHERE id = ?").run(linkId);
  await notify([link.parent_id], { category: "family", title: "Family link removed", body: "Your school removed your link to a student. Protected records are no longer available.", link: "/settings", priority: "high" });
  await logAudit(admin.id, admin.school_id, "parent_link.revoke", linkId, { studentId: link.student_id });
  revalidatePath("/admin");
}

export async function changeUserRole(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") || "");
  const role = String(formData.get("role") || "");
  if (!(ROLES as readonly string[]).includes(role) || role === "district_admin") throw new Error("That role cannot be assigned by a school administrator.");
  if (userId === admin.id) throw new Error("You cannot change your own role.");
  const target = await assertSameSchool(admin.school_id, userId);
  await db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, userId);
  await notify([userId], { category: "security", title: "Your school role changed", body: `A school administrator changed your role to ${role.replace("_", " ")}.`, link: "/settings", priority: "high" });
  await logAudit(admin.id, admin.school_id, "user.role.change", userId, { from: target.role, to: role });
  revalidatePath("/admin");
}

export async function setUserStatus(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") || "");
  const status = String(formData.get("status") || "");
  if (!["active", "suspended"].includes(status)) throw new Error("Invalid account status.");
  if (userId === admin.id) throw new Error("You cannot suspend your own account.");
  await assertSameSchool(admin.school_id, userId);
  await db.prepare("UPDATE users SET status = ?, verified_at = CASE WHEN ? = 'active' THEN COALESCE(verified_at, ?) ELSE verified_at END WHERE id = ?")
    .run(status, status, now(), userId);
  if (status === "suspended") await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  await notify([userId], {
    category: "security",
    title: status === "suspended" ? "Your account was suspended" : "Your account was reactivated",
    body: status === "suspended" ? "Contact your school administrator. Active sessions were ended." : "You can sign in again.",
    link: status === "suspended" ? "/pending" : "/dashboard", priority: "urgent",
  });
  await logAudit(admin.id, admin.school_id, "user.status.change", userId, { to: status });
  revalidatePath("/admin");
}

export async function createInvite(formData: FormData) {
  const admin = await requireAdmin();
  const role = String(formData.get("role") || "teacher");
  if (!(ROLES as readonly string[]).includes(role) || role === "district_admin") throw new Error("Invalid invite role.");
  const email = String(formData.get("email") || "").trim().toLowerCase() || null;
  const school = await one<{ name: string }>("SELECT name FROM schools WHERE id = ?", admin.school_id);
  const prefix = (school?.name || "SK").replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase() || "SK";
  const code = `${prefix}-${randomBytes(3).toString("hex").toUpperCase()}`;
  await db.prepare("INSERT INTO invites (id, school_id, email, role, code, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("inv_"), admin.school_id, email, role, code, admin.id, now());
  // The sign-up flow validates against schools.invite_code, so the newest code becomes the active one.
  await db.prepare("UPDATE schools SET invite_code = ? WHERE id = ?").run(code, admin.school_id);
  await logAudit(admin.id, admin.school_id, "invite.create", code, { role, email });
  redirect("/admin?tab=invites&invited=1");
}

export async function revokeInvite(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("invite_id") || "");
  const invite = await one<{ id: string; code: string }>(
    "SELECT id, code FROM invites WHERE id = ? AND school_id = ?", id, admin.school_id
  );
  if (!invite) throw new Error("Invite not found.");
  await db.prepare("DELETE FROM invites WHERE id = ?").run(id);
  const school = await one<{ invite_code: string | null }>("SELECT invite_code FROM schools WHERE id = ?", admin.school_id);
  if (school?.invite_code === invite.code) {
    await db.prepare("UPDATE schools SET invite_code = NULL WHERE id = ?").run(admin.school_id);
  }
  await logAudit(admin.id, admin.school_id, "invite.revoke", id, {});
  revalidatePath("/admin");
}

export async function resetUserPassword(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("user_id") || "");
  if (userId === admin.id) throw new Error("Use Settings to change your own password.");
  const target = await assertSameSchool(admin.school_id, userId);
  if (!target.auth_user_id) throw new Error("This account has no Supabase Auth identity to reset.");
  const temporary = `SK-${randomBytes(4).toString("hex").toUpperCase()}`;
  const updated = await adminSetPassword(target.auth_user_id, temporary);
  if (updated.error) throw new Error(updated.error);
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  const key = randomBytes(12).toString("hex");
  resetStore.set(key, { password: temporary, name: target.name, userId, createdAt: Date.now() });
  await notify([userId], { category: "security", title: "Your password was reset", body: "A school administrator issued a temporary password. Change it after signing in.", link: "/settings", priority: "high" });
  await logAudit(admin.id, admin.school_id, "user.password.reset", userId, { provider: "supabase" });
  redirect(`/admin?tab=members&reset=${key}`);
}

/* ------------------------------- School policies ------------------------------- */

export async function createPolicy(formData: FormData) {
  const admin = await requireAdmin();
  const title = String(formData.get("title") || "").trim().slice(0, 180);
  const summary = String(formData.get("summary") || "").trim().slice(0, 500);
  const body = String(formData.get("body") || "").trim().slice(0, 30000);
  const audience = POLICY_AUDIENCES.includes(String(formData.get("audience")) as (typeof POLICY_AUDIENCES)[number]) ? String(formData.get("audience")) : "all";
  const status = String(formData.get("status")) === "published" ? "published" : "draft";
  const effective = String(formData.get("effective_date") || "").slice(0, 10) || new Date().toISOString().slice(0, 10);
  if (!title || !body) redirect("/admin?tab=policies&error=Policy+title+and+text+are+required");
  const id = uid("policy_");
  const meta = JSON.stringify({ version: 1, effective_date: effective });
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, admin.school_id, "policy", admin.id, title, summary || null, body, status, audience, meta, now(), now());
  await logAudit(admin.id, admin.school_id, "policy.create", id, { title, audience, status, version: 1 });
  if (status === "published") await notifyPolicyAudience(admin, { title, subtitle: summary || null, visibility: audience });
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=created");
}

export async function updatePolicy(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("policy_id") || "");
  const policy = await one<{ id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null }>(
    "SELECT id, school_id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = 'policy'", id
  );
  if (!policy || policy.school_id !== admin.school_id) throw new Error("Policy not found in your school.");
  const title = String(formData.get("title") || "").trim().slice(0, 180);
  const summary = String(formData.get("summary") || "").trim().slice(0, 500);
  const body = String(formData.get("body") || "").trim().slice(0, 30000);
  const audience = POLICY_AUDIENCES.includes(String(formData.get("audience")) as (typeof POLICY_AUDIENCES)[number]) ? String(formData.get("audience")) : policy.visibility;
  const effective = String(formData.get("effective_date") || "").slice(0, 10);
  if (!title || !body) redirect("/admin?tab=policies&error=Policy+title+and+text+are+required");
  const oldMeta = policyMeta(policy.meta);
  const nextVersion = oldMeta.version + 1;
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(uid("policyver_"), admin.school_id, "policy_version", policy.owner_id, policy.title, policy.subtitle, policy.body, "archived", "private", JSON.stringify({ policy_id: id, version: oldMeta.version }), now(), now());
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(title, summary || null, body, audience, JSON.stringify({ version: nextVersion, effective_date: effective || oldMeta.effective_date }), now(), id);
  await logAudit(admin.id, admin.school_id, "policy.update", id, { title, audience, version: nextVersion });
  if (policy.status === "published") await notifyPolicyAudience(admin, { title, subtitle: summary || null, visibility: audience });
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=updated");
}

export async function setPolicyStatus(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("policy_id") || "");
  const status = String(formData.get("status") || "");
  if (!POLICY_STATUSES.includes(status as (typeof POLICY_STATUSES)[number])) throw new Error("Invalid policy status.");
  const policy = await one<{ id: string; school_id: string; title: string; subtitle: string | null; visibility: string; status: string; meta: string | null }>(
    "SELECT id, school_id, title, subtitle, visibility, status, meta FROM records WHERE id = ? AND app = 'policy'", id
  );
  if (!policy || policy.school_id !== admin.school_id) throw new Error("Policy not found in your school.");
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), id);
  await logAudit(admin.id, admin.school_id, `policy.${status}`, id, { title: policy.title, version: policyMeta(policy.meta).version });
  if (status === "published" && policy.status !== "published") {
    await notifyPolicyAudience(admin, { title: policy.title, subtitle: policy.subtitle, visibility: policy.visibility });
  }
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=status");
}

export async function acknowledgePolicy(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) throw new Error("Only school staff acknowledge staff policies.");
  const id = String(formData.get("policy_id") || "");
  const policy = await one<{ id: string; school_id: string; title: string; status: string; visibility: string; meta: string | null }>(
    "SELECT id, school_id, title, status, visibility, meta FROM records WHERE id = ? AND app = 'policy'", id
  );
  if (!policy || policy.school_id !== user.school_id) throw new Error("Policy not found in your school.");
  if (policy.status !== "published" || !["staff", "all"].includes(policy.visibility)) throw new Error("This policy is not open for staff acknowledgement.");
  const version = policyMeta(policy.meta).version;
  const data = JSON.stringify({ version, acknowledged_at: now() });
  const existing = await one<{ id: string }>("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ? LIMIT 1", id, user.id);
  if (existing) await db.prepare("UPDATE record_responses SET data = ?, created_at = ? WHERE id = ?").run(data, now(), existing.id);
  else await db.prepare("INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)").run(uid("resp_"), id, user.id, data, now());
  await logAudit(user.id, user.school_id, "policy.acknowledge", id, { title: policy.title, version });
  revalidatePath("/admin");
  redirect("/admin?tab=policies&acked=1");
}

/* ----------------------------- Operations requests ----------------------------- */

export async function createSchoolRequest(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) throw new Error("Only school staff can submit an operations request.");
  const title = String(formData.get("title") || "").trim().slice(0, 180);
  const category = String(formData.get("category") || "other").slice(0, 40);
  const details = String(formData.get("details") || "").trim().slice(0, 5000);
  const priority = ["low", "normal", "high", "urgent"].includes(String(formData.get("priority"))) ? String(formData.get("priority")) : "normal";
  if (!title || !details) redirect("/admin?tab=operations&error=Request+title+and+details+are+required");
  const id = uid("req_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "school_request", user.id, title, category, details, "open", "school", JSON.stringify({ priority, requester_role: user.role }), now(), now());
  await logAudit(user.id, user.school_id, "request.create", id, { title, category, priority });
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=created");
}

export async function decideSchoolRequest(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("request_id") || "");
  const decision = String(formData.get("decision") || "");
  const note = String(formData.get("note") || "").trim().slice(0, 1000);
  if (!["approved", "denied"].includes(decision)) throw new Error("Invalid decision.");
  const request = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string; meta: string | null }>(
    "SELECT id, school_id, owner_id, title, status, meta FROM records WHERE id = ? AND app = 'school_request'", id
  );
  if (!request || request.school_id !== admin.school_id) throw new Error("Request not found in your school.");
  if (request.status !== "open") throw new Error("This request has already been decided.");
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(request.meta || "{}"); } catch {}
  meta.decision_note = note;
  meta.decided_by = admin.id;
  meta.decided_at = now();
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(decision, JSON.stringify(meta), now(), id);
  await notify([request.owner_id], {
    category: "operations",
    title: `Request ${decision}: ${request.title}`,
    body: note || (decision === "approved" ? "Your request was approved." : "Your request was denied."),
    link: "/admin?tab=operations",
    priority: "high",
  });
  await logAudit(admin.id, admin.school_id, `request.${decision}`, id, { title: request.title, note });
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=decided");
}

export async function updateSchoolSettings(formData: FormData) {
  const admin = await requireAdmin();
  const name = String(formData.get("name") || "").trim();
  if (!name) throw new Error("School name is required.");
  const timezone = String(formData.get("timezone") || "America/New_York");
  const gradeScale = String(formData.get("grade_scale") || "A-F");
  const storage = Math.max(1024, Math.min(102400, Number(formData.get("storage_limit_mb") || 10240)));
  const color = String(formData.get("primary_color") || "#2563eb");
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("Choose a valid hex color.");
  await db.prepare("UPDATE schools SET name = ?, timezone = ?, grade_scale = ?, storage_limit_mb = ?, primary_color = ? WHERE id = ?")
    .run(name, timezone, gradeScale, storage, color, admin.school_id);
  await logAudit(admin.id, admin.school_id, "school.settings.update", admin.school_id, { name, timezone, gradeScale, storage });
  revalidatePath("/admin");
  redirect("/admin?tab=settings&saved=1");
}
