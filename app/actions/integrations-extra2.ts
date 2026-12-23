"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, run, uid, now } from "@/lib/db";
import { requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { API_SCOPES, isIntegrationAdmin, parseMeta } from "@/lib/integrations";

type RecordRow = {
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

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required for integrations.");
  if (!isIntegrationAdmin(user.role)) throw new Error("Only a school administrator or IT administrator can manage integrations.");
  return user as SessionUser & { school_id: string };
}

async function loadRow(app: string, id: string, schoolId: string): Promise<RecordRow | undefined> {
  return one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", id, app, schoolId);
}

async function adminsFor(schoolId: string): Promise<{ id: string; name: string }[]> {
  return all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND role IN ('admin','principal','it_admin') AND status = 'active'",
    schoolId
  );
}

async function staffFor(schoolId: string): Promise<{ id: string; name: string }[]> {
  return all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    schoolId
  );
}

async function auditRow(user: SessionUser, schoolId: string, action: string, target: string, meta: Record<string, unknown>) {
  await run(
    "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"), schoolId, user.id, action, target, JSON.stringify(meta), now()
  );
}

// ---------------------------------------------------------------- Webhooks

export async function saveWebhookReviewAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const row = await loadRow("webhook", id, user.school_id);
  if (!row) throw new Error("Webhook not found in your school.");
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect(`/integrations/webhooks/${id}?error=Add+a+review+note`);
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_by_name: user.name, reviewed_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "webhook.review", id, { note });
  revalidatePath(`/integrations/webhooks/${id}`);
  redirect(`/integrations/webhooks/${id}?reviewed=1`);
}

export async function notifyWebhookFailuresAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const row = await loadRow("webhook", id, user.school_id);
  if (!row) throw new Error("Webhook not found in your school.");
  const failures = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM records WHERE app = 'webhook_delivery' AND school_id = ? AND title = ? AND status = 'failed'",
    user.school_id, id
  );
  const recipients = await adminsFor(user.school_id);
  await notify(recipients.map((admin) => admin.id), {
    category: "integrations",
    title: "Webhook delivery failures",
    body: `${row.title}: ${failures?.n || 0} failed deliver${(failures?.n || 0) === 1 ? "y" : "ies"} need review.`,
    link: `/integrations/webhooks/${id}`,
    priority: (failures?.n || 0) > 0 ? "high" : "normal",
  });
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), notified_at: now(), failure_count: failures?.n || 0 };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "webhook.notify", id, { recipients: recipients.length, failures: failures?.n || 0 });
  revalidatePath(`/integrations/webhooks/${id}`);
  redirect(`/integrations/webhooks/${id}?notified=1`);
}

// ---------------------------------------------------------------- Sync monitoring

export async function saveSyncLogAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("sync_id"), 80);
  const row = await loadRow("sync_log", id, user.school_id);
  if (!row) throw new Error("Sync record not found in your school.");
  const note = clean(formData.get("note"), 1200);
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), note, edited_by: user.id, edited_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "sync.edit", id, { note });
  revalidatePath(`/integrations/sync/${id}`);
  redirect(`/integrations/sync/${id}?saved=1`);
}

export async function reviewSyncLogAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("sync_id"), 80);
  const row = await loadRow("sync_log", id, user.school_id);
  if (!row) throw new Error("Sync record not found in your school.");
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect(`/integrations/sync/${id}?error=Add+a+review+note`);
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_by_name: user.name, reviewed_at: now() };
  await run("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "sync.review", id, { note });
  revalidatePath(`/integrations/sync/${id}`);
  revalidatePath("/integrations");
  redirect(`/integrations/sync/${id}?reviewed=1`);
}

