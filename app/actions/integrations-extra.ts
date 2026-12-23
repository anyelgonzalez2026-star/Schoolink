"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { one, run, uid, now } from "@/lib/db";
import { requireUser, logAudit, type SessionUser } from "@/lib/auth";
import {
  INTEGRATION_PERMISSIONS,
  defaultPermissions,
  isIntegrationAdmin,
  parseMeta,
  providerByKey,
  type IntegrationMeta,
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

type ConsentMeta = IntegrationMeta & {
  consent_status?: "granted" | "revoked";
  consent_granted_at?: string;
  consent_granted_by?: string;
  consent_granted_by_name?: string;
  consent_revoked_at?: string;
  consent_revoked_by?: string;
  consent_revoked_by_name?: string;
  consent_revocation_reason?: string;
};

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function requireAdmin(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for integrations.");
  if (!isIntegrationAdmin(user.role)) throw new Error("Only a school administrator or IT administrator can change integration consent.");
  return user.school_id;
}

async function integrationRecord(provider: string, schoolId: string): Promise<RecordRow | undefined> {
  return one<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration' AND school_id = ? AND meta::jsonb ->> 'provider' = ? ORDER BY updated_at DESC LIMIT 1",
    schoolId, provider
  );
}

function checkedPermissions(formData: FormData, fallback: string[]): string[] {
  const selected = formData.getAll("permissions").map(String)
    .filter((value) => INTEGRATION_PERMISSIONS.some((permission) => permission.key === value));
  return selected.length ? [...new Set(selected)] : fallback;
}

/**
 * Grant or revoke school consent for an integration. Consent is stored on the
 * school record and every decision is appended to the audit log.
 */
export async function changeIntegrationConsentAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const providerKey = clean(formData.get("provider"), 40);
  const provider = providerByKey(providerKey);
  if (!provider) redirect("/integrations?error=Unknown+integration");
  const intent = clean(formData.get("intent"), 20);
  if (!["grant", "revoke", "save"].includes(intent)) throw new Error("Invalid consent action.");

  const existing = await integrationRecord(provider.key, schoolId);
  const current: ConsentMeta = parseMeta<ConsentMeta>(existing?.meta, {});
  const permissions = checkedPermissions(formData, current.permissions?.length ? current.permissions : defaultPermissions(provider));
  const notes = clean(formData.get("notes"), 1200);

  if (intent === "grant" && provider.availability === "blocked") {
    redirect(`/integrations/${provider.key}?error=${encodeURIComponent(provider.blocker || "This integration is blocked until credentials are supplied.")}`);
  }

  if (intent === "revoke") {
    if (!existing || !current.enabled) redirect(`/integrations/${provider.key}?consent=already-revoked`);
    const reason = clean(formData.get("reason"), 500) || "Consent revoked by a school administrator.";
    const meta: ConsentMeta = {
      ...current,
      enabled: false,
      permissions: current.permissions || permissions,
      consent_status: "revoked",
      consent_revoked_at: now(),
      consent_revoked_by: user.id,
      consent_revoked_by_name: user.name,
      consent_revocation_reason: reason,
    };
    await run("UPDATE records SET status = 'disabled', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), existing.id, schoolId);
    await logAudit(user.id, schoolId, "integration.consent.revoke", existing.id, {
      provider: provider.key, reason, permissions: meta.permissions || [],
    });
    revalidatePath("/integrations");
    revalidatePath(`/integrations/${provider.key}`);
    redirect(`/integrations/${provider.key}?consent=revoked`);
  }

  if (intent === "save" && !existing) {
    redirect(`/integrations/${provider.key}?error=Grant+consent+first`);
  }

  const granting = intent === "grant";
  const meta: ConsentMeta = {
    ...current,
    provider: provider.key,
    enabled: granting ? true : !!current.enabled,
    permissions,
    notes,
    blocker: provider.blocker || "",
    configured_by: user.id,
    configured_at: now(),
    ...(granting ? {
      consent_status: "granted",
      consent_granted_at: now(),
      consent_granted_by: user.id,
      consent_granted_by_name: user.name,
      consent_revoked_at: "",
      consent_revoked_by: "",
      consent_revoked_by_name: "",
      consent_revocation_reason: "",
    } : {}),
  };

  if (existing) {
    await run(
      "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      meta.enabled ? "connected" : "available", JSON.stringify(meta), now(), existing.id, schoolId
    );
    await logAudit(user.id, schoolId, granting ? "integration.consent.grant" : "integration.settings", existing.id, {
      provider: provider.key, enabled: meta.enabled, permissions,
    });
  } else {
    const id = uid("int_");
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, schoolId, "integration", user.id, provider.name, provider.category, provider.description,
      meta.enabled ? "connected" : "available", "school", JSON.stringify(meta), now(), now()
    );
    await logAudit(user.id, schoolId, "integration.consent.grant", id, {
      provider: provider.key, enabled: meta.enabled, permissions,
    });
  }

  revalidatePath("/integrations");
  revalidatePath(`/integrations/${provider.key}`);
  redirect(`/integrations/${provider.key}?consent=${granting ? "granted" : "saved"}`);
}
