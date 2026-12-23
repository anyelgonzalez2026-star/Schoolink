/**
 * Supabase Auth (GoTrue) server client.
 * Identity, password verification and OAuth codes live in Supabase Auth.
 * Schoolink keeps its own short server-side session after verification.
 */

export type GoTrueUser = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
};

type AuthResult<T> = { data?: T; error?: string; status?: number };

export function supabaseUrl(): string {
  return process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
}

export function anonKey(): string {
  return process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
}

function serviceKey(): string {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}

export function supabaseAuthConfigured(): boolean {
  return !!(supabaseUrl() && anonKey() && serviceKey());
}

export async function googleProviderEnabled(): Promise<boolean> {
  if (!supabaseUrl() || !anonKey()) return false;
  try {
    const res = await fetch(`${supabaseUrl()}/auth/v1/settings`, {
      headers: { apikey: anonKey() },
      cache: "no-store",
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { external?: { google?: boolean } };
    return body.external?.google === true;
  } catch {
    return false;
  }
}

function readError(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const message = b.msg || b.error_description || b.message || b.error;
    if (typeof message === "string" && message.trim()) return message;
  }
  return `Supabase Auth request failed (${status}).`;
}

async function authFetch<T>(path: string, init: RequestInit & { key?: string }): Promise<AuthResult<T>> {
  const key = init.key || anonKey();
  try {
    const res = await fetch(`${supabaseUrl()}/auth/v1${path}`, {
      ...init,
      headers: {
        apikey: key,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      cache: "no-store",
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) return { error: readError(body, res.status), status: res.status };
    return { data: body as T, status: res.status };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Supabase Auth is unreachable." };
  }
}

export type PasswordSession = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: GoTrueUser;
};

export async function signInWithPassword(email: string, password: string): Promise<AuthResult<PasswordSession>> {
  return authFetch<PasswordSession>("/token?grant_type=password", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export type SignupResult = { user: GoTrueUser; hasSession: boolean };

/**
 * Creates an email/password identity through the public Supabase Auth sign-up
 * endpoint so the project's email-confirmation setting is enforced. When email
 * confirmation is required, GoTrue returns the user without a session and sends
 * the confirmation message. The confirmation link returns through /auth/callback.
 */
export async function signUpWithPassword(input: {
  email: string;
  password: string;
  name: string;
  metadata?: Record<string, unknown>;
  codeChallenge?: string;
  redirectTo?: string;
}): Promise<AuthResult<SignupResult>> {
  const query = new URLSearchParams();
  if (input.redirectTo) query.set("redirect_to", input.redirectTo);
  const path = `/signup${query.toString() ? `?${query.toString()}` : ""}`;
  const body: Record<string, unknown> = {
    email: input.email,
    password: input.password,
    data: { name: input.name, ...(input.metadata || {}) },
  };
  if (input.codeChallenge) {
    body.code_challenge = input.codeChallenge;
    body.code_challenge_method = "s256";
  }
  const result = await authFetch<Record<string, unknown>>(path, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (result.error || !result.data) return { error: result.error || "Supabase Auth could not create the account.", status: result.status };
  const raw = result.data;
  const nestedUser = raw.user && typeof raw.user === "object" ? (raw.user as GoTrueUser) : null;
  const user = nestedUser || (typeof raw.id === "string" ? (raw as unknown as GoTrueUser) : null);
  if (!user?.id) return { error: "Supabase Auth did not return a user.", status: result.status };
  const identities = (user as unknown as { identities?: unknown[] }).identities;
  if (Array.isArray(identities) && identities.length === 0 && !nestedUser) {
    return { error: "An account with this email already exists" };
  }
  const session = raw.session as { access_token?: string } | undefined;
  const hasSession = typeof raw.access_token === "string" || typeof session?.access_token === "string";
  return { data: { user, hasSession }, status: result.status };
}

export async function resendSignupEmail(email: string, redirectTo?: string): Promise<AuthResult<unknown>> {
  const query = new URLSearchParams();
  if (redirectTo) query.set("redirect_to", redirectTo);
  return authFetch<unknown>(`/resend${query.toString() ? `?${query.toString()}` : ""}`, {
    method: "POST",
    body: JSON.stringify({ type: "signup", email }),
  });
}

export async function exchangePkce(authCode: string, codeVerifier: string): Promise<AuthResult<PasswordSession>> {
  return authFetch<PasswordSession>("/token?grant_type=pkce", {
    method: "POST",
    body: JSON.stringify({ auth_code: authCode, code_verifier: codeVerifier }),
  });
}

export async function getAuthUser(accessToken: string): Promise<AuthResult<GoTrueUser>> {
  return authFetch<GoTrueUser>("/user", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function adminGetUser(authUserId: string): Promise<AuthResult<GoTrueUser>> {
  return authFetch<GoTrueUser>(`/admin/users/${encodeURIComponent(authUserId)}`, {
    key: serviceKey(),
    headers: { Authorization: `Bearer ${serviceKey()}` },
  });
}

export async function adminCreateUser(input: {
  email: string;
  password: string;
  name: string;
  metadata?: Record<string, unknown>;
}): Promise<AuthResult<GoTrueUser>> {
  return authFetch<GoTrueUser>("/admin/users", {
    method: "POST",
    key: serviceKey(),
    headers: { Authorization: `Bearer ${serviceKey()}` },
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { name: input.name, ...(input.metadata || {}) },
    }),
  });
}

export async function adminSetPassword(authUserId: string, password: string): Promise<AuthResult<GoTrueUser>> {
  return authFetch<GoTrueUser>(`/admin/users/${encodeURIComponent(authUserId)}`, {
    method: "PUT",
    key: serviceKey(),
    headers: { Authorization: `Bearer ${serviceKey()}` },
    body: JSON.stringify({ password }),
  });
}

export async function adminDeleteUser(authUserId: string): Promise<AuthResult<unknown>> {
  return authFetch<unknown>(`/admin/users/${encodeURIComponent(authUserId)}`, {
    method: "DELETE",
    key: serviceKey(),
    headers: { Authorization: `Bearer ${serviceKey()}` },
  });
}

export async function adminUpdateMetadata(
  authUserId: string,
  metadata: Record<string, unknown>
): Promise<AuthResult<GoTrueUser>> {
  return authFetch<GoTrueUser>(`/admin/users/${encodeURIComponent(authUserId)}`, {
    method: "PUT",
    key: serviceKey(),
    headers: { Authorization: `Bearer ${serviceKey()}` },
    body: JSON.stringify({ user_metadata: metadata }),
  });
}
