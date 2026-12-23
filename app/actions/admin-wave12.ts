"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  GOVERNANCE_KINDS,
  governanceKind,
  governanceFields,
  governanceSubtitle,
  parseObject,
  textValue,
  type GovernanceKind,
} from "@/lib/admin-tools";

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];
const POLICY_AUDIENCES = ["all", "staff", "students", "parents"] as const;
const SHARE_AUDIENCES = ["staff", "school_staff"] as const;

async function adminUser(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id || user.role === "district_admin") {
    throw new Error("Only a school administrator or principal can change school administration records.");
  }
  return user as SessionUser & { school_id: string };
}

function path(kind: GovernanceKind, extra = ""): string {
  return `/admin?tab=governance&kind=${kind}${extra}`;
}

function fail(kind: GovernanceKind, message: string): never {
  redirect(path(kind, `&error=${encodeURIComponent(message)}`));
}

async function staffRecipients(schoolId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active'
     AND role IN (${STAFF_ROLES.map(() => "?").join(",")}) AND id IN (${ids.map(() => "?").join(",")})`,
    schoolId, ...STAFF_ROLES, ...ids
  );
  return rows.map((row) => row.id);
}

function bodyFor(values: Record<string, string>, fallback: string | null = null): string | null {
  return values.notes || values.bio || values.finding || values.definition || values.mission || values.description || fallback || null;
}

async function notifyPeople(ids: string[], title: string, body: string, link: string) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return;
  await notify(unique, { category: "announcements", title, body, link });
}

async function recordFor(user: SessionUser & { school_id: string }, kind: GovernanceKind, id: string) {
  const row = await one<{
    id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
    status: string; visibility: string; meta: string | null;
  }>(
    "SELECT id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, GOVERNANCE_KINDS[kind].app, user.school_id
  );
  if (!row) fail(kind, "That record was not found in your school.");
  return row;
}

async function auditTargetExists(schoolId: string, auditId: string): Promise<boolean> {
  if (!auditId) return false;
  return !!await one("SELECT 1 FROM audit_logs WHERE id = ? AND school_id = ?", auditId, schoolId);
}

/* ------------------------------- Governance library ------------------------------- */

export async function createGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const config = GOVERNANCE_KINDS[kind];
  const values = governanceFields(kind, formData);
  if (!values.title) fail(kind, "Add a title.");
  if (config.fields.some((field) => field.required && !values[field.name])) {
    fail(kind, "Complete every required field.");
  }
  if (kind === "staff") {
    const member = await one<{ id: string; name: string; role: string; status: string }>(
      "SELECT id, name, role, status FROM users WHERE id = ? AND school_id = ?",
      values.staff_id, admin.school_id
    );
    if (!member || member.status !== "active" || !STAFF_ROLES.includes(member.role)) {
      fail(kind, "Choose an active staff member from this school.");
    }
    if (await one("SELECT 1 FROM records WHERE app = 'admin_staff_record' AND school_id = ? AND (meta::jsonb ->> 'staff_id') = ?", admin.school_id, values.staff_id)) {
      fail(kind, "That staff member already has a directory entry.");
    }
  }
  if (kind === "audit_review" && !(await auditTargetExists(admin.school_id, values.audit_id))) {
    fail(kind, "Choose a real audit entry from this school.");
  }
  const stamp = now();
  const id = uid(`adm_${kind}_`);
  const meta = {
    ...values,
    reviewer_id: null,
    review: null,
    shared_with: [] as string[],
    shared_all: false,
    created_by: admin.id,
  };
  const status = kind === "audit_review" ? values.state || "open" : "draft";
  const statements: Array<{ sql: string; params: unknown[] }> = [
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        id, admin.school_id, config.app, admin.id, values.title,
        governanceSubtitle(kind, values), bodyFor(values),
        status, "private", JSON.stringify(meta), stamp, stamp,
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, `admin.${kind}.create`, id, JSON.stringify({ title: values.title }), stamp],
    },
  ];
  await batch(statements);
  revalidatePath("/admin");
  redirect(path(kind, "&saved=created"));
}

export async function updateGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const id = textValue(formData.get("id"), 80);
  const record = await recordFor(admin, kind, id);
  const values = governanceFields(kind, formData);
  if (!values.title) fail(kind, "Add a title.");
  if (kind === "audit_review" && values.audit_id && !(await auditTargetExists(admin.school_id, values.audit_id))) {
    fail(kind, "Choose a real audit entry from this school.");
  }
  const meta = { ...parseObject(record.meta), ...values, updated_at: now() };
  await batch([
    {
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [
        values.title, governanceSubtitle(kind, values),
        bodyFor(values, record.body),
        kind === "audit_review" ? values.state || record.status : record.status,
        JSON.stringify(meta), now(), id, admin.school_id,
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, `admin.${kind}.update`, id, JSON.stringify({ title: values.title }), now()],
    },
  ]);
  revalidatePath("/admin");
  redirect(path(kind, "&saved=updated"));
}

export async function organizeGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const id = textValue(formData.get("id"), 80);
  const record = await recordFor(admin, kind, id);
  const mode = textValue(formData.get("mode"), 20);
  const meta = parseObject(record.meta);
  let status = record.status;
  if (mode === "pin") meta.pinned = true;
  else if (mode === "unpin") meta.pinned = false;
  else if (mode === "archive") { meta.archived = true; status = "archived"; }
  else if (mode === "restore") { meta.archived = false; status = kind === "audit_review" ? String(meta.state || "open") : "draft"; }
  else fail(kind, "Choose a valid organization action.");
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [status, JSON.stringify(meta), now(), id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, `admin.${kind}.organize`, id, JSON.stringify({ mode }), now()],
    },
  ]);
  revalidatePath("/admin");
  redirect(path(kind, "&saved=organized"));
}

export async function shareGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const id = textValue(formData.get("id"), 80);
  const record = await recordFor(admin, kind, id);
  const audience = SHARE_AUDIENCES.includes(textValue(formData.get("audience"), 20) as (typeof SHARE_AUDIENCES)[number])
    ? textValue(formData.get("audience"), 20)
    : "staff";
  const requested = textValue(formData.get("staff_ids"), 400).split(",").map((value) => value.trim()).filter(Boolean);
  const staff = await staffRecipients(admin.school_id, requested);
  if (audience === "staff" && !staff.length) fail(kind, "Choose at least one staff member in this school.");
  const recipients = audience === "school_staff"
    ? (await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN (${STAFF_ROLES.map(() => "?").join(",")})`,
      admin.school_id, ...STAFF_ROLES
    )).map((row) => row.id)
    : staff;
  const meta = {
    ...parseObject(record.meta),
    shared_with: audience === "staff" ? staff : [],
    shared_all: audience === "school_staff",
    shared_at: now(),
    shared_by: admin.id,
  };
  const message = textValue(formData.get("message"), 500);
  await batch([
    { sql: "UPDATE records SET visibility = 'school', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, `admin.${kind}.share`, id, JSON.stringify({ audience, recipients: recipients.length }), now()],
    },
  ]);
  await notifyPeople(recipients, `School administration: ${record.title}`, message || `${record.title} was shared with you.`, "/admin?tab=governance&kind=" + kind);
  revalidatePath("/admin");
  redirect(path(kind, "&saved=shared"));
}

