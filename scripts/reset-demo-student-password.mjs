/**
 * Resets the password for the preview-only demo student account.
 * The new password is generated in memory, printed once, and never written to a file.
 *
 * Usage: node --env-file=.env.local scripts/reset-demo-student-password.mjs
 */
import pg from "pg";
import { randomBytes } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DEMO_EMAIL = "demo.student@preview.schoolink.test";
const DEMO_USER_ID = "u-preview-demo-student";
const PREVIEW_URL = "https://schoolink-6chugc-preview.freebuff.site";

if (!DATABASE_URL || !SUPABASE_URL || !SERVICE_KEY) {
  console.error("DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(2);
}

async function authAdmin(path, init = {}) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
    cache: "no-store",
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const detail = body && typeof body === "object" ? (body.msg || body.message || body.error_description || body.error) : text;
    throw new Error(`Supabase Auth ${res.status}: ${String(detail || "request failed").slice(0, 240)}`);
  }
  return body;
}

async function findAuthUserByEmail(email) {
  for (let page = 1; page <= 20; page++) {
    const body = await authAdmin(`/admin/users?page=${page}&per_page=1000`, { method: "GET" });
    const users = Array.isArray(body) ? body : body?.users || [];
    const match = users.find((u) => String(u.email || "").toLowerCase() === email);
    if (match) return match;
    if (users.length < 1000) break;
  }
  return null;
}

const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });

try {
  const profile = (await pool.query("SELECT id, auth_user_id, preview_only FROM users WHERE id = $1 AND lower(email) = $2", [DEMO_USER_ID, DEMO_EMAIL])).rows[0];
  if (!profile || profile.preview_only !== true) {
    throw new Error("The preview demo student profile does not exist or is not marked preview_only.");
  }
  const authUser = await findAuthUserByEmail(DEMO_EMAIL);
  if (!authUser?.id) throw new Error("The demo student Supabase Auth identity was not found.");

  const password = `SkDemo!${randomBytes(8).toString("base64url")}9`;
  await authAdmin(`/admin/users/${encodeURIComponent(authUser.id)}`, {
    method: "PUT",
    body: JSON.stringify({ password }),
  });
  const deleted = await pool.query("DELETE FROM sessions WHERE user_id = $1", [DEMO_USER_ID]);
  console.log(JSON.stringify({
    ok: true,
    email: DEMO_EMAIL,
    new_password: password,
    preview_sign_in_url: `${PREVIEW_URL}/sign-in`,
    signed_out_existing_sessions: deleted.rowCount,
    note: "The new password is shown once. It is not stored in any file.",
  }, null, 2));
} catch (error) {
  console.error("Password reset failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
