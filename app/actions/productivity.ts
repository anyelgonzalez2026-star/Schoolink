"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, all, one, uid, now, transaction } from "@/lib/db";
import { requireUser, canAccessClass, isSchoolAdmin, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { storageUsed } from "@/lib/queries";
import type { SlideInput, StudioData, BoardData } from "@/components/productivity/types";
import { putObject, deleteObject, buildStorageKey, isStorageBucket, type StorageBucket } from "@/lib/storage";

const MAX_BYTES = 12 * 1024 * 1024;

function schoolIdFor(user: SessionUser): string {
  if (!user.school_id) throw new Error("No school membership.");
  return user.school_id;
}

function bucketFor(visibility: string, classId: string | null): StorageBucket {
  if (classId) return "classroom-assignments";
  return visibility === "school" ? "shared-resources" : "private-files";
}

function assertSchool(user: SessionUser, schoolId: string | null | undefined) {
  if (!user.school_id || user.school_id !== schoolId) throw new Error("You do not have access to this school.");
}

async function checkQuota(user: SessionUser, incoming: number): Promise<void> {
  if (!user.school_id) throw new Error("No school membership.");
  const school = await one<{ storage_limit_mb: number }>("SELECT storage_limit_mb FROM schools WHERE id = ?", user.school_id);
  const limit = (school?.storage_limit_mb || 10240) * 1024 * 1024;
  const used = await storageUsed(user.school_id);
  if (used + incoming > limit) throw new Error("The school storage allocation is full. Remove files or ask an administrator.");
}

async function recordOwned(user: SessionUser, id: string, app: string): Promise<{ id: string; owner_id: string; school_id: string | null; title: string; meta: string | null; body: string | null; visibility: string }> {
  const row = await one<{ id: string; owner_id: string; school_id: string | null; title: string; meta: string | null; body: string | null; visibility: string }>(
    "SELECT id, owner_id, school_id, title, meta, body, visibility FROM records WHERE id = ? AND app = ?", id, app
  );
  if (!row) throw new Error("Item not found.");
  assertSchool(user, row.school_id);
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only change your own items.");
  return row;
}

// ------------------------------------------------------------- Drive

export async function uploadDriveFile(formData: FormData) {
  const user = await requireUser();
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) throw new Error("Choose a file.");
  if (file.size > MAX_BYTES) throw new Error("Files must be 12 MB or smaller.");
  await checkQuota(user, file.size);
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot add files to that class.");
  }
  const schoolId = schoolIdFor(user);
  const id = uid("file_");
  const bucket = bucketFor(visibility, classId);
  const key = buildStorageKey(bucket, { schoolId, fileId: id, name: file.name, classId });
  await putObject(bucket, key, Buffer.from(await file.arrayBuffer()), file.type || "application/octet-stream");
  await db.prepare(
    `INSERT INTO files (id, school_id, owner_id, folder_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, schoolId, user.id, String(formData.get("folder_id") || "") || null, file.name.slice(0, 180), file.type || "application/octet-stream", file.size, key, bucket, visibility, classId, now());
  await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("fv_"), id, key, bucket, file.size, user.id, now());
  await logAudit(user.id, user.school_id, "file.upload", id, { name: file.name, size: file.size, bucket });
  revalidatePath("/drive");
  redirect("/drive?uploaded=1");
}

export async function uploadFileVersion(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ id: string; owner_id: string; school_id: string; storage_key: string; storage_bucket: string; class_id: string | null }>(
    "SELECT id, owner_id, school_id, storage_key, storage_bucket, class_id FROM files WHERE id = ?", fileId
  );
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can replace this file.");
  const upload = formData.get("file");
  if (!(upload instanceof File) || upload.size === 0) throw new Error("Choose a file.");
  if (upload.size > MAX_BYTES) throw new Error("Files must be 12 MB or smaller.");
  await checkQuota(user, upload.size);
  const bucket: StorageBucket = isStorageBucket(file.storage_bucket) ? file.storage_bucket : "school-files";
  const key = buildStorageKey(bucket, { schoolId: schoolIdFor(user), fileId: uid("v_"), name: upload.name, classId: file.class_id });
  await putObject(bucket, key, Buffer.from(await upload.arrayBuffer()), upload.type || "application/octet-stream");
  await db.prepare("UPDATE files SET storage_key = ?, storage_bucket = ?, size = ?, mime = ?, created_at = created_at WHERE id = ?")
    .run(key, bucket, upload.size, upload.type || "application/octet-stream", fileId);
  await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("fv_"), fileId, key, bucket, upload.size, user.id, now());
  await logAudit(user.id, user.school_id, "file.version.add", fileId, { size: upload.size, bucket });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=1`);
}

