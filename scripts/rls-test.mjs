/**
 * Proves the Supabase Data API policies with real anon and user JWTs.
 * Requires the server-independent RLS policies (scripts/apply-rls.mjs).
 * Usage: node --env-file=.env.local scripts/rls-test.mjs
 */
const URL_BASE = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_BASE || !ANON || !SERVICE) {
  console.error("SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(1);
}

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

async function tokenFor(email, password = "Schoolink1!") {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Supabase Auth sign-in failed for ${email}: ${res.status} ${await res.text()}`);
  const body = await res.json();
  return body.access_token;
}

async function rest(path, jwt, init = {}) {
  const res = await fetch(`${URL_BASE}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${jwt || ANON}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, ok: res.ok };
}

const anonUsers = await rest("users?select=id,email&limit=5");
check("anon cannot read users", !Array.isArray(anonUsers.body) || anonUsers.body.length === 0, `status ${anonUsers.status}`);

const anonRegistry = await rest("registry?select=id&limit=5");
check("anon cannot read the registry", !Array.isArray(anonRegistry.body) || anonRegistry.body.length === 0, `status ${anonRegistry.status}`);

const teacher = await tokenFor("teacher@schoolink.app");
const student = await tokenFor("student@schoolink.app");
const parent = await tokenFor("parent@schoolink.app");
const otherSchool = await tokenFor("nair@schoolink.app");
console.log("Supabase Auth issued four access tokens.");

const teacherUsers = await rest("users?select=id,school_id,role&order=id", teacher);
check(
  "teacher sees only Northfield active users",
  Array.isArray(teacherUsers.body) &&
    teacherUsers.body.length > 0 &&
    teacherUsers.body.every((u) => u.school_id === "s-northfield") &&
    !teacherUsers.body.some((u) => u.id === "u-teacher2"),
  `status ${teacherUsers.status}, ${Array.isArray(teacherUsers.body) ? teacherUsers.body.length : "?"} rows`
);

const studentUsers = await rest("users?select=id&order=id", student);
check(
  "student cannot list other school users",
  !Array.isArray(studentUsers.body) || studentUsers.body.every((u) => u.id === "u-student"),
  `status ${studentUsers.status}, ${Array.isArray(studentUsers.body) ? studentUsers.body.length : "?"} rows`
);

const parentUsers = await rest("users?select=id&order=id", parent);
check(
  "parent cannot list other school users",
  !Array.isArray(parentUsers.body) || parentUsers.body.every((u) => u.id === "u-parent"),
  `status ${parentUsers.status}, ${Array.isArray(parentUsers.body) ? parentUsers.body.length : "?"} rows`
);

const otherUsers = await rest("users?select=id,school_id&order=id", otherSchool);
check(
  "Rivergate teacher sees only Rivergate",
  Array.isArray(otherUsers.body) && otherUsers.body.length > 0 && otherUsers.body.every((u) => u.school_id === "s-rivergate"),
  `status ${otherUsers.status}`
);

const teacherSubs = await rest("submissions?select=id,student_id", teacher);
check(
  "teacher reads same-school submissions only",
  Array.isArray(teacherSubs.body) && teacherSubs.body.length > 0 && teacherSubs.body.every((s) => ["u-student", "u-student2"].includes(s.student_id)),
  `status ${teacherSubs.status}`
);

const studentSubs = await rest("submissions?select=id,student_id", student);
check(
  "student reads only their own submissions",
  Array.isArray(studentSubs.body) && studentSubs.body.length > 0 && studentSubs.body.every((s) => s.student_id === "u-student"),
  `status ${studentSubs.status}, ${JSON.stringify(studentSubs.body).slice(0, 120)}`
);

const parentSubs = await rest("submissions?select=id,student_id", parent);
check(
  "parent reads only the verified child",
  Array.isArray(parentSubs.body) && parentSubs.body.length > 0 && parentSubs.body.every((s) => s.student_id === "u-student"),
  `status ${parentSubs.status}`
);

const links = await rest("parent_links?select=id,parent_id,student_id", parent);
check(
  "parent reads only their own family link",
  Array.isArray(links.body) && links.body.length === 1 && links.body[0].parent_id === "u-parent",
  `status ${links.status}`
);

const sessions = await rest("sessions?select=token&limit=1", teacher);
check("sessions are not exposed to users", !Array.isArray(sessions.body) || sessions.body.length === 0, `status ${sessions.status}`);

const invites = await rest("invites?select=code&limit=1", teacher);
check("invites are not exposed to users", !Array.isArray(invites.body) || invites.body.length === 0, `status ${invites.status}`);

const auditStudent = await rest("audit_logs?select=id", student);
check("students cannot read audit logs", !Array.isArray(auditStudent.body) || auditStudent.body.length === 0, `status ${auditStudent.status}`);

const auditAdmin = await rest("audit_logs?select=id&limit=5", await tokenFor("admin@schoolink.app"));
check("school admin can read school audit logs", Array.isArray(auditAdmin.body) && auditAdmin.body.length > 0, `status ${auditAdmin.status}`);

const registry = await rest("registry?select=id&limit=1000", teacher);
check("authenticated users read the feature registry", Array.isArray(registry.body) && registry.body.length > 0, `status ${registry.status}`);

const before = await fetch(`${URL_BASE}/rest/v1/users?select=name&id=eq.u-student`, {
  headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
}).then((r) => r.json());

const update = await rest("users?id=eq.u-student", teacher, {
  method: "PATCH",
  headers: { Prefer: "return=representation" },
  body: JSON.stringify({ name: "Policy Breach" }),
});
check(
  "direct writes are denied",
  !Array.isArray(update.body) || update.body.length === 0 || update.status >= 400,
  `status ${update.status}`
);
const after = await fetch(`${URL_BASE}/rest/v1/users?select=name&id=eq.u-student`, {
  headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
}).then((r) => r.json());
check(
  "student name was not changed",
  Array.isArray(before) && Array.isArray(after) && before[0]?.name === after[0]?.name,
  `${before[0]?.name} -> ${after[0]?.name}`
);

// File rows respect class membership and ownership.
const anonFiles = await rest("files?select=id,storage_key", null);
check("anon cannot read file metadata", !Array.isArray(anonFiles.body) || anonFiles.body.length === 0, `status ${anonFiles.status}`);
const otherFiles = await rest("files?select=id,storage_key", otherSchool);
check("other school cannot read Northfield files", !Array.isArray(otherFiles.body) || otherFiles.body.length === 0, `status ${otherFiles.status}`);

console.log(`\nRLS suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
