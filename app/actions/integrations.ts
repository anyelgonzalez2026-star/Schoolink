"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createHash, randomBytes } from "node:crypto";
import { all, batch, one, run, uid, now } from "@/lib/db";
import { requireUser, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  API_SCOPES,
  INTEGRATION_PERMISSIONS,
  WEBHOOK_EVENTS,
  defaultPermissions,
  isIntegrationAdmin,
  parseMeta,
  providerByKey,
  safeWebhookUrl,
  type ApiKeyMeta,
  type IntegrationMeta,
  type WebhookMeta,
} from "@/lib/integrations";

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

export type SecretState = { ok: boolean; secret?: string; id?: string; error?: string };

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for integrations.");
  if (user.role === "district_admin") throw new Error("District administrators do not change school integrations directly.");
  return user.school_id;
}

async function requireIntegrationAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required for integrations.");
  if (!isIntegrationAdmin(user.role)) throw new Error("Only a school administrator or IT administrator can change integrations.");
  return user as SessionUser & { school_id: string };
}

function clean(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}

function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function integrationRecord(provider: string, schoolId: string): Promise<RecordRow | undefined> {
  return one<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration' AND school_id = ? AND meta::jsonb ->> 'provider' = ? LIMIT 1",
    schoolId, provider
  );
}

async function upsertIntegration(
  user: SessionUser & { school_id: string },
  providerKey: string,
  enabled: boolean,
  permissions: string[],
  notes: string
): Promise<string> {
  const provider = providerByKey(providerKey);
  if (!provider) throw new Error("Unknown integration.");
  if (provider.availability === "blocked" && enabled) {
    throw new Error(provider.blocker || "This integration is blocked until credentials are supplied.");
  }
  const existing = await integrationRecord(providerKey, user.school_id);
  const meta: IntegrationMeta = {
    ...parseMeta<IntegrationMeta>(existing?.meta, {}),
    provider: providerKey,
    enabled,
    permissions,
    notes,
    blocker: provider.blocker || "",
    configured_by: user.id,
    configured_at: now(),
  };
  if (existing) {
    await run(
      "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?",
      enabled ? "connected" : "available", JSON.stringify(meta), now(), existing.id
    );
    return existing.id;
  }
  const id = uid("int_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.school_id, "integration", user.id, provider.name, provider.category, provider.description,
    enabled ? "connected" : "available", "school", JSON.stringify(meta), now(), now()
  );
  return id;
}

export async function saveIntegrationAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const providerKey = clean(formData.get("provider"), 40);
  const provider = providerByKey(providerKey);
  if (!provider) redirect("/integrations?error=Unknown+integration");
  const enabled = !!formData.get("enabled");
  const permissions = formData.getAll("permissions").map(String).filter((p) => INTEGRATION_PERMISSIONS.some((item) => item.key === p));
  const notes = clean(formData.get("notes"), 1200);
  try {
    await upsertIntegration(user, providerKey, enabled, permissions.length ? permissions : defaultPermissions(provider), notes);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save the integration.";
    redirect(`/integrations/${providerKey}?error=${encodeURIComponent(message)}`);
  }
  await logAudit(user.id, user.school_id, "integration.save", providerKey, { enabled, permissions });
  revalidatePath("/integrations");
  revalidatePath(`/integrations/${providerKey}`);
  redirect(`/integrations/${providerKey}?saved=1`);
}

export async function requestIntegrationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const providerKey = clean(formData.get("provider"), 40);
  const provider = providerByKey(providerKey);
  if (!provider) redirect("/integrations?error=Unknown+integration");
  const reason = clean(formData.get("reason"), 1200);
  if (!reason) redirect(`/integrations/${providerKey}?error=Explain+why+your+school+needs+this+integration`);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'integration_request' AND school_id = ? AND owner_id = ? AND status = 'pending' AND meta::jsonb ->> 'provider' = ? LIMIT 1",
    schoolId, user.id, providerKey
  );
  if (existing) redirect(`/integrations/${providerKey}?error=You+already+have+a+pending+request`);
  const id = uid("intreq_");
  const meta = { provider: providerKey, reason, requested_by: user.id, requested_by_name: user.name };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "integration_request", user.id, provider.name, reason, provider.description,
    "pending", "school", JSON.stringify(meta), now(), now()
  );
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal','it_admin') AND status = 'active'",
    schoolId
  );
  await notify(admins.map((admin) => admin.id), {
    category: "integrations",
    title: "Integration request needs review",
    body: `${user.name} requested ${provider.name}.`,
    link: "/integrations?tab=requests",
    priority: "normal",
  });
  await logAudit(user.id, schoolId, "integration.request", id, { provider: providerKey });
  revalidatePath("/integrations");
  redirect("/integrations?tab=requests&requested=1");
}