export async function restoreFileVersionAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const versionId = String(formData.get("version_id") || "");
  const file = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM files WHERE id = ?", fileId
  );
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can restore a version.");
  const version = await one<{ id: string; storage_key: string; storage_bucket: string; size: number }>(
    "SELECT id, storage_key, storage_bucket, size FROM file_versions WHERE id = ? AND file_id = ?", versionId, fileId
  );
  if (!version || !version.storage_key) throw new Error("Version not found for this file.");
  const bucket: StorageBucket = isStorageBucket(version.storage_bucket) ? version.storage_bucket : "school-files";
  await db.prepare("UPDATE files SET storage_key = ?, storage_bucket = ?, size = ? WHERE id = ?")
    .run(version.storage_key, bucket, version.size, fileId);
  await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(uid("fv_"), fileId, version.storage_key, bucket, version.size, user.id, now());
  await logAudit(user.id, user.school_id, "file.version.restore", fileId, { versionId });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=version`);
}

export async function updateFileAccessAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ id: string; owner_id: string; school_id: string }>("SELECT id, owner_id, school_id FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can change file access.");
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = visibility === "class" ? String(formData.get("class_id") || "") || null : null;
  if (visibility === "class" && !classId) throw new Error("Choose a class for class-only access.");
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot share with that class.");
  }
  await db.prepare("UPDATE files SET visibility = ?, class_id = ? WHERE id = ?").run(visibility, classId, fileId);
  await logAudit(user.id, user.school_id, "file.access.update", fileId, { visibility, classId });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=access`);
}

