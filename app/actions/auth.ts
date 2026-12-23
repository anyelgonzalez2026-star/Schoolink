"use server";

import { redirect } from "next/navigation";
import { headers, cookies } from "next/headers";
import { one, run, uid } from "@/lib/db";
import { createSession, clearSession, logAudit, ROLES, type Role } from "@/lib/auth";
import {
  signInWithPassword,
  signUpWithPassword,
  resendSignupEmail,
  adminDeleteUser,
  adminGetUser,
  supabaseAuthConfigured,
} from "@/lib/supabase-auth";
import { pkcePair, signOnboarding, oauthAuthorizeUrl, oauthCookieNames, verifyOAuthIdentity, safeNextPath } from "@/lib/oauth";
import { appOrigin } from "@/lib/origin";
import {
  PRIVILEGED_ROLES,
  resolveInvite,
  insertProfile,
  afterProfileCreated,
  type MembershipStatus,
} from "@/lib/onboarding";
import { isPreviewHost } from "@/lib/preview";

const attempts = new Map<string, { count: number; first: number }>();

function rateLimited(key: string): boolean {
  const rec = attempts.get(key);
  const nowMs = Date.now();
  if (!rec || nowMs - rec.first > 5 * 60 * 1000) {
    attempts.set(key, { count: 1, first: nowMs });
    return false;
  }
  rec.count += 1;
  return rec.count > 8;
}

type AuthProfile = {
  id: string;
  auth_user_id: string | null;
  status: string;
  role: string;
  email: string;
  school_id: string | null;
  membership_status: string;
  preview_only: boolean;
};

export async function signInAction(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  const next = String(formData.get("next") || "/dashboard");
  if (!email || !password) redirect("/sign-in?error=Enter+your+email+and+password");
  if (rateLimited(email)) redirect("/sign-in?error=Too+many+attempts.+Wait+5+minutes+and+try+again");
  if (!supabaseAuthConfigured()) redirect("/sign-in?error=Sign-in+is+not+configured+on+this+deployment");

  // Supabase Auth (GoTrue) verifies the password. Schoolink never stores it.
  const auth = await signInWithPassword(email, password);
  if (auth.error || !auth.data?.user) {
    if (/confirm/i.test(auth.error || "")) {
      redirect(`/sign-in?error=Verify+your+email+address+before+signing+in.+Check+your+inbox+for+the+confirmation+link&email=${encodeURIComponent(email)}`);
    }
    redirect(`/sign-in?error=Email+or+password+is+incorrect&email=${encodeURIComponent(email)}`);
  }
  const authUser = auth.data.user;

  let user = await one<AuthProfile>(
    "SELECT id, auth_user_id, status, role, email, school_id, membership_status, preview_only FROM users WHERE auth_user_id = ?",
    authUser.id
  );
  if (!user) {
    user = await one<AuthProfile>(
      "SELECT id, auth_user_id, status, role, email, school_id, membership_status, preview_only FROM users WHERE lower(email) = ?",
      email
    );
  }
  if (!user) redirect(`/sign-in?error=No+Schoolink+profile+is+linked+to+this+account&email=${encodeURIComponent(email)}`);
  if (!user.auth_user_id) {
    if (!authUser.email_confirmed_at) {
      redirect(`/sign-in?error=Verify+your+email+before+linking+this+account&email=${encodeURIComponent(email)}`);
    }
    const linked = await run("UPDATE users SET auth_user_id = ? WHERE id = ? AND auth_user_id IS NULL", authUser.id, user.id);
    if (linked.changes === 0) {
      redirect(`/sign-in?error=This+account+was+linked+by+another+sign-in.+Try+again&email=${encodeURIComponent(email)}`);
    }
  }
  if (user.status === "suspended" || user.status === "disabled") {
    redirect(`/sign-in?error=This+account+is+suspended.+Contact+your+school+administrator&email=${encodeURIComponent(email)}`);
  }
  if (user.status === "pending") {
    // Accounts are active on registration. Any leftover legacy row becomes an active account.
    await run("UPDATE users SET status = 'active' WHERE id = ? AND status = 'pending'", user.id);
  }
  if (user.preview_only && !isPreviewHost((await headers()).get("host"))) {
    redirect(`/sign-in?error=This+testing+account+only+works+on+the+preview+site&email=${encodeURIComponent(email)}`);
  }

  const ua = (await headers()).get("user-agent") || undefined;
  await createSession(user.id, ua);
  attempts.delete(email);
  await run("UPDATE sessions SET user_agent = ? WHERE user_id = ? AND user_agent IS NULL", ua ?? null, user.id);
  await logAudit(user.id, user.school_id, "account.signin", user.id, { method: "password" });
  redirect(safeNextPath(next));
}

