"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, all, one, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { deleteObject, isStorageBucket } from "@/lib/storage";

function assertSchool(user: SessionUser, schoolId: string | null | undefined) {
  if (!user.school_id || user.school_id !== schoolId) throw new Error("You do not have access to this school.");
}

function parseMeta(value: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function folderForManager(user: SessionUser, folderId: string) {
  const folder = await one<{ id: string; owner_id: string; school_id: string; name: string }>(
    "SELECT id, owner_id, school_id, name FROM folders WHERE id = ?", folderId
  );
  if (!folder) throw new Error("Folder not found.");
  assertSchool(user, folder.school_id);
  if (folder.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the folder owner or a school administrator can change its sharing.");
  return folder;
}

async function folderTreeIds(schoolId: string, folderId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `WITH RECURSIVE tree AS (
       SELECT id FROM folders WHERE id = ? AND school_id = ?
       UNION ALL
       SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id WHERE f.school_id = ?
     )
     SELECT id FROM tree`,
    folderId, schoolId, schoolId
  );
  return rows.map((row) => row.id);
}

async function filesInFolderTree(schoolId: string, ids: string[]): Promise<Array<{ id: string }>> {
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  return all<{ id: string }>(
    `SELECT id FROM files WHERE school_id = ? AND deleted_at IS NULL AND folder_id IN (${placeholders})`,
    schoolId, ...ids
  );
}

export async function shareFolderAction(formData: FormData) {
  const user = await requireUser();
  const folderId = String(formData.get("folder_id") || "");
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const permission = String(formData.get("permission") || "view") === "edit" ? "edit" : "view";
  const note = String(formData.get("note") || "").trim().slice(0, 300);
  const folder = await folderForManager(user, folderId);
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE lower(email) = ? AND school_id = ? AND status = 'active'",
    email, user.school_id
  );
  if (!target) throw new Error("No active account with that email is in this school.");
  if (target.id === user.id) throw new Error("You already own this folder.");
  const treeIds = await folderTreeIds(user.school_id!, folderId);
  const files = await filesInFolderTree(user.school_id!, treeIds);
  const fileIds = files.map((row) => row.id);
  const existing = await one<{ id: string; meta: string | null }>(
    `SELECT id, meta FROM records WHERE app = 'folder_share' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'folder_id') = ? AND (meta::jsonb ->> 'user_id') = ? LIMIT 1`,
    user.school_id, folderId, target.id
  );
  const meta = JSON.stringify({ folder_id: folderId, folder_ids: treeIds, user_id: target.id, permission, note, file_ids: fileIds });
  const stamp = now();
  let shareId = existing?.id || "";
  if (existing) {
    await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(folder.name, target.name, note, meta, stamp, existing.id);
  } else {
    shareId = uid("fshare_");
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(shareId, user.school_id, "folder_share", user.id, folder.name, target.name, note, "active", "private", meta, stamp, stamp);
  }
  for (const fileId of fileIds) {
    await db.prepare(
      `INSERT INTO file_shares (id, file_id, user_id, permission, created_at) VALUES (?,?,?,?,?)
       ON CONFLICT(file_id, user_id) DO UPDATE SET permission = excluded.permission`
    ).run(uid("fs_"), fileId, target.id, permission, stamp);
  }
  await notify([target.id], {
    category: "drive",
    title: `${user.name} shared a folder with you`,
    body: `${folder.name} · ${permission} access · ${fileIds.length} file${fileIds.length === 1 ? "" : "s"}`,
    link: `/drive?folder=${folderId}`,
  });
  await logAudit(user.id, user.school_id, "folder.share", folderId, { target: target.id, permission, files: fileIds.length, shareId });
  revalidatePath("/drive");
  redirect(`/drive?folder=${folderId}&saved=folder-share`);
}

export async function revokeFolderShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = String(formData.get("share_id") || "");
  const share = await one<{ id: string; owner_id: string; school_id: string; title: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, title, meta FROM records WHERE id = ? AND app = 'folder_share'", shareId
  );
  if (!share) throw new Error("Folder share not found.");
  assertSchool(user, share.school_id);
  if (share.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the folder owner or a school administrator can revoke this share.");
  const meta = parseMeta(share.meta);
  const folderId = String(meta.folder_id || "");
  const target = String(meta.user_id || "");
  const fileIds = Array.isArray(meta.file_ids) ? meta.file_ids.map(String) : [];
  if (target && fileIds.length) {
    for (const fileId of fileIds) {
      await db.prepare("DELETE FROM file_shares WHERE file_id = ? AND user_id = ?").run(fileId, target);
    }
  }
  await db.prepare("UPDATE records SET status = 'revoked', updated_at = ? WHERE id = ?").run(now(), shareId);
  if (target) {
    await notify([target], {
      category: "drive",
      title: `Folder access ended: ${share.title}`,
      body: "Your shared folder access was removed by the owner.",
      link: "/drive",
    });
  }
  await logAudit(user.id, user.school_id, "folder.share.revoke", folderId || shareId, { target, shareId });
  revalidatePath("/drive");
  redirect(`/drive?folder=${folderId}&saved=folder-revoked`);
}

