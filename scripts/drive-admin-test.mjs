/**
 * Drive administration audit: folder sharing, share management, storage quota,
 * retention purge and scoped reports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/drive-admin-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const STORAGE = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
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
const marker = `Drive Admin Audit ${suffix}`;
const fileName = `${marker.replace(/\s+/g, "-")}.txt`;
const folderName = `${marker} folder`;
const childFolderName = `${marker} child`;
const oldFileName = `${marker} expired.txt`;
const recentFileName = `${marker} recent.txt`;
const tokens = {
  teacher: `da-teacher-${suffix}`,
  student: `da-student-${suffix}`,
  other: `da-other-${suffix}`,
  admin: `da-admin-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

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
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function getRaw(path, role) {
  return fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function postFile(path, role, form, file, fields = {}) {
  if (!form) throw new Error(`No upload form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (key !== "file") fd.append(key, String(value));
  }
  fd.append("file", file);
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function delObject(bucket, key) {
  if (!STORAGE || !SERVICE || !key) return;
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  await fetch(`${STORAGE}/storage/v1/object/${bucket}/${encoded}`, {
    method: "DELETE", headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
  }).catch(() => {});
}

let teacherName = "Teacher";
const folderId = `folder_da_${suffix}`;
const childId = `folder_da_child_${suffix}`;
const otherFolderId = `folder_da_other_${suffix}`;
const oldFileId = `file_da_old_${suffix}`;
const recentFileId = `file_da_recent_${suffix}`;
let fileId = "";
let shareId = "";
let folderShareId = "";
let originalQuota = 10240;
const started = new Date().toISOString();

try {
  const fixtures = await pool.query("SELECT id, name, school_id FROM users WHERE id = ANY($1)", [["u-teacher", "u-student", "u-teacher2", "u-admin"]]);
  const byId = new Map(fixtures.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-teacher2", "u-admin"]) if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  teacherName = byId.get("u-teacher").name || "Teacher";
  const quotaBefore = await one("SELECT storage_limit_mb FROM schools WHERE id = 's-northfield'");
  originalQuota = quotaBefore?.storage_limit_mb || 10240;
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  const expires = new Date(Date.now() + 3600000).toISOString();
  for (const [token, userId] of [[tokens.teacher, "u-teacher"], [tokens.student, "u-student"], [tokens.other, "u-teacher2"], [tokens.admin, "u-admin"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)", [token, userId, expires]);
  }
  await pool.query("DELETE FROM records WHERE id LIKE $1 OR (app = 'folder_share' AND title = $2)", [`fshare_da_${suffix}%`, folderName]);
  await pool.query("DELETE FROM records WHERE id = $1", [`retention_s-northfield`]);
  await pool.query(
    `INSERT INTO folders (id, school_id, owner_id, name, parent_id, visibility, created_at) VALUES
       ($1,'s-northfield','u-teacher',$2,NULL,'private',now()),
       ($3,'s-northfield','u-teacher',$4,$1,'private',now()),
       ($5,'s-rivergate','u-teacher2',$6,NULL,'private',now())`,
    [folderId, folderName, childId, childFolderName, otherFolderId, `${marker} other school`]
  );

  // Upload a real private file into the folder.
  const drivePage = await get("/drive");
  check("teacher opens Drive with folder sharing controls", drivePage.status === 200 && drivePage.text.includes("Drive"), String(drivePage.status));
  const uploadForm = findForm(drivePage.text, ["file", "visibility"], "Upload");
  const upload = await postFile("/drive", "teacher", uploadForm, new File([`${marker} original content`], fileName, { type: "text/plain" }), { visibility: "private", class_id: "", folder_id: folderId });
  const file = await one("SELECT * FROM files WHERE name = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", fileName);
  fileId = file?.id || "";
  check("upload stores a private file in the selected folder", [200, 302, 303, 307].includes(upload.status) && file?.folder_id === folderId && !!file?.storage_key, `${upload.status}`);

  // File rename, search, move and preview review.
  let preview = await get(`/drive?preview=${fileId}`, "teacher");
  const renameForm = findForm(preview.text, ["file_id", "name"], "Rename");
  const renamedName = `${marker} renamed.txt`;
  const renamed = await post(`/drive?preview=${fileId}`, "teacher", renameForm, { name: renamedName });
  const renamedRow = await one("SELECT name FROM files WHERE id = $1", fileId);
  check("file edit persists a new name", [200, 302, 303, 307].includes(renamed.status) && renamedRow?.name === renamedName, `${renamed.status}`);
  const fileSearch = await get(`/drive?q=${encodeURIComponent("renamed")}`, "teacher");
  const folderSearch = await get(`/drive?q=${encodeURIComponent("Drive Admin Audit")}`, "teacher");
  const folderMiss = await get(`/drive?q=${encodeURIComponent("no-such-folder-xyz")}`, "teacher");
  check("file search finds the renamed file", fileSearch.status === 200 && fileSearch.text.includes(renamedName));
  check("folder search finds the matching folder and hides a non-match", folderSearch.text.includes("Folders matching") && folderSearch.text.includes(folderName) && folderMiss.text.includes("No folder name matches this search"));
  preview = await get(`/drive?preview=${fileId}`, "teacher");
  const moveForm = findForm(preview.text, ["file_id", "folder_id"], "Move file");
  const moved = await post(`/drive?preview=${fileId}`, "teacher", moveForm, { folder_id: childId });
  const movedRow = await one("SELECT folder_id FROM files WHERE id = $1", fileId);
  check("file organization moves the file into a child folder", [200, 302, 303, 307].includes(moved.status) && movedRow?.folder_id === childId, `${moved.status}`);
  check("file preview reviews owner, size and version details", preview.status === 200 && preview.text.includes(renamedName) && preview.text.includes("version") && preview.text.includes(teacherName));
  const versionForm = findForm(preview.text, ["file_id", "file"], "Add version");
  const versionUpload = await postFile(`/drive?preview=${fileId}`, "teacher", versionForm, new File([`${marker} version two`], fileName, { type: "text/plain" }), {});
  preview = await get(`/drive?preview=${fileId}`, "teacher");
  const versions = await one("SELECT count(*)::int AS n FROM file_versions WHERE file_id = $1", fileId);
  check("version history records and lists the new version", [200, 302, 303, 307].includes(versionUpload.status) && versions?.n === 2 && (preview.text.match(/Restore/g) || []).length >= 1);
  check("version add writes a file history audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'file.version.add' AND target = $1", fileId)));

  // File sharing lifecycle.
  const shareForm = findForm(preview.text, ["file_id", "email", "permission"], "Share");
  const shared = await post(`/drive?preview=${fileId}`, "teacher", shareForm, { email: "student@schoolink.app", permission: "view" });
  const share = await one("SELECT * FROM file_shares WHERE file_id = $1 AND user_id = 'u-student'", fileId);
  shareId = share?.id || "";
  check("owner shares a file with an active school member", [200, 302, 303, 307].includes(shared.status) && share?.permission === "view", `${shared.status}`);
  check("file share notifies the recipient", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE '%shared a file%' AND body LIKE $1", `%${renamedName}%`)));
  check("file share writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'file.share' AND target = $1", fileId)));
  preview = await get(`/drive?preview=${fileId}`, "teacher");
  check("file preview lists the current share", preview.text.includes("Ava Chen") && preview.text.includes("view"));
  const shareSearch = await get(`/drive?preview=${fileId}&shareq=ava`, "teacher");
  const shareMiss = await get(`/drive?preview=${fileId}&shareq=zzz`, "teacher");
  check("share search filters people with access", shareSearch.text.includes("Ava Chen") && !shareMiss.text.includes("Ava Chen"));
  const updateShareForm = findForm(preview.text, ["share_id", "permission"], "Update");
  const updatedShare = await post(`/drive?preview=${fileId}`, "teacher", updateShareForm, { permission: "edit" });
  const updatedRow = await one("SELECT permission FROM file_shares WHERE id = $1", shareId);
  check("share edit changes permission", [200, 302, 303, 307].includes(updatedShare.status) && updatedRow?.permission === "edit", `${updatedShare.status}`);
  check("share edit notifies the recipient", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE '%access changed%' AND body LIKE '%edit%'")));
  preview = await get(`/drive?preview=${fileId}`, "teacher");
  const revokeShareForm = findForm(preview.text, ["share_id"], "Revoke");
  const revokedShare = await post(`/drive?preview=${fileId}`, "teacher", revokeShareForm);
  const shareGone = await one("SELECT 1 FROM file_shares WHERE id = $1", shareId);
  check("share revoke removes access and writes history", [200, 302, 303, 307].includes(revokedShare.status) && !shareGone && !!(await one("SELECT 1 FROM audit_logs WHERE action = 'file.share.revoke' AND target = $1", fileId)));
  check("share revoke notifies the recipient", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE '%access ended%'")));
  preview = await get(`/drive?preview=${fileId}`, "teacher");
  check("file preview renders access history", preview.text.includes("Access history") && preview.text.includes("revoke"));

  // Folder sharing lifecycle.
  const folderPage = await get(`/drive?folder=${folderId}`, "teacher");
  check("folder page renders owner sharing controls", folderPage.status === 200 && !!findForm(folderPage.text, ["folder_id", "email", "permission", "note"], "Share folder"));
  const folderShareForm = findForm(folderPage.text, ["folder_id", "email", "permission", "note"], "Share folder");
  const folderShared = await post(`/drive?folder=${folderId}`, "teacher", folderShareForm, { email: "student@schoolink.app", permission: "view", note: `${marker} note` });
  const folderShare = await one("SELECT * FROM records WHERE app = 'folder_share' AND status = 'active' AND (meta::jsonb ->> 'folder_id') = $1 AND (meta::jsonb ->> 'user_id') = 'u-student'", folderId);
  folderShareId = folderShare?.id || "";
  const folderMeta = JSON.parse(folderShare?.meta || "{}");
  check("folder share persists recipient, note and current files", [200, 302, 303, 307].includes(folderShared.status) && folderMeta.permission === "view" && folderMeta.note === `${marker} note` && Array.isArray(folderMeta.file_ids) && folderMeta.file_ids.includes(fileId), `${folderShared.status}`);
  check("folder share inserts file access for the recipient", !!(await one("SELECT 1 FROM file_shares WHERE file_id = $1 AND user_id = 'u-student'", fileId)));
  check("folder share notifies the recipient", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE '%shared a folder%' AND body LIKE $1", `%${folderName}%`)));
  check("folder share writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'folder.share' AND target = $1", folderId)));
  const studentDrive = await get(`/drive?folder=${folderId}`, "student");
  const studentChild = await get(`/drive?folder=${childId}`, "student");
  check("recipient opens the shared folder and sees its contents", studentDrive.status === 200 && studentDrive.text.includes(folderName) && studentDrive.text.includes(childFolderName) && studentChild.text.includes(renamedName), `${studentDrive.status} parent=${studentDrive.text.includes(folderName)} child=${studentDrive.text.includes(childFolderName)} file=${studentChild.text.includes(renamedName)}`);
  const studentFile = await getRaw(`/api/files/${fileId}`, "student");
  check("recipient can download a file shared through the folder", studentFile.status === 200, String(studentFile.status));
  const folderReview = await get(`/drive?folder=${folderId}`, "teacher");
  check("folder review lists the active share, note and history", folderReview.text.includes("Ava Chen") && folderReview.text.includes(`${marker} note`) && folderReview.text.includes("Recent folder history"));
  const folderCsv = await get("/api/drive/folder-report", "teacher");
  check("folder report CSV is scoped and counts shares", folderCsv.status === 200 && folderCsv.text.includes(folderName) && folderCsv.text.includes("Active shares") && (folderCsv.headers.get("cache-control") || "").includes("no-store"), String(folderCsv.status));
  const folderCsvOther = await get("/api/drive/folder-report", "other");
  check("folder report does not include another school", folderCsvOther.status === 200 && !folderCsvOther.text.includes(folderName));

  // Folder revoke.
  const folderAfter = await get(`/drive?folder=${folderId}`, "teacher");
  const folderRevokeForm = findForm(folderAfter.text, ["share_id"], "Revoke");
  const folderRevoked = await post(`/drive?folder=${folderId}`, "teacher", folderRevokeForm);
  const folderRevokedRow = await one("SELECT status FROM records WHERE id = $1", folderShareId);
  check("folder revoke ends the share and its file access", [200, 302, 303, 307].includes(folderRevoked.status) && folderRevokedRow?.status === "revoked" && !(await one("SELECT 1 FROM file_shares WHERE file_id = $1 AND user_id = 'u-student'", fileId)));
  check("folder revoke notifies the recipient", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE '%Folder access ended%'")));
  const studentAfter = await get(`/drive?folder=${folderId}`, "student");
  check("revoked folder is no longer listed for the recipient", !studentAfter.text.includes(renamedName));

  // Storage administration and quota.
  const adminPage = await get("/drive/admin", "admin");
  check("administrator opens storage administration with quota and retention", adminPage.status === 200 && adminPage.text.includes("School quota") && adminPage.text.includes("Retention and recovery"), String(adminPage.status));
  const teacherAdmin = await get("/drive/admin", "teacher");
  check("teacher is redirected away from storage administration", [302, 303, 307].includes(teacherAdmin.status) && (teacherAdmin.location || "").includes("/drive"), String(teacherAdmin.status));
  const quotaForm = findForm(adminPage.text, ["storage_limit_mb"], "Save quota");
  const quotaSaved = await post("/drive/admin", "admin", quotaForm, { storage_limit_mb: "20480" });
  const quotaRow = await one("SELECT storage_limit_mb FROM schools WHERE id = 's-northfield'");
  check("administrator edits the school storage quota", [200, 302, 303, 307].includes(quotaSaved.status) && quotaRow?.storage_limit_mb === 20480, `${quotaSaved.status}`);
  check("quota edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'storage.quota.update' AND school_id = 's-northfield'")));
  const ownerSearch = await get(`/drive/admin?q=${encodeURIComponent(teacherName.split(" ")[0] || "Teacher")}`, "admin");
  const ownerMiss = await get("/drive/admin?q=no-such-owner-xyz", "admin");
  check("storage administration search finds an owner and hides a non-match", ownerSearch.text.includes("teacher@schoolink.app") && !ownerMiss.text.includes("teacher@schoolink.app") && ownerMiss.text.includes("No owners match"));
  const storageCsv = await get("/api/drive/storage-report", "admin");
  check("storage report CSV exposes quota, retention and owner usage", storageCsv.status === 200 && storageCsv.text.includes("Quota MB") && storageCsv.text.includes("Retention days") && storageCsv.text.includes(teacherName) && (storageCsv.headers.get("cache-control") || "").includes("no-store"), String(storageCsv.status));
  const storageCsvTeacher = await getRaw("/api/drive/storage-report", "teacher");
  const storageCsvAnon = await fetch(`${BASE}/api/drive/storage-report`);
  check("storage report denies a teacher and a signed-out request", storageCsvTeacher.status === 403 && storageCsvAnon.status === 401, `${storageCsvTeacher.status}/${storageCsvAnon.status}`);

  // Retention policy, history and purge.
  const retentionForm = findForm(adminPage.text, ["retention_days"], "Save policy");
  const retentionSaved = await post("/drive/admin", "admin", retentionForm, { retention_days: "15" });
  const policy = await one("SELECT * FROM records WHERE id = 'retention_s-northfield' AND app = 'storage_policy'");
  const policyDays = JSON.parse(policy?.meta || "{}").retention_days;
  check("administrator edits the recycle-bin retention policy", [200, 302, 303, 307].includes(retentionSaved.status) && policyDays === 15, `${retentionSaved.status}`);
  const adminAfterPolicy = await get("/drive/admin", "admin");
  check("storage administration views the saved retention policy", adminAfterPolicy.text.includes("15") && adminAfterPolicy.text.includes("Recycle-bin files older than 15 days"));
  check("retention change appears in storage history", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'storage.retention.update' AND target = 'retention_s-northfield'")));
  const oldDeleted = new Date(Date.now() - 60 * 86400000).toISOString();
  const recentDeleted = new Date(Date.now() - 86400000).toISOString();
  await pool.query(
    `INSERT INTO files (id, school_id, owner_id, folder_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at, deleted_at)
     VALUES ($1,'s-northfield','u-teacher',NULL,$2,'text/plain',10,$3,'school-files','private',NULL,now(),$4),
            ($5,'s-northfield','u-teacher',NULL,$6,'text/plain',11,$7,'school-files','private',NULL,now(),$8)`,
    [oldFileId, oldFileName, `legacy/${oldFileId}.txt`, oldDeleted, recentFileId, recentFileName, `legacy/${recentFileId}.txt`, recentDeleted]
  );
  const purgePage = await get("/drive/admin", "admin");
  const purgeForm = findForm(purgePage.text, ["retention_days"], "Purge");
  const purged = await post("/drive/admin", "admin", purgeForm, { retention_days: "15" });
  const oldGone = await one("SELECT 1 FROM files WHERE id = $1", oldFileId);
  const recentKept = await one("SELECT 1 FROM files WHERE id = $1", recentFileId);
  check("retention purge removes expired files and keeps recent ones", [200, 302, 303, 307].includes(purged.status) && !oldGone && !!recentKept, `${purged.status}`);
  check("retention purge writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'storage.retention.purge' AND school_id = 's-northfield'")));
  const retentionCsv = await get("/api/drive/storage-report", "admin");
  check("storage report includes the retention period and expired count", retentionCsv.status === 200 && retentionCsv.text.includes("Retention days,15") && retentionCsv.text.includes("Expired files ready to purge,0"));
  const purgeTeacher = await post("/drive/admin", "teacher", purgeForm, { retention_days: "15" });
  check("teacher cannot purge retained files", ! [200, 302, 303].includes(purgeTeacher.status));
  const quotaTeacher = await post("/drive/admin", "teacher", quotaForm, { storage_limit_mb: "1000" });
  const quotaAfterForged = await one("SELECT storage_limit_mb FROM schools WHERE id = 's-northfield'");
  check("teacher cannot change the storage quota", ! [200, 302, 303].includes(quotaTeacher.status) && quotaAfterForged?.storage_limit_mb === 20480);

  // Share report scoping.
  await pool.query(
    "INSERT INTO file_shares (id, file_id, user_id, permission, created_at) VALUES ($1,$2,'u-student','view',now()) ON CONFLICT(file_id,user_id) DO UPDATE SET permission = 'view'",
    [`fs_da_${suffix}`, fileId]
  );
  const shareCsv = await get("/api/drive/share-report", "teacher");
  check("sharing report CSV includes the shared file and recipient", shareCsv.status === 200 && shareCsv.text.includes(renamedName) && shareCsv.text.includes("Ava Chen") && shareCsv.text.includes("Permission"), String(shareCsv.status));
  const shareCsvOther = await get("/api/drive/share-report", "other");
  check("sharing report is isolated between schools", shareCsvOther.status === 200 && !shareCsvOther.text.includes(renamedName));
} catch (error) {
  failed++;
  console.error("Drive administration audit crashed:", error);
} finally {
  const versions = fileId ? await pool.query("SELECT storage_key, storage_bucket FROM file_versions WHERE file_id = $1", [fileId]) : { rows: [] };
  for (const row of versions.rows) await delObject(row.storage_bucket || "school-files", row.storage_key);
  if (fileId) {
    const fileRow = await one("SELECT storage_key, storage_bucket FROM files WHERE id = $1", fileId);
    if (fileRow) await delObject(fileRow.storage_bucket || "school-files", fileRow.storage_key);
  }
  await pool.query("DELETE FROM notifications WHERE user_id = 'u-student' AND category = 'drive' AND (body LIKE $1 OR title LIKE '%folder%' OR title LIKE '%file%')", [`%${marker}%`]);
  if (fileId) {
    await pool.query("DELETE FROM file_shares WHERE file_id = $1", [fileId]);
    await pool.query("DELETE FROM file_stars WHERE file_id = $1", [fileId]);
    await pool.query("DELETE FROM file_versions WHERE file_id = $1", [fileId]);
    await pool.query("DELETE FROM files WHERE id = $1", [fileId]);
  }
  await pool.query("DELETE FROM files WHERE id = ANY($1)", [[oldFileId, recentFileId]]);
  await pool.query("DELETE FROM records WHERE app = 'folder_share' AND (owner_id = 'u-teacher' OR title = $1) AND created_at >= $2", [folderName, started]);
  await pool.query("DELETE FROM records WHERE id = 'retention_s-northfield'");
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND action IN ('file.share','file.share.update','file.share.revoke','folder.share','folder.share.revoke','storage.quota.update','storage.retention.update','storage.retention.purge','folder.report.export','file.share.report.export','storage.report.export')", [started]);
  await pool.query("DELETE FROM folders WHERE id = ANY($1)", [[folderId, childId, otherFolderId]]);
  await pool.query("UPDATE schools SET storage_limit_mb = $1 WHERE id = 's-northfield'", [originalQuota]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nDrive administration suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
