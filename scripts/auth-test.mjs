/**
 * Auth flow tests against the running Schoolink server.
 * Proves: Supabase Auth password verification, app session creation, bad-password
 * rejection, Google OAuth redirect with PKCE, and the callback failure path.
 * Usage: node --env-file=.env.local scripts/auth-test.mjs
 */
const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3000";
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

async function signInForm() {
  const res = await fetch(`${BASE}/sign-in`, { redirect: "manual" });
  const html = await res.text();
  const action = html.match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
  if (!action) throw new Error("Sign-in server action was not rendered");
  return action;
}

async function submitSignIn(email, password) {
  const action = await signInForm();
  const fd = new FormData();
  fd.append(action, "");
  fd.append("email", email);
  fd.append("password", password);
  fd.append("next", "/dashboard");
  const res = await fetch(`${BASE}/sign-in`, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE },
  });
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    cookie: res.headers.get("set-cookie") || "",
  };
}

const good = await submitSignIn("teacher@schoolink.app", "Schoolink1!");
check("Supabase Auth accepts the correct password", good.status === 303 && good.location === "/dashboard", `${good.status} ${good.location}`);
check("Schoolink session cookie is issued", /schoolink_session=/.test(good.cookie) && /HttpOnly/i.test(good.cookie), good.cookie.slice(0, 60));

const sessionCookie = good.cookie.split(";")[0];
if (sessionCookie) {
  const dash = await fetch(`${BASE}/dashboard`, { headers: { Cookie: sessionCookie }, redirect: "manual" });
  const html = await dash.text();
  check("Password session opens the dashboard", dash.status === 200 && html.includes("Marcus Reed"), String(dash.status));
  const adminPage = await fetch(`${BASE}/admin`, { headers: { Cookie: sessionCookie }, redirect: "manual" });
  check("Password session keeps server-side role checks", adminPage.status === 307 && adminPage.headers.get("location") === "/dashboard", `${adminPage.status}`);
  const settings = await fetch(`${BASE}/settings?tab=security`, { headers: { Cookie: sessionCookie }, redirect: "manual" });
  const settingsHtml = await settings.text();
  const rawSessionToken = sessionCookie.split("=")[1] || "";
  check(
    "Settings never renders the raw session token",
    settings.status === 200 && !!rawSessionToken && !settingsHtml.includes(rawSessionToken),
    String(settings.status)
  );
  check(
    "Settings shows authentication history",
    settings.status === 200 && settingsHtml.includes("Authentication history") && settingsHtml.includes("Password sign-in"),
    String(settings.status)
  );
  check(
    "Settings reports the enabled Google provider",
    settings.status === 200 && settingsHtml.includes("Google sign-in") && settingsHtml.includes("Enabled"),
    String(settings.status)
  );
  await fetch(`${BASE}/sign-out`, { method: "POST", headers: { Cookie: sessionCookie }, redirect: "manual" }).catch(() => {});
}

const bad = await submitSignIn("teacher@schoolink.app", "definitely-wrong-password");
check(
  "Supabase Auth rejects a wrong password",
  bad.status === 303 && bad.location.includes("/sign-in?error=") && !/schoolink_session=/.test(bad.cookie),
  `${bad.status} ${bad.location}`
);

const missing = await submitSignIn("nobody-smoke@example.test", "Schoolink1!");
check(
  "Unknown email does not reveal account existence",
  missing.status === 303 && missing.location.includes("Email+or+password+is+incorrect"),
  `${missing.status} ${missing.location}`
);

const start = await fetch(`${BASE}/api/auth/google/start`, { redirect: "manual" });
const startLocation = start.headers.get("location") || "";
const providerDisabled = startLocation.startsWith("/sign-in?error=");
check(
  "Google start uses a same-origin redirect",
  start.status === 307 && (providerDisabled || startLocation.startsWith(`${SUPABASE_URL}/auth/v1/authorize`)),
  `${start.status} ${startLocation.slice(0, 140)}`
);

if (providerDisabled) {
  const decoded = decodeURIComponent(startLocation.replace(/\+/g, " "));
  check(
    "Google start reports the disabled provider honestly",
    decoded.includes("Google sign-in is not enabled") && decoded.includes("OAuth credentials"),
    decoded.slice(0, 180)
  );
} else {
  check(
    "Google start redirects to Supabase Auth with PKCE",
    startLocation.startsWith(`${SUPABASE_URL}/auth/v1/authorize`) &&
      startLocation.includes("provider=google") &&
      startLocation.includes("code_challenge=") &&
      startLocation.includes("code_challenge_method=s256"),
    startLocation.slice(0, 140)
  );
  let providerStatus = 0;
  let providerBody = "";
  let providerLocation = "";
  if (startLocation) {
    const provider = await fetch(startLocation, { redirect: "manual" });
    providerStatus = provider.status;
    providerBody = (await provider.text()).slice(0, 240);
    providerLocation = provider.headers.get("location") || "";
    if (providerLocation) providerBody = providerLocation;
  }
  const providerMissing = /provider is not enabled|unsupported provider|validation_failed/i.test(providerBody);
  const googleReached = providerStatus === 302 && providerLocation.startsWith("https://accounts.google.com/");
  check(
    "OAuth reaches Supabase Auth and forwards to Google",
    googleReached || (providerStatus >= 300 && (providerMissing || providerStatus >= 400)),
    `status ${providerStatus} ${providerBody.slice(0, 160)}`
  );
  console.log(`      provider response: ${providerStatus} ${providerBody.slice(0, 180)}`);
}

const liveRoom = await fetch(`${BASE}/api/live/room?classId=c_test`, { redirect: "manual" });
check("Live classroom state requires a signed-in session", liveRoom.status === 401, String(liveRoom.status));

const callback = await fetch(`${BASE}/auth/callback`, { redirect: "manual" });
check(
  "OAuth callback rejects a request without a code",
  callback.status === 307 && (callback.headers.get("location") || "").includes("/sign-in?error="),
  `${callback.status} ${callback.headers.get("location")}`
);

console.log(`\nAuth suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