export async function notifyGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const id = textValue(formData.get("id"), 80);
  const record = await recordFor(admin, kind, id);
  const meta = parseObject(record.meta);
  const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]).filter(Boolean) : [];
  const recipients = meta.shared_all === true
    ? (await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN (${STAFF_ROLES.map(() => "?").join(",")})`,
      admin.school_id, ...STAFF_ROLES
    )).map((row) => row.id)
    : shared;
  if (!recipients.length) fail(kind, "Share this record with staff before you notify them.");
  const message = textValue(formData.get("message"), 500);
  await notifyPeople(recipients, `School administration: ${record.title}`, message || "A school administration record needs your attention.", "/admin?tab=governance&kind=" + kind);
  await logAudit(admin.id, admin.school_id, `admin.${kind}.notify`, id, { recipients: recipients.length });
  revalidatePath("/admin");
  redirect(path(kind, "&saved=notified"));
}

export async function reviewGovernanceAction(formData: FormData) {
  const admin = await adminUser();
  const kind = governanceKind(formData.get("kind"));
  const id = textValue(formData.get("id"), 80);
  const record = await recordFor(admin, kind, id);
  const decision = textValue(formData.get("decision"), 30);
  const note = textValue(formData.get("note"), 2000);
  if (!["approved", "changes_requested"].includes(decision)) fail(kind, "Choose approve or request changes.");
  if (!note) fail(kind, "Add a review note.");
  const meta = {
    ...parseObject(record.meta),
    review: { status: decision, note, reviewer_id: admin.id, reviewed_at: now() },
  };
  const status = decision === "approved" ? "approved" : "changes_requested";
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [status, JSON.stringify(meta), now(), id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, `admin.${kind}.review`, id, JSON.stringify({ decision, note }), now()],
    },
  ]);
  if (record.owner_id !== admin.id) {
    await notifyPeople([record.owner_id], `Review decision: ${record.title}`, note, "/admin?tab=governance&kind=" + kind);
  }
  revalidatePath("/admin");
  redirect(path(kind, "&saved=reviewed"));
}

/* ---------------------------------- Policies ---------------------------------- */

async function policyFor(admin: SessionUser & { school_id: string }, id: string) {
  const row = await one<{ id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null }>(
    "SELECT id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = 'policy' AND school_id = ?",
    id, admin.school_id
  );
  if (!row) redirect("/admin?tab=policies&error=Policy+not+found");
  return row;
}

async function policyAudience(schoolId: string, visibility: string): Promise<string[]> {
  const roles = visibility === "staff" ? STAFF_ROLES : visibility === "students" ? ["student"] : visibility === "parents" ? ["parent"] : null;
  const rows = roles
    ? await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN (${roles.map(() => "?").join(",")})`,
      schoolId, ...roles
    )
    : await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", schoolId);
  return rows.map((row) => row.id);
}

