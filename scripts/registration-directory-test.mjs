/**
 * End-to-end acceptance suite for registration, membership boundaries, and the
 * global school directory. It runs against a live Schoolink server.
 *
 * Usage: node --env-file=.env.local scripts/registration-directory-test.mjs
 * Optional: SMOKE_BASE=https://schoolink-6chugc-preview.freebuff.site
 */
import pg from "pg";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!process.env.DATABASE_URL || !SUPABASE_URL || !ANON || !SERVICE) {
  console.error("DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const tag = randomBytes(4).toString("hex");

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

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function clean(html) {
  return String(html).replace(/<!--[\s\S]*?-->/g, "");
}
function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}
async function one(sql, ...args) {
  return (await pool.query(sql, args)).rows[0];
}
async function all(sql, ...args) {
  return (await pool.query(sql, args)).rows;
}

async function get(path, cookie = "") {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + path, { headers, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location") || "", text: await res.text(), headers: res.headers };
}

function parseForms(html) {
  const out = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = m[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] ?? "";
      if (name && !name.startsWith("$ACTION")) inputs[decodeEntities(name)] = decodeEntities(value);
    }
    for (const tag of m[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[decodeEntities(name)] = "";
    }
    for (const tag of m[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[decodeEntities(name)] = "";
    }
    out.push({ actionId, inputs, html: m[1] });
  }
  return out;
}

async function postForm(path, cookie, form, fields) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  const merged = { ...form.inputs, ...fields };
  for (const [key, value] of Object.entries(merged)) fd.append(key, String(value ?? ""));
  const headers = { Origin: BASE };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(BASE + path, { method: "POST", body: fd, redirect: "manual", headers });
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    text: await res.text().catch(() => ""),
    setCookie: res.headers.get("set-cookie") || "",
    cookies: res.headers.getSetCookie ? res.headers.getSetCookie() : [],
  };
}

async function signInViaForm(email, password) {
  const page = await get("/sign-in");
  const form = parseForms(page.text).find((f) => "email" in f.inputs && "password" in f.inputs);
  const res = await postForm("/sign-in", "", form, { email, password, next: "/dashboard" });
  const cookieHeader = res.cookies.find((c) => c.startsWith("schoolink_session=")) || "";
  return { ...res, sessionCookie: cookieHeader, cookie: cookieHeader.split(";")[0] };
}

async function rest(path, jwt, init = {}) {
  const headers = { apikey: ANON, Authorization: `Bearer ${jwt || ANON}`, "Content-Type": "application/json", ...(init.headers || {}) };
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, ok: res.ok };
}

const authHeaders = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
async function createAuthUser(email, password, confirmed) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ email, password, email_confirm: confirmed, user_metadata: { name: `RegDir ${tag}` } }),
  });
  const body = await res.json();
  if (!res.ok || !body.id) throw new Error(`Admin create user failed: ${body.msg || res.status}`);
  return body;
}
async function confirmAuthUser(authUserId) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${authUserId}`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ email_confirm: true }),
  });
  if (res.ok) return true;
  // Fallback only if the admin API rejects the attribute on this GoTrue version.
  try {
    await pool.query("UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1 AND email_confirmed_at IS NULL", [authUserId]);
    return true;
  } catch {
    return false;
  }
}
async function deleteAuthUser(authUserId) {
  if (!authUserId) return;
  await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${authUserId}`, { method: "DELETE", headers: authHeaders }).catch(() => {});
}

const tempUserIds = [];
const sessionTokens = [];
const tempSchoolIds = [];
const tempDirectoryIds = [];
const tempAuthIds = [];

const startedAt = new Date().toISOString();
async function makeTempUser(label, role, options = {}) {
  const id = `u_regdir_${label}_${tag}`;
  const token = `regdir-${label}-${tag}-${randomBytes(6).toString("hex")}`;
  const email = options.email || `${label}-${tag}@schoolink.app`;
  const name = options.name || `RegDir ${label} ${tag}`;
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  await pool.query(
    `INSERT INTO users (id, auth_user_id, email, password_hash, name, role, status, membership_status, avatar_color, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,'active','unverified',$7,$8)`,
    [id, options.authUserId || null, email, "supabase-auth", name, role, "#2563eb", now]
  );
  await pool.query(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5)",
    [token, id, now, expires, "schoolink-registration-directory-test"]
  );
  tempUserIds.push(id);
  sessionTokens.push(token);
  return { id, token, cookie: `schoolink_session=${token}`, email, name };
}

async function sessionForSeededAdmin() {
  const token = `regdir-admin-${tag}-${randomBytes(6).toString("hex")}`;
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  await pool.query(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5)",
    [token, "u-admin", now, expires, "schoolink-registration-directory-test"]
  );
  sessionTokens.push(token);
  return `schoolink_session=${token}`;
}

