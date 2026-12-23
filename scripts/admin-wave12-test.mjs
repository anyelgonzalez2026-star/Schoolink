/**
 * School Administration wave-12 suite. Real forms, real rows, role and school checks.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/admin-wave12-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `Admin Audit ${suffix}`;
const tokens = {
  admin: `adm12-admin-${suffix}`,
  teacher: `adm12-teacher-${suffix}`,
  teacher2: `adm12-teacher2-${suffix}`,
  student: `adm12-student-${suffix}`,
  district: `adm12-district-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const createdIds = [];
let adminUser;
let teacher;
let otherTeacher;
let student;
let district;

async function cleanup() {
  if (createdIds.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]).catch(() => {});
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]).catch(() => {});
  }
  await pool.query("DELETE FROM records WHERE title LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM records WHERE body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
}

try {
  adminUser = await one("SELECT * FROM users WHERE id = 'u-admin'");
  teacher = await one("SELECT * FROM users WHERE id = 'u-teacher'");
  otherTeacher = await one("SELECT * FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT * FROM users WHERE id = 'u-student'");
  district = await one("SELECT * FROM users WHERE id = 'u-district'")
    || await one("SELECT * FROM users WHERE role = 'district_admin' LIMIT 1");
  if (!adminUser || !teacher || !otherTeacher || !student) throw new Error("Admin fixtures are missing.");
  await cleanup();
  for (const [token, user] of [
    [tokens.admin, adminUser], [tokens.teacher, teacher], [tokens.teacher2, otherTeacher],
    [tokens.student, student], [tokens.district, district],
  ]) {
    if (!user) continue;
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, user.id]);
  }

  const gov = (kind) => `/admin?tab=governance&kind=${kind}`;

  /* --------------------------------- School profile --------------------------------- */
  let page = await get(gov("profile"), "admin");
  check("SK-0601 create school profile version", page.status === 200, String(page.status));
  let form = findForm(page.text, ["kind", "title", "mission"], "Create");
  let posted = await post(gov("profile"), "admin", form, {
    kind: "profile", title: `${marker} Profile`, mission: `${marker} mission statement`,
    contact_email: "office@northfield.example", phone: "555-0100", website: "https://northfield.example", address: "1 Main Street",
  });
  const profile = await one("SELECT * FROM records WHERE app = 'admin_school_profile' AND title = $1", `${marker} Profile`);
  if (profile) createdIds.push(profile.id);
  check("SK-0601 create school profile version", [200, 302, 303, 307].includes(posted.status) && !!profile && String(profile.body).includes("mission statement"), `${posted.status}`);

  const profileSearch = await get(`${gov("profile")}&q=${encodeURIComponent(marker)}`, "admin");
  const profileMiss = await get(`${gov("profile")}&q=zzz-no-profile-zzz`, "admin");
  check("SK-0604 search school profile versions", profileSearch.text.includes(`${marker} Profile`) && !profileMiss.text.includes(`${marker} Profile`));

  form = findForm(profileSearch.text, ["kind", "id", "mode"], "Organize");
  posted = await post(gov("profile"), "admin", form, { kind: "profile", id: profile?.id, mode: "pin" });
  check("SK-0605 organize school profile version", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", profile?.id))?.meta || "{}").pinned === true);

  page = await get(gov("profile"), "admin");
  form = findForm(page.text, ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("profile"), "admin", form, { kind: "profile", id: profile?.id, audience: "staff", staff_ids: teacher.id, message: `${marker} profile share` });
  const profileAfterShare = await one("SELECT visibility, meta FROM records WHERE id = $1", profile?.id);
  check("SK-0606 share school profile version", [200, 302, 303, 307].includes(posted.status) && profileAfterShare?.visibility === "school" && JSON.parse(profileAfterShare?.meta || "{}").shared_with?.includes(teacher.id), `${posted.status}`);

  form = findForm(await get(gov("profile"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("profile"), "admin", form, { kind: "profile", id: profile?.id, message: `${marker} profile notice` });
  check("SK-0607 notify school profile staff", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher.id, `%${marker}%`)), `${posted.status}`);

  page = await get(gov("profile"), "admin");
  form = findForm(page.text, ["kind", "id", "decision", "note"]);
  posted = await post(gov("profile"), "admin", form, { kind: "profile", id: profile?.id, decision: "approved", note: `${marker} profile approved` });
  const profileAfterReview = await one("SELECT status, meta FROM records WHERE id = $1", profile?.id);
  check("SK-0608 review school profile version", [200, 302, 303, 307].includes(posted.status) && profileAfterReview?.status === "approved" && String(profileAfterReview?.meta).includes("profile approved"));

  /* --------------------------------- Staff directory --------------------------------- */
  page = await get(gov("staff"), "admin");
  form = findForm(page.text, ["kind", "staff_id", "title"], "Create");
  posted = await post(gov("staff"), "admin", form, {
    kind: "staff", staff_id: teacher.id, title: `${marker} Directory`, department: "Science", room: "Lab 204",
    phone: "555-0142", subjects: "Biology", bio: `${marker} directory note`,
  });
  const staffRec = await one("SELECT * FROM records WHERE app = 'admin_staff_record' AND title = $1", `${marker} Directory`);
  if (staffRec) createdIds.push(staffRec.id);
  check("SK-0611 create staff directory entry", [200, 302, 303, 307].includes(posted.status) && !!staffRec && String(staffRec.meta).includes("Lab 204"), `${posted.status}`);

  page = await get(gov("staff"), "admin");
  form = findForm(page.text, ["kind", "id", "title", "room"], "Save changes");
  posted = await post(gov("staff"), "admin", form, {
    kind: "staff", id: staffRec?.id, staff_id: teacher.id, title: `${marker} Directory`, department: "Science",
    room: "Lab 210", phone: "555-0142", subjects: "Biology, Chemistry", bio: `${marker} updated directory`,
  });
  check("SK-0612 edit staff directory entry", [200, 302, 303, 307].includes(posted.status) && String((await one("SELECT meta FROM records WHERE id = $1", staffRec?.id))?.meta).includes("Lab 210"), `${posted.status}`);

  const duplicatePost = await post(gov("staff"), "admin", findForm(await get(gov("staff"), "admin").then((r) => r.text), ["kind", "staff_id", "title"], "Create"), {
    kind: "staff", staff_id: teacher.id, title: `${marker} Duplicate`,
  });
  check("SK-0611 duplicate staff directory is refused", [200, 302, 303, 307].includes(duplicatePost.status) && !(await one("SELECT id FROM records WHERE title = $1", `${marker} Duplicate`)));

  form = findForm(await get(gov("staff"), "admin").then((r) => r.text), ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("staff"), "admin", form, { kind: "staff", id: staffRec?.id, audience: "school_staff", staff_ids: "", message: `${marker} staff share` });
  check("SK-0616 share staff directory entry", [200, 302, 303, 307].includes(posted.status) && String((await one("SELECT meta FROM records WHERE id = $1", staffRec?.id))?.meta).includes("shared_all"));

  form = findForm(await get(gov("staff"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("staff"), "admin", form, { kind: "staff", id: staffRec?.id, message: `${marker} staff notified` });
  check("SK-0617 notify staff directory", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2", teacher.id, `%${marker} staff notified%`)));

  form = findForm(await get(gov("staff"), "admin").then((r) => r.text), ["kind", "id", "decision", "note"]);
  posted = await post(gov("staff"), "admin", form, { kind: "staff", id: staffRec?.id, decision: "approved", note: `${marker} staff approved` });
  check("SK-0618 review staff directory entry", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", staffRec?.id))?.status === "approved");

  const staffHistory = await all("SELECT action FROM audit_logs WHERE target = $1", staffRec?.id);
  check("SK-0619 staff directory history", ["admin.staff.create", "admin.staff.update", "admin.staff.share", "admin.staff.review"].every((action) => staffHistory.some((row) => row.action === action)), staffHistory.map((row) => row.action).join(","));

  /* --------------------------------- Role administration --------------------------------- */
  page = await get(gov("role"), "admin");
  form = findForm(page.text, ["kind", "title", "role_key", "permissions"], "Create");
  posted = await post(gov("role"), "admin", form, {
    kind: "role", title: `${marker} Role`, role_key: `audit_role_${suffix}`,
    permissions: "View school analytics, review policies", description: `${marker} role purpose`, active: "active",
  });
  const role = await one("SELECT * FROM records WHERE app = 'admin_role_definition' AND title = $1", `${marker} Role`);
  if (role) createdIds.push(role.id);
  check("SK-0621 create role definition", [200, 302, 303, 307].includes(posted.status) && !!role && String(role.meta).includes("audit_role_"), `${posted.status}`);

  const roleView = await get(`${gov("role")}&q=${encodeURIComponent(marker)}`, "admin");
  check("SK-0623 view role definition", roleView.status === 200 && roleView.text.includes(`${marker} Role`) && roleView.text.includes("audit_role_"));
  check("SK-0624 search role definitions", roleView.text.includes(`${marker} Role`) && !(await get(`${gov("role")}&q=zzz-no-role-zzz`, "admin")).text.includes(`${marker} Role`));

  form = findForm(roleView.text, ["kind", "id", "mode"], "Organize");
  posted = await post(gov("role"), "admin", form, { kind: "role", id: role?.id, mode: "pin" });
  check("SK-0625 organize role definitions", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", role?.id))?.meta || "{}").pinned === true);

  form = findForm(await get(gov("role"), "admin").then((r) => r.text), ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("role"), "admin", form, { kind: "role", id: role?.id, audience: "staff", staff_ids: teacher.id, message: `${marker} role share` });
  check("SK-0626 share role definition", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", role?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  form = findForm(await get(gov("role"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("role"), "admin", form, { kind: "role", id: role?.id, message: `${marker} role notice` });
  check("SK-0627 notify role staff", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2", teacher.id, `%${marker} role notice%`)));

  form = findForm(await get(gov("role"), "admin").then((r) => r.text), ["kind", "id", "decision", "note"]);
  posted = await post(gov("role"), "admin", form, { kind: "role", id: role?.id, decision: "approved", note: `${marker} role approved` });
  check("SK-0628 review role definition", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", role?.id))?.status === "approved");

  const roleHistory = await all("SELECT action FROM audit_logs WHERE target = $1", role?.id);
  check("SK-0629 role definition history", ["admin.role.create", "admin.role.organize", "admin.role.share", "admin.role.review"].every((action) => roleHistory.some((row) => row.action === action)));

  const roleCsv = await get("/api/admin/governance/export?kind=role", "admin");
  check("SK-0630 role definition report", roleCsv.status === 200 && roleCsv.text.includes(`${marker} Role`) && /private, no-store/i.test(roleCsv.headers.get("cache-control") || ""));

  /* --------------------------------- School-wide settings --------------------------------- */
  page = await get(gov("setting"), "admin");
  form = findForm(page.text, ["kind", "title", "setting_key", "value"], "Create");
  posted = await post(gov("setting"), "admin", form, {
    kind: "setting", title: `${marker} Setting`, setting_key: `audit_setting_${suffix}`, value: "class",
    category: "teaching", notes: `${marker} setting note`,
  });
  const setting = await one("SELECT * FROM records WHERE app = 'admin_school_setting' AND title = $1", `${marker} Setting`);
  if (setting) createdIds.push(setting.id);
  check("SK-0641 create school-wide setting", [200, 302, 303, 307].includes(posted.status) && !!setting && String(setting.subtitle).includes("audit_setting_"), `${posted.status}`);

  const settingSearch = await get(`${gov("setting")}&q=${encodeURIComponent(marker)}`, "admin");
  check("SK-0644 search school-wide settings", settingSearch.text.includes(`${marker} Setting`) && !(await get(`${gov("setting")}&q=zzz-no-setting-zzz`, "admin")).text.includes(`${marker} Setting`));

  form = findForm(settingSearch.text, ["kind", "id", "mode"], "Organize");
  posted = await post(gov("setting"), "admin", form, { kind: "setting", id: setting?.id, mode: "pin" });
  check("SK-0645 organize school-wide settings", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setting?.id))?.meta || "{}").pinned === true);

  form = findForm(await get(gov("setting"), "admin").then((r) => r.text), ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("setting"), "admin", form, { kind: "setting", id: setting?.id, audience: "staff", staff_ids: teacher.id, message: `${marker} setting share` });
  check("SK-0646 share school-wide setting", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setting?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  form = findForm(await get(gov("setting"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("setting"), "admin", form, { kind: "setting", id: setting?.id, message: `${marker} setting notice` });
  check("SK-0647 notify setting staff", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2", teacher.id, `%${marker} setting notice%`)));

  form = findForm(await get(gov("setting"), "admin").then((r) => r.text), ["kind", "id", "decision", "note"]);
  posted = await post(gov("setting"), "admin", form, { kind: "setting", id: setting?.id, decision: "approved", note: `${marker} setting approved` });
  check("SK-0648 review school-wide setting", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", setting?.id))?.status === "approved");

  const settingHistory = await all("SELECT action FROM audit_logs WHERE target = $1", setting?.id);
  check("SK-0649 school-wide setting history", ["admin.setting.create", "admin.setting.share", "admin.setting.review"].every((action) => settingHistory.some((row) => row.action === action)));

  const settingCsv = await get("/api/admin/governance/export?kind=setting", "admin");
  check("SK-0650 school-wide setting report", settingCsv.status === 200 && settingCsv.text.includes(`${marker} Setting`) && /private, no-store/i.test(settingCsv.headers.get("cache-control") || ""));

  /* --------------------------------- School policies --------------------------------- */
  page = await get("/admin?tab=policies", "admin");
  form = findForm(page.text, ["title", "audience", "summary", "body"], "Save policy");
  posted = await post("/admin?tab=policies", "admin", form, {
    title: `${marker} Policy`, audience: "staff", summary: `${marker} policy summary`,
    body: `${marker} policy text`, effective_date: "2026-12-20", status: "draft",
  });
  const policy = await one("SELECT * FROM records WHERE app = 'policy' AND title = $1", `${marker} Policy`);
  if (policy) createdIds.push(policy.id);
  check("SK-0632 edit school policy", !!policy);
  page = await get("/admin?tab=policies", "admin");
  form = findForm(page.text, ["policy_id", "title", "body"], "Save new version");
  posted = await post("/admin?tab=policies", "admin", form, {
    policy_id: policy?.id, title: `${marker} Policy`, audience: "staff", summary: `${marker} policy summary`,
    body: `${marker} policy text v2`, effective_date: "2026-12-21",
  });
  check("SK-0632 edit school policy", [200, 302, 303, 307].includes(posted.status) && String((await one("SELECT body FROM records WHERE id = $1", policy?.id))?.body).includes("v2"), `${posted.status}`);

  const policySearch = await get(`/admin?tab=policies&q=${encodeURIComponent(marker)}`, "admin");
  const policyMiss = await get("/admin?tab=policies&q=zzz-no-policy-zzz", "admin");
  check("SK-0634 search school policies", policySearch.text.includes(`${marker} Policy`) && !policyMiss.text.includes(`${marker} Policy`));

  form = findForm(policySearch.text, ["policy_id", "mode"], "Organize");
  posted = await post("/admin?tab=policies", "admin", form, { policy_id: policy?.id, mode: "pin" });
  check("SK-0635 organize school policy", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", policy?.id))?.meta || "{}").pinned === true);

  form = findForm(await get("/admin?tab=policies", "admin").then((r) => r.text), ["policy_id", "audience"], "Save audience");
  posted = await post("/admin?tab=policies", "admin", form, { policy_id: policy?.id, audience: "students" });
  check("SK-0636 share school policy audience", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT visibility FROM records WHERE id = $1", policy?.id))?.visibility === "students");

  const policyHistory = await all("SELECT action FROM audit_logs WHERE target = $1", policy?.id);
  check("SK-0639 school policy history", ["policy.update", "policy.organize", "policy.share"].every((action) => policyHistory.some((row) => row.action === action)), policyHistory.map((row) => row.action).join(","));

  const policyCsv = await get("/api/admin/governance/export?kind=policy", "admin");
  check("SK-0640 school policy report", policyCsv.status === 200 && policyCsv.text.includes(`${marker} Policy`) && /private, no-store/i.test(policyCsv.headers.get("cache-control") || ""));

  /* --------------------------------- School operations --------------------------------- */
  page = await get("/admin?tab=operations", "teacher");
  form = findForm(page.text, ["category", "priority", "title", "details"], "Submit request");
  posted = await post("/admin?tab=operations", "teacher", form, {
    category: "technology", priority: "high", title: `${marker} Request`, details: `${marker} request details`,
  });
  const request = await one("SELECT * FROM records WHERE app = 'school_request' AND title = $1", `${marker} Request`);
  if (request) createdIds.push(request.id);
  const teacherRequestPage = await get("/admin?tab=operations", "teacher");
  check("SK-0663 view school operation request", !!request && request.owner_id === teacher.id && teacherRequestPage.text.includes(`${marker} Request`));

  page = await get("/admin?tab=operations", "admin");
  check("SK-0672 edit school operation request", page.status === 200 && page.text.includes(`${marker} Request`));
  form = findForm(page.text, ["request_id", "title", "category", "priority"], "Save request");
  posted = await post("/admin?tab=operations", "admin", form, {
    request_id: request?.id, title: `${marker} Request`, category: "facilities", priority: "urgent", details: `${marker} edited details`,
  });
  const requestAfter = await one("SELECT subtitle, body, meta FROM records WHERE id = $1", request?.id);
  check("SK-0672 edit school operation request", [200, 302, 303, 307].includes(posted.status) && requestAfter?.subtitle === "facilities" && String(requestAfter?.body).includes("edited details") && String(requestAfter?.meta).includes("urgent"), `${posted.status}`);

  const requestSearch = await get(`/admin?tab=operations&q=${encodeURIComponent(marker)}`, "admin");
  check("SK-0674 search school operations", requestSearch.text.includes(`${marker} Request`) && !(await get("/admin?tab=operations&q=zzz-no-request-zzz", "admin")).text.includes(`${marker} Request`));

  form = findForm(requestSearch.text, ["request_id", "mode"], "Organize");
  posted = await post("/admin?tab=operations", "admin", form, { request_id: request?.id, mode: "pin" });
  check("SK-0675 organize school operations", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", request?.id))?.meta || "{}").pinned === true);

  form = findForm(await get("/admin?tab=operations", "admin").then((r) => r.text), ["request_id", "staff_ids"]);
  posted = await post("/admin?tab=operations", "admin", form, { request_id: request?.id, staff_ids: teacher.id, message: `${marker} request share` });
  check("SK-0676 share school operations request", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", request?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  // The operations board and the approvals queue use the same stored request.
  form = findForm(await get("/admin?tab=operations", "admin").then((r) => r.text), ["request_id", "mode"], "Organize");
  posted = await post("/admin?tab=operations", "admin", form, { request_id: request?.id, mode: "pin" });
  check("SK-0665 organize school operations entry", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", request?.id))?.meta || "{}").pinned === true);

  form = findForm(await get("/admin?tab=operations", "admin").then((r) => r.text), ["request_id", "staff_ids"]);
  posted = await post("/admin?tab=operations", "admin", form, { request_id: request?.id, staff_ids: teacher.id, message: `${marker} operations share` });
  check("SK-0666 share school operations entry", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", request?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  form = findForm(await get("/admin?tab=operations", "admin").then((r) => r.text), ["request_id", "note"], "Approve");
  posted = await post("/admin?tab=operations", "admin", form, { request_id: request?.id, note: `${marker} approved`, decision: "approved" });
  check("SK-0668 review school operations request", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", request?.id))?.status === "approved", `${posted.status}`);

  const requestHistory = await all("SELECT action FROM audit_logs WHERE target = $1", request?.id);
  check("SK-0669 school operations history", ["school_request.edit", "school_request.organize", "school_request.share", "request.approved"].every((action) => requestHistory.some((row) => row.action === action)), requestHistory.map((row) => row.action).join(","));

  const requestCsv = await get("/api/admin/governance/export?kind=request", "admin");
  check("SK-0670 school operations report", requestCsv.status === 200 && requestCsv.text.includes(`${marker} Request`) && /private, no-store/i.test(requestCsv.headers.get("cache-control") || ""));
  check("SK-0679 history approvals and requests", ["school_request.edit", "school_request.organize", "school_request.share", "request.approved"].every((action) => requestHistory.some((row) => row.action === action)), requestHistory.map((row) => row.action).join(","));
  check("SK-0680 report approvals and requests", requestCsv.status === 200 && requestCsv.text.includes(`${marker} Request`) && requestCsv.text.includes("priority") && /private, no-store/i.test(requestCsv.headers.get("cache-control") || ""));

  /* --------------------------------- Reporting definitions --------------------------------- */
  page = await get(gov("reportdef"), "admin");
  form = findForm(page.text, ["kind", "title", "report_type", "definition"], "Create");
  posted = await post(gov("reportdef"), "admin", form, {
    kind: "reportdef", title: `${marker} Report`, report_type: "attendance", frequency: "weekly",
    recipients: "Principal", definition: `${marker} definition`,
  });
  const report = await one("SELECT * FROM records WHERE app = 'admin_report_definition' AND title = $1", `${marker} Report`);
  if (report) createdIds.push(report.id);
  check("SK-0682 edit school reporting definition", [200, 302, 303, 307].includes(posted.status) && !!report);

  page = await get(gov("reportdef"), "admin");
  form = findForm(page.text, ["kind", "id", "title", "definition"], "Save changes");
  posted = await post(gov("reportdef"), "admin", form, {
    kind: "reportdef", id: report?.id, title: `${marker} Report`, report_type: "grades", frequency: "monthly",
    recipients: "Principal, counselor", definition: `${marker} edited definition`,
  });
  check("SK-0682 edit school reporting definition", [200, 302, 303, 307].includes(posted.status) && String((await one("SELECT meta FROM records WHERE id = $1", report?.id))?.meta).includes("edited definition"), `${posted.status}`);

  const reportSearch = await get(`${gov("reportdef")}&q=${encodeURIComponent(marker)}`, "admin");
  check("SK-0684 search school reporting definitions", reportSearch.text.includes(`${marker} Report`) && !(await get(`${gov("reportdef")}&q=zzz-no-report-zzz`, "admin")).text.includes(`${marker} Report`));

  form = findForm(reportSearch.text, ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("reportdef"), "admin", form, { kind: "reportdef", id: report?.id, audience: "staff", staff_ids: teacher.id, message: `${marker} report share` });
  check("SK-0686 share school reporting definition", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", report?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  form = findForm(await get(gov("reportdef"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("reportdef"), "admin", form, { kind: "reportdef", id: report?.id, message: `${marker} report notice` });
  check("SK-0687 notify reporting staff", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2", teacher.id, `%${marker} report notice%`)));

  form = findForm(await get(gov("reportdef"), "admin").then((r) => r.text), ["kind", "id", "decision", "note"]);
  posted = await post(gov("reportdef"), "admin", form, { kind: "reportdef", id: report?.id, decision: "approved", note: `${marker} report approved` });
  check("SK-0688 review school reporting definition", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", report?.id))?.status === "approved");

  const reportHistory = await all("SELECT action FROM audit_logs WHERE target = $1", report?.id);
  check("SK-0689 school reporting history", ["admin.reportdef.create", "admin.reportdef.update", "admin.reportdef.share", "admin.reportdef.review"].every((action) => reportHistory.some((row) => row.action === action)));

  /* --------------------------------- Administrative audit --------------------------------- */
  const auditEntry = await one("SELECT id, action FROM audit_logs WHERE school_id = $1 ORDER BY created_at DESC LIMIT 1", adminUser.school_id);
  page = await get(gov("audit_review"), "admin");
  form = findForm(page.text, ["kind", "audit_id", "title", "finding"], "Create");
  posted = await post(gov("audit_review"), "admin", form, {
    kind: "audit_review", audit_id: auditEntry?.id, title: `${marker} Review`, severity: "high",
    finding: `${marker} audit finding`, remediation: `${marker} remediation`, state: "open",
  });
  const review = await one("SELECT * FROM records WHERE app = 'admin_audit_review' AND title = $1", `${marker} Review`);
  if (review) createdIds.push(review.id);
  check("SK-0692 edit administrative audit review", [200, 302, 303, 307].includes(posted.status) && !!review && String(review.meta).includes("audit finding"), `${posted.status}`);

  page = await get(gov("audit_review"), "admin");
  form = findForm(page.text, ["kind", "id", "title", "finding"], "Save changes");
  posted = await post(gov("audit_review"), "admin", form, {
    kind: "audit_review", id: review?.id, audit_id: auditEntry?.id, title: `${marker} Review`, severity: "normal",
    finding: `${marker} edited finding`, remediation: `${marker} edited remediation`, state: "in_review",
  });
  check("SK-0692 edit administrative audit review", [200, 302, 303, 307].includes(posted.status) && String((await one("SELECT meta FROM records WHERE id = $1", review?.id))?.meta).includes("edited finding"), `${posted.status}`);

  form = findForm(await get(gov("audit_review"), "admin").then((r) => r.text), ["kind", "id", "mode"], "Organize");
  posted = await post(gov("audit_review"), "admin", form, { kind: "audit_review", id: review?.id, mode: "pin" });
  check("SK-0695 organize administrative audit review", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", review?.id))?.meta || "{}").pinned === true);

  form = findForm(await get(gov("audit_review"), "admin").then((r) => r.text), ["kind", "id", "audience", "staff_ids"]);
  posted = await post(gov("audit_review"), "admin", form, { kind: "audit_review", id: review?.id, audience: "staff", staff_ids: teacher.id, message: `${marker} audit share` });
  check("SK-0696 share administrative audit review", [200, 302, 303, 307].includes(posted.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", review?.id))?.meta || "{}").shared_with?.includes(teacher.id));

  form = findForm(await get(gov("audit_review"), "admin").then((r) => r.text), ["kind", "id", "message"], "Notify");
  posted = await post(gov("audit_review"), "admin", form, { kind: "audit_review", id: review?.id, message: `${marker} audit notice` });
  check("SK-0697 notify audit staff", [200, 302, 303, 307].includes(posted.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2", teacher.id, `%${marker} audit notice%`)));

  form = findForm(await get(gov("audit_review"), "admin").then((r) => r.text), ["kind", "id", "decision", "note"]);
  posted = await post(gov("audit_review"), "admin", form, { kind: "audit_review", id: review?.id, decision: "changes_requested", note: `${marker} audit changes` });
  check("SK-0698 review administrative audit finding", [200, 302, 303, 307].includes(posted.status) && (await one("SELECT status FROM records WHERE id = $1", review?.id))?.status === "changes_requested");

  const auditHistory = await all("SELECT action FROM audit_logs WHERE target = $1", review?.id);
  check("SK-0699 administrative audit history", ["admin.audit_review.create", "admin.audit_review.update", "admin.audit_review.share", "admin.audit_review.review"].every((action) => auditHistory.some((row) => row.action === action)));

  const auditCsv = await get("/api/admin/governance/export?kind=audit_review", "admin");
  check("SK-0700 administrative audit report", auditCsv.status === 200 && auditCsv.text.includes(`${marker} Review`) && /private, no-store/i.test(auditCsv.headers.get("cache-control") || ""));

  /* --------------------------------- Authorization and isolation --------------------------------- */
  const teacherPage = await get("/admin?tab=governance&kind=role", "teacher");
  check("teacher cannot open the administration library", [302, 303, 307].includes(teacherPage.status) && String(teacherPage.location || "").includes("/dashboard"), `${teacherPage.status} ${teacherPage.location || ""}`);

  const teacherCreate = await post(gov("role"), "teacher", findForm(await get(gov("role"), "admin").then((r) => r.text), ["kind", "title", "role_key", "permissions"], "Create"), {
    kind: "role", title: `${marker} Forged`, role_key: `forged_${suffix}`, permissions: "all", description: "forged",
  });
  check("teacher cannot create a role definition", [200, 302, 303, 307, 500].includes(teacherCreate.status) && !(await one("SELECT id FROM records WHERE title = $1", `${marker} Forged`)));

  const districtPage = await get("/admin?tab=governance&kind=setting", "district");
  check("district administrator cannot open school governance", [302, 303, 307].includes(districtPage.status), `${districtPage.status}`);

  const otherSchoolCsv = await get("/api/admin/governance/export?kind=role", "teacher2");
  check("another school cannot export school administration", otherSchoolCsv.status === 403, String(otherSchoolCsv.status));
  const studentCsv = await get("/api/admin/governance/export?kind=policy", "student");
  check("student cannot export school administration", studentCsv.status === 403, String(studentCsv.status));

  const teacherCsv = await get("/api/admin/governance/export?kind=role", "teacher");
  check("teacher cannot export school administration", teacherCsv.status === 403, String(teacherCsv.status));

  const cleanPage = await get(gov("audit_review"), "admin");
  check("governance page renders audit review form", cleanPage.status === 200 && cleanPage.text.includes("Audit reviews") && cleanPage.text.includes("Choose an audit entry"));
} catch (error) {
  failed++;
  console.log("FAIL  suite error —", error instanceof Error ? error.message : String(error));
} finally {
  await cleanup();
  console.log(`\nSchool administration suite: ${passed} passed, ${failed} failed.`);
  await pool.end();
  if (failed) process.exit(1);
}