export async function signUpAction(formData: FormData) {
  const name = String(formData.get("name") || "").trim();
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const password = String(formData.get("password") || "");
  const role = String(formData.get("role") || "student") as Role;
  const schoolId = String(formData.get("school_id") || "").trim();
  const invite = String(formData.get("invite_code") || "").trim().toUpperCase();
  const phone = String(formData.get("phone") || "").trim();
  const gradeLevel = String(formData.get("grade_level") || "").trim();
  const subjects = String(formData.get("subjects") || "").trim();
  const gradesTaught = String(formData.get("grades_taught") || "").trim();
  const childEmail = String(formData.get("child_email") || "").trim().toLowerCase();

  if (!name || !email || !password) redirect("/sign-up?error=Complete+all+required+fields");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) redirect("/sign-up?error=Enter+a+valid+email+address");
  if (password.length < 8) redirect("/sign-up?error=Password+must+have+at+least+8+characters");
  if (!ROLES.includes(role)) redirect("/sign-up?error=Choose+a+valid+role");
  if (role === "district_admin") redirect("/sign-up?error=District+administrator+accounts+are+created+by+the+district");
  if (!supabaseAuthConfigured()) redirect("/sign-up?error=Account+creation+is+not+configured+on+this+deployment");
  if (await one("SELECT id FROM users WHERE lower(email) = ?", email)) {
    redirect("/sign-up?error=An+account+with+this+email+already+exists");
  }

  // A school is optional at registration. Membership is a separate step in onboarding.
  let school: { id: string; name: string } | null = null;
  if (schoolId) {
    school = (await one<{ id: string; name: string }>("SELECT id, name FROM schools WHERE id = ?", schoolId)) ?? null;
    if (!school) redirect("/sign-up?error=School+not+found");
  }
  const { ok: inviteOk, row: inviteRow } = school
    ? await resolveInvite(invite, school.id, role, email)
    : { ok: false, row: null };
  // Only a personal invite created by a school administrator verifies membership immediately.
  // Privileged roles always wait for school approval.
  const verified = !!school && !PRIVILEGED_ROLES.has(role) && inviteOk;
  const membershipStatus: MembershipStatus = verified ? "verified" : school ? "pending" : "unverified";
  const userId = uid("u_");

  let origin: string;
  try {
    origin = await appOrigin();
  } catch {
    redirect("/sign-up?error=This+site+cannot+start+email+verification+from+that+address");
  }
  const { verifier, challenge } = pkcePair();
  const jar = await cookies();
  const secure = process.env.NODE_ENV === "production";
  const nextTarget = verified ? "/dashboard" : "/onboarding?welcome=1";
  jar.set(oauthCookieNames().pkce, verifier, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 86400 });
  jar.set(oauthCookieNames().next, nextTarget, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 86400 });

  // Public sign-up honors the Supabase Auth email-confirmation setting.
  const created = await signUpWithPassword({
    email,
    password,
    name,
    metadata: { schoolink_user_id: userId, role },
    codeChallenge: challenge,
    redirectTo: `${origin}/auth/callback`,
  });
  if (created.error || !created.data?.user?.id) {
    jar.delete(oauthCookieNames().pkce);
    jar.delete(oauthCookieNames().next);
    const message = /already|exists|registered/i.test(created.error || "")
      ? "An account with this email already exists"
      : /rate limit/i.test(created.error || "")
        ? "Too many confirmation emails were sent recently. Wait a few minutes and try again. If this continues, the Schoolink operator must configure custom SMTP email delivery in Supabase."
        : created.error || "Supabase Auth could not create the account";
    redirect(`/sign-up?error=${encodeURIComponent(message)}`);
  }
  const authUserId = created.data.user.id;
  const hasSession = created.data.hasSession;

  const profileInput = {
    userId,
    authUserId,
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
    phone,
    gradeLevel,
    subjects,
    gradesTaught,
    childEmail,
  };
  try {
    await insertProfile(profileInput);
  } catch (error) {
    await adminDeleteUser(authUserId);
    jar.delete(oauthCookieNames().pkce);
    jar.delete(oauthCookieNames().next);
    const message = error instanceof Error ? error.message : "The account could not be created.";
    redirect(`/sign-up?error=${encodeURIComponent(message)}`);
  }

  await afterProfileCreated({ ...profileInput, inviteRow: inviteOk ? inviteRow : null });
  await logAudit(userId, verified ? school?.id ?? null : null, "account.create", userId, {
    role,
    invited: inviteOk,
    provider: "password",
    membership_status: membershipStatus,
  });

  if (hasSession) {
    await createSession(userId);
    redirect(verified ? "/dashboard" : "/onboarding?welcome=1");
  }
  redirect(`/sign-up/check-email?email=${encodeURIComponent(email)}&sent=1`);
}

