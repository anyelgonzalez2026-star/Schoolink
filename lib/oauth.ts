import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { supabaseUrl } from "./supabase-auth";

const ONBOARDING_COOKIE = "schoolink_oauth_onboarding";
const PKCE_COOKIE = "schoolink_oauth_pkce";
const IDENTITY_COOKIE = "schoolink_oauth_identity";
const NEXT_COOKIE = "schoolink_oauth_next";

function secret(): string {
  const value = process.env.SCHOOLINK_SECRET;
  if (!value) throw new Error("SCHOOLINK_SECRET is not configured.");
  return value;
}

function base64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export type Onboarding = {
  role: string;
  schoolId: string;
  invite: string;
  childEmail: string;
};

export function signOnboarding(data: Onboarding): string {
  const payload = base64url(Buffer.from(JSON.stringify(data)));
  const signature = base64url(createHmac("sha256", secret()).update(payload).digest());
  return `${payload}.${signature}`;
}

export function verifyOnboarding(token: string | undefined): Onboarding | null {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = base64url(createHmac("sha256", secret()).update(payload).digest());
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return parsed as Onboarding;
  } catch {
    return null;
  }
}

export type OAuthIdentity = {
  authUserId: string;
  email: string;
  name: string;
  provider: "google";
  issuedAt: number;
};

/** A short-lived, signed proof of a completed Google exchange, before school membership is chosen. */
export function signOAuthIdentity(data: OAuthIdentity): string {
  const payload = base64url(Buffer.from(JSON.stringify(data)));
  const signature = base64url(createHmac("sha256", secret()).update(`identity.${payload}`).digest());
  return `${payload}.${signature}`;
}

export function verifyOAuthIdentity(token: string | undefined): OAuthIdentity | null {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = base64url(createHmac("sha256", secret()).update(`identity.${payload}`).digest());
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as OAuthIdentity;
    if (parsed.provider !== "google" || typeof parsed.authUserId !== "string" || typeof parsed.email !== "string") return null;
    if (!Number.isFinite(parsed.issuedAt) || Date.now() - parsed.issuedAt > 15 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Only a single-slash, same-origin path is accepted after sign-in. */
export function safeNextPath(value: string | null | undefined, fallback = "/dashboard"): string {
  if (!value) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\r\n]/.test(value)) return fallback;
  return value;
}

export function oauthAuthorizeUrl(input: { origin: string; challenge: string }): string {
  const callback = new URL("/auth/callback", input.origin);
  if (callback.origin !== new URL(input.origin).origin || !["http:", "https:"].includes(callback.protocol)) {
    throw new Error("The OAuth callback must stay on a valid application origin.");
  }
  const url = new URL(`${supabaseUrl()}/auth/v1/authorize`);
  url.searchParams.set("provider", "google");
  url.searchParams.set("redirect_to", callback.toString());
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "s256");
  return url.toString();
}

export function oauthCookieNames() {
  return { onboarding: ONBOARDING_COOKIE, pkce: PKCE_COOKIE, identity: IDENTITY_COOKIE, next: NEXT_COOKIE };
}
