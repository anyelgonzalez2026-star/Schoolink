"use server";

import { cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  CONNECTOR_CADENCES,
  CONNECTOR_SCOPES,
  connectorLabels,
  connectorShared,
  connectorTopic,
  isConnectorAdmin,
  parseConnectorMeta,
  type ConnectorCadence,
  type ConnectorRow,
} from "@/lib/integration-connectors";

const APP = "integration_connector";

const clean = (value: unknown, max = 300) => cleanText(value, max);

function fail(message: string, extra: Record<string, string> = {}): never {
  const params = new URLSearchParams({ error: message, ...extra });
  redirect(`/integrations/connectors?${params.toString()}`);
}

async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  if (!isConnectorAdmin(user.role)) throw new Error("Only a school administrator or IT administrator can manage connectors.");
  return user as SessionUser & { school_id: string };
}

async function loadRow(user: SessionUser & { school_id: string }, id: string): Promise<ConnectorRow> {
  const row = await one<ConnectorRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, APP, user.school_id
  );
  if (!row) throw new Error("Connector not found in your school.");
  return row;
}

function cleanScopes(values: unknown[]): string[] {
  const allowed = new Set<string>(CONNECTOR_SCOPES.map((scope) => scope.key));
  return [...new Set(values.map(String).filter((value) => allowed.has(value)))];
}

function cadenceFrom(value: unknown): ConnectorCadence {
  const raw = String(value ?? "");
  return (CONNECTOR_CADENCES as readonly string[]).includes(raw) ? (raw as ConnectorCadence) : "manual";
}

function secretReference(value: unknown): string {
  const raw = clean(value, 80);
  if (!raw) return "";
  if (!/^[A-Za-z0-9][A-Za-z0-9 _./:@-]{0,79}$/.test(raw) || /-----BEGIN/.test(raw)) {
    fail("Enter a secret reference name, not the secret value.");
  }
  return raw;
}

function topicKeyOrFail(value: unknown): string {
  const topic = connectorTopic(clean(value, 40));
  if (!topic) fail("Choose a valid connector category.");
  return topic.key;
}

function audit(user: SessionUser, schoolId: string, action: string, target: string, meta: Record<string, unknown>) {
  return logAudit(user.id, schoolId, action, target, meta);
}

export async function createConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const topicKey = topicKeyOrFail(formData.get("topic"));
  const topic = connectorTopic(topicKey)!;
  const name = clean(formData.get("name"), 160);
  if (!name) fail("Add a connector name.", { topic: topicKey });
  const scopes = cleanScopes(formData.getAll("scopes"));
  const cadence = cadenceFrom(formData.get("cadence"));
  const account = clean(formData.get("account"), 200);
  const secretRef = secretReference(formData.get("secret_ref"));
  const notes = clean(formData.get("notes"), 3000);
  const id = uid("intcon_");
  const meta = {
    topic: topic.key,
    provider: topic.provider,
    scope_keys: scopes,
    cadence,
    account,
    secret_ref: secretRef,
    labels: [],
    shared_with: [],
    created_by: user.id,
    created_by_name: user.name,
    updated_by: user.id,
    updated_by_name: user.name,
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.school_id, APP, user.id, name, account || null, notes || null,
    "draft", "school", JSON.stringify(meta), now(), now()
  );
  await audit(user, user.school_id, "integration.connector.create", id, { topic: topic.key, scopes });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&created=1`);
}

export async function editConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const row = await loadRow(user, clean(formData.get("connector_id"), 80));
  const meta = parseConnectorMeta(row.meta);
  const topic = connectorTopic(meta.topic);
  if (!topic) throw new Error("Connector topic is missing.");
  if (!topic.canEdit) fail("This connector type does not support editing.", { topic: topic.key });
  const name = clean(formData.get("name"), 160);
  if (!name) fail("Add a connector name.", { topic: topic.key, record: row.id });
  const next = {
    ...meta,
    scope_keys: cleanScopes(formData.getAll("scopes")),
    cadence: cadenceFrom(formData.get("cadence")),
    account: clean(formData.get("account"), 200),
    secret_ref: secretReference(formData.get("secret_ref")),
    updated_by: user.id,
    updated_by_name: user.name,
    updated_at: now(),
  };
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    name, next.account || null, clean(formData.get("notes"), 3000) || null, JSON.stringify(next), now(), row.id, user.school_id
  );
  await audit(user, user.school_id, "integration.connector.edit", row.id, { topic: topic.key });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&record=${row.id}&saved=1`);
}

