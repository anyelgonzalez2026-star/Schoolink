/**
 * Customization and marketplace wave 13 audit. Real forms, real records,
 * role and school checks. Usage:
 * SMOKE_BASE=http://127.0.0.1:3012 node --env-file=.env.local scripts/customize-wave13-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set."); process.exit(2); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
async function feat(id, title, fn) {
  try {
    const result = await fn();
    check(`[${id}] ${title}`, !!result?.ok, result?.detail || "");
  } catch (error) {
    check(`[${id}] ${title}`, false, String(error?.message || error).slice(0, 180));
  }
}

const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W13C ${suffix}`;
const tokens = {
  admin: `w13c-admin-${suffix}`, teacher: `w13c-teacher-${suffix}`, teacher3: `w13c-teacher3-${suffix}`,
  other: `w13c-other-${suffix}`, student: `w13c-student-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;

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
      if (name && inputs[name] === undefined) inputs[name] = "";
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
function formForRecord(html, recordId, mustContain) {
  return parseForms(html).find((form) => form.inputs.id === recordId && form.html.includes(mustContain));
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const createdIds = [];
const started = new Date().toISOString();
const KIND_TABS = {
  workspace_custom: "workspace_custom", role_dashboard_plus: "role_dashboard_plus", marketplace_public: "marketplace_public",
  school_library: "school_library", inter_school_share: "inter_school_share", extension_approval: "extension_approval",
  custom_workflow_plus: "custom_workflow_plus",
};
let admin, teacher, teacher3, other, student;

async function seed(kind, slug) {
  const id = `cz13t_${suffix}_${slug}`;
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'draft','school',$8,now(),now())`,
    [id, admin.school_id, kind, admin.id, `${marker} ${slug}`, `${marker} summary ${slug}`, `${marker} details ${slug}`, JSON.stringify({ labels: [], pinned: false, shared_with: [], version: 1, audience: "school" })]
  );
  createdIds.push(id);
  return id;
}
const row = (id) => one("SELECT * FROM records WHERE id = $1", id);
const metaOf = async (id) => { try { return JSON.parse((await row(id))?.meta || "{}"); } catch { return {}; } };

try {
  admin = await one("SELECT id, school_id, name FROM users WHERE id = 'u-admin'");
  teacher = await one("SELECT id, school_id, name FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id, name FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  if (!admin || !teacher || !teacher3 || !other || !student) throw new Error("Customization fixtures are missing.");
  for (const [role, user] of [["admin", admin], ["teacher", teacher], ["teacher3", teacher3], ["other", other], ["student", student]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], user.id]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1", [`%${marker}%`]);

  /* ------------------------- Workspace Customization ------------------------- */
  const wsTitle = `${marker} Workspace preset`;
  const wsBody = `${marker} widget layout and density`;
  let wsId = "";
  await feat("SK-1901", "Create Workspace Customization", async () => {
    const page = await get("/customize/management?tab=workspace_custom", "teacher");
    const form = findForm(page.text, ["kind", "title", "summary"], "Save customization record");
    const res = await post("/customize/management?tab=workspace_custom", "teacher", form, {
      title: wsTitle, summary: `${marker} workspace summary`, body: wsBody, audience: "all staff", visibility: "school",
    });
    const created = await one("SELECT * FROM records WHERE title = $1 AND app = 'workspace_custom' AND school_id = $2", wsTitle, teacher.school_id);
    wsId = created?.id || "";
    if (wsId) createdIds.push(wsId);
    return { ok: [302, 303, 307].includes(res.status) && !!created && created.owner_id === teacher.id && created.status === "draft", detail: `${res.status}/${created?.owner_id}` };
  });
  await feat("SK-1903", "View Workspace Customization", async () => {
    const page = await get(`/customize/management/${wsId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(wsTitle) && page.text.includes("widget layout"), detail: String(page.status) };
  });
  await feat("SK-1904", "Search Workspace Customization", async () => {
    const hit = await get(`/customize/management?tab=workspace_custom&q=${encodeURIComponent("Workspace preset")}`, "teacher");
    return { ok: hit.status === 200 && hit.text.includes(wsTitle), detail: String(hit.status) };
  });
  await feat("SK-1906", "Share Workspace Customization", async () => {
    const page = await get(`/customize/management/${wsId}`, "teacher");
    const form = formForRecord(page.text, wsId, "Share record");
    const res = await post(`/customize/management/${wsId}`, "teacher", form, { recipient_id: teacher3.id });
    const meta = await metaOf(wsId);
    const notice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Shared: ${wsTitle}`);
    return { ok: [302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher3.id) && !!notice, detail: `${res.status}/${meta.shared_with}` };
  });
  await feat("SK-1907", "Notify Workspace Customization", async () => {
    const page = await get(`/customize/management/${wsId}`, "teacher");
    const form = formForRecord(page.text, wsId, "Send notification");
    const res = await post(`/customize/management/${wsId}`, "teacher", form, { recipient_id: teacher3.id, note: `${marker} workspace update` });
    const notice = await one("SELECT * FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} workspace update`);
    const meta = await metaOf(wsId);
    return { ok: [302, 303, 307].includes(res.status) && !!notice && meta.notified === 1, detail: `${res.status}/${meta.notified}` };
  });
  await feat("SK-1908", "Review Workspace Customization", async () => {
    const page = await get(`/customize/management/${wsId}`, "admin");
    const form = formForRecord(page.text, wsId, "Save review");
    const res = await post(`/customize/management/${wsId}`, "admin", form, { review_status: "approved", review_note: `${marker} workspace checked` });
    const meta = await metaOf(wsId);
    const rec = await row(wsId);
    return { ok: [302, 303, 307].includes(res.status) && rec?.status === "approved" && meta.review?.note === `${marker} workspace checked` && meta.review?.by === admin.name, detail: `${res.status}/${rec?.status}` };
  });
  await feat("SK-1909", "History Workspace Customization", async () => {
    const page = await get(`/customize/management/${wsId}`, "teacher");
    const entries = await all("SELECT action FROM audit_logs WHERE target = $1 AND action LIKE 'customize.wave13.%'", wsId);
    return { ok: page.status === 200 && page.text.includes("review") && entries.length >= 4, detail: `${page.status}/${entries.length}` };
  });

  /* ----------------------------- Role Dashboards ---------------------------- */
  const rdId = await seed("role_dashboard_plus", "role-dashboard");
  const rd2 = `${marker} Role dashboard v2`;
  await feat("SK-1912", "Edit Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const form = formForRecord(page.text, rdId, "Save changes");
    const res = await post(`/customize/management/${rdId}`, "admin", form, { title: rd2, summary: `${marker} role summary`, body: `${marker} role body` });
    const rec = await row(rdId);
    return { ok: [302, 303, 307].includes(res.status) && rec?.title === rd2 && (await metaOf(rdId)).version === 2, detail: `${res.status}/${rec?.title}` };
  });
  await feat("SK-1913", "View Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(rd2) && page.text.includes("role body"), detail: String(page.status) };
  });
  await feat("SK-1914", "Search Role Dashboards", async () => {
    const hit = await get("/customize/management?tab=role_dashboard_plus&q=Role%20dashboard%20v2", "admin");
    return { ok: hit.status === 200 && hit.text.includes(rd2), detail: String(hit.status) };
  });
  await feat("SK-1915", "Organize Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const form = formForRecord(page.text, rdId, "Save organization");
    const res = await post(`/customize/management/${rdId}`, "admin", form, { labels: "dashboard, science", pinned: "on" });
    const meta = await metaOf(rdId);
    return { ok: [302, 303, 307].includes(res.status) && meta.pinned === true && (meta.labels || []).includes("science"), detail: `${res.status}/${meta.labels}` };
  });
  await feat("SK-1916", "Share Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const form = formForRecord(page.text, rdId, "Share record");
    await post(`/customize/management/${rdId}`, "admin", form, { recipient_id: teacher.id });
    const meta = await metaOf(rdId);
    const notice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Shared: ${rd2}`);
    return { ok: (meta.shared_with || []).includes(teacher.id) && !!notice };
  });
  await feat("SK-1917", "Notify Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const form = formForRecord(page.text, rdId, "Send notification");
    await post(`/customize/management/${rdId}`, "admin", form, { recipient_id: teacher.id, note: `${marker} dashboard note` });
    const notice = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher.id, `${marker} dashboard note`);
    return { ok: !!notice };
  });
  await feat("SK-1918", "Review Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const form = formForRecord(page.text, rdId, "Save review");
    await post(`/customize/management/${rdId}`, "admin", form, { review_status: "changes_requested", review_note: `${marker} fix order` });
    const meta = await metaOf(rdId);
    return { ok: (await row(rdId))?.status === "changes_requested" && meta.review?.note === `${marker} fix order` };
  });
  await feat("SK-1919", "History Role Dashboards", async () => {
    const page = await get(`/customize/management/${rdId}`, "admin");
    const entries = await all("SELECT action FROM audit_logs WHERE target = $1", rdId);
    return { ok: page.text.includes("organize") && page.text.includes("review") && entries.length >= 5 };
  });
  await feat("SK-1920", "Report Role Dashboards", async () => {
    const res = await fetch(`${BASE}/api/customize/management/export?kind=role_dashboard_plus`, { headers: { Cookie: cookie("admin") } });
    const text = await res.text();
    const denied = await fetch(`${BASE}/api/customize/management/export?kind=role_dashboard_plus`, { headers: { Cookie: cookie("teacher") } });
    return { ok: res.status === 200 && text.includes(rdId) && denied.status === 403, detail: `${res.status}/${denied.status}` };
  });

  /* --------------------------- Public Marketplace --------------------------- */
  const mpId = await seed("marketplace_public", "marketplace");
  const mpTitle = `${marker} Marketplace entry`;
  await feat("SK-1942", "Edit Public Marketplace", async () => {
    const page = await get(`/customize/management/${mpId}`, "admin");
    const form = formForRecord(page.text, mpId, "Save changes");
    const res = await post(`/customize/management/${mpId}`, "admin", form, { title: mpTitle, visibility: "public" });
    return { ok: [302, 303, 307].includes(res.status) && (await row(mpId))?.title === mpTitle && (await row(mpId))?.visibility === "public" };
  });
  await feat("SK-1943", "View Public Marketplace", async () => {
    const page = await get(`/customize/management/${mpId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(mpTitle) && page.text.includes("public") };
  });
  await feat("SK-1944", "Search Public Marketplace", async () => {
    const hit = await get("/customize/management?tab=marketplace_public&q=Marketplace%20entry", "admin");
    return { ok: hit.text.includes(mpTitle), detail: String(hit.status) };
  });
  await feat("SK-1946", "Share Public Marketplace", async () => {
    const page = await get(`/customize/management/${mpId}`, "admin");
    const form = formForRecord(page.text, mpId, "Share record");
    await post(`/customize/management/${mpId}`, "admin", form, { recipient_id: teacher3.id });
    return { ok: ((await metaOf(mpId)).shared_with || []).includes(teacher3.id) };
  });
  await feat("SK-1949", "History Public Marketplace", async () => {
    const page = await get(`/customize/management/${mpId}`, "admin");
    const entries = await all("SELECT id FROM audit_logs WHERE target = $1", mpId);
    return { ok: page.text.includes("edit") && page.text.includes("share") && entries.length >= 2 };
  });

  /* ------------------------ Private School Libraries ------------------------ */
  const libId = await seed("school_library", "library");
  const libTitle = `${marker} Library collection`;
  await feat("SK-1952", "Edit Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    const form = formForRecord(page.text, libId, "Save changes");
    await post(`/customize/management/${libId}`, "admin", form, { title: libTitle });
    return { ok: (await row(libId))?.title === libTitle };
  });
  await feat("SK-1953", "View Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(libTitle) };
  });
  await feat("SK-1954", "Search Private School Libraries", async () => {
    const hit = await get("/customize/management?tab=school_library&q=Library%20collection", "admin");
    return { ok: hit.text.includes(libTitle) };
  });
  await feat("SK-1955", "Organize Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    const form = formForRecord(page.text, libId, "Save organization");
    await post(`/customize/management/${libId}`, "admin", form, { labels: "library, templates", pinned: "on" });
    const meta = await metaOf(libId);
    return { ok: meta.pinned === true && (meta.labels || []).includes("templates") };
  });
  await feat("SK-1956", "Share Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    const form = formForRecord(page.text, libId, "Share record");
    await post(`/customize/management/${libId}`, "admin", form, { recipient_id: teacher.id });
    return { ok: ((await metaOf(libId)).shared_with || []).includes(teacher.id) };
  });
  await feat("SK-1957", "Notify Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    const form = formForRecord(page.text, libId, "Send notification");
    await post(`/customize/management/${libId}`, "admin", form, { recipient_id: "", note: `${marker} library note` });
    const notice = await one("SELECT id FROM notifications WHERE body = $1", `${marker} library note`);
    return { ok: !!notice };
  });
  await feat("SK-1958", "Review Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    const form = formForRecord(page.text, libId, "Save review");
    await post(`/customize/management/${libId}`, "admin", form, { review_status: "approved", review_note: `${marker} library ok` });
    return { ok: (await row(libId))?.status === "approved" && (await metaOf(libId)).review?.status === "approved" };
  });
  await feat("SK-1959", "History Private School Libraries", async () => {
    const page = await get(`/customize/management/${libId}`, "admin");
    return { ok: page.text.includes("review") && page.text.includes("share") && page.text.includes("organize") };
  });
  await feat("SK-1960", "Report Private School Libraries", async () => {
    const res = await fetch(`${BASE}/api/customize/management/export?kind=school_library`, { headers: { Cookie: cookie("admin") } });
    const text = await res.text();
    return { ok: res.status === 200 && text.includes(libId) && text.includes("library") };
  });

  /* --------------------------- Inter-School Sharing ------------------------- */
  const isTitle = `${marker} Partner agreement`;
  let isId = "";
  await feat("SK-1961", "Create Inter-School Sharing", async () => {
    const page = await get("/customize/management?tab=inter_school_share", "admin");
    const form = findForm(page.text, ["kind", "title"], "Save customization record");
    const res = await post("/customize/management?tab=inter_school_share", "admin", form, {
      title: isTitle, summary: `${marker} sharing summary`, body: `${marker} partner terms`, visibility: "inter_school",
    });
    const created = await one("SELECT * FROM records WHERE title = $1 AND app = 'inter_school_share' AND school_id = $2", isTitle, admin.school_id);
    isId = created?.id || "";
    if (isId) createdIds.push(isId);
    return { ok: [302, 303, 307].includes(res.status) && !!created, detail: String(res.status) };
  });
  await feat("SK-1962", "Edit Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    const form = formForRecord(page.text, isId, "Save changes");
    await post(`/customize/management/${isId}`, "admin", form, { summary: `${marker} sharing revised`, body: `${marker} partner terms`, visibility: "inter_school" });
    return { ok: (await row(isId))?.subtitle === `${marker} sharing revised` };
  });
  await feat("SK-1963", "View Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(isTitle) && page.text.includes("partner terms"), detail: `${page.status}/${page.text.includes(isTitle)}/${page.text.includes("partner terms")}` };
  });
  await feat("SK-1964", "Search Inter-School Sharing", async () => {
    const hit = await get("/customize/management?tab=inter_school_share&q=Partner%20agreement", "admin");
    return { ok: hit.text.includes(isTitle) };
  });
  await feat("SK-1965", "Organize Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    const form = formForRecord(page.text, isId, "Save organization");
    await post(`/customize/management/${isId}`, "admin", form, { labels: "partner, district", pinned: "on" });
    const meta = await metaOf(isId);
    return { ok: meta.pinned === true && (meta.labels || []).includes("partner") };
  });
  await feat("SK-1966", "Share Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    const form = formForRecord(page.text, isId, "Share record");
    await post(`/customize/management/${isId}`, "admin", form, { recipient_id: teacher3.id });
    return { ok: ((await metaOf(isId)).shared_with || []).includes(teacher3.id) };
  });
  await feat("SK-1967", "Notify Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    const form = formForRecord(page.text, isId, "Send notification");
    await post(`/customize/management/${isId}`, "admin", form, { recipient_id: teacher3.id, note: `${marker} partner note` });
    const notice = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} partner note`);
    return { ok: !!notice };
  });
  await feat("SK-1968", "Review Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    const form = formForRecord(page.text, isId, "Save review");
    await post(`/customize/management/${isId}`, "admin", form, { review_status: "approved", review_note: `${marker} partner ok` });
    return { ok: (await row(isId))?.status === "approved" };
  });
  await feat("SK-1969", "History Inter-School Sharing", async () => {
    const page = await get(`/customize/management/${isId}`, "admin");
    return { ok: page.text.includes("create") && page.text.includes("notify") };
  });
  await feat("SK-1970", "Report Inter-School Sharing", async () => {
    const res = await fetch(`${BASE}/api/customize/management/export?kind=inter_school_share`, { headers: { Cookie: cookie("admin") } });
    const text = await res.text();
    const count = await one("SELECT count(*)::int AS n FROM records WHERE app = 'inter_school_share' AND school_id = $1", admin.school_id);
    return { ok: res.status === 200 && text.includes(isId) && text.includes(isTitle) && count?.n === 1, detail: `${res.status}/${isId}/${count?.n}/${text.slice(0, 50)}` };
  });

  /* ---------------------------- Extension Approvals ------------------------- */
  const exId = await seed("extension_approval", "extension");
  const exTitle = `${marker} Extension request`;
  await feat("SK-1972", "Edit Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "admin");
    const form = formForRecord(page.text, exId, "Save changes");
    await post(`/customize/management/${exId}`, "admin", form, { title: exTitle, body: `${marker} extension scope` });
    return { ok: (await row(exId))?.title === exTitle };
  });
  await feat("SK-1973", "View Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(exTitle) };
  });
  await feat("SK-1974", "Search Extension Approvals", async () => {
    const hit = await get("/customize/management?tab=extension_approval&q=Extension%20request", "admin");
    return { ok: hit.text.includes(exTitle) };
  });
  await feat("SK-1975", "Organize Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "admin");
    const form = formForRecord(page.text, exId, "Save organization");
    await post(`/customize/management/${exId}`, "admin", form, { labels: "extension, review", pinned: "on" });
    return { ok: (await metaOf(exId)).pinned === true };
  });
  await feat("SK-1976", "Share Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "admin");
    const form = formForRecord(page.text, exId, "Share record");
    await post(`/customize/management/${exId}`, "admin", form, { recipient_id: teacher.id });
    return { ok: ((await metaOf(exId)).shared_with || []).includes(teacher.id) };
  });
  await feat("SK-1977", "Notify Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "admin");
    const form = formForRecord(page.text, exId, "Send notification");
    await post(`/customize/management/${exId}`, "admin", form, { recipient_id: teacher.id, note: `${marker} extension note` });
    const notice = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher.id, `${marker} extension note`);
    return { ok: !!notice };
  });
  await feat("SK-1979", "History Extension Approvals", async () => {
    const page = await get(`/customize/management/${exId}`, "admin");
    return { ok: page.text.includes("share") && page.text.includes("notify") };
  });
  await feat("SK-1980", "Report Extension Approvals", async () => {
    const res = await fetch(`${BASE}/api/customize/management/export?kind=extension_approval`, { headers: { Cookie: cookie("admin") } });
    const text = await res.text();
    return { ok: res.status === 200 && text.includes(exId) };
  });

  /* ----------------------------- Custom Workflows --------------------------- */
  const cwId = await seed("custom_workflow_plus", "workflow");
  const cwTitle = `${marker} Workflow`;
  await pool.query("UPDATE records SET title = $2 WHERE id = $1", [cwId, cwTitle]);
  await feat("SK-1983", "View Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "teacher");
    return { ok: page.status === 200 && page.text.includes(cwTitle) && page.text.includes("workflow") };
  });
  await feat("SK-1984", "Search Custom Workflows", async () => {
    const hit = await get("/customize/management?tab=custom_workflow_plus&q=Workflow", "admin");
    return { ok: hit.text.includes(cwTitle) };
  });
  await feat("SK-1985", "Organize Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "admin");
    const form = formForRecord(page.text, cwId, "Save organization");
    await post(`/customize/management/${cwId}`, "admin", form, { labels: "workflow, approval", pinned: "on" });
    const meta = await metaOf(cwId);
    return { ok: meta.pinned === true && (meta.labels || []).includes("approval") };
  });
  await feat("SK-1986", "Share Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "admin");
    const form = formForRecord(page.text, cwId, "Share record");
    await post(`/customize/management/${cwId}`, "admin", form, { recipient_id: teacher3.id });
    return { ok: ((await metaOf(cwId)).shared_with || []).includes(teacher3.id) };
  });
  await feat("SK-1987", "Notify Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "admin");
    const form = formForRecord(page.text, cwId, "Send notification");
    await post(`/customize/management/${cwId}`, "admin", form, { recipient_id: teacher3.id, note: `${marker} workflow note` });
    const notice = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} workflow note`);
    return { ok: !!notice };
  });
  await feat("SK-1988", "Review Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "admin");
    const form = formForRecord(page.text, cwId, "Save review");
    await post(`/customize/management/${cwId}`, "admin", form, { review_status: "approved", review_note: `${marker} workflow ok` });
    return { ok: (await row(cwId))?.status === "approved" };
  });
  await feat("SK-1989", "History Custom Workflows", async () => {
    const page = await get(`/customize/management/${cwId}`, "admin");
    return { ok: page.text.includes("organize") && page.text.includes("review") };
  });
  await feat("SK-1990", "Report Custom Workflows", async () => {
    const res = await fetch(`${BASE}/api/customize/management/export?kind=custom_workflow_plus`, { headers: { Cookie: cookie("admin") } });
    const text = await res.text();
    return { ok: res.status === 200 && text.includes(cwId) };
  });

  /* ------------------------------- Denials --------------------------------- */
  const otherView = await get(`/customize/management/${wsId}`, "other");
  check("another school cannot open the record", otherView.status === 404, String(otherView.status));
  const studentPage = await get("/customize/management", "student");
  check("students are redirected from customization management", studentPage.status === 307 && studentPage.location === "/dashboard", `${studentPage.status}`);
  const teacherExport = await fetch(`${BASE}/api/customize/management/export?kind=school_library`, { headers: { Cookie: cookie("teacher") } });
  check("a teacher cannot export the administrator report", teacherExport.status === 403, String(teacherExport.status));
  const teacherReview = await get(`/customize/management/${cwId}`, "teacher");
  check("a teacher sees no review form", !teacherReview.text.includes("Save review"));
} catch (error) {
  check("suite setup", false, String(error?.message || error).slice(0, 200));
} finally {
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE target LIKE $1", [`cz13t_${suffix}%`]).catch(() => {});
  if (createdIds.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]).catch(() => {});
  }
  await pool.query("DELETE FROM records WHERE title LIKE $1 AND app IN ('workspace_custom','role_dashboard_plus','marketplace_public','school_library','inter_school_share','extension_approval','custom_workflow_plus')", [`%${marker}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  console.log(`Customization wave 13: ${passed} passed, ${failed} failed`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}