export async function resendVerificationAction(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    redirect("/sign-up/check-email?error=Enter+a+valid+email+address");
  }
  if (!supabaseAuthConfigured()) redirect("/sign-up/check-email?error=Email+verification+is+not+configured");
  let origin = "";
  try {
    origin = await appOrigin();
  } catch {
    origin = "";
  }
  const resent = origin ? await resendSignupEmail(email, `${origin}/auth/callback`) : { error: "This site cannot send email from that address." };
  if (resent.error) {
    const message = /rate limit/i.test(resent.error)
      ? "Email delivery is rate-limited right now. Wait a few minutes and try again, or ask your Schoolink operator to configure custom SMTP."
      : "We could not send the confirmation email right now. Check the address and try again in a moment.";
    redirect(`/sign-up/check-email?email=${encodeURIComponent(email)}&error=${encodeURIComponent(message)}`);
  }
  redirect(`/sign-up/check-email?email=${encodeURIComponent(email)}&resent=1`);
}

/** Starts the Google OAuth flow through Supabase Auth from the sign-up form. */
export async function startGoogleOAuth(formData: FormData) {
  if (!supabaseAuthConfigured()) redirect("/sign-up?error=Google+sign-in+is+not+configured+on+this+deployment");
  const role = String(formData.get("role") || "student");
  const schoolId = String(formData.get("school_id") || "").trim();
  const invite = String(formData.get("invite_code") || "").trim().toUpperCase();
  const childEmail = String(formData.get("child_email") || "").trim().toLowerCase();
  if (!ROLES.includes(role as Role) || role === "district_admin") redirect("/sign-up?error=Choose+a+valid+role");
  if (schoolId) {
    const school = await one<{ id: string }>("SELECT id FROM schools WHERE id = ?", schoolId);
    if (!school) redirect("/sign-up?error=School+not+found");
  }

  const { verifier, challenge } = pkcePair();
  const jar = await cookies();
  const secure = process.env.NODE_ENV === "production";
  jar.set(oauthCookieNames().pkce, verifier, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 600 });
  jar.set(oauthCookieNames().onboarding, signOnboarding({ role, schoolId, invite, childEmail }), {
    httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 600,
  });
  let origin = "";
  try {
    origin = await appOrigin();
  } catch {
    redirect("/sign-in?error=This+site+cannot+start+Google+sign-in+from+that+address");
  }
  redirect(oauthAuthorizeUrl({ origin, challenge }));
}