export async function shareSyncLogAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("sync_id"), 80);
  const targetId = clean(formData.get("target_user_id"), 80);
  const row = await loadRow("sync_log", id, user.school_id);
  if (!row) throw new Error("Sync record not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    targetId, user.school_id
  );
  if (!target) redirect(`/integrations/sync/${id}?error=Choose+an+active+staff+member`);
  const current = parseMeta<Record<string, unknown>>(row.meta, {});
  const sharedWith = Array.isArray(current.shared_with) ? current.shared_with.map(String) : [];
  if (!sharedWith.includes(target.id)) sharedWith.push(target.id);
  const meta = { ...current, shared_with: sharedWith };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await notify([target.id], {
    category: "integrations",
    title: "Sync record shared",
    body: `${user.name} shared the ${row.title} sync check with you.`,
    link: `/integrations/sync/${id}`,
    priority: "normal",
  });
  await auditRow(user, user.school_id, "sync.share", id, { target: target.id });
  revalidatePath(`/integrations/sync/${id}`);
  redirect(`/integrations/sync/${id}?shared=1`);
}

export async function notifySyncAdminsAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("sync_id"), 80);
  const row = await loadRow("sync_log", id, user.school_id);
  if (!row) throw new Error("Sync record not found in your school.");
  const recipients = await adminsFor(user.school_id);
  await notify(recipients.map((admin) => admin.id), {
    category: "integrations",
    title: row.status === "success" ? "Sync check completed" : "Sync check needs review",
    body: `${row.title}: ${row.body || "No summary."}`,
    link: `/integrations/sync/${id}`,
    priority: row.status === "success" ? "normal" : "high",
  });
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), notified_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "sync.notify", id, { recipients: recipients.length });
  revalidatePath(`/integrations/sync/${id}`);
  redirect(`/integrations/sync/${id}?notified=1`);
}

export async function archiveSyncLogAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("sync_id"), 80);
  const row = await loadRow("sync_log", id, user.school_id);
  if (!row) throw new Error("Sync record not found in your school.");
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), archived_at: now() };
  await run("UPDATE records SET status = 'archived', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "sync.archive", id, {});
  revalidatePath("/integrations");
  redirect("/integrations?tab=sync&archived=1");
}

// ---------------------------------------------------------------- Developer keys

export async function saveApiKeyDetailsAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("key_id"), 80);
  const row = await loadRow("api_key", id, user.school_id);
  if (!row) throw new Error("API key not found in your school.");
  const label = clean(formData.get("label"), 120);
  const scopes = formData.getAll("scopes").map(String).filter((scope) => API_SCOPES.some((item) => item.key === scope));
  if (!label) redirect("/integrations?tab=keys&error=Add+a+key+label");
  if (!scopes.length) redirect("/integrations?tab=keys&error=Choose+at+least+one+scope");
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), scopes };
  await run("UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", label, JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "api_key.edit", id, { scopes, label });
  revalidatePath("/integrations");
  redirect("/integrations?tab=keys&saved=key");
}

export async function reviewApiKeyAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("key_id"), 80);
  const row = await loadRow("api_key", id, user.school_id);
  if (!row) throw new Error("API key not found in your school.");
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect("/integrations?tab=keys&error=Add+a+key+review+note");
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_by_name: user.name, reviewed_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "api_key.review", id, { note });
  revalidatePath("/integrations");
  redirect("/integrations?tab=keys&reviewed=1");
}

// ---------------------------------------------------------------- Integration administration

async function activePolicy(schoolId: string): Promise<RecordRow | undefined> {
  return one<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration_policy' AND school_id = ? AND status <> 'archived' ORDER BY updated_at DESC LIMIT 1",
    schoolId
  );
}

