/**
 * Live Google OAuth configuration and failure-path checks.
 * This suite does not ask for a Google password. A successful Google
 * authorization must be completed by the account owner in a real browser.
 *
 * Usage: SMOKE_BASE=https://schoolink-6chugc-preview.freebuff.site node --env-file=.env.local scripts/oauth-test.mjs
 */
const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const ORIGIN = (process.env.EXPECTED_ORIGIN || BASE).replace(/\/$/, "");
const HTTPS_BASE = BASE.startsWith("https://");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");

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

const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: "manual" });
const startLocation = start.headers.get("location") || "";
const startCookies = start.headers.getSetCookie ? start.headers.getSetCookie() : [];
const pkceCookie = startCookies.find((c) => c.startsWith("schoolink_oauth_pkce=")) || "";
check("Google start returns a redirect", start.status === 307, String(start.status));
check(
  "Google start uses Supabase Auth with provider=google",
  startLocation.startsWith(`${SUPABASE_URL}/auth/v1/authorize`) && startLocation.includes("provider=google"),
  startLocation.slice(0, 160)
);
check(
  "Google start requests PKCE S256",
  startLocation.includes("code_challenge=") &&
    /code_challenge=[A-Za-z0-9_-]{43,}/.test(startLocation) &&
    startLocation.includes("code_challenge_method=s256")
);
const redirectTo = new URL(startLocation).searchParams.get("redirect_to") || "";
check(
  "Redirect target is the public Schoolink callback",
  redirectTo === `${ORIGIN}/auth/callback`,
  redirectTo
);

const nextStart = await fetch(`${BASE}/api/auth/google/start?next=%2Fplanner`, { redirect: "manual" });
const nextLocation = nextStart.headers.get("location") || "";
const nextRedirectTo = new URL(nextLocation).searchParams.get("redirect_to") || "";
const nextCookies = nextStart.headers.getSetCookie ? nextStart.headers.getSetCookie() : [];
const nextCookie = nextCookies.find((c) => c.startsWith("schoolink_oauth_next=")) || "";
check(
  "Safe next path stays out of the allow-listed callback URL",
  nextStart.status === 307 && nextRedirectTo === `${ORIGIN}/auth/callback`,
  nextRedirectTo
);
check(
  "Safe next path uses a short-lived HttpOnly cookie",
  /schoolink_oauth_next=(?:%2F|\/)planner/i.test(nextCookie) && /HttpOnly/i.test(nextCookie) && /SameSite=Lax/i.test(nextCookie),
  nextCookie.slice(0, 120)
);
const unsafeStart = await fetch(`${BASE}/api/auth/google/start?next=%2F%2Fevil.example`, { redirect: "manual" });
const unsafeCookies = unsafeStart.headers.getSetCookie ? unsafeStart.headers.getSetCookie() : [];
check(
  "Unsafe next path is rejected before OAuth starts",
  unsafeStart.status === 307 && !unsafeCookies.some((c) => c.startsWith("schoolink_oauth_next=")),
  String(unsafeStart.status)
);
check(
  `PKCE verifier cookie is HttpOnly and SameSite=Lax${HTTPS_BASE ? " and Secure" : ""}`,
  /HttpOnly/i.test(pkceCookie) && /SameSite=Lax/i.test(pkceCookie) && (!HTTPS_BASE || /Secure/i.test(pkceCookie)),
  pkceCookie.slice(0, 100)
);

const authorize = await fetch(startLocation, { redirect: "manual" });
const authorizeLocation = authorize.headers.get("location") || "";
check(
  "Supabase forwards Google authorization to accounts.google.com",
  authorize.status >= 300 && authorize.status < 400 && authorizeLocation.startsWith("https://accounts.google.com/"),
  `${authorize.status} ${authorizeLocation.slice(0, 120)}`
);
const googleUrl = authorizeLocation ? new URL(authorizeLocation) : null;
check(
  "Google callback points at the Supabase project callback",
  googleUrl?.searchParams.get("redirect_uri") === `${SUPABASE_URL}/auth/v1/callback`,
  googleUrl?.searchParams.get("redirect_uri") || ""
);
check(
  "Google request uses the authorization-code flow",
  googleUrl?.searchParams.get("response_type") === "code" &&
    googleUrl?.searchParams.get("scope")?.includes("email") &&
    !!googleUrl?.searchParams.get("state") &&
    !!googleUrl?.searchParams.get("client_id")
);