export async function organizeConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const row = await loadRow(user, clean(formData.get("connector_id"), 80));
  const meta = parseConnectorMeta(row.meta);
  const topic = connectorTopic(meta.topic);
  if (!topic) throw new Error("Connector topic is missing.");
  const mode = clean(formData.get("mode"), 20);
  const pinned = formData.get("pinned") === "on" || formData.get("pinned") === "true";
  const labels = connectorLabels({ labels: clean(formData.get("labels"), 300).split(",") });
  let status = row.status;
  if (mode === "archive") status = "archived";
  if (mode === "restore") status = "draft";
  const next = {
    ...meta,
    pinned,
    labels,
    ...(status === "archived" ? { archived_at: now() } : {}),
    ...(mode === "restore" ? { archived_at: "" } : {}),
    updated_by: user.id,
    updated_by_name: user.name,
  };
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", status, JSON.stringify(next), now(), row.id, user.school_id);
  await audit(user, user.school_id, "integration.connector.organize", row.id, { pinned, labels, action: mode || "update" });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&record=${row.id}&organized=1`);
}

export async function shareConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const row = await loadRow(user, clean(formData.get("connector_id"), 80));
  const meta = parseConnectorMeta(row.meta);
  const topic = connectorTopic(meta.topic);
  if (!topic) throw new Error("Connector topic is missing.");
  const targetId = clean(formData.get("target_user_id"), 80);
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    targetId, user.school_id
  );
  if (!target) fail("Choose an active staff member in your school.", { topic: topic.key, record: row.id });
  const shared = connectorShared(meta);
  if (!shared.includes(target.id)) shared.push(target.id);
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, shared_with: shared, updated_by: user.id, updated_by_name: user.name }), now(), row.id, user.school_id
  );
  await notify([target.id], {
    category: "integrations",
    title: "Connector shared",
    body: `${user.name} shared the ${row.title} connector with you.`,
    link: `/integrations/connectors?topic=${topic.key}&record=${row.id}`,
    priority: "normal",
  });
  await audit(user, user.school_id, "integration.connector.share", row.id, { target: target.id });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&record=${row.id}&shared=1`);
}

export async function notifyConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const row = await loadRow(user, clean(formData.get("connector_id"), 80));
  const meta = parseConnectorMeta(row.meta);
  const topic = connectorTopic(meta.topic);
  if (!topic) throw new Error("Connector topic is missing.");
  const recipients = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') AND id <> ?",
    user.school_id, user.id
  );
  await notify(recipients.map((staff) => staff.id), {
    category: "integrations",
    title: "Connector status reminder",
    body: `${row.title} is ${row.status}. Review the connector before the next sync window.`,
    link: `/integrations/connectors?topic=${topic.key}&record=${row.id}`,
    priority: "normal",
  });
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, notified_at: now(), updated_by: user.id, updated_by_name: user.name }), now(), row.id, user.school_id
  );
  await audit(user, user.school_id, "integration.connector.notify", row.id, { recipients: recipients.length });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&record=${row.id}&notified=1`);
}

export async function reviewConnectorAction(formData: FormData) {
  const user = await requireAdmin();
  const row = await loadRow(user, clean(formData.get("connector_id"), 80));
  const meta = parseConnectorMeta(row.meta);
  const topic = connectorTopic(meta.topic);
  if (!topic) throw new Error("Connector topic is missing.");
  if (!topic.canReview) fail("This connector type does not use reviews.", { topic: topic.key, record: row.id });
  const decision = clean(formData.get("decision"), 30);
  if (decision !== "approved" && decision !== "changes_requested") fail("Choose a review decision.", { topic: topic.key, record: row.id });
  const note = clean(formData.get("review_note"), 1200);
  if (note.length < 3) fail("Add a review note.", { topic: topic.key, record: row.id });
  const review = { status: decision, note, by: user.id, by_name: user.name, at: now() };
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    JSON.stringify({ ...meta, review, updated_by: user.id, updated_by_name: user.name }), now(), row.id, user.school_id
  );
  await audit(user, user.school_id, "integration.connector.review", row.id, { decision, note });
  revalidatePath("/integrations/connectors");
  redirect(`/integrations/connectors?topic=${topic.key}&record=${row.id}&reviewed=1`);
}