export async function updateFileShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = String(formData.get("share_id") || "");
  const permission = String(formData.get("permission") || "view") === "edit" ? "edit" : "view";
  const share = await one<{ id: string; file_id: string; user_id: string; school_id: string; owner_id: string; name: string }>(
    `SELECT fs.id, fs.file_id, fs.user_id, f.school_id, f.owner_id, f.name
       FROM file_shares fs JOIN files f ON f.id = fs.file_id WHERE fs.id = ?`, shareId
  );
  if (!share) throw new Error("File share not found.");
  assertSchool(user, share.school_id);
  if (share.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can change this share.");
  await db.prepare("UPDATE file_shares SET permission = ? WHERE id = ?").run(permission, shareId);
  await notify([share.user_id], {
    category: "drive",
    title: `File access changed: ${share.name}`,
    body: `Your access is now ${permission}.`,
    link: `/drive?preview=${share.file_id}`,
  });
  await logAudit(user.id, user.school_id, "file.share.update", share.file_id, { shareId, target: share.user_id, permission });
  revalidatePath("/drive");
  redirect(`/drive?preview=${share.file_id}&saved=share`);
}

export async function revokeFileShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = String(formData.get("share_id") || "");
  const share = await one<{ id: string; file_id: string; user_id: string; school_id: string; owner_id: string; name: string }>(
    `SELECT fs.id, fs.file_id, fs.user_id, f.school_id, f.owner_id, f.name
       FROM file_shares fs JOIN files f ON f.id = fs.file_id WHERE fs.id = ?`, shareId
  );
  if (!share) throw new Error("File share not found.");
  assertSchool(user, share.school_id);
  if (share.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner can revoke this share.");
  await db.prepare("DELETE FROM file_shares WHERE id = ?").run(shareId);
  await notify([share.user_id], {
    category: "drive",
    title: `File access ended: ${share.name}`,
    body: "The owner removed your share.",
    link: "/drive",
  });
  await logAudit(user.id, user.school_id, "file.share.revoke", share.file_id, { shareId, target: share.user_id });
  revalidatePath("/drive");
  redirect(`/drive?preview=${share.file_id}&saved=share-revoked`);
}

export async function saveStorageQuotaAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isSchoolAdmin(user)) throw new Error("Only a school administrator can change the storage quota.");
  const limit = Math.floor(Number(formData.get("storage_limit_mb")));
  if (!Number.isFinite(limit) || limit < 100 || limit > 1024000) throw new Error("Choose a quota between 100 and 1,024,000 MB.");
  await db.prepare("UPDATE schools SET storage_limit_mb = ? WHERE id = ?").run(limit, user.school_id);
  await logAudit(user.id, user.school_id, "storage.quota.update", user.school_id, { storage_limit_mb: limit });
  revalidatePath("/drive/admin");
  redirect("/drive/admin?saved=quota");
}

export async function saveRetentionPolicyAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isSchoolAdmin(user)) throw new Error("Only a school administrator can change the retention policy.");
  const days = Math.floor(Number(formData.get("retention_days")));
  if (!Number.isFinite(days) || days < 1 || days > 3650) throw new Error("Choose a retention period between 1 and 3,650 days.");
  const id = `retention_${user.school_id}`;
  const meta = JSON.stringify({ retention_days: days });
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET meta = excluded.meta, updated_at = excluded.updated_at`
  ).run(id, user.school_id, "storage_policy", user.id, "Drive retention policy", `${days} days`, "Files in the recycle bin older than this period can be purged by an administrator.", "active", "private", meta, stamp, stamp);
  await logAudit(user.id, user.school_id, "storage.retention.update", id, { retention_days: days });
  revalidatePath("/drive/admin");
  redirect("/drive/admin?saved=retention");
}

export async function purgeExpiredFilesAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isSchoolAdmin(user)) throw new Error("Only a school administrator can purge retained files.");
  const supplied = Math.floor(Number(formData.get("retention_days")));
  let days = supplied;
  if (!Number.isFinite(days) || days < 1 || days > 3650) {
    const policy = await one<{ meta: string | null }>("SELECT meta FROM records WHERE id = ? AND app = 'storage_policy'", `retention_${user.school_id}`);
    const saved = Math.floor(Number(parseMeta(policy?.meta || null).retention_days));
    days = Number.isFinite(saved) && saved >= 1 ? saved : 30;
  }
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const expired = await all<{ id: string; storage_key: string; storage_bucket: string }>(
    "SELECT id, storage_key, storage_bucket FROM files WHERE school_id = ? AND deleted_at IS NOT NULL AND deleted_at < ? LIMIT 100",
    user.school_id, cutoff
  );
  let removed = 0;
  for (const file of expired) {
    const versions = await all<{ storage_key: string; storage_bucket: string }>(
      "SELECT storage_key, storage_bucket FROM file_versions WHERE file_id = ?", file.id
    );
    for (const version of versions) {
      const bucket = isStorageBucket(version.storage_bucket) ? version.storage_bucket : "school-files";
      try { await deleteObject(bucket, version.storage_key); } catch {}
    }
    const currentBucket = isStorageBucket(file.storage_bucket) ? file.storage_bucket : "school-files";
    try { await deleteObject(currentBucket, file.storage_key); } catch {}
    await db.prepare("DELETE FROM file_shares WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM file_stars WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(file.id);
    await db.prepare("DELETE FROM files WHERE id = ?").run(file.id);
    removed++;
  }
  await logAudit(user.id, user.school_id, "storage.retention.purge", user.school_id, { retention_days: days, removed });
  revalidatePath("/drive");
  revalidatePath("/drive/admin");
  redirect(`/drive/admin?saved=purged&count=${removed}`);
}