export async function organizePolicyAction(formData: FormData) {
  const admin = await adminUser();
  const policy = await policyFor(admin, textValue(formData.get("policy_id"), 80));
  const mode = textValue(formData.get("mode"), 20);
  const meta = parseObject(policy.meta);
  if (mode === "pin") meta.pinned = true;
  else if (mode === "unpin") meta.pinned = false;
  else if (mode === "archive") meta.archived = true;
  else if (mode === "restore") meta.archived = false;
  else redirect("/admin?tab=policies&error=Choose+a+valid+action");
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), policy.id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, "policy.organize", policy.id, JSON.stringify({ mode }), now()],
    },
  ]);
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=organized");
}

export async function sharePolicyAction(formData: FormData) {
  const admin = await adminUser();
  const policy = await policyFor(admin, textValue(formData.get("policy_id"), 80));
  const audience = POLICY_AUDIENCES.includes(textValue(formData.get("audience"), 20) as (typeof POLICY_AUDIENCES)[number])
    ? textValue(formData.get("audience"), 20)
    : policy.visibility;
  const meta = { ...parseObject(policy.meta), shared_at: now(), shared_by: admin.id };
  const recipients = (await policyAudience(admin.school_id, audience)).filter((id) => id !== admin.id);
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [audience, JSON.stringify(meta), now(), policy.id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, "policy.share", policy.id, JSON.stringify({ audience, recipients: recipients.length }), now()],
    },
  ]);
  if (policy.status === "published") {
    await notifyPeople(recipients, `School policy: ${policy.title}`, policy.subtitle || "A published policy now includes you.", "/admin?tab=policies");
  }
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=shared");
}

