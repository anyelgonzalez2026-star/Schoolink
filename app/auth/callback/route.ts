import { NextResponse } from "next/server";
import { cookies, headers } from "next/headers";
import { one, run } from "@/lib/db";
import { issueSession, SESSION_COOKIE, logAudit, ROLES, type Role } from "@/lib/auth";
import { exchangePkce, supabaseAuthConfigured } from "@/lib/supabase-auth";
import { oauthCookieNames, verifyOnboarding, safeNextPath } from "@/lib/oauth";
import { appOrigin } from "@/lib/origin";
import { isPreviewHost } from "@/lib/preview";
import {
  PRIVILEGED_ROLES,
  resolveInvite,
  insertProfile,
  afterProfileCreated,
  type MembershipStatus,
} from "@/lib/onboarding";

export const runtime = "nodejs";

type ProfileRow = {
  id: string;
  auth_user_id: string | null;
  status: string;
  role: string;
  school_id: string | null;
  membership_status: string;
  name: string;
  preview_only: boolean;
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  let origin = url.origin;
  try {
    origin = await appOrigin();
  } catch {
    origin = url.origin;
  }
  const jar = await cookies();
  const cookieNames = oauthCookieNames();

  const finish = (path: string) => {
    const response = NextResponse.redirect(new URL(path, origin));
    response.cookies.delete(cookieNames.pkce);
    response.cookies.delete(cookieNames.onboarding);
    response.cookies.delete(cookieNames.identity);
    response.cookies.delete(cookieNames.next);
    return response;
  };
  const fail = (message: string) =>
    finish(`/sign-in?error=${encodeURIComponent(message)}`);

  if (!supabaseAuthConfigured()) return fail("Supabase Auth is not configured on this deployment.");
  const providerError = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (providerError) return fail(providerError);
  const code = url.searchParams.get("code");
  const verifier = jar.get(cookieNames.pkce)?.value;
  if (!code || !verifier) return fail("Sign-in could not be completed. Start again.");

  const exchanged = await exchangePkce(code, verifier);
  if (exchanged.error || !exchanged.data?.user) {
    return fail(exchanged.error || "Supabase Auth rejected the sign-in.");
  }
  const authUser = exchanged.data.user;
  const email = (authUser.email || "").toLowerCase();
  if (!email) return fail("Your sign-in provider did not return an email address.");
  if (!authUser.email_confirmed_at) return fail("Verify your email address before signing in.");
  const ua = (await headers()).get("user-agent") || undefined;
  const provider = String(authUser.app_metadata?.provider || "email");

  let profile = await one<ProfileRow>(
    "SELECT id, auth_user_id, status, role, school_id, membership_status, name, preview_only FROM users WHERE auth_user_id = ?",
    authUser.id
  );

  // An existing Schoolink account with the same verified email keeps its role and school.
  if (!profile) {
    const existing = await one<ProfileRow>(
      "SELECT id, auth_user_id, status, role, school_id, membership_status, name, preview_only FROM users WHERE lower(email) = ?",
      email
    );
    if (existing) {
      if (existing.auth_user_id && existing.auth_user_id !== authUser.id) {
        return fail("This email is already linked to a different sign-in method. Contact your school administrator.");
      }
      if (!existing.auth_user_id) {
        await run(
          "UPDATE users SET auth_user_id = ?, oauth_provider = ? WHERE id = ? AND auth_user_id IS NULL",
          authUser.id,
          provider === "google" ? "google" : "email",
          existing.id
        );
      }
      profile = { ...existing, auth_user_id: existing.auth_user_id || authUser.id };
    }
  }

  const isNewAccount = !profile;

  if (!profile) {
    // A verified email confirmation must always match an account created at sign-up.
    if (provider !== "google") {
      return fail("No Schoolink account matches this email. Create an account first.");
    }
    const onboarding = verifyOnboarding(jar.get(cookieNames.onboarding)?.value);
    const role = onboarding?.role && ROLES.includes(onboarding.role as Role) && onboarding.role !== "district_admin"
      ? (onboarding.role as Role)
      : "student";
    let school: { id: string; name: string } | null = null;
    if (onboarding?.schoolId) {
      school = (await one<{ id: string; name: string }>("SELECT id, name FROM schools WHERE id = ?", onboarding.schoolId)) ?? null;
      if (!school) return fail("School not found.");
    }
    const invite = onboarding?.invite || "";
    const { ok: inviteOk, row: inviteRow } = school
      ? await resolveInvite(invite, school.id, role, email)
      : { ok: false, row: null };
    const verified = !!school && !PRIVILEGED_ROLES.has(role) && inviteOk;
    const membershipStatus: MembershipStatus = verified ? "verified" : school ? "pending" : "unverified";
    const metadata = authUser.user_metadata || {};
    const name = String(metadata.full_name || metadata.name || email.split("@")[0]).trim().slice(0, 120);
    const userId = `u_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

    const profileInput = {
      userId,
      authUserId: authUser.id,
      email,
      name,
      role,
      schoolId: school?.id || "",
      schoolName: school?.name || "",
      active: verified,
      membershipStatus,
      requestedSchoolId: school && !verified ? school.id : null,
      requestedSchoolName: school && !verified ? school.name : null,
      inviteAttempted: invite,
      childEmail: onboarding?.childEmail || "",
      oauthProvider: "google",
    };
    try {
      await insertProfile(profileInput);
    } catch (error) {
      return fail(error instanceof Error ? error.message : "The Schoolink profile could not be created.");
    }
    await afterProfileCreated({ ...profileInput, inviteRow: inviteOk ? inviteRow : null });
    await logAudit(userId, verified ? school?.id ?? null : null, "account.create", userId, {
      provider: "google",
      role,
      invited: inviteOk,
      membership_status: membershipStatus,
    });
    profile = {
      id: userId,
      auth_user_id: authUser.id,
      status: "active",
      role,
      school_id: verified ? school?.id ?? null : null,
      membership_status: membershipStatus,
      name,
      preview_only: false,
    };
  }

  if (profile.status === "suspended" || profile.status === "disabled") {
    return fail("This account is suspended. Contact your school administrator.");
  }
  if (profile.preview_only && !isPreviewHost((await headers()).get("host"))) {
    return fail("This testing account only works on the preview site.");
  }

  const session = await issueSession(profile.id, ua);
  const requested = jar.get(cookieNames.next)?.value;
  const verified = profile.membership_status === "verified" && (!!profile.school_id || profile.role === "district_admin");
  const fallback = verified ? "/dashboard" : "/onboarding?welcome=1";
  const destination = requested ? safeNextPath(requested, fallback) : fallback;
  const response = NextResponse.redirect(new URL(destination, origin));
  response.cookies.set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(session.expires),
  });
  response.cookies.delete(cookieNames.pkce);
  response.cookies.delete(cookieNames.onboarding);
  response.cookies.delete(cookieNames.identity);
  response.cookies.delete(cookieNames.next);
  await logAudit(profile.id, profile.school_id, "account.signin", profile.id, {
    method: provider === "google" ? "google" : "email",
    new_account: isNewAccount,
  });
  return response;
}

export const dynamic = "force-dynamic";