try {
  // ---------------------------------------------------------------------------
  // 1. Public school directory: real data, coverage, search, filters, details.
  // ---------------------------------------------------------------------------
  const meta = JSON.parse(await readFile(new URL("../data/school-directory-meta.json", import.meta.url), "utf8"));
  const total = (await one("SELECT count(*)::int AS n FROM school_directory WHERE status = 'published'")).n;
  const countriesCount = (await one("SELECT count(DISTINCT country_code)::int AS n FROM school_directory")).n;
  const regionCounts = await all("SELECT country, count(*)::int AS n FROM school_directory GROUP BY country ORDER BY n DESC");
  const typeCount = (await one("SELECT count(DISTINCT school_type)::int AS n FROM school_directory")).n;
  const verifiedCount = (await one("SELECT count(*)::int AS n FROM school_directory WHERE verified = 1")).n;
  check("Directory contains thousands of real institutions", total >= 5000, String(total));
  check("Directory covers more than 100 countries", countriesCount >= 100, String(countriesCount));
  check("Directory spans all global regions in metadata", ["Northern America", "Europe", "Africa", "Asia", "Latin America & Caribbean", "Middle East", "Oceania"].every((r) => (meta.by_region_group?.[r] || 0) > 100), JSON.stringify(meta.by_region_group || {}));
  check("Directory includes every institution type", typeCount >= 10, String(typeCount));
  check("Official-source schools are marked verified", verifiedCount >= 1000 && verifiedCount <= total, `${verifiedCount}/${total}`);
  const indexDefs = await all("SELECT indexdef FROM pg_indexes WHERE tablename = 'school_directory'");
  check("Directory search uses trigram and filter indexes", indexDefs.some((i) => /using gin/i.test(i.indexdef) && /trgm/i.test(i.indexdef)) && indexDefs.some((i) => /country_code|school_type|levels/i.test(i.indexdef)), String(indexDefs.length));

  const directoryPage = await get("/schools");
  check("Public directory page loads without sign-in", directoryPage.status === 200 && directoryPage.text.includes("Global school directory"), String(directoryPage.status));
  check("Directory shows the real institution count and verified count", directoryPage.text.includes(total.toLocaleString("en-US")) && directoryPage.text.includes(verifiedCount.toLocaleString("en-US")), `${total}/${verifiedCount}`);
  check("Directory page links to details and the request form", directoryPage.text.includes('href="/schools/dir-') && directoryPage.text.includes('href="/schools/request"'));

  const sample = await one(
    `SELECT id, name, country, country_code, region, city, school_type, levels, website, source_name
     FROM school_directory
     WHERE verified = 1 AND website IS NOT NULL AND country_code = 'GB' AND city IS NOT NULL AND city <> ''
       AND name ~ '^[A-Za-z0-9 ,.()''&-]+$' AND name NOT LIKE '%<%' AND length(name) > 8
     ORDER BY name LIMIT 1`
  );
  if (!sample) throw new Error("No suitable directory sample school found");
  const byName = await get(`/schools?q=${encodeURIComponent(sample.name)}&country=GB`);
  check("Search by school name finds the institution", byName.status === 200 && byName.text.includes(`/schools/${sample.id}`), `${byName.status} ${sample.name}`);
  check("Search page labels the country filter", byName.text.includes("United Kingdom"), String(byName.status));

  const cityToken = sample.city.split(/[^A-Za-z]/).filter((w) => w.length > 3)[0] || sample.city;
  const byCity = await get(`/schools?q=${encodeURIComponent(cityToken)}&country=GB&type=${encodeURIComponent(sample.school_type)}`);
  check("Search by city plus type filter returns results", byCity.status === 200 && byCity.text.includes("that match your search") && byCity.text.includes(sample.school_type), String(byCity.status));

  const byCountry = await get("/schools?country=CA");
  check("Country filter returns Canadian institutions", byCountry.status === 200 && /Showing <strong>[\d,]+–[\d,]+<\/strong> of <strong>[\d,]+<\/strong>/.test(clean(byCountry.text)) && clean(byCountry.text).includes("Country: Canada"), String(byCountry.status));

  const byType = await get(`/schools?type=${encodeURIComponent("University")}`);
  check("Institution type filter returns university listings", byType.status === 200 && /Showing <strong>[\d,]+–[\d,]+<\/strong> of <strong>[\d,]+<\/strong>/.test(clean(byType.text)) && clean(byType.text).includes("University"), String(byType.status));

  const byLevel = await get(`/schools?level=${encodeURIComponent("Higher education")}&type=${encodeURIComponent("University")}`);
  check("Education level filter returns higher education listings", byLevel.status === 200 && /Showing <strong>[\d,]+–[\d,]+<\/strong> of <strong>[\d,]+<\/strong>/.test(clean(byLevel.text)) && clean(byLevel.text).includes("Higher education"), String(byLevel.status));

  const paged = await get("/schools?country=US&page=2");
  check("Directory pagination keeps filters and shows page 2", paged.status === 200 && clean(paged.text).includes("Page 2 of") && paged.text.includes("country=US"), String(paged.status));

  const empty = await get(`/schools?q=zzzznotarealschool${tag}`);
  check("Empty directory search shows a helpful empty state", empty.status === 200 && empty.text.includes("No schools match these filters") && empty.text.includes("Request a school"), String(empty.status));

  const detail = await get(`/schools/${encodeURIComponent(sample.id)}`);
  check("Directory detail page shows the institutional record and source", detail.status === 200 && detail.text.includes(escapeHtml(sample.name)) && detail.text.includes(sample.country) && detail.text.includes("Listing source") && (detail.text.includes(escapeHtml(sample.source_name || "")) || !sample.source_name), `${detail.status} ${sample.id}`);
  check("Directory detail asks visitors to sign in before requesting membership", detail.text.includes("Sign in to request membership") && detail.text.includes("/schools/request?type=correction"));
  const missingDetail = await get(`/schools/not-a-real-school-${tag}`);
  check("Unknown directory id returns 404", missingDetail.status === 404, String(missingDetail.status));

  const publicRequest = await get("/schools/request");
  check("Signed-out visitor is told to sign in before submitting a school request", publicRequest.status === 200 && publicRequest.text.includes("Sign in to submit a request") && publicRequest.text.includes("Create an account"), String(publicRequest.status));
  check("Signed-out visitor cannot submit the request form", parseForms(publicRequest.text).length === 0);

  // RLS on directory tables through the Supabase Data API.
  const anonDirectory = await rest("school_directory?select=id&limit=2");
  check("Anon REST cannot read directory rows directly (server-mediated public page only)", !Array.isArray(anonDirectory.body) || anonDirectory.body.length === 0, `status ${anonDirectory.status}`);
  const teacherJwtRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "teacher@schoolink.app", password: "Schoolink1!" }),
  });
  const teacherJwt = (await teacherJwtRes.json()).access_token;
  const authDirectory = await rest("school_directory?select=id,name,status&limit=3", teacherJwt);
  check("Authenticated user reads published directory rows through RLS", Array.isArray(authDirectory.body) && authDirectory.body.length > 0 && authDirectory.body.every((r) => r.status === "published"), `status ${authDirectory.status}`);
  const anonInsert = await rest("school_directory", null, {
    method: "POST", headers: { Prefer: "return=representation" },
    body: JSON.stringify({ id: `dir-hack-${tag}`, name: "Hacked", country: "Nowhere", country_code: "XX", city: "Nowhere", school_type: "Public school", levels: "", status: "published" }),
  });
  check("Anon cannot insert directory rows", anonInsert.status === 401 || anonInsert.status === 403, String(anonInsert.status));
  const anonDelete = await rest(`school_directory?id=eq.${encodeURIComponent(sample.id)}`, null, { method: "DELETE" });
  const sampleStillThere = await one("SELECT name FROM school_directory WHERE id = $1", sample.id);
  check("Directory rows cannot be changed or removed through the Data API", (anonDelete.status === 401 || anonDelete.status === 403 || anonDelete.status === 204) && sampleStillThere?.name === sample.name, `${anonDelete.status} ${sampleStillThere?.name}`);
  const teacherInsert = await rest("school_directory", teacherJwt, {
    method: "POST", body: JSON.stringify({ id: `dir-hack2-${tag}`, name: "Hacked", country: "Nowhere", country_code: "XX", city: "Nowhere", school_type: "Public school", levels: "", status: "published" }),
  });
  check("Authenticated non-admin cannot insert directory rows", teacherInsert.status === 401 || teacherInsert.status === 403, String(teacherInsert.status));

  // ---------------------------------------------------------------------------
  // 2. Active account, personal tools, onboarding profile, directory membership.
  // ---------------------------------------------------------------------------
  const userA = await makeTempUser("a", "student", { name: `Directory Tester A ${tag}` });
  const dashA = await get("/dashboard", userA.cookie);
  check("New active account opens a personal dashboard", dashA.status === 200 && dashA.text.includes("Personal account") && dashA.text.includes("Connect your school"), String(dashA.status));
  check("Personal dashboard exposes no school workspace data", dashA.text.includes("School workspace opens after verification") && !dashA.text.includes("Northfield Academy"), "locked card");
  const personalPaths = ["/settings", "/notes", "/drive", "/study", "/planner", "/portfolio", "/calendar", "/notifications", "/help"];
  let personalOk = true;
  let personalDetail = "";
  for (const path of personalPaths) {
    const res = await get(path, userA.cookie);
    if (res.status !== 200) { personalOk = false; personalDetail = `${path}:${res.status} ${res.location}`; break; }
  }
  check("Personal tools remain available while school membership is unverified", personalOk, personalDetail);
  for (const path of ["/classroom", "/assignments", "/reports", "/directory", "/admin"]) {
    const res = await get(path, userA.cookie);
    check(`Unverified account is redirected from school route ${path}`, res.status === 307 && res.location === "/onboarding?school=required", `${res.status} ${res.location}`);
  }

  const onboardingA = await get("/onboarding", userA.cookie);
  check("Onboarding page explains unverified status and shows the school finder", onboardingA.status === 200 && onboardingA.text.includes("No school connected yet") && onboardingA.text.includes("Find your school") && onboardingA.text.includes("What works right now") && onboardingA.text.includes("verified separately"), String(onboardingA.status));
  const profileForm = parseForms(onboardingA.text).find((f) => "name" in f.inputs && "role" in f.inputs);
  const profileRes = await postForm("/onboarding", userA.cookie, profileForm, {
    name: `Directory Tester A ${tag}`, role: "student", phone: "+1 555 0100", grade_level: "Grade 11", subjects: "", grades_taught: "",
  });
  const userARow = await one("SELECT name, role, phone, grade_level, onboarded_at FROM users WHERE id = $1", userA.id);
  check("Onboarding profile saves name, role, and details", profileRes.status === 303 && profileRes.location.includes("profile=saved") && userARow?.name === `Directory Tester A ${tag}` && userARow?.grade_level === "Grade 11" && !!userARow?.onboarded_at, `${profileRes.status} ${profileRes.location}`);

  const entry = await one(
    `SELECT d.id, d.name, d.country, d.country_code, d.city, d.school_type
     FROM school_directory d
     WHERE d.verified = 1 AND d.status = 'published'
       AND NOT EXISTS (SELECT 1 FROM schools s WHERE s.directory_id = d.id)
     ORDER BY d.id LIMIT 1`
  );
  if (!entry) throw new Error("No directory entry without a tenant school is available");
  const searchOnboarding = await get(`/onboarding?q=${encodeURIComponent(entry.name)}&country=${encodeURIComponent(entry.country_code)}`, userA.cookie);
  const directoryJoinForm = parseForms(searchOnboarding.text).find((f) => f.inputs.directory_id === entry.id);
  check("Onboarding school finder searches the real directory and offers a join form", searchOnboarding.status === 200 && !!directoryJoinForm, `${searchOnboarding.status} ${entry.id}`);
  const directoryJoinRes = await postForm("/onboarding", userA.cookie, directoryJoinForm, { directory_id: entry.id, child_email: "" });
  const userAAfterRequest = await one("SELECT status, membership_status, school_id, requested_school_id, requested_school_name FROM users WHERE id = $1", userA.id);
  check("Requesting a directory school without a tenant stores a pending request", directoryJoinRes.status === 303 && directoryJoinRes.location.includes("requested=school-review") && userAAfterRequest?.membership_status === "pending" && userAAfterRequest?.school_id === null && userAAfterRequest?.requested_school_id === null && userAAfterRequest?.requested_school_name === entry.name, `${directoryJoinRes.status} ${directoryJoinRes.location} ${JSON.stringify(userAAfterRequest)}`);
  const vrA = await one("SELECT id, school_id, payload, status FROM verification_requests WHERE user_id = $1 AND type = 'school_membership' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", userA.id);
  const srA = await one("SELECT id, user_id, type, directory_id, status, country, city, school_type, levels FROM school_requests WHERE user_id = $1 AND type = 'add' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", userA.id);
  let vrPayload = {};
  try { vrPayload = JSON.parse(vrA?.payload || "{}"); } catch {}
  check("Pending directory request is queued for admin review, not auto-approved", vrA?.school_id === null && vrA?.status === "pending" && srA?.directory_id === entry.id && srA?.status === "pending" && vrPayload.school_request_id === srA?.id, `${JSON.stringify(vrA)} ${JSON.stringify(srA)}`);
  const pendingDashA = await get("/dashboard", userA.cookie);
  check("Pending account sees clear pending status on dashboard", pendingDashA.status === 200 && pendingDashA.text.includes("School membership pending approval") && pendingDashA.text.includes(escapeHtml(entry.name)), String(pendingDashA.status));
  const pendingClassroom = await get("/classroom", userA.cookie);
  check("Pending account still cannot open school records", pendingClassroom.status === 307 && pendingClassroom.location === "/onboarding?school=required", `${pendingClassroom.status} ${pendingClassroom.location}`);

  // Other users and anon cannot read another user's school request through RLS.
  const anonRequests = await rest(`school_requests?id=eq.${srA.id}&select=id,school_name`, "");
  check("Anon cannot read school requests via REST", !Array.isArray(anonRequests.body) || anonRequests.body.length === 0, `status ${anonRequests.status}`);
  const teacherRequests = await rest(`school_requests?id=eq.${srA.id}&select=id,school_name`, teacherJwt);
  check("Unrelated teacher cannot read another user's school request via RLS", !Array.isArray(teacherRequests.body) || teacherRequests.body.length === 0, `status ${teacherRequests.status} ${JSON.stringify(teacherRequests.body).slice(0, 80)}`);
  const adminJwtRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin@schoolink.app", password: "Schoolink1!" }),
  });
  const adminJwt = (await adminJwtRes.json()).access_token;
  const adminRequestsRead = adminJwt ? await rest(`school_requests?id=eq.${srA.id}&select=id,school_name`, adminJwt) : { status: 0, body: null };
  check("School administrator cannot read other users' school requests via RLS", !!adminJwt && Array.isArray(adminRequestsRead.body) && adminRequestsRead.body.length === 0, `status ${adminRequestsRead.status} ${JSON.stringify(adminRequestsRead.body).slice(0, 80)}`);

  // Admin reviews the school addition request: creates the school, membership stays pending.
  const adminCookie = await sessionForSeededAdmin();
  const adminSchoolReqPage = await get("/admin?tab=school-requests", adminCookie);
  const approveSchoolForm = parseForms(adminSchoolReqPage.text).find((f) => f.inputs.request_id === srA.id && /approve/i.test(f.html));
  check("School administrator sees school addition requests in admin review", adminSchoolReqPage.status === 200 && !!approveSchoolForm, String(adminSchoolReqPage.status));
  const approveSchoolRes = await postForm("/admin?tab=school-requests", adminCookie, approveSchoolForm, { request_id: srA.id, decision: "approved", review_note: "Verified listing for test" });
  const srAAfter = await one("SELECT status, created_school_id, reviewed_by FROM school_requests WHERE id = $1", srA.id);
  const tenantFromDirectory = srAAfter?.created_school_id ? await one("SELECT id, name, directory_id, verified, country, city FROM schools WHERE id = $1", srAAfter.created_school_id) : null;
  if (tenantFromDirectory) tempSchoolIds.push(tenantFromDirectory.id);
  const userAAfterSchoolApprove = await one("SELECT membership_status, school_id, requested_school_id FROM users WHERE id = $1", userA.id);
  check("Approving a directory school request creates the Schoolink tenant without verifying membership", approveSchoolRes.status === 303 && srAAfter?.status === "approved" && srAAfter?.reviewed_by === "u-admin" && tenantFromDirectory?.directory_id === entry.id && userAAfterSchoolApprove?.membership_status === "pending" && userAAfterSchoolApprove?.school_id === null && userAAfterSchoolApprove?.requested_school_id === tenantFromDirectory?.id, `${approveSchoolRes.status} ${JSON.stringify(srAAfter)} ${JSON.stringify(userAAfterSchoolApprove)}`);
  const stillBlockedA = await get("/classroom", userA.cookie);
  check("Membership stays blocked until the school approves the member", stillBlockedA.status === 307 && stillBlockedA.location === "/onboarding?school=required", `${stillBlockedA.status} ${stillBlockedA.location}`);

  // Admin approves the membership request.
  const adminRequestsPage = await get("/admin?tab=requests", adminCookie);
  const approveMemberForm = parseForms(adminRequestsPage.text).find((f) => f.inputs.request_id === vrA.id && /approve/i.test(f.html));
  check("School administrator sees the linked membership request", !!approveMemberForm);
  const approveMemberRes = await postForm("/admin?tab=requests", adminCookie, approveMemberForm, { request_id: vrA.id, decision: "approved" });
  const userAVerified = await one("SELECT status, membership_status, school_id, requested_school_id, verified_at FROM users WHERE id = $1", userA.id);
  check("School approval verifies membership and assigns the school", approveMemberRes.status === 303 && userAVerified?.status === "active" && userAVerified?.membership_status === "verified" && userAVerified?.school_id === tenantFromDirectory?.id && !!userAVerified?.verified_at, `${approveMemberRes.status} ${JSON.stringify(userAVerified)}`);
  const classA = await get("/classroom", userA.cookie);
  check("Verified member can open the school workspace", classA.status === 200, `${classA.status} ${classA.location}`);
  const onboardingVerifiedA = await get("/onboarding", userA.cookie);
  check("Onboarding shows verified membership after approval", onboardingVerifiedA.status === 200 && onboardingVerifiedA.text.includes("Verified school member") && onboardingVerifiedA.text.includes(escapeHtml(entry.name)), String(onboardingVerifiedA.status));
  const adminAsStudent = await get("/admin", userA.cookie);
  check("Verified student cannot open school administration", adminAsStudent.status === 307 && adminAsStudent.location === "/dashboard", `${adminAsStudent.status} ${adminAsStudent.location}`);

  // ---------------------------------------------------------------------------
  // 3. Existing-school membership: request, cancel, re-request, approve.
  // ---------------------------------------------------------------------------
  const userB = await makeTempUser("b", "teacher", { name: `Teacher Tester B ${tag}` });
  const onboardingB = await get("/onboarding", userB.cookie);
  const northfieldJoin = parseForms(onboardingB.text).find((f) => f.inputs.school_id === "s-northfield" && "invite_code" in f.inputs);
  check("Onboarding lists a school already on Schoolink for membership requests", !!northfieldJoin);
  const joinB = await postForm("/onboarding", userB.cookie, northfieldJoin, { school_id: "s-northfield", invite_code: "", child_email: "" });
  const userBRow = await one("SELECT membership_status, school_id, requested_school_id FROM users WHERE id = $1", userB.id);
  check("Requesting an existing school creates a pending membership", joinB.status === 303 && joinB.location.includes("requested=1") && userBRow?.membership_status === "pending" && userBRow?.school_id === null && userBRow?.requested_school_id === "s-northfield", `${joinB.status} ${joinB.location} ${JSON.stringify(userBRow)}`);
  const vrB = await one("SELECT id, school_id, status FROM verification_requests WHERE user_id = $1 AND type = 'school_membership' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", userB.id);
  const pendingOnboardingB = await get("/onboarding", userB.cookie);
  check("Pending account onboarding shows pending status and a cancel action", pendingOnboardingB.text.includes("Membership pending") && pendingOnboardingB.text.includes("Cancel membership request") && pendingOnboardingB.text.includes("Northfield Academy"), "pending card");
  const cancelForm = parseForms(pendingOnboardingB.text).find((f) => /Cancel membership request/i.test(f.html));
  const cancelRes = await postForm("/onboarding", userB.cookie, cancelForm, {});
  const userBCancelled = await one("SELECT membership_status, requested_school_id, requested_school_name, requested_at FROM users WHERE id = $1", userB.id);
  const vrBCancelled = await one("SELECT status FROM verification_requests WHERE id = $1", vrB.id);
  check("User can cancel a pending membership request", cancelRes.status === 303 && cancelRes.location.includes("cancelled=1") && userBCancelled?.membership_status === "unverified" && userBCancelled?.requested_school_id === null && userBCancelled?.requested_at === null && vrBCancelled?.status === "rejected", `${cancelRes.status} ${cancelRes.location} ${JSON.stringify(userBCancelled)} ${vrBCancelled?.status}`);
  const joinB2 = await postForm("/onboarding", userB.cookie, northfieldJoin, { school_id: "s-northfield", invite_code: "", child_email: "" });
  const vrB2 = await one("SELECT id, school_id, status FROM verification_requests WHERE user_id = $1 AND type = 'school_membership' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", userB.id);
  check("User can request membership again after cancelling", joinB2.status === 303 && vrB2?.status === "pending" && vrB2?.school_id === "s-northfield");
  const adminReqB = await get("/admin?tab=requests", adminCookie);
  const approveBForm = parseForms(adminReqB.text).find((f) => f.inputs.request_id === vrB2.id && /approve/i.test(f.html));
  const approveBRes = await postForm("/admin?tab=requests", adminCookie, approveBForm, { request_id: vrB2.id, decision: "approved" });
  const userBVerified = await one("SELECT membership_status, school_id, role FROM users WHERE id = $1", userB.id);
  check("Approved existing-school member keeps the requested role and school", approveBRes.status === 303 && userBVerified?.membership_status === "verified" && userBVerified?.school_id === "s-northfield" && userBVerified?.role === "teacher", `${approveBRes.status} ${JSON.stringify(userBVerified)}`);
  const teacherAdminAttempt = await get("/admin?tab=school-requests", userB.cookie);
  check("Verified teacher cannot review school requests", teacherAdminAttempt.status === 307 && teacherAdminAttempt.location === "/dashboard", `${teacherAdminAttempt.status} ${teacherAdminAttempt.location}`);

  // ---------------------------------------------------------------------------
  // 4. Missing-school request + correction request reviewed by admin; no auto membership.
  // ---------------------------------------------------------------------------
  const userC = await makeTempUser("c", "teacher", { name: `Requester C ${tag}` });
  const onboardingC = await get("/onboarding", userC.cookie);
  const addSchoolForm = parseForms(onboardingC.text).find((f) => "school_name" in f.inputs && "country" in f.inputs && "school_type" in f.inputs);
  check("Onboarding includes a request-to-add-school form", !!addSchoolForm && addSchoolForm.inputs.from === "onboarding", addSchoolForm?.inputs.from || "missing");
  const missingName = `Global Test Academy ${tag}`;
  const addSchoolRes = await postForm("/onboarding", userC.cookie, addSchoolForm, {
    type: "add", from: "onboarding", school_name: missingName, country: "Kenya", region: "Nairobi County",
    city: "Nairobi", school_type: "Private school", levels: "Elementary, Middle, High", website: `https://school-${tag}.example.org`, note: "Requested by test",
  });
  const srC = await one("SELECT id, type, school_name, country, city, status, user_id FROM school_requests WHERE school_name = $1", missingName);
  const userCAfter = await one("SELECT membership_status, school_id FROM users WHERE id = $1", userC.id);
  check("Missing school request is stored for review", addSchoolRes.status === 303 && addSchoolRes.location.includes("request_submitted=1") && srC?.status === "pending" && srC?.type === "add" && srC?.city === "Nairobi" && srC?.country === "Kenya", `${addSchoolRes.status} ${addSchoolRes.location} ${JSON.stringify(srC)}`);
  check("School request never grants membership automatically", userCAfter?.membership_status === "unverified" && userCAfter?.school_id === null && (await one("SELECT count(*)::int AS n FROM verification_requests WHERE user_id = $1", userC.id)).n === 0, JSON.stringify(userCAfter));
  const dupAddRes = await postForm("/onboarding", userC.cookie, addSchoolForm, {
    type: "add", from: "onboarding", school_name: missingName, country: "Kenya", region: "Nairobi County",
    city: "Nairobi", school_type: "Private school", levels: "Elementary, Middle, High", website: `https://school-${tag}.example.org`, note: "",
  });
  check("Duplicate pending school request is not stored twice", dupAddRes.status === 303 && dupAddRes.location.includes("duplicate=1") && (await one("SELECT count(*)::int AS n FROM school_requests WHERE school_name = $1", missingName)).n === 1, `${dupAddRes.status} ${dupAddRes.location}`);

  const adminSchoolReqC = await get("/admin?tab=school-requests", adminCookie);
  const approveCForm = parseForms(adminSchoolReqC.text).find((f) => f.inputs.request_id === srC.id && /approve/i.test(f.html));
  const approveCRes = await postForm("/admin?tab=school-requests", adminCookie, approveCForm, { request_id: srC.id, decision: "approved", review_note: "Listing approved" });
  const srCAfter = await one("SELECT status, created_school_id FROM school_requests WHERE id = $1", srC.id);
  const tenantC = srCAfter?.created_school_id ? await one("SELECT id, name, directory_id, verified FROM schools WHERE id = $1", srCAfter.created_school_id) : null;
  if (tenantC) tempSchoolIds.push(tenantC.id);
  const directoryC = tenantC?.directory_id ? await one("SELECT id, name, verified, source_name, city FROM school_directory WHERE id = $1", tenantC.directory_id) : null;
  if (directoryC) tempDirectoryIds.push(directoryC.id);
  const userCAfterApprove = await one("SELECT membership_status, school_id FROM users WHERE id = $1", userC.id);
  check("Approved new-school request creates a tenant and a reviewed directory entry (not marked verified against an official dataset)", approveCRes.status === 303 && srCAfter?.status === "approved" && tenantC?.name === missingName && directoryC?.verified === 0 && directoryC?.source_name === "Schoolink administrator review" && directoryC?.id === tenantC?.directory_id, `${approveCRes.status} ${JSON.stringify(srCAfter)} ${JSON.stringify(directoryC)}`);
  check("Approved school request still leaves membership unverified", userCAfterApprove?.membership_status === "unverified" && userCAfterApprove?.school_id === null, JSON.stringify(userCAfterApprove));
  const publicLookup = await get(`/schools?q=${encodeURIComponent(missingName)}`);
  check("Approved school appears in the public directory", publicLookup.status === 200 && publicLookup.text.includes(`/schools/${directoryC.id}`) && publicLookup.text.includes(escapeHtml(missingName)) && publicLookup.text.includes("Schoolink reviewed"), String(publicLookup.status));
  const publicDetail = await get(`/schools/${encodeURIComponent(directoryC.id)}`);
  check("Reviewed (non-official) directory listing shows accurate provenance wording", publicDetail.status === 200 && publicDetail.text.includes("Schoolink reviewed") && publicDetail.text.includes("Reviewed by a Schoolink administrator; confirm details with the school") && !publicDetail.text.includes("Checked against an official education dataset"), String(publicDetail.status));

  // A client cannot attach a directory id to an "add" request (blocks sponsor escalation).
  const forgedSponsorName = `Forged Sponsor School ${tag}`;
  const forgedAddRes = await postForm("/schools/request", userC.cookie, addSchoolForm, {
    type: "add", directory_id: directoryC.id, school_name: forgedSponsorName, country: "Kenya", region: "Nairobi County",
    city: "Nairobi", school_type: "Private school", levels: "Elementary, Middle, High", website: "", note: "Attempt to attach directory id",
  });
  const srForged = await one("SELECT id, directory_id, status FROM school_requests WHERE school_name = $1", forgedSponsorName);
  check("Add request ignores a client-supplied directory_id", forgedAddRes.status === 303 && srForged?.status === "pending" && srForged?.directory_id === null, `${forgedAddRes.status} ${JSON.stringify(srForged)}`);

  // Correction request on the temporary directory listing.
  const correctionPage = await get(`/schools/request?type=correction&school=${encodeURIComponent(directoryC.id)}`, userC.cookie);
  const correctionForm = parseForms(correctionPage.text).find((f) => f.inputs.type === "correction" && f.inputs.directory_id === directoryC.id);
  check("Signed-in user can open a prefilled correction form", correctionPage.status === 200 && !!correctionForm && correctionForm.inputs.school_name === missingName, `${correctionPage.status}`);
  const correctedName = `${missingName} Updated`;
  const correctionRes = await postForm("/schools/request", userC.cookie, correctionForm, {
    type: "correction", directory_id: directoryC.id, school_name: correctedName, country: "Kenya", country_code: "KE",
    region: "Mombasa County", city: "Mombasa", school_type: "Private school", levels: "Elementary, Middle, High",
    website: `https://school-${tag}.example.org`, note: "Corrected name and city",
  });
  const srCorr = await one("SELECT id, type, directory_id, school_name, city, status FROM school_requests WHERE type = 'correction' AND directory_id = $1 ORDER BY created_at DESC LIMIT 1", directoryC.id);
  check("Correction request is stored for review without changing the live listing", correctionRes.status === 303 && correctionRes.location.includes("submitted=1") && srCorr?.status === "pending" && srCorr?.school_name === correctedName && (await one("SELECT name FROM school_directory WHERE id = $1", directoryC.id)).name === missingName, `${correctionRes.status} ${correctionRes.location} ${JSON.stringify(srCorr)}`);
  const adminCorrPage = await get("/admin?tab=school-requests", adminCookie);
  const approveCorrForm = parseForms(adminCorrPage.text).find((f) => f.inputs.request_id === srCorr.id && /approve/i.test(f.html));
  const approveCorrRes = await postForm("/admin?tab=school-requests", adminCookie, approveCorrForm, { request_id: srCorr.id, decision: "approved", review_note: "Correction confirmed" });
  const directoryAfterCorr = await one("SELECT name, city, verified, source_name FROM school_directory WHERE id = $1", directoryC.id);
  const tenantAfterCorr = await one("SELECT name, city FROM schools WHERE id = $1", tenantC.id);
  check("Admin approval applies the correction while preserving verification status and source", approveCorrRes.status === 303 && directoryAfterCorr?.name === correctedName && directoryAfterCorr?.city === "Mombasa" && directoryAfterCorr?.verified === 0 && directoryAfterCorr?.source_name === "Schoolink administrator review" && tenantAfterCorr?.name === correctedName && tenantAfterCorr?.city === "Mombasa", `${approveCorrRes.status} ${JSON.stringify(directoryAfterCorr)} ${JSON.stringify(tenantAfterCorr)}`);

  // An add request that matches an existing tenant is linked to it without creating an orphan duplicate listing.
  const userD = await makeTempUser("d", "teacher", { name: `Requester D ${tag}` });
  const onboardingD = await get("/onboarding", userD.cookie);
  const addSchoolFormD = parseForms(onboardingD.text).find((f) => "school_name" in f.inputs && "country" in f.inputs && "school_type" in f.inputs);
  const linkExistingRes = await postForm("/onboarding", userD.cookie, addSchoolFormD, {
    type: "add", from: "onboarding", school_name: correctedName, country: "Kenya", region: "Mombasa County",
    city: "Mombasa", school_type: "Private school", levels: "Elementary, Middle, High", website: "", note: "Existing school link",
  });
  const srD = await one("SELECT id, status, user_id FROM school_requests WHERE school_name = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1", correctedName, userD.id);
  const adminReqD = await get("/admin?tab=school-requests", adminCookie);
  const approveDForm = parseForms(adminReqD.text).find((f) => f.inputs.request_id === srD?.id && /approve/i.test(f.html));
  const approveDRes = await postForm("/admin?tab=school-requests", adminCookie, approveDForm, { request_id: srD?.id, decision: "approved", review_note: "Link to existing tenant" });
  const srDAfter = srD?.id ? await one("SELECT status, created_school_id FROM school_requests WHERE id = $1", srD.id) : null;
  const dirCountDup = await one("SELECT count(*)::int AS n FROM school_directory WHERE lower(name) = lower($1) AND lower(city) = $2", correctedName, "mombasa");
  check("Approving a request for an existing school links it without creating a duplicate listing", linkExistingRes.status === 303 && approveDRes.status === 303 && srDAfter?.status === "approved" && srDAfter?.created_school_id === null && dirCountDup?.n === 1, `${approveDRes.status} ${JSON.stringify(srDAfter)} ${JSON.stringify(dirCountDup)}`);

  // The created school now gets its own verified principal. Review authority shifts to that school.
  const principalC = await makeTempUser("prin", "principal", { name: `Principal C ${tag}` });
  await pool.query(
    "UPDATE users SET role = 'principal', membership_status = 'verified', school_id = $1, verified_at = now() WHERE id = $2",
    [tenantC.id, principalC.id]
  );

  // Correction for a directory entry linked to a staffed school: other-school admin is blocked, linked principal is allowed.
  const correctionPage2 = await get(`/schools/request?type=correction&school=${encodeURIComponent(directoryC.id)}`, userC.cookie);
  const correctionForm2 = parseForms(correctionPage2.text).find((f) => f.inputs.type === "correction" && f.inputs.directory_id === directoryC.id);
  const correctedName2 = `${correctedName} v2`;
  const corr2Res = await postForm("/schools/request", userC.cookie, correctionForm2, {
    type: "correction", directory_id: directoryC.id, school_name: correctedName2, country: "Kenya",
    region: "Mombasa County", city: "Mombasa", school_type: "Private school", levels: "Elementary, Middle, High", website: "", note: "Correction two",
  });
  const srCorr2 = await one("SELECT id, status FROM school_requests WHERE directory_id = $1 AND status = 'pending' AND school_name = $2 ORDER BY created_at DESC LIMIT 1", directoryC.id, correctedName2);
  const adminQueueLinked = await get("/admin?tab=school-requests", adminCookie);
  check("Correction for a directory entry linked to a staffed school is hidden from other-school admins", corr2Res.status === 303 && !!srCorr2?.id && !adminQueueLinked.text.includes(`value="${escapeHtml(srCorr2.id)}"`), `${corr2Res.status} ${srCorr2?.id || "missing"}`);
  const otherReviewForm = parseForms(adminQueueLinked.text).find((f) => f.inputs.request_id) || { actionId: approveCorrForm.actionId, inputs: {} };
  const otherCorrRes = await postForm("/admin?tab=school-requests", adminCookie, otherReviewForm, { request_id: srCorr2?.id || "", decision: "approved", review_note: "Other school attempt" }).catch(() => ({ status: 500 }));
  const srCorr2Blocked = srCorr2?.id ? await one("SELECT status FROM school_requests WHERE id = $1", srCorr2.id) : null;
  check("Other-school admin cannot approve a correction owned by a staffed school", otherCorrRes.status !== 303 && srCorr2Blocked?.status === "pending", `${otherCorrRes.status} ${srCorr2Blocked?.status}`);
  const principalQueue = await get("/admin?tab=school-requests", principalC.cookie);
  const princiCorrForm = parseForms(principalQueue.text).find((f) => f.inputs.request_id === srCorr2?.id && /approve/i.test(f.html));
  const princiCorrRes = await postForm("/admin?tab=school-requests", principalC.cookie, princiCorrForm, { request_id: srCorr2?.id, decision: "approved", review_note: "Linked school approves" });
  const dirCorr2 = await one("SELECT name, verified, source_name FROM school_directory WHERE id = $1", directoryC.id);
  check("Linked-school principal can review and apply the correction", princiCorrRes.status === 303 && dirCorr2?.name === correctedName2 && dirCorr2?.verified === 0 && dirCorr2?.source_name === "Schoolink administrator review", `${princiCorrRes.status} ${JSON.stringify(dirCorr2)}`);

  // Sponsor authority ends once the newly created school has its own verified principal.
  const userE = await makeTempUser("e", "teacher", { name: `Requester E ${tag}` });
  const vrEId = `vr_e_${tag}`;
  await pool.query(
    "UPDATE users SET membership_status = 'pending', requested_school_id = $1, requested_school_name = $2, requested_at = now() WHERE id = $3",
    [tenantC.id, correctedName2, userE.id]
  );
  await pool.query(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES ($1,$2,$3,'school_membership',$4,'pending',now())",
    [vrEId, tenantC.id, userE.id, JSON.stringify({})]
  );
  const adminQueueSponsor = await get("/admin?tab=requests", adminCookie);
  const sponsorForm = parseForms(adminQueueSponsor.text).find((f) => f.inputs.request_id === vrEId && /approve/i.test(f.html));
  const sponsorAttempt = await postForm("/admin?tab=requests", adminCookie, { actionId: approveMemberForm.actionId, inputs: {} }, { request_id: vrEId, decision: "approved" }).catch(() => ({ status: 500 }));
  const userEAfter = await one("SELECT membership_status, school_id FROM users WHERE id = $1", userE.id);
  check("Sponsor authority ends once the created school has its own verified principal", !sponsorForm && sponsorAttempt.status !== 303 && userEAfter?.membership_status === "pending" && userEAfter?.school_id === null, `${!!sponsorForm} ${sponsorAttempt.status} ${JSON.stringify(userEAfter)}`);

  // A reviewer cannot review their own directory request and it is hidden from their queue.
  const ownSchoolName = `Admin Own School ${tag}`;
  const requestPageAdmin = await get("/schools/request", adminCookie);
  const publicAddForm = parseForms(requestPageAdmin.text).find((f) => f.inputs.type === "add" && "school_name" in f.inputs && "country" in f.inputs);
  const ownReqRes = await postForm("/schools/request", adminCookie, publicAddForm, {
    type: "add", school_name: ownSchoolName, country: "Kenya", region: "Nairobi County", city: "Nairobi",
    school_type: "Private school", levels: "Elementary, Middle, High", website: "", note: "Own request",
  });
  const srSelf = await one("SELECT id, status FROM school_requests WHERE school_name = $1", ownSchoolName);
  const queueAfterSelf = await get("/admin?tab=school-requests", adminCookie);
  check("Administrator's own school request is hidden from their review queue", ownReqRes.status === 303 && srSelf?.status === "pending" && !!srSelf?.id && !queueAfterSelf.text.includes(`value="${escapeHtml(srSelf.id)}"`), `${ownReqRes.status} ${srSelf?.id || "missing"}`);
  const selfReviewForm = parseForms(queueAfterSelf.text).find((f) => f.inputs.request_id || f.actionId === approveCorrForm.actionId);
  const selfReviewRes = await postForm("/admin?tab=school-requests", adminCookie, selfReviewForm || { actionId: approveCorrForm.actionId, inputs: {} }, { request_id: srSelf?.id || "", decision: "approved", review_note: "Self approval attempt" }).catch(() => ({ status: 500 }));
  const srSelfAfter = srSelf?.id ? await one("SELECT status, created_school_id FROM school_requests WHERE id = $1", srSelf.id) : null;
  check("Administrator cannot approve their own school request", selfReviewRes.status !== 303 && srSelfAfter?.status === "pending" && srSelfAfter?.created_school_id === null, `${selfReviewRes.status} ${JSON.stringify(srSelfAfter)}`);

  // ---------------------------------------------------------------------------
  // 5. Email/password registration, email confirmation enforcement, password sign-in.
  // ---------------------------------------------------------------------------
  const regEmail = `reg-${tag}@schoolink.app`;
  const regPassword = `Reg-${randomBytes(10).toString("base64url")}!`;
  const signUpPage = await get("/sign-up");
  const signUpForm = parseForms(signUpPage.text).find((f) => "name" in f.inputs && "email" in f.inputs && "password" in f.inputs && "role" in f.inputs);
  check("Sign-up form asks for account details only (no school)", !!signUpForm && !("school_id" in signUpForm.inputs) && !("invite_code" in signUpForm.inputs));
  const signupRes = await postForm("/sign-up", "", signUpForm, {
    name: `Reg Tester ${tag}`, email: regEmail, password: regPassword, role: "student", grade_level: "Grade 11",
  });
  let regUser = await one("SELECT id, auth_user_id, email, name, role, status, membership_status, school_id, requested_school_id, password_hash FROM users WHERE lower(email) = $1", regEmail);
  if (regUser?.id) tempUserIds.push(regUser.id);
  if (regUser?.auth_user_id) tempAuthIds.push(regUser.auth_user_id);
  if (signupRes.location.startsWith("/sign-up/check-email")) {
    check("Email/password registration creates an active unverified account", regUser?.status === "active" && regUser?.membership_status === "unverified" && regUser?.school_id === null && regUser?.password_hash === "supabase-auth" && !!regUser?.auth_user_id, JSON.stringify(regUser));
    check("Registration requires email confirmation instead of issuing a session", signupRes.status === 303 && signupRes.location.includes("sent=1") && !signupRes.cookies.some((c) => c.startsWith("schoolink_session=")), `${signupRes.status} ${signupRes.location}`);
    const checkEmailPage = await get(`/sign-up/check-email?email=${encodeURIComponent(regEmail)}&sent=1`);
    check("Check-email page explains the next step", checkEmailPage.status === 200 && checkEmailPage.text.includes(regEmail) && checkEmailPage.text.includes("Check your email to confirm your account"), String(checkEmailPage.status));
    const preConfirm = await signInViaForm(regEmail, regPassword);
    check("Unconfirmed email/password account cannot sign in", preConfirm.status === 303 && preConfirm.location.includes("/sign-in?error=") && /verify\+?your\+?email/i.test(preConfirm.location) && !preConfirm.cookie, `${preConfirm.status} ${preConfirm.location}`);
    const confirmed = await confirmAuthUser(regUser.auth_user_id);
    check("Email confirmation can be completed for the registered identity", confirmed);
    const postConfirm = await signInViaForm(regEmail, regPassword);
    const sessionToken = postConfirm.sessionCookie.split(";")[0].split("=")[1] || "";
    if (sessionToken) sessionTokens.push(sessionToken);
    check("Confirmed email/password account signs in", postConfirm.status === 303 && postConfirm.location === "/dashboard" && !!postConfirm.cookie, `${postConfirm.status} ${postConfirm.location}`);
    if (postConfirm.cookie) {
      const onboardReg = await get("/onboarding", postConfirm.cookie);
      check("New email/password account lands on personal onboarding", onboardReg.status === 200 && onboardReg.text.includes("Welcome") && onboardReg.text.includes("No school connected yet"), String(onboardReg.status));
      const regJoinForm = parseForms(onboardReg.text).find((f) => f.inputs.school_id === "s-northfield" && "invite_code" in f.inputs);
      const regJoinRes = await postForm("/onboarding", postConfirm.cookie, regJoinForm, { school_id: "s-northfield", invite_code: "", child_email: "" });
      const regAfterJoin = await one("SELECT membership_status, school_id, requested_school_id FROM users WHERE id = $1", regUser.id);
      check("Registered user can request school membership without auto-access", regJoinRes.status === 303 && regAfterJoin?.membership_status === "pending" && regAfterJoin?.school_id === null && regAfterJoin?.requested_school_id === "s-northfield", `${regJoinRes.status} ${regJoinRes.location} ${JSON.stringify(regAfterJoin)}`);
    }
  } else {
    const friendlyRateLimit = signupRes.status === 303 && signupRes.location.includes("/sign-up?error=") && /(rate.limit|too many confirmation emails)/i.test(decodeURIComponent(signupRes.location));
    check("Email/password registration creates an active unverified account", false, `Public sign-up did not reach account creation: ${signupRes.status} ${decodeURIComponent(signupRes.location).slice(0, 220)}`);
    check("Registration rate-limit errors are shown as a clear message (no crash)", friendlyRateLimit, `${signupRes.status} ${signupRes.location}`);
    check("Failed email send leaves no partial Schoolink profile", !regUser, JSON.stringify(regUser));
  }

  // Deterministic email-verification gate using an unconfirmed identity (independent of email send quota).
  const gateEmail = `gate-${tag}@schoolink.app`;
  const gatePassword = `Gate-${randomBytes(10).toString("base64url")}!`;
  const gateAuth = await createAuthUser(gateEmail, gatePassword, false);
  tempAuthIds.push(gateAuth.id);
  const gateUser = await makeTempUser("gate", "student", { email: gateEmail, authUserId: gateAuth.id, name: `Gate Tester ${tag}` });
  const gatePre = await signInViaForm(gateEmail, gatePassword);
  check("Unconfirmed auth identity is refused by password sign-in", gatePre.status === 303 && gatePre.location.includes("/sign-in?error=") && /verify\+?your\+?email/i.test(gatePre.location) && !gatePre.cookie, `${gatePre.status} ${gatePre.location}`);
  const gateConfirmed = await confirmAuthUser(gateAuth.id);
  const gateAuthAfter = await (await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${gateAuth.id}`, { headers: authHeaders })).json();
  check("Admin confirmation marks the identity email as confirmed", gateConfirmed && !!gateAuthAfter.email_confirmed_at, String(gateAuthAfter.email_confirmed_at || "unconfirmed"));
  const gatePost = await signInViaForm(gateEmail, gatePassword);
  const gateToken = gatePost.sessionCookie.split(";")[0].split("=")[1] || "";
  if (gateToken) sessionTokens.push(gateToken);
  check("Confirmed account signs in to the dashboard", gatePost.status === 303 && gatePost.location === "/dashboard" && !!gatePost.cookie, `${gatePost.status} ${gatePost.location}`);
  if (gatePost.cookie) {
    const gateBlocked = await get("/classroom", gatePost.cookie);
    check("Confirmed but unverified school membership is still blocked from classes", gateBlocked.status === 307 && gateBlocked.location === "/onboarding?school=required", `${gateBlocked.status} ${gateBlocked.location}`);
    const gatePersonal = await get("/dashboard", gatePost.cookie);
    check("Confirmed account without school membership gets personal dashboard", gatePersonal.status === 200 && gatePersonal.text.includes("Connect your school"), String(gatePersonal.status));
    const gateOnboarding = await get("/onboarding", gatePost.cookie);
    check("Confirmed account without school membership can open onboarding", gateOnboarding.status === 200 && gateOnboarding.text.includes("No school connected yet"), String(gateOnboarding.status));
  }
  void gateUser;

  if (gatePost.cookie) {
    await pool.query("UPDATE users SET school_id = 's-northfield' WHERE id = $1", [gateUser.id]);
    const staleBlocked = await get("/classroom", gatePost.cookie);
    const staleDashboard = await get("/dashboard", gatePost.cookie);
    await pool.query("UPDATE users SET school_id = NULL WHERE id = $1", [gateUser.id]);
    check("App guards block an unverified account even when a stale school_id exists", staleBlocked.status === 307 && staleBlocked.location === "/onboarding?school=required", `${staleBlocked.status} ${staleBlocked.location}`);
    check("Stale school_id is not exposed on the unverified dashboard", staleDashboard.status === 200 && staleDashboard.text.includes("Connect your school") && !staleDashboard.text.includes("Northfield Academy"), String(staleDashboard.status));
  }

  // Parent-link approval must never verify school membership.
  const parentLinkUser = await makeTempUser("pl", "parent", { name: `Parent Link Tester ${tag}` });
  const studentRow = await one("SELECT id, email FROM users WHERE id = 'u-student'");
  const vrPLId = `vr_pl_${tag}`;
  await pool.query(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES ($1,$2,$3,'parent_link',$4,'pending',now())",
    [vrPLId, "s-northfield", parentLinkUser.id, JSON.stringify({ student_id: studentRow.id, student_email: studentRow.email })]
  );
  const adminReqPL = await get("/admin?tab=requests", adminCookie);
  const approvePLForm = parseForms(adminReqPL.text).find((f) => f.inputs.request_id === vrPLId && /approve/i.test(f.html));
  const approvePLRes = await postForm("/admin?tab=requests", adminCookie, approvePLForm, { request_id: vrPLId, decision: "approved" });
  const parentLink = await one("SELECT status FROM parent_links WHERE parent_id = $1 AND student_id = $2", parentLinkUser.id, studentRow.id);
  const parentAfterLink = await one("SELECT status, membership_status, school_id FROM users WHERE id = $1", parentLinkUser.id);
  const parentClassroom = await get("/classroom", parentLinkUser.cookie);
  check("Parent-link approval verifies the family link only, not school membership", approvePLRes.status === 303 && parentLink?.status === "verified" && parentAfterLink?.membership_status === "unverified" && parentAfterLink?.school_id === null, `${approvePLRes.status} ${JSON.stringify(parentLink)} ${JSON.stringify(parentAfterLink)}`);
  check("Parent with only a verified family link is still blocked from school workspace", parentClassroom.status === 307 && parentClassroom.location === "/onboarding?school=required", `${parentClassroom.status} ${parentClassroom.location}`);

  // Rejecting a membership request also rejects any pending parent-link request for that user.
  const rejectedParent = await makeTempUser("plr", "parent", { name: `Rejected Parent ${tag}` });
  await pool.query(
    "UPDATE users SET membership_status = 'pending', requested_school_id = 's-northfield', requested_school_name = 'Northfield Academy', requested_at = now() WHERE id = $1",
    [rejectedParent.id]
  );
  const vrRejectMemberId = `vr_rej_${tag}`;
  const vrRejectLinkId = `vr_rejl_${tag}`;
  await pool.query(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES ($1,$2,$3,'school_membership',$4,'pending',now())",
    [vrRejectMemberId, "s-northfield", rejectedParent.id, JSON.stringify({})]
  );
  await pool.query(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES ($1,$2,$3,'parent_link',$4,'pending',now())",
    [vrRejectLinkId, "s-northfield", rejectedParent.id, JSON.stringify({ student_id: studentRow.id })]
  );
  const adminReqRej = await get("/admin?tab=requests", adminCookie);
  const rejectMemberForm = parseForms(adminReqRej.text).find((f) => f.inputs.request_id === vrRejectMemberId && /reject/i.test(f.html));
  const rejectMemberRes = await postForm("/admin?tab=requests", adminCookie, rejectMemberForm, { request_id: vrRejectMemberId, decision: "rejected" });
  const rejectedAfter = await one("SELECT membership_status, school_id FROM users WHERE id = $1", rejectedParent.id);
  const rejectedLinkAfter = await one("SELECT status FROM verification_requests WHERE id = $1", vrRejectLinkId);
  check("Rejecting membership also rejects pending parent-link requests", rejectMemberRes.status === 303 && rejectedAfter?.membership_status === "rejected" && rejectedAfter?.school_id === null && rejectedLinkAfter?.status === "rejected", `${rejectMemberRes.status} ${JSON.stringify(rejectedAfter)} ${rejectedLinkAfter?.status}`);

  // Pending/unverified membership must not open RLS school rows even if school_id is stale.
  const gateJwtRes = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email: gateEmail, password: gatePassword }),
  });
  const gateJwt = (await gateJwtRes.json()).access_token;
  await pool.query("UPDATE users SET school_id = 's-northfield' WHERE id = $1", [gateUser.id]);
  const rlsUsers = await rest("users?select=id&order=id", gateJwt);
  const rlsClasses = await rest("classes?select=id&limit=5", gateJwt);
  const rlsSubmissions = await rest("submissions?select=id&limit=5", gateJwt);
  await pool.query("UPDATE users SET school_id = NULL WHERE id = $1", [gateUser.id]);
  check("RLS blocks school rows for unverified membership even with a stale school_id", Array.isArray(rlsUsers.body) && rlsUsers.body.every((u) => u.id === gateUser.id) && Array.isArray(rlsClasses.body) && rlsClasses.body.length === 0 && Array.isArray(rlsSubmissions.body) && rlsSubmissions.body.length === 0, `${JSON.stringify(rlsUsers.body).slice(0, 80)} ${JSON.stringify(rlsClasses.body).slice(0, 60)} ${JSON.stringify(rlsSubmissions.body).slice(0, 60)}`);
  const rlsDirectoryPending = await rest("school_directory?select=id&limit=1&status=eq.published", gateJwt);
  check("Unverified account can still read the published directory via RLS", Array.isArray(rlsDirectoryPending.body) && rlsDirectoryPending.body.length === 1, `status ${rlsDirectoryPending.status}`);
} finally {
  // Cleanup: remove only rows created by this test.
  try {
    for (const token of sessionTokens) await pool.query("DELETE FROM sessions WHERE token = $1", [token]).catch(() => {});
    for (const id of tempUserIds) {
      await pool.query("DELETE FROM sessions WHERE user_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM parent_links WHERE parent_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM verification_requests WHERE user_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM school_requests WHERE user_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM notifications WHERE user_id = $1", [id]).catch(() => {});
      await pool.query("DELETE FROM audit_logs WHERE actor_id = $1 OR target = $1", [id]).catch(() => {});
    }
    for (const schoolId of tempSchoolIds) {
      await pool.query("DELETE FROM verification_requests WHERE school_id = $1", [schoolId]).catch(() => {});
    }
    await pool.query("DELETE FROM school_requests WHERE school_name LIKE $1 OR directory_id = ANY($2::text[])", [`%${tag}%`, tempDirectoryIds.length ? tempDirectoryIds : ["__none__"]]).catch(() => {});
    for (const id of tempUserIds) await pool.query("DELETE FROM users WHERE id = $1", [id]).catch(() => {});
    for (const id of tempSchoolIds) await pool.query("DELETE FROM schools WHERE id = $1", [id]).catch(() => {});
    for (const id of tempDirectoryIds) await pool.query("DELETE FROM school_directory WHERE id = $1", [id]).catch(() => {});
    for (const id of tempUserIds) await pool.query("DELETE FROM audit_logs WHERE actor_id = $1 OR target = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM notifications WHERE body LIKE $1 OR title LIKE $1", [`%${tag}%`]).catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE meta LIKE $1", [`%${tag}%`]).catch(() => {});
    await pool.query("DELETE FROM sessions WHERE created_at >= $1 AND user_agent = 'schoolink-registration-directory-test'", [startedAt]).catch(() => {});
  } catch (error) {
    console.log("Cleanup warning:", error instanceof Error ? error.message : error);
  }
  for (const authId of [...new Set(tempAuthIds)]) await deleteAuthUser(authId);
  for (const id of tempUserIds) {
    try {
      const row = await one("SELECT auth_user_id FROM users WHERE id = $1", [id]);
      if (row?.auth_user_id) await deleteAuthUser(row.auth_user_id);
    } catch {}
  }
  await pool.end();
}

console.log(`\nRegistration & directory suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