export async function createFolderAction(formData: FormData) {
  const user = await requireUser();
  const name = String(formData.get("name") || "").trim().slice(0, 80);
  if (!name) throw new Error("Folder name is required.");
  const parentId = String(formData.get("parent_id") || "") || null;
  if (parentId) {
    const parent = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM folders WHERE id = ?", parentId);
    if (!parent) throw new Error("Parent folder not found.");
    assertSchool(user, parent.school_id);
    if (parent.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only add folders inside your own folders.");
  }
  const id = uid("folder_");
  await db.prepare("INSERT INTO folders (id, school_id, owner_id, name, parent_id, visibility, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, name, parentId, "private", now());
  await logAudit(user.id, user.school_id, "folder.create", id, { name, parentId });
  revalidatePath("/drive");
  redirect(`/drive?${parentId ? `folder=${parentId}&` : ""}saved=folder`);
}

export async function renameFolderAction(formData: FormData) {
  const user = await requireUser();
  const folderId = String(formData.get("folder_id") || "");
  const name = String(formData.get("name") || "").trim().slice(0, 80);
  if (!name) throw new Error("Folder name is required.");
  const folder = await one<{ owner_id: string; school_id: string; parent_id: string | null }>(
    "SELECT owner_id, school_id, parent_id FROM folders WHERE id = ?", folderId
  );
  if (!folder) throw new Error("Folder not found.");
  assertSchool(user, folder.school_id);
  if (folder.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only rename your own folders.");
  await db.prepare("UPDATE folders SET name = ? WHERE id = ?").run(name, folderId);
  await logAudit(user.id, user.school_id, "folder.rename", folderId, { name });
  revalidatePath("/drive");
  redirect(`/drive?folder=${folderId}&saved=folder`);
}

export async function deleteFolderAction(formData: FormData) {
  const user = await requireUser();
  const folderId = String(formData.get("folder_id") || "");
  const folder = await one<{ owner_id: string; school_id: string; parent_id: string | null }>(
    "SELECT owner_id, school_id, parent_id FROM folders WHERE id = ?", folderId
  );
  if (!folder) throw new Error("Folder not found.");
  assertSchool(user, folder.school_id);
  if (folder.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only delete your own folders.");
  const files = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM files WHERE folder_id = ?", folderId);
  const children = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM folders WHERE parent_id = ?", folderId);
  if ((files?.c ?? 0) > 0 || (children?.c ?? 0) > 0) {
    redirect(`/drive?folder=${folderId}&error=${encodeURIComponent("Move or permanently remove the files and child folders before deleting this folder.")}`);
  }
  await db.prepare("DELETE FROM folders WHERE id = ?").run(folderId);
  await logAudit(user.id, user.school_id, "folder.delete", folderId, {});
  revalidatePath("/drive");
  redirect(`/drive?${folder.parent_id ? `folder=${folder.parent_id}&` : ""}saved=folder-deleted`);
}

export async function moveFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const folderId = String(formData.get("folder_id") || "") || null;
  const file = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only move your own files.");
  if (folderId) {
    const folder = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM folders WHERE id = ?", folderId);
    if (!folder) throw new Error("Folder not found.");
    assertSchool(user, folder.school_id);
    if (folder.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only move files into your own folders.");
  }
  await db.prepare("UPDATE files SET folder_id = ? WHERE id = ?").run(folderId, fileId);
  await logAudit(user.id, user.school_id, "file.move", fileId, { folderId });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=move`);
}

export async function toggleFileStarAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ school_id: string; owner_id: string; visibility: string; class_id: string | null }>("SELECT school_id, owner_id, visibility, class_id FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  const existing = await one("SELECT 1 FROM file_stars WHERE file_id = ? AND user_id = ?", fileId, user.id);
  if (existing) await db.prepare("DELETE FROM file_stars WHERE file_id = ? AND user_id = ?").run(fileId, user.id);
  else await db.prepare("INSERT INTO file_stars (file_id, user_id, created_at) VALUES (?,?,?)").run(fileId, user.id, now());
  revalidatePath("/drive");
}

export async function deleteFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can delete this file.");
  await db.prepare("UPDATE files SET deleted_at = ? WHERE id = ?").run(now(), fileId);
  await logAudit(user.id, user.school_id, "file.delete", fileId, {});
  revalidatePath("/drive");
}

export async function restoreFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can restore this file.");
  await db.prepare("UPDATE files SET deleted_at = NULL WHERE id = ?").run(fileId);
  await logAudit(user.id, user.school_id, "file.restore", fileId, {});
  revalidatePath("/drive");
}

export async function purgeFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const file = await one<{ owner_id: string; school_id: string; storage_key: string; storage_bucket: string }>(
    "SELECT owner_id, school_id, storage_key, storage_bucket FROM files WHERE id = ? AND deleted_at IS NOT NULL", fileId
  );
  if (!file) throw new Error("Item is not in the recycle bin.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can remove this file permanently.");
  const versions = await all<{ storage_key: string; storage_bucket: string }>("SELECT storage_key, storage_bucket FROM file_versions WHERE file_id = ?", fileId);
  const objects = [{ key: file.storage_key, bucket: file.storage_bucket }, ...versions.map((v) => ({ key: v.storage_key, bucket: v.storage_bucket }))];
  for (const object of objects) {
    if (!object.key) continue;
    const bucket: StorageBucket = isStorageBucket(object.bucket) ? object.bucket : "school-files";
    try { await deleteObject(bucket, object.key); } catch {}
  }
  await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(fileId);
  await db.prepare("DELETE FROM file_shares WHERE file_id = ?").run(fileId);
  await db.prepare("DELETE FROM file_stars WHERE file_id = ?").run(fileId);
  await db.prepare("DELETE FROM files WHERE id = ?").run(fileId);
  await logAudit(user.id, user.school_id, "file.purge", fileId, {});
  revalidatePath("/drive");
}

export async function deleteFileVersionAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const versionId = String(formData.get("version_id") || "");
  const file = await one<{ owner_id: string; school_id: string; storage_key: string }>(
    "SELECT owner_id, school_id, storage_key FROM files WHERE id = ?", fileId
  );
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can remove a version.");
  const version = await one<{ storage_key: string }>("SELECT storage_key FROM file_versions WHERE id = ? AND file_id = ?", versionId, fileId);
  if (!version) throw new Error("Version not found.");
  if (version.storage_key === file.storage_key) throw new Error("The current version cannot be removed.");
  const count = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM file_versions WHERE file_id = ?", fileId);
  if ((count?.c ?? 0) <= 1) throw new Error("Keep at least one version of this file.");
  await db.prepare("DELETE FROM file_versions WHERE id = ? AND file_id = ?").run(versionId, fileId);
  await logAudit(user.id, user.school_id, "file.version.delete", fileId, { versionId });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=version-deleted`);
}

export async function emptyRecycleBinAction() {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const admin = isSchoolAdmin(user);
  const rows = await all<{ id: string; storage_key: string; storage_bucket: string }>(
    `SELECT id, storage_key, storage_bucket FROM files
     WHERE school_id = ? AND deleted_at IS NOT NULL AND (owner_id = ? OR ? = 1)`, user.school_id, user.id, admin ? 1 : 0
  );
  for (const file of rows) {
    const versions = await all<{ storage_key: string; storage_bucket: string }>("SELECT storage_key, storage_bucket FROM file_versions WHERE file_id = ?", file.id);
    for (const object of [{ key: file.storage_key, bucket: file.storage_bucket }, ...versions.map((v) => ({ key: v.storage_key, bucket: v.storage_bucket }))]) {
      if (!object.key) continue;
      const bucket: StorageBucket = isStorageBucket(object.bucket) ? object.bucket : "school-files";
      try { await deleteObject(bucket, object.key); } catch {}
    }
    await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM file_shares WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM file_stars WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM files WHERE id = ?").run(file.id);
  }
  await logAudit(user.id, user.school_id, "file.recycle.empty", "recycle-bin", { files: rows.length, schoolWide: admin });
  revalidatePath("/drive");
  redirect(`/drive?view=trash&emptied=${rows.length}`);
}

export async function renameFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const name = String(formData.get("name") || "").trim().slice(0, 180);
  const file = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM files WHERE id = ?", fileId);
  if (!file || !name) throw new Error("Invalid file.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can rename this file.");
  await db.prepare("UPDATE files SET name = ? WHERE id = ?").run(name, fileId);
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&saved=1`);
}

export async function shareFileAction(formData: FormData) {
  const user = await requireUser();
  const fileId = String(formData.get("file_id") || "");
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const permission = String(formData.get("permission") || "view") === "edit" ? "edit" : "view";
  const file = await one<{ owner_id: string; school_id: string; name: string }>("SELECT owner_id, school_id, name FROM files WHERE id = ?", fileId);
  if (!file) throw new Error("File not found.");
  assertSchool(user, file.school_id);
  if (file.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can share this file.");
  const target = await one<{ id: string; name: string }>("SELECT id, name FROM users WHERE lower(email) = ? AND school_id = ? AND status = 'active'", email, user.school_id);
  if (!target) throw new Error("No active account with that email is in this school.");
  await db.prepare("INSERT INTO file_shares (id, file_id, user_id, permission, created_at) VALUES (?,?,?,?,?) ON CONFLICT(file_id, user_id) DO UPDATE SET permission = excluded.permission")
    .run(uid("fs_"), fileId, target.id, permission, now());
  await notify([target.id], { category: "drive", title: `${user.name} shared a file with you`, body: `${file.name} · ${permission} access`, link: `/drive?preview=${fileId}` });
  await logAudit(user.id, user.school_id, "file.share", fileId, { target: target.id, permission });
  revalidatePath("/drive");
  redirect(`/drive?preview=${fileId}&shared=1`);
}

// ------------------------------------------------------------- Docs

const DOC_TEMPLATES: Record<string, string> = {
  "lesson-plan": `<h2>Learning goal</h2><p>By the end of this lesson, students can …</p><h2>Success criteria</h2><ul><li>I can explain …</li><li>I can apply …</li></ul><h2>Materials</h2><ul><li>…</li></ul><h2>Lesson flow</h2><p><strong>Warm-up (5 min):</strong> …</p><p><strong>Direct instruction (15 min):</strong> …</p><p><strong>Guided practice (15 min):</strong> …</p><p><strong>Independent practice (10 min):</strong> …</p><p><strong>Exit ticket (5 min):</strong> …</p><h2>Differentiation</h2><p>Support: …</p><p>Extension: …</p>`,
  "lab-report": `<h2>Question</h2><p>What are you testing?</p><h2>Hypothesis</h2><p>If … then … because …</p><h2>Materials</h2><ul><li>…</li></ul><h2>Procedure</h2><ol><li>…</li></ol><h2>Data</h2><p>Record observations and measurements here.</p><h2>Analysis</h2><p>Explain what the data shows.</p><h2>Conclusion</h2><p>Answer the question and describe one source of error.</p>`,
  "essay-outline": `<h2>Thesis</h2><p>State your main claim in one sentence.</p><h2>Introduction</h2><p>Hook, context, thesis.</p><h2>Body paragraph 1</h2><p><strong>Claim:</strong> …</p><p><strong>Evidence:</strong> …</p><p><strong>Explanation:</strong> …</p><h2>Body paragraph 2</h2><p><strong>Claim:</strong> …</p><p><strong>Evidence:</strong> …</p><p><strong>Explanation:</strong> …</p><h2>Counterargument</h2><p>…</p><h2>Conclusion</h2><p>Restate the thesis and explain why it matters.</p>`,
};

export async function createDocAction(formData: FormData) {
  const user = await requireUser();
  const title = String(formData.get("title") || "").trim().slice(0, 180) || "Untitled document";
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot share with that class.");
  }
  const id = uid("doc_");
  const stamp = now();
  const template = String(formData.get("template") || "blank");
  const content = DOC_TEMPLATES[template] || "";
  await db.prepare(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, user.id, title, content, visibility, classId, stamp, stamp);
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), id, title, content, user.id, stamp);
  await logAudit(user.id, user.school_id, "doc.create", id, { title });
  revalidatePath("/docs");
  redirect(`/docs/${id}`);
}

export async function updateDocSettingsAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("doc_id") || "");
  const doc = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM docs WHERE id = ?", id);
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can change sharing.");
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot share with that class.");
  }
  await db.prepare("UPDATE docs SET visibility = ?, class_id = ? WHERE id = ?").run(visibility, classId, id);
  revalidatePath(`/docs/${id}`);
  redirect(`/docs/${id}?saved=settings`);
}

export async function snapshotDocAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("doc_id") || "");
  const doc = await one<{ owner_id: string; school_id: string; title: string; content: string }>("SELECT owner_id, school_id, title, content FROM docs WHERE id = ?", id);
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), id, doc.title, doc.content, user.id, now());
  revalidatePath(`/docs/${id}`);
  redirect(`/docs/${id}?saved=version`);
}

export async function restoreRevisionAction(formData: FormData) {
  const user = await requireUser();
  const docId = String(formData.get("doc_id") || "");
  const revisionId = String(formData.get("revision_id") || "");
  const doc = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM docs WHERE id = ?", docId);
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can restore a version.");
  const rev = await one<{ title: string; content: string }>("SELECT title, content FROM doc_revisions WHERE id = ? AND doc_id = ?", revisionId, docId);
  if (!rev) throw new Error("Version not found.");
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), docId, rev.title, rev.content, user.id, now());
  await db.prepare("UPDATE docs SET title = ?, content = ?, updated_at = ? WHERE id = ?").run(rev.title, rev.content, now(), docId);
  await logAudit(user.id, user.school_id, "doc.restore", docId, { revisionId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=restored`);
}

export async function deleteDocAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("doc_id") || "");
  const doc = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM docs WHERE id = ?", id);
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can delete this document.");
  await db.prepare("DELETE FROM doc_revisions WHERE doc_id = ?").run(id);
  await db.prepare("DELETE FROM docs WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "doc.delete", id, {});
  revalidatePath("/docs");
  redirect("/docs?deleted=1");
}