export async function notifyPolicyAction(formData: FormData) {
  const admin = await adminUser();
  const policy = await policyFor(admin, textValue(formData.get("policy_id"), 80));
  if (policy.status !== "published") redirect("/admin?tab=policies&error=Publish+the+policy+before+you+notify+the+audience");
  const recipients = (await policyAudience(admin.school_id, policy.visibility)).filter((id) => id !== admin.id);
  const message = textValue(formData.get("message"), 500);
  await notifyPeople(recipients, `School policy: ${policy.title}`, message || policy.subtitle || "Please read the published school policy.", "/admin?tab=policies");
  await logAudit(admin.id, admin.school_id, "policy.notify", policy.id, { recipients: recipients.length });
  revalidatePath("/admin");
  redirect("/admin?tab=policies&saved=notified");
}

/* ------------------------------- Operations requests ------------------------------- */

async function requestFor(admin: SessionUser & { school_id: string }, id: string) {
  const row = await one<{ id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null }>(
    "SELECT id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = 'school_request' AND school_id = ?",
    id, admin.school_id
  );
  if (!row) redirect("/admin?tab=operations&error=Request+not+found");
  return row;
}

export async function editSchoolRequestAction(formData: FormData) {
  const admin = await adminUser();
  const request = await requestFor(admin, textValue(formData.get("request_id"), 80));
  const title = textValue(formData.get("title"), 180);
  const category = textValue(formData.get("category"), 40);
  const priority = textValue(formData.get("priority"), 20);
  const details = textValue(formData.get("details"), 5000);
  if (!title || !details) redirect("/admin?tab=operations&error=Title+and+details+are+required");
  const meta = { ...parseObject(request.meta), category, priority, edited_by: admin.id, edited_at: now() };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, category, details, JSON.stringify(meta), now(), request.id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, "school_request.edit", request.id, JSON.stringify({ title, category, priority }), now()],
    },
  ]);
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=updated");
}

export async function organizeSchoolRequestAction(formData: FormData) {
  const admin = await adminUser();
  const request = await requestFor(admin, textValue(formData.get("request_id"), 80));
  const mode = textValue(formData.get("mode"), 20);
  const meta = parseObject(request.meta);
  if (mode === "pin") meta.pinned = true;
  else if (mode === "unpin") meta.pinned = false;
  else if (mode === "archive") meta.archived = true;
  else if (mode === "restore") meta.archived = false;
  else redirect("/admin?tab=operations&error=Choose+a+valid+action");
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), request.id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, "school_request.organize", request.id, JSON.stringify({ mode }), now()],
    },
  ]);
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=organized");
}

export async function shareSchoolRequestAction(formData: FormData) {
  const admin = await adminUser();
  const request = await requestFor(admin, textValue(formData.get("request_id"), 80));
  const requested = textValue(formData.get("staff_ids"), 400).split(",").map((value) => value.trim()).filter(Boolean);
  const staff = await staffRecipients(admin.school_id, requested);
  if (!staff.length) redirect("/admin?tab=operations&error=Choose+at+least+one+staff+member");
  const message = textValue(formData.get("message"), 500);
  const meta = { ...parseObject(request.meta), shared_with: staff, shared_at: now(), shared_by: admin.id };
  await batch([
    { sql: "UPDATE records SET visibility = 'school', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), request.id, admin.school_id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), admin.school_id, admin.id, "school_request.share", request.id, JSON.stringify({ recipients: staff.length }), now()],
    },
  ]);
  await notifyPeople(staff, `Operations request: ${request.title}`, message || "An operations request was shared with you.", "/admin?tab=operations");
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=shared");
}

export async function notifySchoolRequestAction(formData: FormData) {
  const admin = await adminUser();
  const request = await requestFor(admin, textValue(formData.get("request_id"), 80));
  const meta = parseObject(request.meta);
  const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]).filter(Boolean) : [];
  const recipients = shared.length ? shared : [request.owner_id];
  const message = textValue(formData.get("message"), 500);
  await notifyPeople(recipients, `Operations request: ${request.title}`, message || `Status: ${request.status}`, "/admin?tab=operations");
  await logAudit(admin.id, admin.school_id, "school_request.notify", request.id, { recipients: recipients.length });
  revalidatePath("/admin");
  redirect("/admin?tab=operations&saved=notified");
}