/** Completes a Google identity that arrived with a signed identity cookie (legacy or profile step). */
export async function completeGoogleSignup(formData: FormData) {
  if (!supabaseAuthConfigured()) redirect("/sign-in?error=Sign-in+is+not+configured+on+this+deployment");
  const jar = await cookies();
  const identity = verifyOAuthIdentity(jar.get(oauthCookieNames().identity)?.value);
  if (!identity) redirect("/sign-in?error=Your+profile+step+expired.+Start+Google+sign-in+again");

  const role = String(formData.get("role") || "student") as Role;
  const schoolId = String(formData.get("school_id") || "").trim();
  const invite = String(formData.get("invite_code") || "").trim().toUpperCase();
  const childEmail = String(formData.get("child_email") || "").trim().toLowerCase();
  if (!ROLES.includes(role) || role === "district_admin") redirect("/sign-up/google?error=Choose+a+valid+school+role");

  // Re-check the identity with Supabase. The signed cookie alone is not enough.
  const auth = await adminGetUser(identity.authUserId);
  if (auth.error || !auth.data?.id) redirect("/sign-in?error=Your+Google+account+could+not+be+verified.+Start+again");
  if (!auth.data.email_confirmed_at) redirect("/sign-in?error=Google+did+not+verify+this+email+address");
  if ((auth.data.email || "").toLowerCase() !== identity.email) redirect("/sign-in?error=The+Google+identity+changed.+Start+again");

  let school: { id: string; name: string } | null = null;
  if (schoolId) {
    school = (await one<{ id: string; name: string }>("SELECT id, name FROM schools WHERE id = ?", schoolId)) ?? null;
    if (!school) redirect("/sign-up/google?error=School+not+found");
  }

  // A profile may already exist from a retry or a second tab.
  const existing = await one<AuthProfile>(
    "SELECT id, auth_user_id, status, role, email, school_id, membership_status, preview_only FROM users WHERE auth_user_id = ? OR lower(email) = ? LIMIT 1",
    identity.authUserId, identity.email
  );
  if (existing) {
    if (existing.auth_user_id && existing.auth_user_id !== identity.authUserId) {
      redirect("/sign-in?error=This+email+is+already+linked+to+another+identity");
    }
    if (!existing.auth_user_id) {
      await run("UPDATE users SET auth_user_id = ?, oauth_provider = 'google' WHERE id = ?", identity.authUserId, existing.id);
    }
    jar.delete(oauthCookieNames().identity);
    if (existing.status === "suspended" || existing.status === "disabled") redirect("/sign-in?error=This+account+is+suspended");
    if (existing.preview_only && !isPreviewHost((await headers()).get("host"))) {
      redirect("/sign-in?error=This+testing+account+only+works+on+the+preview+site");
    }
    await createSession(existing.id);
    redirect(existing.membership_status === "verified" ? "/dashboard" : "/onboarding");
  }

  if (await one("SELECT id FROM users WHERE lower(email) = ?", identity.email)) {
    redirect("/sign-in?error=An+account+with+this+email+already+exists");
  }

  const { ok: inviteOk, row: inviteRow } = school
    ? await resolveInvite(invite, school.id, role, identity.email)
    : { ok: false, row: null };
  const verified = !!school && !PRIVILEGED_ROLES.has(role) && inviteOk;
  const membershipStatus: MembershipStatus = verified ? "verified" : school ? "pending" : "unverified";
  const userId = uid("u_");
  const name = identity.name || identity.email.split("@")[0];
  const profileInput = {
    userId,
    authUserId: identity.authUserId,
    email: identity.email,
    name,
    role,
    schoolId: school?.id || "",
    schoolName: school?.name || "",
    active: verified,
    membershipStatus,
    requestedSchoolId: school && !verified ? school.id : null,
    requestedSchoolName: school && !verified ? school.name : null,
    inviteAttempted: invite,
    childEmail,
    oauthProvider: "google",
  };
  try {
    await insertProfile(profileInput);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The Schoolink profile could not be created.";
    redirect(`/sign-up/google?error=${encodeURIComponent(message)}`);
  }

  await afterProfileCreated({ ...profileInput, inviteRow: inviteOk ? inviteRow : null });
  await logAudit(userId, verified ? school?.id ?? null : null, "account.create", userId, {
    role,
    invited: inviteOk,
    provider: "google",
    membership_status: membershipStatus,
  });
  jar.delete(oauthCookieNames().identity);
  await createSession(userId);
  redirect(verified ? "/dashboard" : "/onboarding?welcome=1");
}

export async function signOutAction() {
  await clearSession();
  redirect("/sign-in");
}

export async function updatePreferences(formData: FormData) {
  const { requireUser } = await import("@/lib/auth");
  const user = await requireUser();
  const theme = String(formData.get("theme") || "light");
  const textSize = Math.min(140, Math.max(90, Number(formData.get("text_size") || 100)));
  const reduced = formData.get("reduced_motion") ? 1 : 0;
  const locale = String(formData.get("locale") || "en");
  await run(
    "UPDATE users SET theme = ?, text_size = ?, reduced_motion = ?, locale = ? WHERE id = ?",
    theme === "dark" ? "dark" : "light", textSize, reduced, locale, user.id
  );
  redirect("/settings?saved=1");
}