export async function decideIntegrationRequestAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const requestId = clean(formData.get("request_id"), 80);
  const decision = clean(formData.get("decision"), 20);
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const request = await one<RecordRow>(
    "SELECT * FROM records WHERE id = ? AND app = 'integration_request' AND school_id = ?",
    requestId, user.school_id
  );
  if (!request) throw new Error("Request not found in your school.");
  if (request.status !== "pending") redirect("/integrations?tab=requests&error=This+request+was+already+decided");
  const meta = parseMeta<{ provider?: string; requested_by?: string }>(request.meta, {});
  const provider = providerByKey(String(meta.provider || ""));
  if (!provider) throw new Error("The requested integration is no longer available.");
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", decision, now(), request.id);
  if (decision === "approved" && provider.availability !== "blocked") {
    await upsertIntegration(user, provider.key, true, defaultPermissions(provider), `Approved from request ${request.id}.`);
  }
  if (meta.requested_by) {
    await notify([meta.requested_by], {
      category: "integrations",
      title: decision === "approved" ? "Integration request approved" : "Integration request declined",
      body: decision === "approved"
        ? `${provider.name} is approved for your school.${provider.availability === "blocked" ? " It stays blocked until credentials are supplied." : ""}`
        : `${provider.name} was not approved. Contact your school administrator for details.`,
      link: `/integrations/${provider.key}`,
      priority: "normal",
    });
  }
  await logAudit(user.id, user.school_id, `integration.request.${decision}`, request.id, { provider: provider.key });
  revalidatePath("/integrations");
  revalidatePath(`/integrations/${provider.key}`);
  redirect(`/integrations?tab=requests&decided=${decision}`);
}

export async function createWebhookAction(_previous: SecretState, formData: FormData): Promise<SecretState> {
  try {
    const user = await requireIntegrationAdmin();
    const name = clean(formData.get("name"), 120);
    const rawUrl = clean(formData.get("url"), 800);
    const events = formData.getAll("events").map(String).filter((event) => WEBHOOK_EVENTS.some((item) => item.key === event));
    if (!name) return { ok: false, error: "Add a webhook name." };
    if (!events.length) return { ok: false, error: "Choose at least one event." };
    const checked = safeWebhookUrl(rawUrl);
    if (!checked.ok) return { ok: false, error: checked.reason };
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const id = uid("hook_");
    const meta: WebhookMeta = {
      url: checked.url,
      events,
      secret_hash: hashSecret(secret),
      created_by: user.id,
      failure_count: 0,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [id, user.school_id, "webhook", user.id, name, checked.url, null, "active", "school", JSON.stringify(meta), now(), now()],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), user.school_id, user.id, "webhook.create", id, JSON.stringify({ events, url: checked.url }), now()],
      },
    ]);
    revalidatePath("/integrations");
    return { ok: true, secret, id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not create the webhook." };
  }
}

export async function updateWebhookAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const webhook = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'webhook' AND school_id = ?", id, user.school_id);
  if (!webhook) throw new Error("Webhook not found in your school.");
  const name = clean(formData.get("name"), 120);
  const rawUrl = clean(formData.get("url"), 800);
  const events = formData.getAll("events").map(String).filter((event) => WEBHOOK_EVENTS.some((item) => item.key === event));
  if (!name) redirect(`/integrations/webhooks/${id}?error=Add+a+webhook+name`);
  if (!events.length) redirect(`/integrations/webhooks/${id}?error=Choose+at+least+one+event`);
  const checked = safeWebhookUrl(rawUrl);
  if (!checked.ok) redirect(`/integrations/webhooks/${id}?error=${encodeURIComponent(checked.reason)}`);
  const meta: WebhookMeta = { ...parseMeta<WebhookMeta>(webhook.meta, {}), url: checked.url, events };
  await run("UPDATE records SET title = ?, subtitle = ?, meta = ?, updated_at = ? WHERE id = ?", name, checked.url, JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "webhook.update", id, { events, url: checked.url });
  revalidatePath(`/integrations/webhooks/${id}`);
  redirect(`/integrations/webhooks/${id}?saved=1`);
}

export async function toggleWebhookAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const webhook = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'webhook' AND school_id = ?", id, user.school_id);
  if (!webhook) throw new Error("Webhook not found in your school.");
  const next = webhook.status === "active" ? "paused" : "active";
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", next, now(), id);
  await logAudit(user.id, user.school_id, "webhook.toggle", id, { status: next });
  revalidatePath(`/integrations/webhooks/${id}`);
  redirect(`/integrations/webhooks/${id}?saved=1`);
}

