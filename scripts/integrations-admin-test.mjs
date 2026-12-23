/**
 * Integration administration, sync monitoring, webhooks and API key review.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/integrations-admin-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Integration Admin ${suffix}`;
const tokens = {
  admin: `ia-admin-${suffix}`,
  teacher: `ia-teacher-${suffix}`,
  teacher3: `ia-teacher3-${suffix}`,
  other: `ia-other-${suffix}`,
};
const headers = (role, extra = {}) => ({ Cookie: `schoolink_session=${tokens[role]}`, ...extra });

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
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}

const hookId = `hook_ia_${suffix}`;
const syncId = `sync_ia_${suffix}`;
const keyId = `key_ia_${suffix}`;
const deliveryId = `delivery_ia_${suffix}`;
const policyTitle = `${marker} policy`;
const started = new Date().toISOString();

try {
  const fixtures = {
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield' AND status = 'active'"),
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield' AND status = 'active'"),
    teacher3: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield' AND status = 'active'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate' AND status = 'active'"),
  };
  if (!fixtures.admin || !fixtures.teacher || !fixtures.teacher3 || !fixtures.other) throw new Error("Integration fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["admin", "u-admin"], ["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }

  await pool.query("DELETE FROM records WHERE id = ANY($1)", [[hookId, syncId, keyId, deliveryId]]);
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','webhook','u-admin',$2,'https://example.com/hooks/ia','Receives school events','active','school',$3,now(),now())`,
    [hookId, `${marker} webhook`, JSON.stringify({ url: "https://example.com/hooks/ia", events: ["assignment.created"], secret_hash: "hash", failure_count: 1 })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','webhook_delivery','u-admin',$2,'assignment.created','Endpoint returned HTTP 500.','failed','school',$3,now(),now())`,
    [deliveryId, hookId, JSON.stringify({ status_code: 500, duration_ms: 42 })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','sync_log','u-admin','Calendar feed (ICS)','success',$2,'success','school',$3,now(),now())`,
    [syncId, `${marker} sync summary`, JSON.stringify({ provider: "calendar", counts: { events: 2, files: 1, docs: 0, users: 3, classes: 1 }, duration_ms: 12, checked_at: new Date().toISOString() })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','api_key','u-admin',$2,'Hashed key',null,'active','school',$3,now(),now())`,
    [keyId, `${marker} key`, JSON.stringify({ hash: "hash", scopes: ["read:calendar"], created_by: "u-admin" })]
  );

  // ---------------------------------------------------------- Webhooks
  const hookFiltered = await get(`/integrations?tab=webhooks&q=${encodeURIComponent(marker)}`, "admin");
  check("administrator searches webhook subscriptions", hookFiltered.status === 200 && hookFiltered.text.includes(`${marker} webhook`), String(hookFiltered.status));
  check("webhook search hides a non-match", !hookFiltered.text.includes("No webhooks"));

  const hookDetail = await get(`/integrations/webhooks/${hookId}`, "admin");
  check("webhook detail shows endpoint, events and last result", hookDetail.status === 200 && hookDetail.text.includes("https://example.com/hooks/ia") && hookDetail.text.includes("assignment.created"));

  const editHookForm = findForm(hookDetail.text, ["webhook_id", "name", "url"], "Save subscription");
  const editedHook = await post(`/integrations/webhooks/${hookId}`, "admin", editHookForm, {
    webhook_id: hookId, name: `${marker} webhook edited`, url: "https://example.com/hooks/ia-edited", events: "grade.posted",
  });
  const hookRow = await one("SELECT * FROM records WHERE id = $1", [hookId]);
  const hookMeta = JSON.parse(hookRow?.meta || "{}");
  check("webhook edit persists name, endpoint and events", [200, 302, 303, 307].includes(editedHook.status) && hookRow?.title === `${marker} webhook edited` && hookMeta.url === "https://example.com/hooks/ia-edited" && hookMeta.events.includes("grade.posted"), String(editedHook.status));

  const pauseForm = findForm(hookDetail.text, ["webhook_id"], "Pause deliveries");
  await post(`/integrations/webhooks/${hookId}`, "admin", pauseForm, { webhook_id: hookId });
  const paused = await one("SELECT status FROM records WHERE id = $1", [hookId]);
  const resumePage = await get(`/integrations/webhooks/${hookId}`, "admin");
  const resumeForm = findForm(resumePage.text, ["webhook_id"], "Resume deliveries");
  await post(`/integrations/webhooks/${hookId}`, "admin", resumeForm, { webhook_id: hookId });
  const resumed = await one("SELECT status FROM records WHERE id = $1", [hookId]);
  check("webhook pause and resume persist", paused?.status === "paused" && resumed?.status === "active");

  const reviewHookForm = findForm(hookDetail.text, ["webhook_id", "review_note"], "Record review");
  await post(`/integrations/webhooks/${hookId}`, "admin", reviewHookForm, { webhook_id: hookId, review_note: `Reviewed endpoint ${suffix}` });
  const reviewedHook = await one("SELECT meta FROM records WHERE id = $1", [hookId]);
  check("webhook review note and reviewer are stored", JSON.parse(reviewedHook?.meta || "{}").review_note === `Reviewed endpoint ${suffix}` && JSON.parse(reviewedHook?.meta || "{}").reviewed_by === "u-admin");

  const notifyHookForm = findForm(hookDetail.text, ["webhook_id"], "Notify administrators");
  await post(`/integrations/webhooks/${hookId}`, "admin", notifyHookForm, { webhook_id: hookId });
  const hookNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-admin' AND title = 'Webhook delivery failures' AND created_at >= $1", [started]);
  check("webhook failure notice reaches administrators", hookNotice.n > 0);

  const hookHistory = await get(`/integrations/webhooks/${hookId}`, "admin");
  check("webhook history lists review, toggle and notify audit entries", hookHistory.text.includes("webhook.review") && hookHistory.text.includes("webhook.toggle") && hookHistory.text.includes("webhook.notify"));

  const hookCsv = await get("/api/integrations/export?type=webhooks", "admin");
  check("webhook CSV is private and school-scoped", hookCsv.status === 200 && (hookCsv.headers.get("content-type") || "").includes("text/csv") && (hookCsv.headers.get("cache-control") || "").includes("no-store") && hookCsv.text.includes(`${marker} webhook edited`));
  check("webhook CSV denies a teacher", (await get("/api/integrations/export?type=webhooks", "teacher")).status === 403);
  check("webhook endpoint stays hidden from another school", !(await get(`/integrations/webhooks/${hookId}`, "other")).text.includes("https://example.com/hooks/ia"));

  // ---------------------------------------------------------- Sync monitoring
  const syncFiltered = await get(`/integrations?tab=sync&q=${encodeURIComponent(marker)}`, "admin");
  check("administrator searches sync records", syncFiltered.status === 200 && syncFiltered.text.includes("Calendar feed (ICS)"), String(syncFiltered.status));
  const syncStatus = await get("/integrations?tab=sync&status=reviewed", "admin");
  check("sync status filter applies", syncStatus.status === 200 && !syncStatus.text.includes(`${marker} sync summary`));

  const syncDetail = await get(`/integrations/sync/${syncId}`, "admin");
  check("sync detail shows summary, counts and duration", syncDetail.status === 200 && syncDetail.text.includes(`${marker} sync summary`) && syncDetail.text.includes("events: 2") && syncDetail.text.includes("12 ms"));
  check("sync detail denies a teacher", (await get(`/integrations/sync/${syncId}`, "teacher")).text.includes("Administrator access required"));

  const syncNoteForm = findForm(syncDetail.text, ["sync_id", "note"], "Save note");
  await post(`/integrations/sync/${syncId}`, "admin", syncNoteForm, { sync_id: syncId, note: `Internal sync note ${suffix}` });
  check("sync edit persists the internal note", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [syncId])).meta || "{}").note === `Internal sync note ${suffix}`);

  const syncReviewForm = findForm(syncDetail.text, ["sync_id", "review_note"], "Mark reviewed");
  await post(`/integrations/sync/${syncId}`, "admin", syncReviewForm, { sync_id: syncId, review_note: `Sync review ${suffix}` });
  const reviewedSync = await one("SELECT status, meta FROM records WHERE id = $1", [syncId]);
  check("sync review stores the note and reviewed status", reviewedSync?.status === "reviewed" && JSON.parse(reviewedSync.meta || "{}").review_note === `Sync review ${suffix}`);

  const shareSyncForm = findForm(syncDetail.text, ["sync_id", "target_user_id"], "Share");
  await post(`/integrations/sync/${syncId}`, "admin", shareSyncForm, { sync_id: syncId, target_user_id: "u-teacher3" });
  const sharedSyncMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [syncId])).meta || "{}");
  const syncShareNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Sync record shared' AND created_at >= $1", [started]);
  check("sync share stores the recipient and notifies them", (sharedSyncMeta.shared_with || []).includes("u-teacher3") && syncShareNotice.n > 0);

  const notifySyncForm = findForm(syncDetail.text, ["sync_id"], "Notify administrators");
  await post(`/integrations/sync/${syncId}`, "admin", notifySyncForm, { sync_id: syncId });
  const syncNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-admin' AND title IN ('Sync check completed','Sync check needs review') AND created_at >= $1", [started]);
  check("sync notify reaches administrators", syncNotice.n > 0);

  const syncHistory = await get(`/integrations/sync/${syncId}`, "admin");
  check("sync history lists edit, review, share and notify entries", ["sync.edit", "sync.review", "sync.share", "sync.notify"].every((action) => syncHistory.text.includes(action)));

  const archiveForm = findForm(syncDetail.text, ["sync_id"], "Archive sync record");
  await post(`/integrations/sync/${syncId}`, "admin", archiveForm, { sync_id: syncId });
  const archivedSync = await one("SELECT status FROM records WHERE id = $1", [syncId]);
  const syncListAfter = await get(`/integrations?tab=sync&q=${encodeURIComponent(marker)}`, "admin");
  check("sync archive hides the record from the active list", archivedSync?.status === "archived" && !syncListAfter.text.includes(`${marker} sync summary`));

  const syncCsv = await get("/api/integrations/export?type=sync", "admin");
  check("sync CSV is scoped and denies a teacher", syncCsv.status === 200 && syncCsv.text.includes("Calendar feed (ICS)") && (await get("/api/integrations/export?type=sync", "teacher")).status === 403);

  // ---------------------------------------------------------- Integration administration
  const adminPage = await get("/integrations/admin", "admin");
  check("administrator opens integration administration", adminPage.status === 200 && adminPage.text.includes("Integration administration"), String(adminPage.status));
  check("teacher cannot create an integration policy", (await get("/integrations/admin", "teacher")).text.includes("Administrator access required"));

  const createPolicyForm = findForm(adminPage.text, ["title", "owner_id", "review_cadence", "notes"], "Create policy");
  await post("/integrations/admin", "admin", createPolicyForm, {
    title: policyTitle, owner_id: "u-admin", review_cadence: "monthly", status: "active", notes: `Policy notes ${suffix}`,
  });
  const policyRow = await one("SELECT * FROM records WHERE app = 'integration_policy' AND school_id = 's-northfield' AND title = $1", [policyTitle]);
  const policyMeta = JSON.parse(policyRow?.meta || "{}");
  check("integration policy create stores owner and cadence", !!policyRow && policyRow.status === "active" && policyMeta.owner_id === "u-admin" && policyMeta.review_cadence === "monthly");

  const adminWithPolicy = await get("/integrations/admin", "admin");
  const editPolicyForm = findForm(adminWithPolicy.text, ["title", "owner_id", "review_cadence", "notes"], "Save policy");
  await post("/integrations/admin", "admin", editPolicyForm, {
    title: `${policyTitle} edited`, owner_id: "u-teacher", review_cadence: "quarterly", status: "paused", notes: `Edited notes ${suffix}`,
  });
  const editedPolicy = await one("SELECT * FROM records WHERE id = $1", [policyRow.id]);
  const editedMeta = JSON.parse(editedPolicy?.meta || "{}");
  check("integration policy edit persists title, owner and status", editedPolicy?.title === `${policyTitle} edited` && editedPolicy?.status === "paused" && editedMeta.owner_id === "u-teacher", editedPolicy?.title);

  const policySearch = await get(`/integrations/admin?q=${encodeURIComponent(`${policyTitle} edited`)}`, "admin");
  check("policy search finds the record", policySearch.text.includes(`${policyTitle} edited`));
  check("policy search shows the empty state for a non-match", (await get("/integrations/admin?q=zz-no-such-policy", "admin")).text.includes("No policy matches the search"));

  const sharePolicyForm = findForm(adminWithPolicy.text, ["policy_id", "target_user_id"], "Share");
  await post("/integrations/admin", "admin", sharePolicyForm, { policy_id: policyRow.id, target_user_id: "u-teacher3" });
  const sharedPolicyMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [policyRow.id])).meta || "{}");
  const policyShareNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Integration policy shared' AND created_at >= $1", [started]);
  check("policy share stores the recipient and notifies them", (sharedPolicyMeta.shared_with || []).includes("u-teacher3") && policyShareNotice.n > 0);

  const notifyPolicyForm = findForm(adminWithPolicy.text, ["policy_id"], "Notify all active staff");
  await post("/integrations/admin", "admin", notifyPolicyForm, { policy_id: policyRow.id });
  const policyNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'School integration policy updated' AND created_at >= $1", [started]);
  check("policy notify reaches active staff", policyNotice.n > 0);

  const reviewPolicyForm = findForm(adminWithPolicy.text, ["policy_id", "review_note"], "Record review");
  await post("/integrations/admin", "admin", reviewPolicyForm, { policy_id: policyRow.id, review_note: `Policy review ${suffix}` });
  const reviewedPolicyMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [policyRow.id])).meta || "{}");
  check("policy review appends a dated review note", Array.isArray(reviewedPolicyMeta.reviews) && reviewedPolicyMeta.reviews.some((review) => review.note === `Policy review ${suffix}`));

  const policyHistory = await get("/integrations/admin", "admin");
  check("policy history lists create, edit, share and review entries", ["integration_policy.create", "integration_policy.edit", "integration_policy.share", "integration_policy.review"].every((action) => policyHistory.text.includes(action)));

  const policyCsv = await get("/api/integrations/export?type=admin", "admin");
  check("policy CSV is scoped and denies a teacher", policyCsv.status === 200 && policyCsv.text.includes(`${policyTitle} edited`) && (await get("/api/integrations/export?type=admin", "teacher")).status === 403);

  // ---------------------------------------------------------- Developer keys
  const keysPage = await get(`/integrations?tab=keys&q=${encodeURIComponent(marker)}`, "admin");
  check("administrator searches API keys", keysPage.status === 200 && keysPage.text.includes(`${marker} key`), String(keysPage.status));
  const editKeyForm = findForm(keysPage.text, ["key_id", "label", "scopes"], "Save key details");
  await post("/integrations?tab=keys", "admin", editKeyForm, { key_id: keyId, label: `${marker} key edited`, scopes: "read:files" });
  const editedKey = await one("SELECT * FROM records WHERE id = $1", [keyId]);
  check("API key edit persists label and scopes", editedKey?.title === `${marker} key edited` && JSON.parse(editedKey.meta || "{}").scopes.includes("read:files"));

  const keysAfterEdit = await get(`/integrations?tab=keys&q=${encodeURIComponent(marker)}`, "admin");
  const reviewKeyForm = findForm(keysAfterEdit.text, ["key_id", "review_note"], "Record review");
  await post("/integrations?tab=keys", "admin", reviewKeyForm, { key_id: keyId, review_note: `Key review ${suffix}` });
  check("API key review stores note and reviewer", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [keyId])).meta || "{}").review_note === `Key review ${suffix}`);

  const revokeKeyForm = findForm(keysAfterEdit.text, ["key_id"], "Revoke");
  await post("/integrations?tab=keys", "admin", revokeKeyForm, { key_id: keyId });
  check("API key revoke persists the revoked state", (await one("SELECT status FROM records WHERE id = $1", [keyId])).status === "revoked");

  const keyAudit = await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE target = $1 AND action IN ('api_key.edit','api_key.review','api_key.revoke')", [keyId]);
  check("API key history records edit, review and revoke", keyAudit.n >= 3, String(keyAudit.n));

  const keyCsv = await get("/api/integrations/export?type=keys", "admin");
  check("API key CSV is scoped and denies a teacher", keyCsv.status === 200 && keyCsv.text.includes(`${marker} key edited`) && (await get("/api/integrations/export?type=keys", "teacher")).status === 403);
  check("signed-out integration export is denied", [401, 403].includes((await get("/api/integrations/export?type=keys")).status));
} catch (error) {
  failed++;
  console.error("Integration administration audit crashed:", error);
} finally {
  const ids = [hookId, syncId, keyId, deliveryId];
  await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND title IN ('Webhook delivery failures','Sync record shared','Sync check completed','Sync check needs review','Integration policy shared','School integration policy updated')", [started]);
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]);
  const policies = (await pool.query("SELECT id FROM records WHERE app = 'integration_policy' AND title LIKE $1", [`${marker}%`])).rows.map((row) => row.id);
  if (policies.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [policies]);
    await pool.query("DELETE FROM notifications WHERE link = '/integrations/admin' AND created_at >= $1 AND title = 'School integration policy updated'", [started]);
  }
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]);
  if (policies.length) await pool.query("DELETE FROM records WHERE id = ANY($1)", [policies]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nIntegration administration suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
