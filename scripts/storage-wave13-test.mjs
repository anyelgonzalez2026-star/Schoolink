/**
 * Cloud Storage wave 13 audit. Real forms, real records, role and school checks.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/storage-wave13-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W13 Storage ${suffix}`;
const tokens = {
  teacher: `w13s-teacher-${suffix}`,
  teacher3: `w13s-teacher3-${suffix}`,
  admin: `w13s-admin-${suffix}`,
  student: `w13s-student-${suffix}`,
  other: `w13s-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const APPS = [
  "storage_sharing", "storage_preview", "storage_version", "storage_quota",
  "storage_offline", "storage_search", "storage_retention", "storage_admin",
];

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
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    fd.append(key, String(value ?? ""));
  }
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

async function createRecord(role, topic, title, extra = {}) {
  const page = await get(`/drive/storage?topic=${topic}`, role);
  if (page.status !== 200) throw new Error(`Cannot open ${topic}: ${page.status}`);
  const form = findForm(page.text, ["topic", "title", "body"], "Create");
  const res = await post(`/drive/storage?topic=${topic}`, role, form, { topic, title, body: `${marker} notes`, ...extra });
  const row = await one("SELECT * FROM records WHERE app = $1 AND title = $2 AND school_id = 's-northfield'", `storage_${topic}`, title);
  if (row) createdIds.push(row.id);
  return { res, row };
}
async function detail(role, topic, id) {
  return get(`/drive/storage?topic=${topic}&record=${id}`, role);
}
async function act(role, topic, id, label, fields = {}) {
  const page = await detail(role, topic, id);
  const form = findForm(page.text, ["topic", "record_id"], label);
  return post(`/drive/storage?topic=${topic}&record=${id}`, role, form, fields);
}

await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
for (const [role, userId] of [
  ["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["admin", "u-admin"],
  ["student", "u-student"], ["other", "u-teacher2"],
]) {
  await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
}

try {
  // 1. Sharing and access: Create, Notify, Review (SK-1221, SK-1227, SK-1228).
  const sharing = await createRecord("teacher", "sharing", `${marker} sharing`, { audience: "class", access_level: "comment" });
  check("[SK-1221] Create Sharing And Access", !!sharing.row && JSON.parse(sharing.row.meta).audience === "class" && JSON.parse(sharing.row.meta).access_level === "comment", sharing.res.status);
  if (sharing.row) {
    const notice = await act("teacher", "sharing", sharing.row.id, "Notify", { audience: "self", message: `${marker} sharing notice` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher' AND title = $1", `Storage update: ${sharing.row.title}`);
    check("[SK-1227] Notify Sharing And Access", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("teacher", "sharing", sharing.row.id, "Save review", { decision: "approved", note: `${marker} checked` });
    const after = await one("SELECT meta FROM records WHERE id = $1", sharing.row.id);
    check("[SK-1228] Review Sharing And Access", [302, 303].includes(review.status) && JSON.parse(after.meta).review?.status === "approved", review.status);
  }

  // 2. File preview: 10 verbs.
  const preview = await createRecord("teacher", "preview", `${marker} preview`);
  if (preview.row) {
    const id = preview.row.id;
    const edit = await act("teacher", "preview", id, "Save changes", { title: `${marker} preview v2`, body: `${marker} edited`, file_name: "guide.pdf", mime_type: "image/png" });
    const edited = await one("SELECT * FROM records WHERE id = $1", id);
    check("[SK-1232] Edit File Preview", [302, 303].includes(edit.status) && edited.title.endsWith("v2") && JSON.parse(edited.meta).mime_type === "image/png", edit.status);
    const view = await detail("teacher", "preview", id);
    check("[SK-1233] View File Preview", view.status === 200 && view.text.includes("guide.pdf"), String(view.status));
    const found = await get(`/drive/storage?topic=preview&q=${encodeURIComponent(`${marker} preview`)}`, "teacher");
    const missed = await get(`/drive/storage?topic=preview&q=${encodeURIComponent("no-such-storage-record")}`, "teacher");
    check("[SK-1234] Search File Preview", found.text.includes(`${marker} preview`) && !missed.text.includes(`${marker} preview`));
    const org = await act("teacher", "preview", id, "Save organization", { pinned: "on", labels: "storage, review" });
    const organized = await one("SELECT meta FROM records WHERE id = $1", id);
    const ometa = JSON.parse(organized.meta);
    check("[SK-1235] Organize File Preview", [302, 303].includes(org.status) && ometa.pinned === true && ometa.labels.includes("storage"), org.status);
    const share = await act("teacher", "preview", id, "Share", { staff_ids: "u-teacher3", class_id: "" });
    const shared = await one("SELECT meta FROM records WHERE id = $1", id);
    check("[SK-1236] Share File Preview", [302, 303].includes(share.status) && JSON.parse(shared.meta).shared_with.includes("u-teacher3"), share.status);
    const notice = await act("teacher", "preview", id, "Notify", { audience: "shared", message: `${marker} preview update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", `Storage update: ${marker} preview v2`);
    check("[SK-1237] Notify File Preview", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("teacher", "preview", id, "Save review", { decision: "approved", note: `${marker} preview ok` });
    const reviewed = await one("SELECT meta FROM records WHERE id = $1", id);
    check("[SK-1238] Review File Preview", [302, 303].includes(review.status) && JSON.parse(reviewed.meta).review?.note === `${marker} preview ok`, review.status);
    const checkpoint = await act("teacher", "preview", id, "Add checkpoint", { note: `${marker} preview checkpoint` });
    const hist = await detail("teacher", "preview", id);
    const log = await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.preview.history' AND target = $1", id);
    check("[SK-1239] History File Preview", [302, 303].includes(checkpoint.status) && !!log && hist.text.includes("Add checkpoint"), checkpoint.status);
    const csv = await get("/api/drive/storage/export?topic=preview", "teacher");
    const otherCsv = await get("/api/drive/storage/export?topic=preview", "other");
    check("[SK-1240] Report File Preview", csv.status === 200 && csv.text.includes(`${marker} preview v2`) && !otherCsv.text.includes(`${marker} preview v2`), `${csv.status}/${otherCsv.status}`);
    const studentCsv = await get("/api/drive/storage/export?topic=preview", "student");
    check("student cannot export storage records", studentCsv.status === 403, String(studentCsv.status));
  }
  check("[SK-1231] Create File Preview", !!preview.row, preview.res.status);

  // 3. Version history: 9 verbs.
  const version = await createRecord("teacher", "version", `${marker} version`);
  if (version.row) {
    const id = version.row.id;
    const edit = await act("teacher", "version", id, "Save changes", { title: `${marker} version v2`, version_limit: "5", version_policy: "keep_last" });
    const edited = await one("SELECT * FROM records WHERE id = $1", id);
    check("[SK-1242] Edit Version History", [302, 303].includes(edit.status) && JSON.parse(edited.meta).version_limit === 5, edit.status);
    const view = await detail("teacher", "version", id);
    check("[SK-1243] View Version History", view.status === 200 && view.text.includes(`${marker} version v2`), String(view.status));
    const found = await get(`/drive/storage?topic=version&q=${encodeURIComponent(`${marker} version`)}`, "teacher");
    const missed = await get(`/drive/storage?topic=version&q=${encodeURIComponent("no-such-version")}`, "teacher");
    check("[SK-1244] Search Version History", found.text.includes(`${marker} version v2`) && !missed.text.includes(`${marker} version v2`));
    const org = await act("teacher", "version", id, "Save organization", { pinned: "on", labels: "versions" });
    const ometa = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1245] Organize Version History", [302, 303].includes(org.status) && ometa.pinned === true, org.status);
    const share = await act("teacher", "version", id, "Share", { staff_ids: "u-teacher3" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1246] Share Version History", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher3"), share.status);
    const notice = await act("teacher", "version", id, "Notify", { audience: "shared", message: `${marker} version update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", `Storage update: ${marker} version v2`);
    check("[SK-1247] Notify Version History", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("teacher", "version", id, "Save review", { decision: "approved", note: `${marker} version ok` });
    check("[SK-1248] Review Version History", [302, 303].includes(review.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.version.review' AND target = $1", id), review.status);
    const csv = await get("/api/drive/storage/export?topic=version", "teacher");
    check("[SK-1250] Report Version History", csv.status === 200 && csv.text.includes(`${marker} version v2`), String(csv.status));
  }
  check("[SK-1241] Create Version History", !!version.row, version.res.status);

  // 4. Storage quotas: 6 verbs, administrator scope.
  const quota = await createRecord("admin", "quota", `${marker} quota`);
  if (quota.row) {
    const id = quota.row.id;
    const org = await act("admin", "quota", id, "Save organization", { pinned: "on", labels: "quota" });
    const ometa = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1255] Organize Storage Quotas", [302, 303].includes(org.status) && ometa.pinned === true, org.status);
    const share = await act("admin", "quota", id, "Share", { staff_ids: "u-teacher" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1256] Share Storage Quotas", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher"), share.status);
    const notice = await act("admin", "quota", id, "Notify", { audience: "shared", message: `${marker} quota update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher' AND title = $1", `Storage update: ${marker} quota`);
    check("[SK-1257] Notify Storage Quotas", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("admin", "quota", id, "Save review", { decision: "approved", note: `${marker} quota ok` });
    check("[SK-1258] Review Storage Quotas", [302, 303].includes(review.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.quota.review' AND target = $1", id), review.status);
    const cp = await act("admin", "quota", id, "Add checkpoint", { note: `${marker} quota checkpoint` });
    check("[SK-1259] History Storage Quotas", [302, 303].includes(cp.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.quota.history' AND target = $1", id), cp.status);
    const adminForm = findForm((await detail("admin", "quota", id)).text, ["topic", "title"], "Create");
    const denied = await post("/drive/storage?topic=quota", "teacher", adminForm, { topic: "quota", title: `${marker} quota teacher` });
    const deniedRow = await one("SELECT 1 AS ok FROM records WHERE title = $1", `${marker} quota teacher`);
    check("teacher cannot create a storage quota", [302, 303].includes(denied.status) && !deniedRow, denied.status);
  }
  check("[SK-1251] Create Storage Quotas", !!quota.row, quota.res.status);

  // 5. Offline access: 6 verbs.
  const offline = await createRecord("teacher", "offline", `${marker} offline`);
  if (offline.row) {
    const id = offline.row.id;
    const edit = await act("teacher", "offline", id, "Save changes", { title: `${marker} offline v2`, device_label: "Library tablet", offline_days: "3" });
    const edited = await one("SELECT * FROM records WHERE id = $1", id);
    check("[SK-1262] Edit Offline Access", [302, 303].includes(edit.status) && JSON.parse(edited.meta).device_label === "Library tablet", edit.status);
    const found = await get(`/drive/storage?topic=offline&q=${encodeURIComponent(`${marker} offline`)}`, "teacher");
    const missed = await get(`/drive/storage?topic=offline&q=${encodeURIComponent("no-such-offline")}`, "teacher");
    check("[SK-1264] Search Offline Access", found.text.includes(`${marker} offline v2`) && !missed.text.includes(`${marker} offline v2`));
    const share = await act("teacher", "offline", id, "Share", { staff_ids: "u-teacher3" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1266] Share Offline Access", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher3"), share.status);
    const notice = await act("teacher", "offline", id, "Notify", { audience: "shared", message: `${marker} offline update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", `Storage update: ${marker} offline v2`);
    check("[SK-1267] Notify Offline Access", [302, 303].includes(notice.status) && !!note, notice.status);
    const cp = await act("teacher", "offline", id, "Add checkpoint", { note: `${marker} offline checkpoint` });
    check("[SK-1269] History Offline Access", [302, 303].includes(cp.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.offline.history' AND target = $1", id), cp.status);
    const csv = await get("/api/drive/storage/export?topic=offline", "teacher");
    check("[SK-1270] Report Offline Access", csv.status === 200 && csv.text.includes(`${marker} offline v2`), String(csv.status));
  }

  // 6. File search: 7 verbs.
  const searchIndex = await createRecord("teacher", "search", `${marker} search`);
  if (searchIndex.row) {
    const id = searchIndex.row.id;
    const edit = await act("teacher", "search", id, "Save changes", { title: `${marker} search v2`, index_name: "Archive index" });
    const edited = await one("SELECT * FROM records WHERE id = $1", id);
    check("[SK-1272] Edit File Search", [302, 303].includes(edit.status) && JSON.parse(edited.meta).index_name === "Archive index", edit.status);
    const org = await act("teacher", "search", id, "Save organization", { pinned: "on", labels: "index" });
    const ometa = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1275] Organize File Search", [302, 303].includes(org.status) && ometa.pinned === true, org.status);
    const share = await act("teacher", "search", id, "Share", { staff_ids: "u-teacher3" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1276] Share File Search", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher3"), share.status);
    const notice = await act("teacher", "search", id, "Notify", { audience: "shared", message: `${marker} index update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", `Storage update: ${marker} search v2`);
    check("[SK-1277] Notify File Search", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("teacher", "search", id, "Save review", { decision: "approved", note: `${marker} index ok` });
    check("[SK-1278] Review File Search", [302, 303].includes(review.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.search.review' AND target = $1", id), review.status);
    const cp = await act("teacher", "search", id, "Add checkpoint", { note: `${marker} index checkpoint` });
    check("[SK-1279] History File Search", [302, 303].includes(cp.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.search.history' AND target = $1", id), cp.status);
  }
  check("[SK-1271] Create File Search", !!searchIndex.row, searchIndex.res.status);

  // 7. Retention and recovery: 5 verbs, administrator scope.
  const retention = await createRecord("admin", "retention", `${marker} retention`);
  if (retention.row) {
    const id = retention.row.id;
    const found = await get(`/drive/storage?topic=retention&q=${encodeURIComponent(`${marker} retention`)}`, "admin");
    const missed = await get(`/drive/storage?topic=retention&q=${encodeURIComponent("no-such-retention")}`, "admin");
    check("[SK-1284] Search Retention And Recovery", found.text.includes(`${marker} retention`) && !missed.text.includes(`${marker} retention`));
    const share = await act("admin", "retention", id, "Share", { staff_ids: "u-teacher" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1286] Share Retention And Recovery", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher"), share.status);
    const notice = await act("admin", "retention", id, "Notify", { audience: "shared", message: `${marker} retention update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher' AND title = $1", `Storage update: ${marker} retention`);
    check("[SK-1287] Notify Retention And Recovery", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("admin", "retention", id, "Save review", { decision: "approved", note: `${marker} retention ok` });
    check("[SK-1288] Review Retention And Recovery", [302, 303].includes(review.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.retention.review' AND target = $1", id), review.status);
  }
  check("[SK-1281] Create Retention And Recovery", !!retention.row, retention.res.status);

  // 8. Storage administration: 6 verbs, administrator scope.
  const admin = await createRecord("admin", "admin", `${marker} admin`);
  if (admin.row) {
    const id = admin.row.id;
    const org = await act("admin", "admin", id, "Save organization", { pinned: "on", labels: "location" });
    const ometa = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1295] Organize Storage Administration", [302, 303].includes(org.status) && ometa.pinned === true, org.status);
    const share = await act("admin", "admin", id, "Share", { staff_ids: "u-teacher" });
    const smeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", id)).meta);
    check("[SK-1296] Share Storage Administration", [302, 303].includes(share.status) && smeta.shared_with.includes("u-teacher"), share.status);
    const notice = await act("admin", "admin", id, "Notify", { audience: "shared", message: `${marker} location update` });
    const note = await one("SELECT 1 AS ok FROM notifications WHERE user_id = 'u-teacher' AND title = $1", `Storage update: ${marker} admin`);
    check("[SK-1297] Notify Storage Administration", [302, 303].includes(notice.status) && !!note, notice.status);
    const review = await act("admin", "admin", id, "Save review", { decision: "approved", note: `${marker} location ok` });
    check("[SK-1298] Review Storage Administration", [302, 303].includes(review.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.admin.review' AND target = $1", id), review.status);
    const cp = await act("admin", "admin", id, "Add checkpoint", { note: `${marker} location checkpoint` });
    check("[SK-1299] History Storage Administration", [302, 303].includes(cp.status) && !!await one("SELECT 1 AS ok FROM audit_logs WHERE action = 'storage.admin.history' AND target = $1", id), cp.status);
  }
  check("[SK-1291] Create Storage Administration", !!admin.row, admin.res.status);

  // Denials.
  const studentPage = await get("/drive/storage", "student");
  check("student cannot open the storage workspace", [302, 307].includes(studentPage.status) && /\/drive/.test(studentPage.location || ""), `${studentPage.status} ${studentPage.location}`);
  if (preview.row) {
    const editForm = findForm((await detail("teacher", "preview", preview.row.id)).text, ["topic", "record_id"], "Save changes");
    const forged = await post(`/drive/storage?topic=preview&record=${preview.row.id}`, "other", editForm, { title: `${marker} FRAUD` });
    const row = await one("SELECT title FROM records WHERE id = $1", preview.row.id);
    check("another school cannot edit a storage record", [302, 303].includes(forged.status) && !row.title.includes("FRAUD"), forged.status);
    const shared = await detail("teacher3", "preview", preview.row.id);
    check("shared staff member can open the storage record", shared.status === 200 && shared.text.includes(`${marker} preview v2`), String(shared.status));
  }
  const bogus = await get("/drive/storage?topic=nope", "teacher");
  check("unknown storage area falls back safely", ([302, 307].includes(bogus.status) && /topic=sharing/.test(bogus.location || "")) || bogus.text.includes("Sharing and access"), `${bogus.status} ${bogus.location || ""}`);
} catch (error) {
  failed++;
  console.log(`FAIL  suite error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try {
    if (createdIds.length) {
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]);
      await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`Storage update: ${marker}%`]);
      await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
    }
    await pool.query("DELETE FROM records WHERE app = ANY($1) AND title LIKE $2", [APPS, `${marker}%`]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (cleanupError) {
    console.log(`cleanup warning: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
  }
  await pool.end();
}
console.log(`Cloud storage wave 13: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