export async function addDocCommentAction(formData: FormData) {
  const user = await requireUser();
  const docId = String(formData.get("doc_id") || "");
  const body = String(formData.get("body") || "").trim().slice(0, 2000);
  if (!body) throw new Error("Write a comment first.");
  const doc = await one<{ school_id: string }>("SELECT school_id FROM docs WHERE id = ?", docId);
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(uid("rec_"), user.school_id, "doc_comment", user.id, `${user.name}`, null, body, "active", "school", JSON.stringify({ doc_id: docId }), now(), now());
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}#comments`);
}

export async function deleteDocCommentAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("comment_id") || "");
  const docId = String(formData.get("doc_id") || "");
  const row = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM records WHERE id = ? AND app = 'doc_comment'", id);
  if (!row) throw new Error("Comment not found.");
  assertSchool(user, row.school_id);
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only remove your own comment.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  revalidatePath(`/docs/${docId}`);
}

export async function shareDocAction(formData: FormData) {
  const user = await requireUser();
  const docId = String(formData.get("doc_id") || "");
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const permission = String(formData.get("permission") || "view") === "edit" ? "edit" : "view";
  const doc = await one<{ owner_id: string; school_id: string; title: string }>(
    "SELECT owner_id, school_id, title FROM docs WHERE id = ?", docId
  );
  if (!doc) throw new Error("Document not found.");
  assertSchool(user, doc.school_id);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can share this document.");
  if (!email) throw new Error("Enter the email address of a person in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE lower(email) = ? AND school_id = ? AND status = 'active'", email, user.school_id
  );
  if (!target) throw new Error("No active account with that email is in this school.");
  if (target.id === doc.owner_id) throw new Error("The owner already has full access.");
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'doc_share' AND school_id = ?
       AND (meta::jsonb ->> 'doc_id') = ? AND (meta::jsonb ->> 'user_id') = ? LIMIT 1`,
    user.school_id, docId, target.id
  );
  const meta = JSON.stringify({ doc_id: docId, user_id: target.id, permission });
  const stamp = now();
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, meta = ?, status = 'active', updated_at = ? WHERE id = ?")
      .run(permission, meta, stamp, existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), user.school_id, "doc_share", user.id, target.name, email, permission, "active", "private", meta, stamp, stamp);
  }
  await notify([target.id], {
    category: "docs",
    title: `${user.name} shared a document with you`,
    body: `${doc.title} · ${permission} access`,
    link: `/docs/${docId}`,
  });
  await logAudit(user.id, user.school_id, "doc.share", docId, { target: target.id, permission });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=share`);
}

