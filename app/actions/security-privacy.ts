"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, sessionReference, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

const REQUEST_TYPES = ["export", "correction", "deletion", "access"] as const;
const REVIEW_DECISIONS = ["approved", "denied"] as const;
const POLICY_STATUS = ["active", "paused", "archived"] as const;
const PERMISSION_ROLES = ["student", "teacher", "parent", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant", "district_admin"] as const;

function text(value: FormDataEntryValue | null, limit = 300): string {
  return String(value || "").trim().slice(0, limit);
}
function checked(value: FormDataEntryValue | null): boolean {
  return value === "on" || value === "1" || value === "true";
}
function parseMeta(value: string | null | undefined): Record<string, unknown> {
  try { return JSON.parse(value || "{}") as Record<string, unknown>; } catch { return {}; }
}
async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator can manage this security setting.");
  return user as SessionUser & { school_id: string };
}
async function schoolAdmins(schoolId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal')",
    schoolId
  );
  return rows.map((row) => row.id);
}
async function activeStaff(schoolId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    schoolId
  );
  return rows.map((row) => row.id);
}
async function verifiedChild(parentId: string, childId: string) {
  if (!childId) return null;
  return one<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id
     WHERE pl.parent_id = ? AND pl.student_id = ? AND pl.status = 'verified'`,
    parentId, childId
  );
}
async function ownRecord(id: string, userId: string, app: string) {
  return one<{ id: string; status: string; meta: string | null; school_id: string | null; body: string | null }>(
    "SELECT id, status, meta, school_id, body FROM records WHERE id = ? AND owner_id = ? AND app = ?",
    id, userId, app
  );
}
async function schoolRecord(id: string, schoolId: string, app: string) {
  return one<{ id: string; status: string; meta: string | null; school_id: string | null; owner_id: string; title: string }>(
    "SELECT id, status, meta, school_id, owner_id, title FROM records WHERE id = ? AND school_id = ? AND app = ?",
    id, schoolId, app
  );
}

// ---------------------------------------------------------------- Privacy controls

export async function savePrivacyConsentAction(formData: FormData) {
  const user = await requireUser();
  const childId = text(formData.get("child_id"), 120);
  let child = childId ? await verifiedChild(user.id, childId) : null;
  if (childId && !child) throw new Error("The linked student was not found or is not verified.");
  const consentId = text(formData.get("consent_id"), 120);
  const existing = consentId
    ? await one<{ id: string; owner_id: string; meta: string | null }>(
      "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'privacy_consent' AND school_id IS NOT DISTINCT FROM ?",
      consentId, user.school_id
    )
    : await one<{ id: string; owner_id: string; meta: string | null }>(
      "SELECT id, owner_id, meta FROM records WHERE app = 'privacy_consent' AND owner_id = ? AND title = ? AND school_id IS NOT DISTINCT FROM ? ORDER BY updated_at DESC LIMIT 1",
      user.id, `Privacy choices: ${child?.name || user.name}`, user.school_id
    );
  if (existing && existing.owner_id !== user.id) throw new Error("You cannot change another person's privacy choices.");
  const existingMeta = existing ? parseMeta(existing.meta) : {};
  if (!child && existingMeta.child_id) child = await verifiedChild(user.id, String(existingMeta.child_id));

  const meta = {
    ...(existing ? parseMeta(existing.meta) : {}),
    analytics: checked(formData.get("analytics")),
    directory: checked(formData.get("directory")),
    research: checked(formData.get("research")),
    communications: checked(formData.get("communications")),
    child_id: child?.id || null,
    guardian_controlled: !!child,
    shared_with: existing ? (parseMeta(existing.meta).shared_with as string[] | undefined) || [] : [],
    updated_by: user.id,
  };
  const id = existing?.id || uid("pc_");
  const title = `Privacy choices: ${child?.name || user.name}`;
  if (existing) {
    await db.prepare("UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ?").run(title, JSON.stringify(meta), now(), id);
    await logAudit(user.id, user.school_id, "privacy.consent.edit", id, { child_id: meta.child_id, analytics: meta.analytics, directory: meta.directory });
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, user.school_id, "privacy_consent", user.id, title, child ? "Guardian-controlled" : "Account holder", null, "active", "private", JSON.stringify(meta), now(), now());
    await logAudit(user.id, user.school_id, "privacy.consent.create", id, { child_id: meta.child_id, analytics: meta.analytics, directory: meta.directory });
  }
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=consent");
}

export async function sharePrivacyControlAction(formData: FormData) {
  const user = await requireUser();
  const id = text(formData.get("consent_id"), 120);
  const record = await ownRecord(id, user.id, "privacy_consent") || await ownRecord(id, user.id, "privacy_request");
  if (!record) throw new Error("Privacy record not found.");
  const targetId = text(formData.get("target_user_id"), 120);
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id IS NOT DISTINCT FROM ? AND status = 'active'",
    targetId, user.school_id
  );
  if (!target) throw new Error("Choose an active person in your school.");
  const meta = parseMeta(record.meta);
  const shared = new Set<string>(Array.isArray(meta.shared_with) ? meta.shared_with as string[] : []);
  shared.add(target.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...meta, shared_with: [...shared] }), now(), id);
  await notify([target.id], {
    category: "security",
    title: "Privacy record shared",
    body: `${user.name} shared a privacy record with you.`,
    link: "/settings/security?tab=privacy",
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "privacy.consent.share", id, { target: target.id });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=shared");
}

export async function createPrivacyRequestAction(formData: FormData) {
  const user = await requireUser();
  const type = text(formData.get("request_type"), 20);
  if (!REQUEST_TYPES.includes(type as typeof REQUEST_TYPES[number])) throw new Error("Choose a valid privacy request type.");
  const details = text(formData.get("details"), 4000);
  if (!details) redirect("/settings/security?tab=privacy&error=Describe+your+privacy+request");
  const id = uid("pr_");
  const meta = { request_type: type, shared_with: [] as string[], requester_name: user.name, requester_role: user.role };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "privacy_request", user.id, `${type} request: ${user.name}`, type, details, "pending", "private", JSON.stringify(meta), now(), now());
  const admins = (await schoolAdmins(user.school_id || "")).filter((adminId) => adminId !== user.id);
  if (admins.length) {
    await notify(admins, {
      category: "security",
      title: "New privacy request",
      body: `${user.name} requested ${type}.`,
      link: "/settings/security?tab=privacy",
      priority: type === "deletion" ? "high" : "normal",
    });
  }
  await logAudit(user.id, user.school_id, "privacy.request.create", id, { type });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=request");
}

export async function cancelPrivacyRequestAction(formData: FormData) {
  const user = await requireUser();
  const id = text(formData.get("request_id"), 120);
  const record = await ownRecord(id, user.id, "privacy_request");
  if (!record) throw new Error("Privacy request not found.");
  if (record.status !== "pending") throw new Error("Only a pending request can be cancelled.");
  await db.prepare("UPDATE records SET status = 'cancelled', updated_at = ? WHERE id = ? AND owner_id = ?").run(now(), id, user.id);
  await logAudit(user.id, user.school_id, "privacy.request.cancel", id, {});
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=cancelled");
}

export async function notifyPrivacyRequestAction(formData: FormData) {
  const user = await requireUser();
  const id = text(formData.get("request_id"), 120);
  const record = await one<{ id: string; owner_id: string; status: string; title: string; school_id: string | null }>(
    "SELECT id, owner_id, status, title, school_id FROM records WHERE id = ? AND app = 'privacy_request' AND school_id IS NOT DISTINCT FROM ?",
    id, user.school_id
  );
  if (!record) throw new Error("Privacy request not found.");
  if (record.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the requester or an administrator can send this notice.");
  if (record.status !== "pending") throw new Error("This request is already decided.");
  const admins = (await schoolAdmins(record.school_id || user.school_id || "")).filter((adminId) => adminId !== user.id);
  await notify(admins.length ? admins : [record.owner_id], {
    category: "security",
    title: "Privacy request needs review",
    body: record.title,
    link: "/settings/security?tab=privacy",
    priority: "high",
  });
  await logAudit(user.id, user.school_id, "privacy.request.notify", id, {});
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=notified");
}

export async function reviewPrivacyRequestAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("request_id"), 120);
  const decision = text(formData.get("decision"), 20);
  if (!REVIEW_DECISIONS.includes(decision as typeof REVIEW_DECISIONS[number])) throw new Error("Choose approve or deny.");
  const note = text(formData.get("review_note"), 1000);
  const record = await schoolRecord(id, admin.school_id, "privacy_request");
  if (!record) throw new Error("Privacy request not found in your school.");
  if (record.status !== "pending") throw new Error("This request is already decided.");
  if (!note) redirect("/settings/security?tab=privacy&error=Add+a+review+note");
  const meta = { ...parseMeta(record.meta), reviewed_by: admin.id, reviewer_name: admin.name, review_note: note, decided_at: now() };
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?").run(decision, JSON.stringify(meta), now(), id, admin.school_id);
  await notify([record.owner_id], {
    category: "security",
    title: `Privacy request ${decision}`,
    body: `Your ${text(formData.get("request_type"), 20) || "privacy"} request was ${decision}.`,
    link: "/settings/security?tab=privacy",
    priority: "high",
  });
  await logAudit(admin.id, admin.school_id, "privacy.request.review", id, { decision, note });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=privacy&saved=reviewed");
}

// ---------------------------------------------------------------- Sessions

export async function labelSessionAction(formData: FormData) {
  const user = await requireUser();
  const ref = text(formData.get("session_ref"), 200);
  const label = text(formData.get("label"), 80);
  if (!ref || !label) redirect("/settings/security?tab=sessions&error=Add+a+device+label");
  const rows = await all<{ token: string }>("SELECT token FROM sessions WHERE user_id = ?", user.id);
  const match = rows.find((row) => sessionReference(row.token) === ref);
  if (!match) throw new Error("Session not found.");
  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'session_note' AND owner_id = ? AND title = ?",
    user.id, ref
  );
  const meta = { ...(existing ? parseMeta(existing.meta) : {}), label, updated_by: user.id };
  if (existing) {
    await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("sn_"), user.school_id, "session_note", user.id, ref, "Device label", null, "active", "private", JSON.stringify(meta), now(), now());
  }
  await logAudit(user.id, user.school_id, "session.label", ref, { label });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=sessions&saved=label");
}

export async function revokeSecuritySessionAction(formData: FormData) {
  const user = await requireUser();
  const ref = text(formData.get("session_ref"), 200);
  const rows = await all<{ token: string }>("SELECT token FROM sessions WHERE user_id = ?", user.id);
  const match = rows.find((row) => sessionReference(row.token) === ref);
  if (!match) throw new Error("Session not found.");
  await db.prepare("DELETE FROM sessions WHERE token = ? AND user_id = ?").run(match.token, user.id);
  await db.prepare("DELETE FROM records WHERE app = 'session_note' AND owner_id = ? AND title = ?").run(user.id, ref);
  await logAudit(user.id, user.school_id, "session.revoke", ref, {});
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=sessions&saved=revoked");
}

export async function reviewSecuritySessionAction(formData: FormData) {
  const admin = await requireAdmin();
  const userId = text(formData.get("user_id"), 120);
  const ref = text(formData.get("session_ref"), 200);
  const note = text(formData.get("review_note"), 1000);
  if (!ref || !note) redirect("/settings/security?tab=sessions&error=Add+a+session+review+note");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    userId, admin.school_id
  );
  if (!target) throw new Error("That account is not in your school.");
  const rows = await all<{ token: string }>("SELECT token FROM sessions WHERE user_id = ?", target.id);
  if (!rows.some((row) => sessionReference(row.token) === ref)) throw new Error("Session not found for that account.");
  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'session_note' AND owner_id = ? AND title = ?",
    target.id, ref
  );
  const meta = {
    ...(existing ? parseMeta(existing.meta) : {}),
    reviewed_by: admin.id, reviewer_name: admin.name, review_note: note, reviewed_at: now(),
  };
  if (existing) {
    await db.prepare("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("sn_"), admin.school_id, "session_note", target.id, ref, "Administrator session review", note, "reviewed", "private", JSON.stringify(meta), now(), now());
  }
  await notify([target.id], {
    category: "security",
    title: "Session reviewed by your school",
    body: "Your school reviewed a recent account session. Contact the school office if this was not expected.",
    link: "/settings/security?tab=sessions",
    priority: "high",
  });
  await logAudit(admin.id, admin.school_id, "session.review", ref, { user_id: target.id, note });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=sessions&saved=reviewed");
}

// ---------------------------------------------------------------- Permission reviews

export async function createPermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const role = text(formData.get("role"), 30);
  if (!PERMISSION_ROLES.includes(role as typeof PERMISSION_ROLES[number])) throw new Error("Choose a valid role.");
  const area = text(formData.get("area"), 80);
  if (!area) redirect("/settings/security?tab=permissions&error=Name+the+permission+area");
  const note = text(formData.get("note"), 1000);
  const id = uid("perm_");
  const meta = {
    role, area,
    can_view: checked(formData.get("can_view")),
    can_edit: checked(formData.get("can_edit")),
    can_manage: checked(formData.get("can_manage")),
    note, shared_with: [] as string[], reviews: [] as unknown[],
  };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, admin.school_id, "permission_rule", admin.id, `${role}: ${area}`, role, note || null, "active", "school", JSON.stringify(meta), now(), now());
  await logAudit(admin.id, admin.school_id, "permission.create", id, { role, area, can_view: meta.can_view, can_edit: meta.can_edit, can_manage: meta.can_manage });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=created");
}

export async function editPermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("rule_id"), 120);
  const rule = await schoolRecord(id, admin.school_id, "permission_rule");
  if (!rule) throw new Error("Permission rule not found in your school.");
  const role = text(formData.get("role"), 30);
  if (!PERMISSION_ROLES.includes(role as typeof PERMISSION_ROLES[number])) throw new Error("Choose a valid role.");
  const area = text(formData.get("area"), 80);
  if (!area) redirect("/settings/security?tab=permissions&error=Name+the+permission+area");
  const meta = {
    ...parseMeta(rule.meta),
    role, area,
    can_view: checked(formData.get("can_view")),
    can_edit: checked(formData.get("can_edit")),
    can_manage: checked(formData.get("can_manage")),
    note: text(formData.get("note"), 1000),
    updated_by: admin.id,
  };
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(`${role}: ${area}`, role, text(formData.get("note"), 1000) || null, JSON.stringify(meta), now(), id, admin.school_id);
  await logAudit(admin.id, admin.school_id, "permission.edit", id, { role, area, can_view: meta.can_view, can_edit: meta.can_edit });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=edited");
}

export async function archivePermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("rule_id"), 120);
  const rule = await schoolRecord(id, admin.school_id, "permission_rule");
  if (!rule) throw new Error("Permission rule not found in your school.");
  const status = rule.status === "archived" ? "active" : "archived";
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?").run(status, now(), id, admin.school_id);
  await logAudit(admin.id, admin.school_id, "permission.archive", id, { status });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=archived");
}

export async function sharePermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("rule_id"), 120);
  const targetId = text(formData.get("target_user_id"), 120);
  const rule = await schoolRecord(id, admin.school_id, "permission_rule");
  if (!rule) throw new Error("Permission rule not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    targetId, admin.school_id
  );
  if (!target) throw new Error("Choose an active person in your school.");
  const meta = parseMeta(rule.meta);
  const shared = new Set<string>(Array.isArray(meta.shared_with) ? meta.shared_with as string[] : []);
  shared.add(target.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...meta, shared_with: [...shared] }), now(), id);
  await notify([target.id], {
    category: "security",
    title: "Permission rule shared",
    body: `${admin.name} shared the ${rule.title} permission rule.`,
    link: "/settings/security?tab=permissions",
  });
  await logAudit(admin.id, admin.school_id, "permission.share", id, { target: target.id });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=shared");
}

export async function notifyPermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("rule_id"), 120);
  const rule = await schoolRecord(id, admin.school_id, "permission_rule");
  if (!rule) throw new Error("Permission rule not found in your school.");
  const staff = (await activeStaff(admin.school_id)).filter((staffId) => staffId !== admin.id);
  await notify(staff, {
    category: "security",
    title: "School permission rules updated",
    body: rule.title,
    link: "/settings/security?tab=permissions",
    priority: "normal",
  });
  await logAudit(admin.id, admin.school_id, "permission.notify", id, { recipients: staff.length });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=notified");
}

export async function reviewPermissionRuleAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("rule_id"), 120);
  const note = text(formData.get("review_note"), 1000);
  if (!note) redirect("/settings/security?tab=permissions&error=Add+a+review+note");
  const rule = await schoolRecord(id, admin.school_id, "permission_rule");
  if (!rule) throw new Error("Permission rule not found in your school.");
  const meta = parseMeta(rule.meta);
  const reviews = Array.isArray(meta.reviews) ? meta.reviews as Array<Record<string, unknown>> : [];
  reviews.unshift({ note, reviewer: admin.id, reviewer_name: admin.name, at: now() });
  await db.prepare("UPDATE records SET meta = ?, status = 'reviewed', updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, reviews: reviews.slice(0, 20) }), now(), id, admin.school_id);
  await notify([rule.owner_id], {
    category: "security",
    title: "Permission rule reviewed",
    body: `${rule.title}: ${note}`,
    link: "/settings/security?tab=permissions",
  });
  await logAudit(admin.id, admin.school_id, "permission.review", id, { note });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=permissions&saved=reviewed");
}

// ---------------------------------------------------------------- Data governance

export async function createGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const title = text(formData.get("title"), 160);
  if (!title) redirect("/settings/security?tab=governance&error=Name+the+governance+policy");
  const retentionDays = Math.min(3650, Math.max(0, Number(formData.get("retention_days") || 365)));
  const sessionDays = Math.min(365, Math.max(1, Number(formData.get("session_days") || 30)));
  const meta = {
    retention_days: retentionDays,
    session_days: sessionDays,
    guardian_visibility: text(formData.get("guardian_visibility"), 30) || "grades",
    export_approval: checked(formData.get("export_approval")),
    review_cadence: text(formData.get("review_cadence"), 30) || "annual",
    shared_with: [] as string[],
    reviews: [] as unknown[],
  };
  const id = uid("gov_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, admin.school_id, "governance_policy", admin.id, title, meta.review_cadence, text(formData.get("notes"), 2000) || null, "active", "school", JSON.stringify(meta), now(), now());
  await logAudit(admin.id, admin.school_id, "governance.create", id, { retention_days: retentionDays, session_days: sessionDays, guardian_visibility: meta.guardian_visibility });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=created");
}

export async function editGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("policy_id"), 120);
  const policy = await schoolRecord(id, admin.school_id, "governance_policy");
  if (!policy) throw new Error("Governance policy not found in your school.");
  const title = text(formData.get("title"), 160);
  if (!title) redirect("/settings/security?tab=governance&error=Name+the+governance+policy");
  const retentionDays = Math.min(3650, Math.max(0, Number(formData.get("retention_days") || 365)));
  const sessionDays = Math.min(365, Math.max(1, Number(formData.get("session_days") || 30)));
  const status = text(formData.get("status"), 20);
  if (!POLICY_STATUS.includes(status as typeof POLICY_STATUS[number])) throw new Error("Choose a valid policy status.");
  const meta = {
    ...parseMeta(policy.meta),
    retention_days: retentionDays,
    session_days: sessionDays,
    guardian_visibility: text(formData.get("guardian_visibility"), 30) || "grades",
    export_approval: checked(formData.get("export_approval")),
    review_cadence: text(formData.get("review_cadence"), 30) || "annual",
    updated_by: admin.id,
  };
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(title, meta.review_cadence, text(formData.get("notes"), 2000) || null, status, JSON.stringify(meta), now(), id, admin.school_id);
  await logAudit(admin.id, admin.school_id, "governance.edit", id, { retention_days: retentionDays, status });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=edited");
}

export async function archiveGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("policy_id"), 120);
  const policy = await schoolRecord(id, admin.school_id, "governance_policy");
  if (!policy) throw new Error("Governance policy not found in your school.");
  const status = policy.status === "archived" ? "active" : "archived";
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?").run(status, now(), id, admin.school_id);
  await logAudit(admin.id, admin.school_id, "governance.archive", id, { status });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=archived");
}

export async function shareGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("policy_id"), 120);
  const targetId = text(formData.get("target_user_id"), 120);
  const policy = await schoolRecord(id, admin.school_id, "governance_policy");
  if (!policy) throw new Error("Governance policy not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    targetId, admin.school_id
  );
  if (!target) throw new Error("Choose an active person in your school.");
  const meta = parseMeta(policy.meta);
  const shared = new Set<string>(Array.isArray(meta.shared_with) ? meta.shared_with as string[] : []);
  shared.add(target.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...meta, shared_with: [...shared] }), now(), id);
  await notify([target.id], {
    category: "security",
    title: "Data governance policy shared",
    body: policy.title,
    link: "/settings/security?tab=governance",
  });
  await logAudit(admin.id, admin.school_id, "governance.share", id, { target: target.id });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=shared");
}

export async function notifyGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("policy_id"), 120);
  const policy = await schoolRecord(id, admin.school_id, "governance_policy");
  if (!policy) throw new Error("Governance policy not found in your school.");
  const staff = (await activeStaff(admin.school_id)).filter((staffId) => staffId !== admin.id);
  await notify(staff, {
    category: "security",
    title: "School data policy updated",
    body: policy.title,
    link: "/settings/security?tab=governance",
    priority: "normal",
  });
  await logAudit(admin.id, admin.school_id, "governance.notify", id, { recipients: staff.length });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=notified");
}

export async function reviewGovernancePolicyAction(formData: FormData) {
  const admin = await requireAdmin();
  const id = text(formData.get("policy_id"), 120);
  const note = text(formData.get("review_note"), 1000);
  if (!note) redirect("/settings/security?tab=governance&error=Add+a+review+note");
  const policy = await schoolRecord(id, admin.school_id, "governance_policy");
  if (!policy) throw new Error("Governance policy not found in your school.");
  const meta = parseMeta(policy.meta);
  const reviews = Array.isArray(meta.reviews) ? meta.reviews as Array<Record<string, unknown>> : [];
  reviews.unshift({ note, reviewer: admin.id, reviewer_name: admin.name, at: now() });
  await db.prepare("UPDATE records SET meta = ?, status = 'reviewed', updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, reviews: reviews.slice(0, 20) }), now(), id, admin.school_id);
  await notify([policy.owner_id], {
    category: "security",
    title: "Data governance policy reviewed",
    body: `${policy.title}: ${note}`,
    link: "/settings/security?tab=governance",
  });
  await logAudit(admin.id, admin.school_id, "governance.review", id, { note });
  revalidatePath("/settings/security");
  redirect("/settings/security?tab=governance&saved=reviewed");
}

