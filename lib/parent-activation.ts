import { createHash, randomBytes } from "node:crypto";
import { one, run, now, uid } from "./db";

export const ACTIVATION_APP = "parent_activation";
export const ACTIVATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function hashActivationToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

type ActivationRecord = {
  id: string;
  school_id: string;
  status: string;
  meta: string | null;
};

type ActivationMeta = {
  parent_user_id?: string;
  email?: string;
  token_hash?: string;
  expires_at?: string;
  used_at?: string | null;
  created_by?: string;
};

function parseMeta(raw: string | null): ActivationMeta {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" ? (value as ActivationMeta) : {};
  } catch {
    return {};
  }
}

export async function issueParentActivation(input: {
  parentId: string;
  schoolId: string;
  email: string;
  name: string;
  createdBy: string;
}): Promise<{ id: string; token: string; expiresAt: string }> {
  // One live link per parent account. Older links stop working immediately.
  await run(
    `UPDATE records SET status = 'revoked', updated_at = ?
     WHERE app = ? AND status = 'pending' AND meta::jsonb ->> 'parent_user_id' = ?`,
    now(), ACTIVATION_APP, input.parentId
  );
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MS).toISOString();
  const id = uid("pa_");
  const meta: ActivationMeta = {
    parent_user_id: input.parentId,
    email: input.email.toLowerCase(),
    token_hash: hashActivationToken(token),
    expires_at: expiresAt,
    used_at: null,
    created_by: input.createdBy,
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, input.schoolId, ACTIVATION_APP, input.createdBy, input.name, input.email.toLowerCase(), null,
    "pending", "private", JSON.stringify(meta), now(), now()
  );
  return { id, token, expiresAt };
}

export type ActivationResult =
  | {
      ok: true;
      recordId: string;
      parent: { id: string; name: string; email: string; school_id: string; school_name: string | null; status: string };
      expiresAt: string;
    }
  | { ok: false; reason: "invalid" | "used" | "expired" | "revoked" | "not_pending" };

export async function lookupParentActivation(raw: string): Promise<ActivationResult> {
  const token = String(raw || "").trim();
  if (token.length < 20 || token.length > 200) return { ok: false, reason: "invalid" };
  const record = await one<ActivationRecord>(
    `SELECT id, school_id, status, meta FROM records
     WHERE app = ? AND meta::jsonb ->> 'token_hash' = ? LIMIT 1`,
    ACTIVATION_APP, hashActivationToken(token)
  );
  if (!record) return { ok: false, reason: "invalid" };
  const meta = parseMeta(record.meta);
  if (record.status === "used" || meta.used_at) return { ok: false, reason: "used" };
  if (record.status === "revoked") return { ok: false, reason: "revoked" };
  if (record.status !== "pending") return { ok: false, reason: "invalid" };
  if (!meta.expires_at || Date.parse(meta.expires_at) <= Date.now()) return { ok: false, reason: "expired" };
  const parentId = String(meta.parent_user_id || "");
  if (!parentId) return { ok: false, reason: "invalid" };
  const parent = await one<{ id: string; name: string; email: string; school_id: string; school_name: string | null; status: string; auth_user_id: string | null }>(
    `SELECT u.id, u.name, u.email, u.school_id, u.status, u.auth_user_id, s.name AS school_name
     FROM users u LEFT JOIN schools s ON s.id = u.school_id
     WHERE u.id = ? AND u.role = 'parent' AND u.school_id = ?`,
    parentId, record.school_id
  );
  if (!parent) return { ok: false, reason: "invalid" };
  if (String(parent.email).toLowerCase() !== String(meta.email || "").toLowerCase()) return { ok: false, reason: "invalid" };
  if (parent.auth_user_id) return { ok: false, reason: "used" };
  if (!["pending", "active"].includes(parent.status)) return { ok: false, reason: "not_pending" };
  return {
    ok: true,
    recordId: record.id,
    parent: {
      id: parent.id,
      name: parent.name,
      email: parent.email,
      school_id: parent.school_id,
      school_name: parent.school_name,
      status: parent.status,
    },
    expiresAt: meta.expires_at,
  };
}

export async function completeParentActivation(input: {
  recordId: string;
  parentId: string;
  schoolId: string;
  name: string;
  authUserId: string;
}): Promise<boolean> {
  const updated = await run(
    `UPDATE users SET auth_user_id = ?, status = 'active', name = ?, verified_at = ?, password_hash = 'supabase-auth'
     WHERE id = ? AND role = 'parent' AND school_id = ? AND auth_user_id IS NULL AND status IN ('pending', 'active')`,
    input.authUserId, input.name, now(), input.parentId, input.schoolId
  );
  if (updated.changes === 0) return false;
  await run(
    `UPDATE records SET status = 'used', meta = jsonb_set(COALESCE(meta::jsonb, '{}'::jsonb), '{used_at}', to_jsonb(?::text)), updated_at = ?
     WHERE id = ? AND app = ? AND status = 'pending'`,
    now(), now(), input.recordId, ACTIVATION_APP
  );
  return true;
}