export async function deleteWebhookAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const webhook = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'webhook' AND school_id = ?", id, user.school_id);
  if (!webhook) throw new Error("Webhook not found in your school.");
  await batch([
    { sql: "DELETE FROM records WHERE app = 'webhook_delivery' AND title = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), user.school_id, user.id, "webhook.delete", id, JSON.stringify({ url: webhook.subtitle }), now()],
    },
  ]);
  revalidatePath("/integrations");
  redirect("/integrations?tab=webhooks&deleted=1");
}

async function deliverWebhook(
  webhook: RecordRow,
  event: string,
  schoolId: string
): Promise<{ ok: boolean; statusCode: number | null; message: string; duration: number }> {
  const meta = parseMeta<WebhookMeta>(webhook.meta, {});
  const checked = safeWebhookUrl(meta.url || "");
  if (!checked.ok) {
    return { ok: false, statusCode: null, message: checked.reason, duration: 0 };
  }
  const started = Date.now();
  let statusCode: number | null = null;
  let message = "Delivered";
  let ok = false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(checked.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Schoolink-Webhook/1.0",
        "X-Schoolink-Event": event,
        "X-Schoolink-Webhook": webhook.id,
      },
      body: JSON.stringify({
        event,
        webhook_id: webhook.id,
        school_id: schoolId,
        created_at: now(),
        data: { source: "schoolink", test: event === "integration.test" },
      }),
      redirect: "manual",
      signal: controller.signal,
    });
    statusCode = response.status;
    ok = response.ok;
    message = ok ? "Delivered" : `Endpoint returned HTTP ${response.status}.`;
  } catch (error) {
    message = error instanceof Error ? error.message : "Delivery failed.";
  } finally {
    clearTimeout(timer);
  }
  const duration = Date.now() - started;
  const nextMeta: WebhookMeta = {
    ...meta,
    last_delivery_at: now(),
    last_status: ok ? "success" : "failed",
    failure_count: ok ? 0 : Number(meta.failure_count || 0) + 1,
  };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("delivery_"), schoolId, "webhook_delivery", webhook.owner_id, webhook.id, event,
        message, ok ? "success" : "failed", "school",
        JSON.stringify({ status_code: statusCode, duration_ms: duration, url: checked.url, event }), now(), now(),
      ],
    },
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
      params: [JSON.stringify(nextMeta), now(), webhook.id],
    },
  ]);
  return { ok, statusCode, message, duration };
}

export async function testWebhookAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const id = clean(formData.get("webhook_id"), 80);
  const webhook = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'webhook' AND school_id = ?", id, user.school_id);
  if (!webhook) throw new Error("Webhook not found in your school.");
  const result = await deliverWebhook(webhook, "integration.test", user.school_id);
  await logAudit(user.id, user.school_id, "webhook.test", id, { ok: result.ok, statusCode: result.statusCode });
  revalidatePath(`/integrations/webhooks/${id}`);
  redirect(`/integrations/webhooks/${id}?tested=${result.ok ? "success" : "failed"}`);
}

export async function createApiKeyAction(_previous: SecretState, formData: FormData): Promise<SecretState> {
  try {
    const user = await requireIntegrationAdmin();
    const label = clean(formData.get("label"), 120);
    const scopes = formData.getAll("scopes").map(String).filter((scope) => API_SCOPES.some((item) => item.key === scope));
    if (!label) return { ok: false, error: "Add a label for the key." };
    if (!scopes.length) return { ok: false, error: "Choose at least one scope." };
    const raw = `sk_schoolink_${randomBytes(24).toString("base64url")}`;
    const id = uid("key_");
    const meta: ApiKeyMeta = {
      hash: hashSecret(raw),
      scopes,
      created_by: user.id,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [id, user.school_id, "api_key", user.id, label, "Hashed key", null, "active", "school", JSON.stringify(meta), now(), now()],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), user.school_id, user.id, "api_key.create", id, JSON.stringify({ scopes }), now()],
      },
    ]);
    revalidatePath("/integrations");
    return { ok: true, secret: raw, id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not create the API key." };
  }
}

export async function revokeApiKeyAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const id = clean(formData.get("key_id"), 80);
  const key = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'api_key' AND school_id = ?", id, user.school_id);
  if (!key) throw new Error("API key not found in your school.");
  const meta: ApiKeyMeta = { ...parseMeta<ApiKeyMeta>(key.meta, {}), revoked_at: now() };
  await run("UPDATE records SET status = 'revoked', meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "api_key.revoke", id, { label: key.title });
  revalidatePath("/integrations");
  redirect("/integrations?tab=keys&revoked=1");
}

