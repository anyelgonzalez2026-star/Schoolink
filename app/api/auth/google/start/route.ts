import { NextResponse } from "next/server";
import { pkcePair, oauthAuthorizeUrl, oauthCookieNames, safeNextPath } from "@/lib/oauth";
import { appOrigin } from "@/lib/origin";
import { googleProviderEnabled, supabaseAuthConfigured } from "@/lib/supabase-auth";

export const runtime = "nodejs";

function relativeRedirect(location: string) {
  return new NextResponse(null, { status: 307, headers: { Location: location } });
}

export async function GET(request: Request) {
  if (!supabaseAuthConfigured()) {
    return relativeRedirect(`/sign-in?${new URLSearchParams({ error: "Google sign-in is not configured on this deployment." })}`);
  }
  let origin: string;
  try {
    origin = await appOrigin();
  } catch {
    return relativeRedirect(`/sign-in?${new URLSearchParams({ error: "Google sign-in cannot start because the application origin is not configured. Open Schoolink from its official or preview address and try again." })}`);
  }
  let providerReady = false;
  try {
    providerReady = await googleProviderEnabled();
  } catch {
    providerReady = false;
  }
  if (!providerReady) {
    return relativeRedirect(`/sign-in?${new URLSearchParams({ error: "Google sign-in is not enabled. Your school must add Google OAuth credentials in Supabase." })}`);
  }
  const url = new URL(request.url);
  const next = safeNextPath(url.searchParams.get("next"), "");
  const { verifier, challenge } = pkcePair();
  const cookieNames = oauthCookieNames();
  let authorizeUrl: string;
  try {
    authorizeUrl = oauthAuthorizeUrl({ origin, challenge });
  } catch {
    return relativeRedirect(`/sign-in?${new URLSearchParams({ error: "Google sign-in is not configured on this deployment." })}`);
  }
  const response = NextResponse.redirect(authorizeUrl);
  response.cookies.set(cookieNames.pkce, verifier, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 600,
  });
  if (next) {
    response.cookies.set(cookieNames.next, next, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
  }
  return response;
}