let googlePage = null;
let googleHtml = "";
if (authorizeLocation) {
  googlePage = await fetch(authorizeLocation, { redirect: "follow" });
  googleHtml = await googlePage.text();
}
check(
  "Google sign-in page is reachable",
  googlePage?.status === 200 && googlePage.url.startsWith("https://accounts.google.com/") && /Google/i.test(googleHtml),
  googlePage ? `${googlePage.status} ${googlePage.url.slice(0, 100)}` : "no Google redirect"
);

const noCode = await fetch(`${BASE}/auth/callback`, { redirect: "manual" });
const noCodeLocation = noCode.headers.get("location") || "";
const noCodeCookies = noCode.headers.getSetCookie ? noCode.headers.getSetCookie() : [];
const noCodeUrl = noCodeLocation ? new URL(noCodeLocation, BASE) : null;
check(
  "Callback without a code fails safely on the public origin",
  noCode.status === 307 && noCodeUrl?.origin === ORIGIN && noCodeLocation.includes("/sign-in?error=") && !noCodeLocation.includes("schoolink_session"),
  `${noCode.status} ${noCodeLocation.slice(0, 160)}`
);
check(
  "Callback clears OAuth cookies on failure",
  noCodeCookies.some((c) => c.startsWith("schoolink_oauth_pkce=;")) &&
    noCodeCookies.some((c) => c.startsWith("schoolink_oauth_onboarding=;"))
);

const cancelled = await fetch(
  `${BASE}/auth/callback?error=access_denied&error_description=The+user+denied+the+request`,
  { redirect: "manual" }
);
const cancelledLocation = cancelled.headers.get("location") || "";
const cancelledUrl = cancelledLocation ? new URL(cancelledLocation, BASE) : null;
check(
  "Cancelled Google authorization returns to sign-in with a clear message",
  cancelled.status === 307 &&
    cancelledUrl?.origin === ORIGIN &&
    cancelledLocation.includes("The%20user%20denied%20the%20request") &&
    !cancelledLocation.includes("schoolink_session"),
  `${cancelled.status} ${cancelledLocation.slice(0, 160)}`
);

const fake = await fetch(`${BASE}/auth/callback?code=not-a-real-code`, {
  redirect: "manual",
  headers: { Cookie: "schoolink_oauth_pkce=not-the-right-verifier" },
});
const fakeLocation = fake.headers.get("location") || "";
const fakeUrl = fakeLocation ? new URL(fakeLocation, BASE) : null;
const fakeCookies = fake.headers.getSetCookie ? fake.headers.getSetCookie() : [];
check(
  "Interrupted or invalid authorization is rejected without a session",
  fake.status === 307 &&
    fakeUrl?.origin === ORIGIN &&
    fakeLocation.includes("/sign-in?error=") &&
    !fakeLocation.includes("schoolink_session") &&
    !fakeCookies.some((c) => c.startsWith("schoolink_session=")),
  `${fake.status} ${fakeLocation.slice(0, 160)}`
);

const onboarding = await fetch(`${BASE}/sign-up/google`, { redirect: "manual" });
check(
  "Google onboarding requires a verified identity cookie",
  onboarding.status === 307 && (onboarding.headers.get("location") || "").includes("/sign-in?error="),
  `${onboarding.status} ${onboarding.headers.get("location") || ""}`
);

const tampered = await fetch(`${BASE}/sign-up/google`, {
  redirect: "manual",
  headers: { Cookie: "schoolink_oauth_identity=eyJmYWtlIjoidHJ1ZSJ9.invalid" },
});
check(
  "Tampered Google identity cookie is rejected",
  tampered.status === 307 && (tampered.headers.get("location") || "").includes("/sign-in?error="),
  `${tampered.status}`
);

const signInHtml = await (await fetch(`${BASE}/sign-in`)).text();
check(
  "Sign-in page offers Google without claiming automatic membership",
  signInHtml.includes("Continue with Google") && signInHtml.includes("membership is verified separately")
);
check(
  "No server secret names appear in the public sign-in HTML",
  !/SUPABASE_SERVICE_ROLE_KEY|SCHOOLINK_SECRET|GOTRUE_EXTERNAL_GOOGLE_SECRET|client_secret/i.test(signInHtml)
);
check(
  "Google start URL exposes no client secret",
  !/client_secret|secret=/i.test(startLocation)
);

console.log(`\nOAuth suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
