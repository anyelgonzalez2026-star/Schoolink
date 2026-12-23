/**
 * Exercises the Google onboarding pipeline and its membership boundaries.
 *
 * It creates disposable Supabase email identities, then mints the same signed
 * identity cookie that a Google OAuth exchange produces. This proves the
 * app-side onboarding, not a Google authorization. The Google redirect itself
 * is tested by scripts/oauth-test.mjs and must be completed by a real account
 * owner in a browser.
 *
 * New model: account creation and school membership are separate.
 *  - A new Google identity gets an active account with personal access.
 *  - Selecting a school creates a pending membership request (no school data).
 *  - Only a matching personal invite verifies a non-privileged role.
 *  - Privileged roles (admin, principal, IT) always wait for school approval.
 *
 * Usage: node --env-file=.env.local scripts/oauth-onboarding-test.mjs
 * Optional: SMOKE_BASE=https://schoolink-6chugc-preview.freebuff.site
 */
import { createHmac, randomBytes } from "node:crypto";
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SCHOOLINK_SECRET = process.env.SCHOOLINK_SECRET || "";

if (!process.env.DATABASE_URL || !SUPABASE_URL || !SERVICE_KEY || !SCHOOLINK_SECRET) {
  console.error("DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and SCHOOLINK_SECRET are required.");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const tag = randomBytes(4).toString("hex");
const createdAuthIds = [];
const createdUserIds = [];
const createdInviteIds = [];
const createdSessionTokens = [];

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function b64(value) {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function identityToken(authUserId, email, name) {
  const payload = b64(JSON.stringify({ authUserId, email, name, provider: "google", issuedAt: Date.now() }));
  const signature = b64(createHmac("sha256", SCHOOLINK_SECRET).update(`identity.${payload}`).digest());
  return `${payload}.${signature}`;
}

async function createIdentity(label) {
  const email = `oauth-${label}-${tag}@schoolink.app`;
  const name = `OAuth ${label} ${tag}`;
  const password = `Audit-${randomBytes(12).toString("base64url")}!`;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { name } }),
  });
  const body = await res.json();
  if (!res.ok || !body.id) throw new Error(`Could not create test identity: ${body.msg || res.status}`);
  createdAuthIds.push(body.id);
  return { authUserId: body.id, email, name };
}

function actionFrom(html) {
  const match = html.match(/\$ACTION_ID_[a-f0-9]+/);
  if (!match) throw new Error("Server action was not rendered");
  return match[0];
}

async function submitOnboarding(identity, fields) {
  const token = identityToken(identity.authUserId, identity.email, identity.name);
  const cookie = `schoolink_oauth_identity=${token}`;
  const page = await fetch(`${BASE}/sign-up/google`, { headers: { Cookie: cookie }, redirect: "manual" });
  if (page.status !== 200) throw new Error(`Onboarding page returned ${page.status}`);
  const action = actionFrom(await page.text());
  const fd = new FormData();
  fd.append(action, "");
  for (const [key, value] of Object.entries(fields)) fd.append(key, value ?? "");
  const res = await fetch(`${BASE}/sign-up/google`, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE, Cookie: cookie },
  });
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const sessionCookie = cookies.find((c) => c.startsWith("schoolink_session=")) || "";
  const sessionToken = sessionCookie.split(";")[0].split("=")[1] || "";
  if (sessionToken) createdSessionTokens.push(sessionToken);
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    cookies,
    sessionCookie,
  };
}

async function signInWithNext(next) {
  const page = await fetch(`${BASE}/sign-in`);
  const action = actionFrom(await page.text());
  const fd = new FormData();
  fd.append(action, "");
  fd.append("email", "teacher@schoolink.app");
  fd.append("password", "Schoolink1!");
  fd.append("next", next);
  const res = await fetch(`${BASE}/sign-in`, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE },
  });
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    cookie: res.headers.getSetCookie ? res.headers.getSetCookie() : [],
  };
}