export async function runSyncCheckAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const providerKey = clean(formData.get("provider"), 40);
  const provider = providerByKey(providerKey);
  if (!provider) throw new Error("Unknown integration.");
  const started = Date.now();
  const counts = await one<{ events: number; files: number; docs: number; users: number; classes: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM events WHERE school_id = ?) AS events,
       (SELECT COUNT(*)::int FROM files WHERE school_id = ? AND deleted_at IS NULL) AS files,
       (SELECT COUNT(*)::int FROM docs WHERE school_id = ?) AS docs,
       (SELECT COUNT(*)::int FROM users WHERE school_id = ? AND status = 'active') AS users,
       (SELECT COUNT(*)::int FROM classes WHERE school_id = ? AND archived = 0) AS classes`,
    user.school_id, user.school_id, user.school_id, user.school_id, user.school_id
  );
  const duration = Date.now() - started;
  const summary = counts
    ? `${counts.events} events, ${counts.files} files, ${counts.docs} documents, ${counts.users} active users, ${counts.classes} classes.`
    : "No school data was available.";
  const id = uid("sync_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        id, user.school_id, "sync_log", user.id, provider.name, "success", summary, "success", "school",
        JSON.stringify({ provider: provider.key, counts, duration_ms: duration, checked_at: now() }), now(), now(),
      ],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), user.school_id, user.id, "integration.sync", provider.key, JSON.stringify({ counts, duration_ms: duration }), now()],
    },
  ]);
  const existing = await integrationRecord(provider.key, user.school_id);
  if (existing) {
    const meta: IntegrationMeta = { ...parseMeta<IntegrationMeta>(existing.meta, {}), last_sync: now() };
    await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  }
  revalidatePath("/integrations");
  revalidatePath(`/integrations/${provider.key}`);
  redirect(`/integrations?tab=sync&checked=1`);
}

export async function linkIntegrationResourceAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const providerKey = clean(formData.get("provider"), 40);
  const provider = providerByKey(providerKey);
  if (!provider) throw new Error("Unknown integration.");
  const kind = clean(formData.get("kind"), 20);
  const resourceId = clean(formData.get("resource_id"), 100);
  if (!["file", "design", "event"].includes(kind)) throw new Error("Choose a valid resource type.");
  if (providerKey === "cloud_files" && kind !== "file") throw new Error("Cloud file references need a file.");
  if (providerKey === "design" && kind !== "design") throw new Error("Design references need a Studio design.");
  if (providerKey === "calendar" && kind !== "event") throw new Error("Calendar references need an event.");
  if (!["cloud_files", "design", "calendar"].includes(providerKey)) throw new Error("This integration does not accept linked resources.");
  const existing = await integrationRecord(providerKey, user.school_id);
  if (!existing) redirect(`/integrations/${providerKey}?error=Enable+this+integration+first`);
  const meta = parseMeta<IntegrationMeta>(existing.meta, {});
  meta.links = Array.isArray(meta.links) ? meta.links : [];
  if (!meta.enabled) redirect(`/integrations/${providerKey}?error=Enable+this+integration+first`);
  let label = "";
  if (kind === "file") {
    const file = await one<{ name: string; school_id: string }>("SELECT name, school_id FROM files WHERE id = ? AND deleted_at IS NULL", resourceId);
    if (!file || file.school_id !== user.school_id) throw new Error("File not found in your school.");
    label = file.name;
  } else if (kind === "design") {
    const design = await one<{ title: string; school_id: string }>("SELECT title, school_id FROM records WHERE id = ? AND app = 'studio'", resourceId);
    if (!design || design.school_id !== user.school_id) throw new Error("Design not found in your school.");
    label = design.title;
  } else {
    const event = await one<{ title: string; school_id: string }>("SELECT title, school_id FROM events WHERE id = ?", resourceId);
    if (!event || event.school_id !== user.school_id) throw new Error("Event not found in your school.");
    label = event.title;
  }
  const links = (meta.links || []).filter((link) => !(link.kind === kind && link.id === resourceId));
  links.push({ kind, id: resourceId, label, added_at: now() });
  meta.links = links.slice(-20);
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  await logAudit(user.id, user.school_id, "integration.link", existing.id, { provider: providerKey, kind, resourceId });
  revalidatePath(`/integrations/${providerKey}`);
  redirect(`/integrations/${providerKey}?linked=1`);
}

export async function unlinkIntegrationResourceAction(formData: FormData) {
  const user = await requireIntegrationAdmin();
  const providerKey = clean(formData.get("provider"), 40);
  const kind = clean(formData.get("kind"), 20);
  const resourceId = clean(formData.get("resource_id"), 100);
  const existing = await integrationRecord(providerKey, user.school_id);
  if (!existing) throw new Error("Integration not found.");
  const meta: IntegrationMeta = { ...parseMeta<IntegrationMeta>(existing.meta, {}) };
  meta.links = (meta.links || []).filter((link) => !(link.kind === kind && link.id === resourceId));
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  await logAudit(user.id, user.school_id, "integration.unlink", existing.id, { provider: providerKey, kind, resourceId });
  revalidatePath(`/integrations/${providerKey}`);
  redirect(`/integrations/${providerKey}?unlinked=1`);
}