export async function revokeDocShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = String(formData.get("share_id") || "");
  const docId = String(formData.get("doc_id") || "");
  const share = await one<{ school_id: string }>(
    "SELECT school_id FROM records WHERE id = ? AND app = 'doc_share' AND (meta::jsonb ->> 'doc_id') = ?", shareId, docId
  );
  const doc = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM docs WHERE id = ?", docId);
  if (!share || !doc) throw new Error("Share not found.");
  assertSchool(user, doc.school_id);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can change sharing.");
  if (share.school_id !== doc.school_id) throw new Error("Share does not belong to this school.");
  await db.prepare("DELETE FROM records WHERE id = ? AND app = 'doc_share'").run(shareId);
  await logAudit(user.id, user.school_id, "doc.share.revoke", docId, { shareId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=share-revoked`);
}

// ------------------------------------------------------------- Slides

const DECK_TEMPLATES: Record<string, SlideInput[]> = {
  lesson: [
    { title: "Lesson title", body: "Unit, date, and teacher", notes: "Welcome students and share the plan for the lesson.", layout: "title" },
    { title: "Learning goal", body: "By the end of this lesson, students can …", notes: "Read the goal aloud and connect it to prior learning.", layout: "title-body" },
    { title: "Key ideas", body: "First key idea\nSecond key idea\nThird key idea", notes: "Explain each idea with one example.", layout: "bullets" },
    { title: "Guided practice", body: "Work through the first example together. Ask students to explain each step.", notes: "Check for understanding before independent work.", layout: "title-body" },
    { title: "Exit ticket", body: "Answer the question in your notebook: what did you learn today?", notes: "Collect exit tickets and review before the next lesson.", layout: "title-body" },
  ],
  "project-pitch": [
    { title: "Project name", body: "A one-line description of the idea", notes: "Introduce the team and the project.", layout: "title" },
    { title: "The problem", body: "Who has this problem, and why does it matter?", notes: "Use a local, concrete example.", layout: "title-body" },
    { title: "Our solution", body: "Explain the product in plain language. Show the main user flow.", notes: "Keep the demo short and focused.", layout: "title-body" },
    { title: "Why it works", body: "Evidence, research, or a small test result", notes: "Name one risk and how the team will reduce it.", layout: "bullets" },
    { title: "Next steps", body: "What the team will build next, and what help it needs", notes: "End with a clear request.", layout: "title-body" },
  ],
  "staff-meeting": [
    { title: "Staff meeting", body: "Date, time, and facilitator", notes: "Share the agenda and the expected finish time.", layout: "title" },
    { title: "Agenda", body: "1. School updates\n2. Teaching and learning\n3. Operations\n4. Questions", notes: "Keep each item to its time box.", layout: "bullets" },
    { title: "Decisions needed", body: "List the decisions the team must make today.", notes: "Record the owner and due date for each decision.", layout: "title-body" },
    { title: "Follow-up", body: "Who does what, and by when?", notes: "Publish the notes after the meeting.", layout: "title-body" },
  ],
};

export async function createDeckAction(formData: FormData) {
  const user = await requireUser();
  const title = String(formData.get("title") || "").trim().slice(0, 180) || "Untitled presentation";
  const theme = String(formData.get("theme") || "ocean");
  const classId = String(formData.get("class_id") || "") || null;
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot share with that class.");
  }
  const id = uid("deck_");
  const stamp = now();
  const template = String(formData.get("template") || "blank");
  const templateSlides = DECK_TEMPLATES[template];
  const seeded = templateSlides
    ? templateSlides.map((slide, i) => (i === 0 ? { ...slide, title: title.slice(0, 160) } : slide))
    : [{ title: title.slice(0, 160), body: "", notes: "", layout: "title" }];
  await db.prepare("INSERT INTO decks (id, school_id, owner_id, title, theme, visibility, class_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, title, theme, classId ? "class" : "private", classId, stamp, stamp);
  for (const [i, slide] of seeded.entries()) {
    await db.prepare("INSERT INTO slides (id, deck_id, position, title, body, notes, layout, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(uid("sl_"), id, i + 1, slide.title, slide.body, slide.notes, slide.layout, stamp);
  }
  await logAudit(user.id, user.school_id, "deck.create", id, { title });
  revalidatePath("/slides");
  redirect(`/slides/${id}`);
}

export async function saveDeckAction(deckId: string, title: string, theme: string, slides: SlideInput[]): Promise<{ ok: boolean; savedAt: string }> {
  const user = await requireUser();
  const deck = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM decks WHERE id = ?", deckId);
  if (!deck) throw new Error("Presentation not found.");
  assertSchool(user, deck.school_id);
  if (deck.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can edit this presentation.");
  const stamp = now();
  await transaction(async (q) => {
    await q("UPDATE decks SET title = ?, theme = ?, updated_at = ? WHERE id = ?", title.slice(0, 180), theme, stamp, deckId);
    const existingRows = (await q("SELECT id FROM slides WHERE deck_id = ?", deckId)) as Array<{ id: string }>;
    const existing = existingRows.map((s) => s.id);
    const keep = new Set(slides.map((s) => s.id).filter(Boolean) as string[]);
    for (const oldId of existing) if (!keep.has(oldId)) await q("DELETE FROM slides WHERE id = ?", oldId);
    for (let i = 0; i < slides.length; i++) {
      const slide = slides[i];
      if (slide.id && existing.includes(slide.id)) {
        await q("UPDATE slides SET position = ?, title = ?, body = ?, notes = ?, layout = ?, bg = ? WHERE id = ? AND deck_id = ?",
          i + 1, slide.title.slice(0, 160), slide.body.slice(0, 4000), slide.notes.slice(0, 4000), slide.layout, slide.bg || null, slide.id, deckId);
      } else {
        await q("INSERT INTO slides (id, deck_id, position, title, body, notes, layout, bg, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
          uid("sl_"), deckId, i + 1, slide.title.slice(0, 160), slide.body.slice(0, 4000), slide.notes.slice(0, 4000), slide.layout, slide.bg || null, stamp);
      }
    }
  });
  const snapshotSlides = slides.map((slide) => ({
    title: slide.title.slice(0, 160), body: slide.body.slice(0, 4000), notes: slide.notes.slice(0, 4000),
    layout: slide.layout, bg: slide.bg || null,
  }));
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    uid("rec_"), user.school_id, "deck_version", user.id, title.slice(0, 180), `${snapshotSlides.length} slides`,
    null, "active", "private", JSON.stringify({ deck_id: deckId, title: title.slice(0, 180), theme, slides: snapshotSlides }), stamp, stamp
  );
  const staleVersions = await all<{ id: string }>(
    "SELECT id FROM records WHERE app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = ? ORDER BY created_at DESC OFFSET 20", deckId
  );
  for (const old of staleVersions) await db.prepare("DELETE FROM records WHERE id = ?").run(old.id);
  await logAudit(user.id, user.school_id, "deck.update", deckId, { slides: slides.length });
  revalidatePath(`/slides/${deckId}`);
  revalidatePath("/slides");
  return { ok: true, savedAt: stamp };
}

export async function deleteDeckAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("deck_id") || "");
  const deck = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM decks WHERE id = ?", id);
  if (!deck) throw new Error("Presentation not found.");
  assertSchool(user, deck.school_id);
  if (deck.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can delete this presentation.");
  await db.prepare("DELETE FROM slides WHERE deck_id = ?").run(id);
  await db.prepare("DELETE FROM records WHERE app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = ?").run(id);
  await db.prepare("DELETE FROM decks WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "deck.delete", id, {});
  revalidatePath("/slides");
  redirect("/slides?deleted=1");
}

export async function restoreDeckVersionAction(formData: FormData) {
  const user = await requireUser();
  const deckId = String(formData.get("deck_id") || "");
  const versionId = String(formData.get("version_id") || "");
  const deck = await one<{ owner_id: string; school_id: string }>("SELECT owner_id, school_id FROM decks WHERE id = ?", deckId);
  if (!deck) throw new Error("Presentation not found.");
  assertSchool(user, deck.school_id);
  if (deck.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can restore a version.");
  const version = await one<{ meta: string | null }>(
    "SELECT meta FROM records WHERE id = ? AND app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = ?", versionId, deckId
  );
  if (!version) throw new Error("Version not found for this presentation.");
  let snapshot: { title?: string; theme?: string; slides?: SlideInput[] } = {};
  try { snapshot = JSON.parse(version.meta || "{}"); } catch {}
  const restoredSlides = Array.isArray(snapshot.slides) ? snapshot.slides.filter((s) => s && typeof s.title === "string") : [];
  if (!restoredSlides.length) throw new Error("This version has no slides to restore.");
  const title = String(snapshot.title || "Untitled presentation").slice(0, 180);
  const theme = String(snapshot.theme || "ocean");
  const stamp = now();
  await transaction(async (q) => {
    await q("UPDATE decks SET title = ?, theme = ?, updated_at = ? WHERE id = ?", title, theme, stamp, deckId);
    await q("DELETE FROM slides WHERE deck_id = ?", deckId);
    for (const [i, slide] of restoredSlides.entries()) {
      await q(
        "INSERT INTO slides (id, deck_id, position, title, body, notes, layout, bg, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
        uid("sl_"), deckId, i + 1, String(slide.title || "").slice(0, 160), String(slide.body || "").slice(0, 4000),
        String(slide.notes || "").slice(0, 4000), String(slide.layout || "title-body"), slide.bg || null, stamp
      );
    }
  });
  const restoredSnapshot = restoredSlides.map((slide) => ({
    title: String(slide.title || "").slice(0, 160), body: String(slide.body || "").slice(0, 4000),
    notes: String(slide.notes || "").slice(0, 4000), layout: String(slide.layout || "title-body"), bg: slide.bg || null,
  }));
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    uid("rec_"), user.school_id, "deck_version", user.id, title, `${restoredSnapshot.length} slides`, null,
    "active", "private", JSON.stringify({ deck_id: deckId, title, theme, slides: restoredSnapshot }), stamp, stamp
  );
  const staleVersions = await all<{ id: string }>(
    "SELECT id FROM records WHERE app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = ? ORDER BY created_at DESC OFFSET 20", deckId
  );
  for (const old of staleVersions) await db.prepare("DELETE FROM records WHERE id = ?").run(old.id);
  await logAudit(user.id, user.school_id, "deck.version.restore", deckId, { versionId });
  revalidatePath(`/slides/${deckId}`);
  revalidatePath("/slides");
  redirect(`/slides/${deckId}?saved=restored`);
}

// ------------------------------------------------------------- Studio, Whiteboard, Notes

function studioTemplate(template: string): StudioData {
  const base: StudioData = { width: 1000, height: 625, background: "#eef4ff", elements: [] };
  if (template === "poster") {
    return {
      width: 800, height: 1000, background: "#fff7ed",
      elements: [
        { id: "p1", type: "rect", x: 0, y: 0, w: 800, h: 190, color: "#0f172a", bg: "#0f172a", radius: 0 },
        { id: "p2", type: "text", x: 55, y: 45, w: 690, h: 110, text: "POSTER TITLE", color: "#ffffff", fontSize: 58, fontWeight: 700 },
        { id: "p3", type: "text", x: 55, y: 235, w: 690, h: 150, text: "Add the main message here. Keep it short and easy to read from far away.", color: "#1f2937", fontSize: 34, fontWeight: 600 },
        { id: "p4", type: "rect", x: 55, y: 760, w: 690, h: 130, color: "#b45309", bg: "#fed7aa", radius: 16 },
        { id: "p5", type: "text", x: 80, y: 790, w: 640, h: 80, text: "Date · Location · Contact", color: "#7c2d12", fontSize: 28, fontWeight: 600 },
      ],
    };
  }
  if (template === "worksheet") {
    return {
      width: 1000, height: 625, background: "#ffffff",
      elements: [
        { id: "w1", type: "text", x: 50, y: 40, w: 900, h: 60, text: "Worksheet title", color: "#0f172a", fontSize: 40, fontWeight: 700 },
        { id: "w2", type: "text", x: 50, y: 110, w: 900, h: 50, text: "Name: ______________________   Date: ____________", color: "#475569", fontSize: 20, fontWeight: 400 },
        { id: "w3", type: "rect", x: 50, y: 190, w: 900, h: 150, color: "#cbd5e1", bg: "#f8fafc", radius: 8 },
        { id: "w4", type: "text", x: 70, y: 210, w: 850, h: 110, text: "1. Add the first question or task here.", color: "#334155", fontSize: 24, fontWeight: 600 },
        { id: "w5", type: "rect", x: 50, y: 370, w: 900, h: 150, color: "#cbd5e1", bg: "#f8fafc", radius: 8 },
        { id: "w6", type: "text", x: 70, y: 390, w: 850, h: 110, text: "2. Add the second question or task here.", color: "#334155", fontSize: 24, fontWeight: 600 },
      ],
    };
  }
  if (template === "certificate") {
    return {
      width: 1000, height: 700, background: "#fffbeb",
      elements: [
        { id: "c1", type: "rect", x: 28, y: 28, w: 944, h: 644, color: "#b45309", bg: "#b45309", radius: 8 },
        { id: "c2", type: "rect", x: 44, y: 44, w: 912, h: 612, color: "#fffbeb", bg: "#fffbeb", radius: 4 },
        { id: "c3", type: "text", x: 100, y: 95, w: 800, h: 60, text: "CERTIFICATE OF ACHIEVEMENT", color: "#92400e", fontSize: 34, fontWeight: 700 },
        { id: "c4", type: "text", x: 100, y: 220, w: 800, h: 60, text: "Student name", color: "#0f172a", fontSize: 48, fontWeight: 700 },
        { id: "c5", type: "text", x: 100, y: 310, w: 800, h: 90, text: "For completing the course or activity described here.", color: "#475569", fontSize: 24, fontWeight: 400 },
        { id: "c6", type: "text", x: 100, y: 540, w: 350, h: 40, text: "Teacher signature", color: "#334155", fontSize: 20, fontWeight: 600 },
        { id: "c7", type: "text", x: 580, y: 540, w: 320, h: 40, text: "Date", color: "#334155", fontSize: 20, fontWeight: 600 },
      ],
    };
  }
  if (template === "social") {
    return {
      width: 1000, height: 1000, background: "#0b1b33",
      elements: [
        { id: "s1", type: "circle", x: 620, y: 100, w: 280, h: 280, color: "#60a5fa", bg: "#1d4ed8" },
        { id: "s2", type: "text", x: 80, y: 330, w: 840, h: 230, text: "Big idea, event, or announcement", color: "#ffffff", fontSize: 64, fontWeight: 700 },
        { id: "s3", type: "text", x: 80, y: 590, w: 780, h: 120, text: "Add the supporting detail and the call to action.", color: "#cbd5e1", fontSize: 30, fontWeight: 400 },
      ],
    };
  }
  return base;
}

export async function createStudioDesignAction(formData: FormData) {
  const user = await requireUser();
  const title = String(formData.get("title") || "").trim().slice(0, 120) || "Untitled design";
  const id = uid("rec_");
  const template = String(formData.get("template") || "blank");
  const meta = JSON.stringify(studioTemplate(template));
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "studio", user.id, title, "Design", null, "draft", "private", meta, now(), now());
  await logAudit(user.id, user.school_id, "studio.create", id, { template });
  revalidatePath("/studio");
  redirect(`/studio?design=${id}`);
}

export async function duplicateStudioDesignAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("design_id") || "");
  const row = await recordOwned(user, id, "studio");
  const newId = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(newId, row.school_id, "studio", user.id, `Copy of ${row.title}`.slice(0, 120), "Design", row.body, "draft", row.visibility, row.meta, now(), now());
  await logAudit(user.id, user.school_id, "studio.duplicate", newId, { source: id });
  revalidatePath("/studio");
  redirect(`/studio?design=${newId}`);
}

export async function saveStudioDesignAction(id: string, title: string, data: StudioData): Promise<{ ok: boolean }> {
  const user = await requireUser();
  const row = await recordOwned(user, id, "studio");
  await db.prepare("UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(title.slice(0, 120) || "Untitled design", JSON.stringify(data), now(), row.id);
  revalidatePath("/studio");
  return { ok: true };
}

export async function updateStudioDesignAccessAction(formData: FormData) {
  const user = await requireUser();
  const designId = String(formData.get("design_id") || "");
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility")))
    ? String(formData.get("visibility")) : "private";
  const classId = visibility === "class" ? String(formData.get("class_id") || "") || null : null;
  if (visibility === "class" && !classId) throw new Error("Choose a class for class-only sharing.");
  const row = await recordOwned(user, designId, "studio");
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    assertSchool(user, cls?.school_id);
    if (!await canAccessClass(user, classId)) throw new Error("You cannot share with that class.");
  }
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(row.meta || "{}"); } catch {}
  meta.class_id = classId;
  await db.prepare("UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(visibility, JSON.stringify(meta), now(), designId);
  await logAudit(user.id, user.school_id, "studio.access.update", designId, { visibility, classId });
  revalidatePath("/studio");
  redirect(`/studio?design=${designId}&saved=access`);
}

export async function saveBoardAction(id: string | null, title: string, data: BoardData): Promise<{ ok: boolean; id: string }> {
  const user = await requireUser();
  const stamp = now();
  if (id) {
    const row = await recordOwned(user, id, "whiteboard");
    await db.prepare("UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(title.slice(0, 120) || "Untitled board", JSON.stringify(data), stamp, row.id);
    revalidatePath("/whiteboard");
    return { ok: true, id: row.id };
  }
  const newId = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(newId, user.school_id, "whiteboard", user.id, title.slice(0, 120) || "Untitled board", "Whiteboard", null, "active", "private", JSON.stringify(data), stamp, stamp);
  revalidatePath("/whiteboard");
  return { ok: true, id: newId };
}

export async function createNoteAction(formData: FormData) {
  const user = await requireUser();
  const title = String(formData.get("title") || "").trim().slice(0, 160) || "Untitled note";
  const id = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "notes", user.id, title, null, "", "active", "private", JSON.stringify({ pinned: false, color: "#ffffff" }), now(), now());
  revalidatePath("/notes");
  redirect(`/notes?note=${id}`);
}

export async function saveNoteAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("note_id") || "");
  const row = await recordOwned(user, id, "notes");
  const meta = await one<{ meta: string | null }>("SELECT meta FROM records WHERE id = ?", id);
  let parsed: { pinned?: boolean; color?: string } = {};
  try { parsed = JSON.parse(meta?.meta || "{}"); } catch {}
  const title = String(formData.get("title") || "").trim().slice(0, 160) || "Untitled note";
  const body = String(formData.get("body") || "").slice(0, 40000);
  const color = String(formData.get("color") || "#ffffff");
  const pinned = formData.get("pinned") ? true : false;
  await db.prepare("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(title, body, JSON.stringify({ ...parsed, pinned, color }), now(), row.id);
  revalidatePath("/notes");
  redirect(`/notes?note=${id}&saved=1`);
}

export async function toggleNotePinAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("note_id") || "");
  const row = await recordOwned(user, id, "notes");
  const meta = await one<{ meta: string | null }>("SELECT meta FROM records WHERE id = ?", id);
  let parsed: { pinned?: boolean; color?: string } = {};
  try { parsed = JSON.parse(meta?.meta || "{}"); } catch {}
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...parsed, pinned: !parsed.pinned }), now(), row.id);
  revalidatePath("/notes");
  redirect(`/notes?note=${id}`);
}

export async function deleteNoteAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("note_id") || "");
  await recordOwned(user, id, "notes");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  revalidatePath("/notes");
  redirect("/notes?deleted=1");
}