const school =
  (await pool.query("SELECT id, name FROM schools WHERE id = 's-northfield' AND verified = 1")).rows[0] ||
  (await pool.query("SELECT id, name FROM schools WHERE verified = 1 AND id <> 's-preview-demo' ORDER BY id LIMIT 1")).rows[0];
const child = (await pool.query(
  "SELECT id, name, email FROM users WHERE school_id = $1 AND role = 'student' AND status = 'active' AND membership_status = 'verified' ORDER BY name LIMIT 1",
  [school.id]
)).rows[0];
const sampleClass = (await pool.query("SELECT name FROM classes WHERE school_id = $1 ORDER BY name LIMIT 1", [school.id])).rows[0];
if (!school || !child) throw new Error("A verified school and an active verified student are required for this test.");

const createdInviteIdsLocal = [];
async function invite(role, email) {
  const id = `inv_oauth_${tag}_${role}`;
  const code = `OA-${tag.slice(0, 3)}-${role.slice(0, 2)}`.toUpperCase();
  await pool.query(
    "INSERT INTO invites (id, school_id, email, role, code, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [id, school.id, email, role, code, "u-admin", new Date().toISOString()]
  );
  createdInviteIdsLocal.push(id);
  createdInviteIds.push(id);
  return code;
}

try {
  // 1. A new Google identity gets an active account. Selecting a school opens a pending request, not membership.
  const student = await createIdentity("student");
  createdUserIds.push(student.email);
  const studentResult = await submitOnboarding(student, {
    role: "student",
    school_id: school.id,
    invite_code: "",
    child_email: "",
  });
  const studentProfile = (
    await pool.query(
      "SELECT id, status, role, school_id, membership_status, requested_school_id, requested_school_name, onboarded_at, oauth_provider, auth_user_id FROM users WHERE auth_user_id = $1",
      [student.authUserId]
    )
  ).rows[0];
  if (studentProfile) {
    createdUserIds.push(studentProfile.id);
    const membership = (
      await pool.query(
        "SELECT school_id, status FROM verification_requests WHERE user_id = $1 AND type = 'school_membership' ORDER BY created_at DESC LIMIT 1",
        [studentProfile.id]
      )
    ).rows[0];
    check("New Google identity gets an active account without an invite", studentProfile.status === "active" && studentProfile.role === "student", `${studentProfile.status}/${studentProfile.role}`);
    check("Selecting a school makes membership pending, not verified", studentProfile.membership_status === "pending" && studentProfile.school_id === null && studentProfile.requested_school_id === school.id, `${studentProfile.membership_status}/${studentProfile.school_id}/${studentProfile.requested_school_id}`);
    check("Google identity is linked by auth_user_id", studentProfile.auth_user_id === student.authUserId && studentProfile.oauth_provider === "google");
    check("Pending membership creates a school membership request", membership?.status === "pending" && membership?.school_id === school.id, `${membership?.status}/${membership?.school_id}`);
    const sessions = await pool.query("SELECT count(*)::int AS n FROM sessions WHERE user_id = $1", [studentProfile.id]);
    check("Active account receives a Schoolink session", sessions.rows[0].n >= 1 && /schoolink_session=/.test(studentResult.sessionCookie), `${studentResult.status} ${sessions.rows[0].n}`);
    check("New account with pending membership lands on onboarding", studentResult.status === 303 && studentResult.location === "/onboarding?welcome=1", `${studentResult.status} ${studentResult.location}`);
    const cookie = studentResult.sessionCookie.split(";")[0];
    const onboarding = await fetch(`${BASE}/onboarding`, { headers: { Cookie: cookie }, redirect: "manual" });
    const onboardingHtml = await onboarding.text();
    check("Onboarding opens for the pending account with welcome guidance", onboarding.status === 200 && onboardingHtml.includes("Membership pending") && onboardingHtml.includes("What works right now"), String(onboarding.status));
    const dashboard = await fetch(`${BASE}/dashboard`, { headers: { Cookie: cookie }, redirect: "manual" });
    const dashboardHtml = await dashboard.text();
    check("Pending account opens the personal dashboard", dashboard.status === 200 && dashboardHtml.includes("Personal account") && dashboardHtml.includes("School workspace opens after verification"), `${dashboard.status}`);
    check("Pending dashboard shows no private school class records", !sampleClass?.name || !dashboardHtml.includes(sampleClass.name), sampleClass?.name || "no class");
    for (const path of ["/classroom", "/assignments", "/directory", "/reports", "/admin"]) {
      const blocked = await fetch(`${BASE}${path}`, { headers: { Cookie: cookie }, redirect: "manual" });
      check(`Pending account is blocked from ${path}`, blocked.status === 307 && blocked.headers.get("location") === "/onboarding?school=required", `${blocked.status} ${blocked.headers.get("location")}`);
    }
    const settings = await fetch(`${BASE}/settings`, { headers: { Cookie: cookie }, redirect: "manual" });
    const settingsHtml = await settings.text();
    check("Pending account can open settings and sees real membership status", settings.status === 200 && settingsHtml.includes("Pending school approval"), String(settings.status));
    const study = await fetch(`${BASE}/study`, { headers: { Cookie: cookie }, redirect: "manual" });
    check("Pending account can use a personal tool", study.status === 200, String(study.status));
  } else {
    check("New Google identity gets an active account without an invite", false, "No profile was created");
  }

  // 2. A personal invite verifies a parent membership, but the child link stays unverified.
  const parent = await createIdentity("parent");
  const parentInvite = await invite("parent", parent.email);
  const parentResult = await submitOnboarding(parent, {
    role: "parent",
    school_id: school.id,
    invite_code: parentInvite,
    child_email: child.email,
  });
  const parentProfile = (
    await pool.query("SELECT id, status, role, school_id, membership_status FROM users WHERE auth_user_id = $1", [parent.authUserId])
  ).rows[0];
  if (parentProfile) {
    createdUserIds.push(parentProfile.id);
    const link = (
      await pool.query("SELECT status FROM parent_links WHERE parent_id = $1 AND student_id = $2", [parentProfile.id, child.id])
    ).rows[0];
    check("Personal invite verifies a parent membership", parentProfile.status === "active" && parentProfile.role === "parent" && parentProfile.membership_status === "verified" && parentProfile.school_id === school.id, `${parentProfile.status}/${parentProfile.membership_status}/${parentProfile.school_id}`);
    check("Parent-child link still requires school verification", link?.status === "pending");
    check("Verified parent receives a Schoolink session", parentResult.status === 303 && /schoolink_session=/.test(parentResult.sessionCookie), `${parentResult.status}`);
    check("Verified parent is routed to the dashboard", parentResult.location === "/dashboard", parentResult.location);
    const childVisible = await pool.query("SELECT count(*)::int AS n FROM parent_links WHERE parent_id = $1 AND status = 'verified'", [parentProfile.id]);
    check("Unverified family link exposes no verified child", childVisible.rows[0].n === 0);
    const parentCookie = parentResult.sessionCookie.split(";")[0];
    const dashboard = await fetch(`${BASE}/dashboard`, { headers: { Cookie: parentCookie }, redirect: "manual" });
    const dashboardHtml = await dashboard.text();
    check("Parent session can open the dashboard", dashboard.status === 200, String(dashboard.status));
    check("Parent dashboard does not expose the unverified child name", !dashboardHtml.includes(child.name));
    const classroom = await fetch(`${BASE}/classroom`, { headers: { Cookie: parentCookie }, redirect: "manual" });
    check("Verified parent can enter the school workspace", classroom.status === 200, `${classroom.status} ${classroom.headers.get("location")}`);
    const familyNotice = await pool.query(
      "SELECT count(*)::int AS n FROM notifications WHERE user_id IN (SELECT id FROM users WHERE school_id = $1 AND role IN ('admin','principal') AND membership_status = 'verified') AND title = 'New family link request' AND body LIKE $2",
      [school.id, `%${parent.name}%`]
    );
    check("School administrators receive a family-link request", familyNotice.rows[0].n > 0);
  } else {
    check("Personal invite verifies a parent membership", false, "No parent profile was created");
  }

  // 3. A privileged role always waits for human approval, even with a valid personal invite.
  const admin = await createIdentity("admin");
  const adminInvite = await invite("admin", admin.email);
  const adminResult = await submitOnboarding(admin, {
    role: "admin",
    school_id: school.id,
    invite_code: adminInvite,
    child_email: "",
  });
  const adminProfile = (
    await pool.query("SELECT id, status, role, school_id, membership_status FROM users WHERE auth_user_id = $1", [admin.authUserId])
  ).rows[0];
  if (adminProfile) {
    createdUserIds.push(adminProfile.id);
    check("Administrator account is active but membership stays pending with an invite", adminProfile.status === "active" && adminProfile.role === "admin" && adminProfile.membership_status === "pending" && adminProfile.school_id === null, `${adminProfile.status}/${adminProfile.membership_status}/${adminProfile.school_id}`);
    check("Administrator receives onboarding, not a school session redirect", adminResult.status === 303 && adminResult.location === "/onboarding?welcome=1", `${adminResult.status} ${adminResult.location}`);
    const adminCookie = adminResult.sessionCookie.split(";")[0];
    const adminDashboard = await fetch(`${BASE}/dashboard`, { headers: { Cookie: adminCookie }, redirect: "manual" });
    check("Pending administrator can open the personal dashboard", adminDashboard.status === 200, String(adminDashboard.status));
    const adminPage = await fetch(`${BASE}/admin`, { headers: { Cookie: adminCookie }, redirect: "manual" });
    check("Administrator cannot open school administration before approval", adminPage.status === 307 && adminPage.headers.get("location") === "/onboarding?school=required", `${adminPage.status} ${adminPage.headers.get("location")}`);
  } else {
    check("Administrator account is active but membership stays pending with an invite", false, "No admin profile was created");
  }

  // 4. The identity cookie is not accepted by itself on the sign-in page.
  const noCookie = await fetch(`${BASE}/sign-up/google`, { redirect: "manual" });
  check("Onboarding page rejects a missing identity cookie", noCookie.status === 307 && (noCookie.headers.get("location") || "").includes("/sign-in?error="));

  // 5. A crafted next value cannot become an off-site redirect.
  const unsafeNext = await signInWithNext("//evil.example");
  const unsafeToken = (unsafeNext.cookie.find((c) => c.startsWith("schoolink_session=")) || "").split(";")[0].split("=")[1];
  if (unsafeToken) createdSessionTokens.push(unsafeToken);
  check("Unsafe next value is replaced with the dashboard", unsafeNext.status === 303 && unsafeNext.location === "/dashboard", `${unsafeNext.status} ${unsafeNext.location}`);

  const safeNext = await signInWithNext("/planner");
  const safeToken = (safeNext.cookie.find((c) => c.startsWith("schoolink_session=")) || "").split(";")[0].split("=")[1];
  if (safeToken) createdSessionTokens.push(safeToken);
  check("Safe relative next value is preserved", safeNext.status === 303 && safeNext.location === "/planner", `${safeNext.status} ${safeNext.location}`);
} finally {
  for (const token of createdSessionTokens) await pool.query("DELETE FROM sessions WHERE token = $1", [token]).catch(() => {});
  for (const userId of createdUserIds) {
    await pool.query("DELETE FROM sessions WHERE user_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM parent_links WHERE parent_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM verification_requests WHERE user_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM school_requests WHERE user_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM notifications WHERE user_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE actor_id = $1", [userId]).catch(() => {});
    await pool.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => {});
  }
  for (const inviteId of createdInviteIds) await pool.query("DELETE FROM invites WHERE id = $1", [inviteId]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title IN ('New school membership request','New family link request') AND body LIKE $1", [`%${tag}%`]).catch(() => {});
  for (const authId of createdAuthIds) {
    await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${authId}`, {
      method: "DELETE",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    }).catch(() => {});
  }
  await pool.end();
}

console.log(`\nOAuth onboarding suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