export async function saveIntegrationPolicyAction(formData: FormData) {
  const user = await requireAdmin();
  const title = clean(formData.get("title"), 160) || "School integration policy";
  const ownerId = clean(formData.get("owner_id"), 80);
  const cadence = clean(formData.get("review_cadence"), 40);
  const notes = clean(formData.get("notes"), 3000);
  const status = clean(formData.get("status"), 20) === "paused" ? "paused" : "active";
  if (!["weekly", "monthly", "quarterly", "annual"].includes(cadence)) redirect("/integrations/admin?error=Choose+a+review+cadence");
  if (ownerId) {
    const owner = await one<{ id: string }>(
      "SELECT id FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
      ownerId, user.school_id
    );
    if (!owner) redirect("/integrations/admin?error=Choose+an+active+staff+owner");
  }
  const existing = await activePolicy(user.school_id);
  const previous = existing ? parseMeta<Record<string, unknown>>(existing.meta, {}) : {};
  const meta = {
    ...previous,
    owner_id: ownerId,
    owner_name: ownerId ? (await one<{ name: string }>("SELECT name FROM users WHERE id = ?", ownerId))?.name || "" : "",
    review_cadence: cadence,
    notes,
    updated_by: user.id,
    updated_by_name: user.name,
    updated_at: now(),
    ...(existing ? {} : { created_by: user.id, created_by_name: user.name, created_at: now() }),
  };
  if (existing) {
    await run("UPDATE records SET title = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", title, notes, status, JSON.stringify(meta), now(), existing.id, user.school_id);
    await auditRow(user, user.school_id, "integration_policy.edit", existing.id, { ownerId, cadence, status });
    revalidatePath("/integrations/admin");
    redirect("/integrations/admin?saved=edited");
  }
  const id = uid("intpol_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.school_id, "integration_policy", user.id, title, cadence, notes, status, "school", JSON.stringify(meta), now(), now()
  );
  await auditRow(user, user.school_id, "integration_policy.create", id, { ownerId, cadence, status });
  revalidatePath("/integrations/admin");
  redirect("/integrations/admin?saved=created");
}

export async function shareIntegrationPolicyAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("policy_id"), 80);
  const targetId = clean(formData.get("target_user_id"), 80);
  const row = await loadRow("integration_policy", id, user.school_id);
  if (!row) throw new Error("Integration policy not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    targetId, user.school_id
  );
  if (!target) redirect("/integrations/admin?error=Choose+an+active+staff+member");
  const current = parseMeta<Record<string, unknown>>(row.meta, {});
  const sharedWith = Array.isArray(current.shared_with) ? current.shared_with.map(String) : [];
  if (!sharedWith.includes(target.id)) sharedWith.push(target.id);
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify({ ...current, shared_with: sharedWith }), now(), id, user.school_id);
  await notify([target.id], {
    category: "integrations",
    title: "Integration policy shared",
    body: `${user.name} shared "${row.title}" with you.`,
    link: "/integrations/admin",
    priority: "normal",
  });
  await auditRow(user, user.school_id, "integration_policy.share", id, { target: target.id });
  revalidatePath("/integrations/admin");
  redirect("/integrations/admin?shared=1");
}

export async function notifyIntegrationPolicyAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("policy_id"), 80);
  const row = await loadRow("integration_policy", id, user.school_id);
  if (!row) throw new Error("Integration policy not found in your school.");
  const recipients = await staffFor(user.school_id);
  await notify(recipients.map((staff) => staff.id), {
    category: "integrations",
    title: "School integration policy updated",
    body: `${row.title} was updated by ${user.name}. Review the current policy.`,
    link: "/integrations/admin",
    priority: "normal",
  });
  const meta = { ...parseMeta<Record<string, unknown>>(row.meta, {}), notified_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "integration_policy.notify", id, { recipients: recipients.length });
  revalidatePath("/integrations/admin");
  redirect("/integrations/admin?notified=1");
}

export async function reviewIntegrationPolicyAction(formData: FormData) {
  const user = await requireAdmin();
  const id = clean(formData.get("policy_id"), 80);
  const row = await loadRow("integration_policy", id, user.school_id);
  if (!row) throw new Error("Integration policy not found in your school.");
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect("/integrations/admin?error=Add+a+review+note");
  const current = parseMeta<Record<string, unknown>>(row.meta, {});
  const reviews = Array.isArray(current.reviews) ? current.reviews : [];
  reviews.push({ note, by: user.id, by_name: user.name, at: now() });
  const meta = { ...current, reviews: reviews.slice(-20), reviewed_by: user.id, reviewed_at: now() };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), id, user.school_id);
  await auditRow(user, user.school_id, "integration_policy.review", id, { note });
  revalidatePath("/integrations/admin");
  redirect("/integrations/admin?reviewed=1");
}
