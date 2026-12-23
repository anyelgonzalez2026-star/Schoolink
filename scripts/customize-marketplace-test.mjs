/**
 * Customization studio: themes, brand versions and marketplace policy.
 * Usage: SMOKE_BASE=http://127.0.0.1:3001 node --env-file=.env.local scripts/customize-marketplace-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Custom Studio ${suffix}`;
const tokens = { admin: `cs-admin-${suffix}`, teacher: `cs-teacher-${suffix}`, other: `cs-other-${suffix}` };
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
      if (name && !(name in inputs)) inputs[name] = "";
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
async function get(path, role = "admin") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) for (const item of value) fd.append(key, String(item));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

const started = new Date().toISOString();
let themeId = "";
let brandId = "";
let policyId = "";
try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [[tokens.admin, "u-admin"], [tokens.teacher, "u-teacher"], [tokens.other, "u-teacher2"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM records WHERE app = ANY($1) AND body LIKE $2", [["custom_theme", "brand_version", "marketplace_policy"], `%${marker}%`]);

  const denied = await get("/customize/studio", "teacher");
  check("teacher is redirected from administrator studio", [302, 303, 307].includes(denied.status) && String(denied.location).includes("/customize"), `${denied.status} ${denied.location}`);

  const page = await get("/customize/studio");
  check("administrator opens the customization studio", page.status === 200 && page.text.includes("Customization studio"), String(page.status));
  const createTheme = findForm(page.text, ["title", "category", "layout", "primary"], "Create theme");
  check("studio exposes a real theme creation form", !!createTheme);

  const created = await post("/customize/studio", "admin", createTheme, {
    title: `${marker} Theme`, category: "Accessibility", description: `${marker} theme description`,
    primary: "#1d4ed8", secondary: "#0f766e", accent: "#7c3aed", layout: "focus",
  });
  const theme = await one("SELECT * FROM records WHERE app = 'custom_theme' AND title = $1 AND school_id = 's-northfield'", `${marker} Theme`);
  themeId = theme?.id || "";
  const themeMeta = theme ? JSON.parse(theme.meta) : {};
  check("administrator creates a scoped theme version", [302, 303, 307].includes(created.status) && !!themeId && themeMeta.version === 1 && themeMeta.colors.primary === "#1d4ed8", `${created.status}`);

  const list = await get("/customize/studio");
  const editTheme = findForm(list.text, ["theme_id", "title", "layout"], "Save new version");
  const edited = await post("/customize/studio", "admin", editTheme, {
    theme_id: themeId, title: `${marker} Theme`, category: "Accessibility", description: `${marker} edited theme`,
    primary: "#0e7490", secondary: "#0f766e", accent: "#7c3aed", layout: "list",
  });
  const theme2 = await one("SELECT * FROM records WHERE id = $1", themeId);
  const themeMeta2 = JSON.parse(theme2.meta);
  check("theme edit stores a second version snapshot", [302, 303, 307].includes(edited.status) && themeMeta2.version === 2 && themeMeta2.snapshots.length === 2 && theme2.body.includes("edited theme"));

  const search = await get(`/customize/studio?q=${encodeURIComponent(marker)}`);
  const noMatch = await get("/customize/studio?q=zzzz-no-such-theme");
  check("studio search finds the theme and hides a non-match", search.text.includes(`${marker} Theme`) && !noMatch.text.includes(`${marker} Theme`));

  const pinForm = findForm(list.text, ["theme_id"], "Pin");
  check("theme row exposes an organize control", !!pinForm);
  await post("/customize/studio", "admin", pinForm, { theme_id: themeId, operation: "pin" });
  const pinned = await one("SELECT meta FROM records WHERE id = $1", themeId);
  check("theme pin persists", JSON.parse(pinned.meta).pinned === true);

  const afterPin = await get("/customize/studio");
  const archiveForm = findForm(afterPin.text, ["theme_id"], "Archive");
  await post("/customize/studio", "admin", archiveForm, { theme_id: themeId, operation: "archive" });
  const archived = await one("SELECT status FROM records WHERE id = $1", themeId);
  const afterArchive = await get("/customize/studio");
  const restoreForm = findForm(afterArchive.text, ["theme_id"], "Restore");
  await post("/customize/studio", "admin", restoreForm, { theme_id: themeId, operation: "restore" });
  const restored = await one("SELECT status FROM records WHERE id = $1", themeId);
  check("theme archive and restore persist", archived?.status === "archived" && restored?.status === "active");

  const shareTheme = findForm((await get("/customize/studio")).text, ["theme_id", "recipient_id"]);
  const shared = await post("/customize/studio", "admin", shareTheme, { theme_id: themeId, recipient_id: "u-principal" });
  const sharedMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", themeId)).meta);
  const shareNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-principal' AND title LIKE $1 AND created_at >= $2", `%${marker}%`, started);
  check("theme sharing stores the recipient and notifies them", [302, 303, 307].includes(shared.status) && sharedMeta.shared_with.includes("u-principal") && !!shareNotice);

  const reviewTheme = findForm((await get("/customize/studio")).text, ["theme_id", "note"], "Approve");
  const reviewed = await post("/customize/studio", "admin", reviewTheme, { theme_id: themeId, note: `${marker} theme review`, decision: "approved" });
  const reviewedMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", themeId)).meta);
  check("theme review stores note and reviewer", [302, 303, 307].includes(reviewed.status) && reviewedMeta.review.note.includes("theme review") && reviewedMeta.review.status === "approved");

  const themeCsv = await get("/api/customize/studio/export?kind=themes");
  const teacherCsv = await get("/api/customize/studio/export?kind=themes", "teacher");
  check("theme CSV is private and includes the record", themeCsv.status === 200 && themeCsv.headers.get("cache-control")?.includes("no-store") && themeCsv.text.includes(`${marker} Theme`));
  check("teacher cannot export the theme CSV", teacherCsv.status === 403);

  /* Brand versions */
  const brandCreate = findForm((await get("/customize/studio")).text, ["motto", "primary"], "Create version");
  const brandCreated = await post("/customize/studio", "admin", brandCreate, { motto: `${marker} motto`, primary: "#123456", secondary: "#0e7490" });
  const brand = await one("SELECT * FROM records WHERE app = 'brand_version' AND body = $1 AND school_id = 's-northfield'", `${marker} motto`);
  brandId = brand?.id || "";
  check("administrator creates a brand version", [302, 303, 307].includes(brandCreated.status) && !!brandId && JSON.parse(brand.meta).version === 1);

  const brandEdit = findForm((await get("/customize/studio")).text, ["brand_id", "motto"], "Save new version");
  const brandEdited = await post("/customize/studio", "admin", brandEdit, { brand_id: brandId, motto: `${marker} motto v2`, primary: "#654321", secondary: "#0e7490" });
  const brand2 = await one("SELECT * FROM records WHERE id = $1", brandId);
  check("brand edit records a second version", [302, 303, 307].includes(brandEdited.status) && brand2.body.includes("motto v2") && JSON.parse(brand2.meta).version === 2 && JSON.parse(brand2.meta).snapshots.length === 2);

  const brandPin = findForm((await get("/customize/studio")).text, ["brand_id"], "Pin");
  await post("/customize/studio", "admin", brandPin, { brand_id: brandId, operation: "pin" });
  const brandPinned = await one("SELECT meta FROM records WHERE id = $1", brandId);
  check("brand pin persists", JSON.parse(brandPinned.meta).pinned === true);

  const brandShare = findForm((await get("/customize/studio")).text, ["brand_id", "recipient_id"]);
  await post("/customize/studio", "admin", brandShare, { brand_id: brandId, recipient_id: "u-principal" });
  const brandShared = await one("SELECT meta FROM records WHERE id = $1", brandId);
  const brandNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-principal' AND title LIKE $1 AND created_at >= $2", `%${marker}%`, started);
  check("brand sharing stores and notifies the recipient", JSON.parse(brandShared.meta).shared_with.includes("u-principal") && !!brandNotice);

  const brandReview = parseForms((await get("/customize/studio")).text).find((f) => f.inputs.brand_id === brandId && f.html.includes("Approve"));
  await post("/customize/studio", "admin", brandReview, { brand_id: brandId, note: `${marker} brand review`, decision: "approved" });
  const brandReviewed = await one("SELECT meta FROM records WHERE id = $1", brandId);
  check("brand review stores the note", JSON.parse(brandReviewed.meta).review.note.includes("brand review"));

  const brandCsv = await get("/api/customize/studio/export?kind=brands");
  const brandSearch = await get(`/customize/studio?q=${encodeURIComponent("motto v2")}`);
  check("brand search finds the version", brandSearch.text.includes(`${marker} motto v2`));
  check("brand CSV includes the version", brandCsv.status === 200 && brandCsv.text.includes(`${marker} motto v2`));

  /* Marketplace policy */
  const policyCreate = findForm((await get("/customize/studio")).text, ["title", "note", "require_approval"], "Save policy");
  const policyCreated = await post("/customize/studio", "admin", policyCreate, {
    title: `${marker} Policy`, note: `${marker} policy note`, require_approval: "on", public_sharing: "on",
    publisher_roles: ["teacher", "librarian"],
  });
  const policy = await one("SELECT * FROM records WHERE app = 'marketplace_policy' AND title = $1 AND school_id = 's-northfield'", `${marker} Policy`);
  policyId = policy?.id || "";
  const policyMeta = policy ? JSON.parse(policy.meta) : {};
  check("administrator creates a marketplace policy", [302, 303, 307].includes(policyCreated.status) && !!policyId && policyMeta.require_approval === true && policyMeta.public_sharing === true);

  const policyEdit = findForm((await get("/customize/studio")).text, ["policy_id", "title", "note"], "Save policy");
  const policyEdited = await post("/customize/studio", "admin", policyEdit, {
    policy_id: policyId, title: `${marker} Policy`, note: `${marker} edited policy`, public_sharing: "on",
    publisher_roles: ["teacher", "counselor"],
  });
  const policy2 = await one("SELECT * FROM records WHERE id = $1", policyId);
  check("policy edit persists roles and note", [302, 303, 307].includes(policyEdited.status) && policy2.body.includes("edited policy") && JSON.parse(policy2.meta).publisher_roles.includes("counselor"));

  const pauseForm = findForm((await get("/customize/studio")).text, ["policy_id"], "Pause");
  await post("/customize/studio", "admin", pauseForm, { policy_id: policyId, operation: "pause" });
  const paused = await one("SELECT status FROM records WHERE id = $1", policyId);
  const activateForm = findForm((await get("/customize/studio")).text, ["policy_id"], "Activate");
  await post("/customize/studio", "admin", activateForm, { policy_id: policyId, operation: "activate" });
  const activated = await one("SELECT status FROM records WHERE id = $1", policyId);
  check("policy pause and activate persist", paused?.status === "paused" && activated?.status === "active");

  const policySearch = await get(`/customize/studio?q=${encodeURIComponent(marker)}`);
  check("policy appears in studio search", policySearch.text.includes(`${marker} Policy`));

  const policyShare = parseForms((await get("/customize/studio")).text).find((f) => f.inputs.policy_id === policyId && f.inputs.recipient_id !== undefined);
  await post("/customize/studio", "admin", policyShare, { policy_id: policyId, recipient_id: "u-principal" });
  const policyShared = await one("SELECT meta FROM records WHERE id = $1", policyId);
  const policyNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-principal' AND title LIKE $1 AND created_at >= $2", `%${marker}%`, started);
  check("policy share stores the recipient and notifies them", JSON.parse(policyShared.meta).shared_with.includes("u-principal") && !!policyNotice);

  const policyReview = parseForms((await get("/customize/studio")).text).find((f) => f.inputs.policy_id === policyId && f.html.includes("Approve"));
  await post("/customize/studio", "admin", policyReview, { policy_id: policyId, note: `${marker} policy review`, decision: "approved" });
  const policyReviewed = await one("SELECT meta FROM records WHERE id = $1", policyId);
  check("policy review stores the note", JSON.parse(policyReviewed.meta).review.note.includes("policy review"));

  const policyCsv = await get("/api/customize/studio/export?kind=policies");
  check("policy CSV includes the record", policyCsv.status === 200 && policyCsv.text.includes(`${marker} Policy`));

  const history = await get("/customize/studio");
  check("studio renders governance history for themes, brands and policies", history.text.includes("Recent governance activity") && history.text.includes("customize theme create") && history.text.includes("customize brand version review") && history.text.includes("customize marketplace policy review"));

  const forged = await post("/customize/studio", "teacher", createTheme, { title: `${marker} Forged`, category: "Bad", layout: "grid" });
  const forgedRow = await one("SELECT 1 FROM records WHERE title = $1", `${marker} Forged`);
  check("teacher cannot forge a theme write", [302, 303, 500].includes(forged.status) && !forgedRow);

  const otherPage = await get("/customize/studio?q=" + encodeURIComponent(marker), "other");
  check("another school cannot read the studio records", [302, 303, 307].includes(otherPage.status) && !otherPage.text.includes(`${marker} Theme`));
} catch (error) {
  failed++;
  console.error("Customization studio suite crashed:", error);
} finally {
  try {
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
    await pool.query("DELETE FROM records WHERE app = ANY($1) AND (body LIKE $2 OR title LIKE $2)", [["custom_theme", "brand_version", "marketplace_policy"], `%${marker}%`]);
    await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target IN ($1,$2,$3)", [themeId, brandId, policyId]);
  } catch (error) { console.error("Cleanup warning:", error.message); }
  await pool.end();
}
console.log(`\nCustomization studio suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
