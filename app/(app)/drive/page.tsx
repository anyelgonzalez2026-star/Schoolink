import Link from "next/link";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { getObject, isStorageBucket } from "@/lib/storage";
import { all, one } from "@/lib/db";
import { storageUsed } from "@/lib/queries";
import { PageHeader, Card, CardHeader, Empty, Badge, Progress, Alert, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, formatDate } from "@/lib/utils";
import { canReadFileWithContext, isTextFile, formatBytes, type FileRow } from "@/components/productivity/access";
import {
  uploadDriveFile, createFolderAction, toggleFileStarAction, deleteFileAction,
  restoreFileAction, purgeFileAction, renameFileAction, shareFileAction, uploadFileVersion,
  restoreFileVersionAction, updateFileAccessAction, renameFolderAction, deleteFolderAction,
  moveFileAction, deleteFileVersionAction, emptyRecycleBinAction,
} from "@/app/actions/productivity";
import { shareFolderAction, revokeFolderShareAction, updateFileShareAction, revokeFileShareAction } from "@/app/actions/drive-admin";

export const metadata = { title: "Drive" };

type DriveFile = FileRow & { owner_name: string; version_count: number };
type Folder = { id: string; name: string; owner_id: string; parent_id: string | null; created_at: string };

function shareMeta(meta: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(meta || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export default async function DrivePage({ searchParams }: {
  searchParams: Promise<{ view?: string; q?: string; folder?: string; preview?: string; shareq?: string; uploaded?: string; saved?: string; shared?: string; emptied?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const view = params.view || "all";
  const q = (params.q || "").toLowerCase();
  const folderId = params.folder || "";

  const shares = await all<{ file_id: string; permission: string }>("SELECT file_id, permission FROM file_shares WHERE user_id = ?", user.id);
  const sharedFolderRows = user.school_id
    ? await all<{ id: string; title: string; owner_id: string; meta: string | null; created_at: string }>(
      `SELECT id, title, owner_id, meta, created_at FROM records
       WHERE app = 'folder_share' AND school_id = ? AND status = 'active'
         AND (meta::jsonb ->> 'user_id') = ?
       ORDER BY created_at DESC`,
      user.school_id, user.id
    )
    : [];
  const sharedFolderIds = new Set<string>();
  const sharedFolderFileIds = new Set<string>();
  for (const row of sharedFolderRows) {
    try {
      const meta = JSON.parse(row.meta || "{}");
      if (meta.folder_id) sharedFolderIds.add(String(meta.folder_id));
      for (const id of Array.isArray(meta.folder_ids) ? meta.folder_ids : []) sharedFolderIds.add(String(id));
      for (const id of Array.isArray(meta.file_ids) ? meta.file_ids : []) sharedFolderFileIds.add(String(id));
    } catch {}
  }
  const shareIds = Array.from(new Set([...shares.map((s) => s.file_id), ...sharedFolderFileIds]));
  const stars = new Set((await all<{ file_id: string }>("SELECT file_id FROM file_stars WHERE user_id = ?", user.id)).map((s) => s.file_id));
  const broadClassAccess = ["admin", "principal", "it_admin", "librarian", "counselor"].includes(user.role);
  const classRows = user.school_id
    ? await all<{ id: string; name: string; school_id: string }>(
      `SELECT c.id, c.name, c.school_id FROM classes c
       WHERE c.school_id = ? AND c.archived = 0 AND (
         ? = 1 OR c.teacher_id = ?
         OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.status = 'enrolled' AND (e.role = 'student' OR e.role IN ('co_teacher','teacher')))
         OR EXISTS (SELECT 1 FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.parent_id = ? AND pl.status = 'verified' WHERE e.class_id = c.id)
       ) ORDER BY c.name`,
      user.school_id, broadClassAccess ? 1 : 0, user.id, user.id, user.id
    )
    : [];
  const classIds = new Set(classRows.map((c) => c.id));
  let portfolioStudentIds = new Set<string>();
  if (user.role === "parent") {
    portfolioStudentIds = new Set((await all<{ student_id: string }>("SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id)).map((r) => r.student_id));
  } else if (["teacher", "assistant", "substitute"].includes(user.role)) {
    portfolioStudentIds = new Set((await all<{ user_id: string }>(
      "SELECT DISTINCT e.user_id FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE c.teacher_id = ? AND e.role = 'student'", user.id
    )).map((r) => r.user_id));
  }
  const fileAccessContext = { shares: shareIds, classIds, portfolioStudentIds };

  const candidates = user.school_id
    ? await all<DriveFile>(
      `SELECT f.*, u.name AS owner_name,
         (SELECT COUNT(*)::int FROM file_versions fv WHERE fv.file_id = f.id) AS version_count
       FROM files f JOIN users u ON u.id = f.owner_id
       WHERE f.school_id = ? AND (f.deleted_at IS NULL OR f.owner_id = ? OR ? = 1)
       ORDER BY f.created_at DESC`,
      user.school_id, user.id, ["admin", "principal", "it_admin"].includes(user.role) ? 1 : 0
    )
    : [];
  const accessible: DriveFile[] = [];
  for (const f of candidates) {
    const ok = f.deleted_at
      ? f.owner_id === user.id || ["admin", "principal", "it_admin"].includes(user.role)
      : canReadFileWithContext(user, f, fileAccessContext);
    if (ok) accessible.push(f);
  }

  let files = accessible;
  if (view === "mine") files = files.filter((f) => f.owner_id === user.id && !f.deleted_at);
  else if (view === "shared") files = files.filter((f) => f.owner_id !== user.id && !f.deleted_at);
  else if (view === "starred") files = files.filter((f) => stars.has(f.id) && !f.deleted_at);
  else if (view === "trash") files = files.filter((f) => !!f.deleted_at);
  else files = files.filter((f) => !f.deleted_at);
  if (q) files = files.filter((f) => f.name.toLowerCase().includes(q) || (f.owner_name || "").toLowerCase().includes(q));
  if (folderId) files = files.filter((f) => f.folder_id === folderId);

  let folders = user.school_id
    ? await all<Folder>("SELECT id, name, owner_id, parent_id, created_at FROM folders WHERE school_id = ? AND (owner_id = ? OR ? = 1) ORDER BY name", user.school_id, user.id, ["admin", "principal", "it_admin"].includes(user.role) ? 1 : 0)
    : [];
  if (user.school_id && sharedFolderIds.size) {
    const ids = Array.from(sharedFolderIds);
    const placeholders = ids.map(() => "?").join(",");
    const sharedFolders = await all<Folder>(
      `SELECT id, name, owner_id, parent_id, created_at FROM folders WHERE school_id = ? AND id IN (${placeholders}) ORDER BY name`,
      user.school_id, ...ids
    );
    const known = new Set(folders.map((f) => f.id));
    folders = [...folders, ...sharedFolders.filter((f) => !known.has(f.id))];
  }
  const folderOwnerIds = Array.from(new Set(folders.map((f) => f.owner_id)));
  const folderOwnerRows = user.school_id && folderOwnerIds.length
    ? await all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE school_id = ? AND id IN (${folderOwnerIds.map(() => "?").join(",")})`, user.school_id, ...folderOwnerIds)
    : [];
  const folderOwnerNames = new Map(folderOwnerRows.map((row) => [row.id, row.name]));
  const folderById = new Map(folders.map((f) => [f.id, f]));
  const folderPath: Folder[] = [];
  let folderCursor = folderById.get(folderId);
  while (folderCursor && folderPath.length < 25) {
    folderPath.unshift(folderCursor);
    folderCursor = folderCursor.parent_id ? folderById.get(folderCursor.parent_id) : undefined;
  }
  const selectedFolder = folderById.get(folderId);
  const visibleFolders = folderId ? folders.filter((f) => f.parent_id === folderId) : folders.filter((f) => !f.parent_id);
  const matchingFolders = q ? folders.filter((f) => f.name.toLowerCase().includes(q)) : [];
  const folderList = !folderId && q ? matchingFolders : visibleFolders;
  const folderFiles = accessible.filter((f) => !f.deleted_at);
  const folderFileCount = (id: string) => folderFiles.filter((f) => f.folder_id === id).length;
  const subfolderCount = (id: string) => folders.filter((f) => f.parent_id === id).length;

  const school = user.school_id ? await one<{ storage_limit_mb: number; name: string }>("SELECT storage_limit_mb, name FROM schools WHERE id = ?", user.school_id) : undefined;
  const used = user.school_id ? await storageUsed(user.school_id) : 0;
  const limit = (school?.storage_limit_mb || 10240) * 1024 * 1024;
  const personal = candidates.filter((f) => f.owner_id === user.id).reduce((n, f) => n + f.size, 0);
  const classes = classRows;

  const previewFile = params.preview ? accessible.find((f) => f.id === params.preview) : undefined;
  const canManageFile = !!previewFile && (previewFile.owner_id === user.id || isSchoolAdmin(user));
  let previewText: string | null = null;
  if (previewFile && isTextFile(previewFile.mime, previewFile.name)) {
    try {
      const bucket = isStorageBucket(previewFile.storage_bucket) ? previewFile.storage_bucket : "school-files";
      previewText = (await getObject(bucket, previewFile.storage_key)).toString("utf8").slice(0, 60000);
    } catch { previewText = null; }
  }
  const versions = previewFile ? await all<{ id: string; size: number; created_at: string; storage_key: string }>("SELECT id, size, created_at, storage_key FROM file_versions WHERE file_id = ? ORDER BY created_at DESC", previewFile.id) : [];
  const fileShares = previewFile ? await all<{ id: string; user_id: string; name: string; permission: string; created_at: string }>(
    "SELECT fs.id, fs.user_id, u.name, fs.permission, fs.created_at FROM file_shares fs JOIN users u ON u.id = fs.user_id WHERE fs.file_id = ? ORDER BY fs.created_at DESC", previewFile.id
  ) : [];
  const shareQ = (params.shareq || "").trim().toLowerCase();
  const visibleFileShares = shareQ ? fileShares.filter((share) => share.name.toLowerCase().includes(shareQ)) : fileShares;
  const fileShareHistory = previewFile ? await all<{ id: string; action: string; actor_name: string | null; created_at: string }>(
    `SELECT al.id, al.action, u.name AS actor_name, al.created_at FROM audit_logs al
       LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND al.target = ? AND al.action LIKE 'file.share.%'
       ORDER BY al.created_at DESC LIMIT 8`,
    user.school_id, previewFile.id
  ) : [];
  const folderShares = folderId && user.school_id ? await all<{ id: string; subtitle: string; status: string; meta: string | null; created_at: string }>(
    `SELECT id, subtitle, status, meta, created_at FROM records
       WHERE app = 'folder_share' AND school_id = ? AND (meta::jsonb ->> 'folder_id') = ?
       ORDER BY created_at DESC LIMIT 50`,
    user.school_id, folderId
  ) : [];
  const folderHistory = folderId && user.school_id ? await all<{ id: string; action: string; actor_name: string | null; created_at: string }>(
    `SELECT al.id, al.action, u.name AS actor_name, al.created_at FROM audit_logs al
       LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND al.target = ? AND al.action LIKE 'folder.%'
       ORDER BY al.created_at DESC LIMIT 8`,
    user.school_id, folderId
  ) : [];
  const canManageSelectedFolder = !!selectedFolder && (selectedFolder.owner_id === user.id || isSchoolAdmin(user));

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Cloud storage"
        title="Drive"
        subtitle="Personal, class, and school files. Private by default, with access checked on every download."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/drive/export"><Icon name="download" /> CSV report</a><a className="btn btn-sm" href="/api/drive/folder-report"><Icon name="folder" /> Folder report</a>{isSchoolAdmin(user) ? <Link href="/drive/admin" className="btn btn-sm"><Icon name="database" /> Storage admin</Link> : null}<Link href="/drive?view=trash" className="btn btn-sm"><Icon name="trash" /> Recycle bin</Link>{view === "trash" && accessible.some((f) => !!f.deleted_at) ? <form action={emptyRecycleBinAction}><button className="btn btn-sm btn-danger" type="submit">Empty recycle bin</button></form> : null}</div>}
      />
      {params.uploaded ? <div className="mb-2"><Alert tone="success">File uploaded and a version was recorded.</Alert></div> : null}
      {params.emptied ? <div className="mb-2"><Alert tone="success">Recycle bin emptied. {params.emptied} file{params.emptied === "1" ? "" : "s"} removed permanently.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "version" ? "Version restored and recorded as the current file." : params.saved === "version-deleted" ? "Old version removed. The current file is unchanged." : params.saved === "access" ? "File access updated." : params.saved === "move" ? "File moved." : params.saved === "folder" ? "Folder saved." : params.saved === "folder-deleted" ? "Empty folder deleted." : params.saved === "folder-share" ? "Folder shared. The recipient can open its current files." : params.saved === "folder-revoked" ? "Folder access revoked." : params.saved === "share" ? "Share permission updated." : params.saved === "share-revoked" ? "Share removed." : "File details saved."}</Alert></div> : null}
      {params.shared ? <div className="mb-2"><Alert tone="success">File shared with a member of your school.</Alert></div> : null}

      <div className="grid grid-3 mb-2">
        <Card className="card-pad">
          <div className="row-between"><div className="stat-label">Personal usage</div><Icon name="drive" /></div>
          <div className="stat-value">{formatBytes(personal)}</div>
          <div className="stat-hint">{candidates.filter((f) => f.owner_id === user.id).length} files</div>
        </Card>
        <Card className="card-pad">
          <div className="row-between"><div className="stat-label">School storage</div><Icon name="database" /></div>
          <div className="stat-value">{formatBytes(used)}</div>
          <Progress value={Math.min(100, (used / limit) * 100)} label={`of ${school?.storage_limit_mb || 10240} MB`} />
        </Card>
        <Card className="card-pad">
          <div className="stat-label">Access rules</div>
          <p className="small" style={{ margin: "5px 0 0" }}>Private files need a share. Class files need class membership. Public school files need the same school.</p>
        </Card>
      </div>

      <Tabs items={[
        { href: "/drive", label: "All files", active: view === "all" },
        { href: "/drive?view=mine", label: "My files", active: view === "mine" },
        { href: "/drive?view=shared", label: "Shared with me", active: view === "shared" },
        { href: "/drive?view=starred", label: "Starred", active: view === "starred" },
        { href: "/drive?view=trash", label: "Recycle bin", active: view === "trash" },
      ]} />

      {folderPath.length ? (
        <div className="crumbs" style={{ marginBottom: 8 }}>
          <Link href="/drive">Drive</Link>
          {folderPath.map((f) => (
            <span key={f.id} className="row" style={{ gap: 4 }}>
              <Icon name="chevron-right" size={12} />
              <Link href={`/drive?folder=${f.id}`}>{f.name}</Link>
            </span>
          ))}
        </div>
      ) : null}
      {selectedFolder && canManageSelectedFolder ? (
        <div className="mb-2 stack">
          <div className="row wrap" style={{ gap: 8 }}>
            <form action={renameFolderAction} className="row" style={{ gap: 4 }}>
              <input type="hidden" name="folder_id" value={selectedFolder.id} />
              <input name="name" defaultValue={selectedFolder.name} aria-label="Rename folder" style={{ width: 180 }} required />
              <button className="btn btn-sm" type="submit">Rename folder</button>
            </form>
            <form action={deleteFolderAction}>
              <input type="hidden" name="folder_id" value={selectedFolder.id} />
              <button className="btn btn-sm btn-danger" type="submit">Delete empty folder</button>
            </form>
          </div>
          <Card>
            <CardHeader title="Folder sharing" subtitle="Share this folder and its current files with one active school member. Each change is audited and notified." />
            <div className="card-body">
              <form action={shareFolderAction} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
                <input type="hidden" name="folder_id" value={selectedFolder.id} />
                <div><label htmlFor="folder-share-email">Email</label><input id="folder-share-email" name="email" type="email" placeholder="name@school.edu" required /></div>
                <div><label htmlFor="folder-share-permission">Permission</label><select id="folder-share-permission" name="permission"><option value="view">Can view</option><option value="edit">Can edit</option></select></div>
                <div><label htmlFor="folder-share-note">Note</label><input id="folder-share-note" name="note" placeholder="Optional note" /></div>
                <button className="btn btn-sm" type="submit"><Icon name="share" /> Share folder</button>
              </form>
              {folderShares.length ? (
                <div className="mt-2">
                  {folderShares.map((share) => {
                    const meta = shareMeta(share.meta);
                    const permission = String(meta.permission || "view");
                    return (
                      <div key={share.id} className="row-between small" style={{ padding: "5px 0", borderTop: "1px solid var(--line)" }}>
                        <span><strong>{share.subtitle}</strong> · {permission} · {share.status}{meta.note ? ` · ${String(meta.note)}` : ""}</span>
                        {share.status === "active" ? (
                          <form action={revokeFolderShareAction}>
                            <input type="hidden" name="share_id" value={share.id} />
                            <button className="btn btn-sm btn-ghost" type="submit">Revoke</button>
                          </form>
                        ) : <Badge tone="amber">Revoked</Badge>}
                      </div>
                    );
                  })}
                </div>
              ) : <p className="small muted" style={{ marginTop: 8 }}>This folder is not shared with anyone yet.</p>}
              {folderHistory.length ? (
                <div className="tiny muted" style={{ marginTop: 8 }}>
                  Recent folder history: {folderHistory.map((row) => `${row.action.replace("folder.", "")} by ${row.actor_name || "system"}`).join(" · ")}
                </div>
              ) : null}
            </div>
          </Card>
        </div>
      ) : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title={view === "trash" ? "Recycle bin" : folderId ? selectedFolder?.name || "Folder" : view === "shared" ? "Shared with me" : view === "starred" ? "Starred files" : "Files"}
              subtitle={`${files.length} item${files.length === 1 ? "" : "s"}`}
              action={
                <form action="/drive" className="row" style={{ gap: 6 }}>
                  {view !== "all" ? <input type="hidden" name="view" value={view} /> : null}
                  {folderId ? <input type="hidden" name="folder" value={folderId} /> : null}
                  <input name="q" defaultValue={params.q || ""} placeholder="Search files" style={{ width: 160 }} aria-label="Search files" />
                  <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                </form>
              }
            />
            {files.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Name</th><th>Owner</th><th>Access</th><th>Size</th><th>Versions</th><th>Added</th><th></th></tr></thead>
                  <tbody>
                    {files.map((f) => (
                      <tr key={f.id}>
                        <td>
                          <div className="row" style={{ gap: 9 }}>
                            <div className="list-icon" style={{ width: 27, height: 27 }}>
                              <Icon name={f.mime.startsWith("image/") ? "image" : f.mime === "application/pdf" ? "file" : "file"} size={14} />
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <Link href={`/drive?preview=${f.id}${view !== "all" ? `&view=${view}` : ""}${folderId ? `&folder=${folderId}` : ""}`} style={{ fontWeight: 600, color: "var(--text)" }}>{f.name}</Link>
                              <div className="tiny muted">{f.mime}</div>
                            </div>
                            {stars.has(f.id) ? <Icon name="star" size={13} className="muted" /> : null}
                          </div>
                        </td>
                        <td className="small">{f.owner_name}</td>
                        <td><Badge tone={f.visibility === "class" ? "purple" : f.visibility === "school" ? "blue" : "default"}>{f.visibility}</Badge></td>
                        <td className="small">{formatBytes(f.size)}</td>
                        <td className="small">{f.version_count || 1}</td>
                        <td className="small">{formatDate(f.created_at)}</td>
                        <td>
                          <div className="row" style={{ gap: 3, justifyContent: "flex-end" }}>
                            {f.deleted_at ? (
                              <>
                                <form action={restoreFileAction}><input type="hidden" name="file_id" value={f.id} /><button className="btn btn-sm" type="submit">Restore</button></form>
                                <form action={purgeFileAction}><input type="hidden" name="file_id" value={f.id} /><button className="btn btn-sm btn-danger" type="submit">Delete</button></form>
                              </>
                            ) : (
                              <>
                                <a className="btn btn-sm btn-ghost" href={`/api/files/${f.id}?download=1`} aria-label={`Download ${f.name}`} title="Download"><Icon name="download" /></a>
                                <Link className="btn btn-sm btn-ghost" href={`/drive?preview=${f.id}`} aria-label="Details"><Icon name="eye" /></Link>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon="drive" title={view === "trash" ? "Recycle bin is empty" : "No files here"} message={view === "trash" ? "Deleted files stay here until you remove them permanently." : "Upload a file or adjust your search."} />}
          </Card>

          {previewFile ? (
            <Card>
              <CardHeader
                title={previewFile.name}
                subtitle={`${formatBytes(previewFile.size)} · ${previewFile.version_count || 1} version${(previewFile.version_count || 1) === 1 ? "" : "s"} · added ${formatDateTime(previewFile.created_at)} · owned by ${previewFile.owner_name}`}
                action={<div className="row"><a className="btn btn-sm btn-primary" href={`/api/files/${previewFile.id}?download=1`}><Icon name="download" /> Download</a><Link className="btn btn-sm" href="/drive">Close</Link></div>}
              />
              <div className="card-body">
                <div className="row wrap" style={{ marginBottom: 12 }}>
                  <Badge tone={previewFile.visibility === "class" ? "purple" : previewFile.visibility === "school" ? "blue" : "default"}>{previewFile.visibility} access</Badge>
                  {previewFile.class_id ? <Badge>Class linked</Badge> : null}
                  <form action={toggleFileStarAction}>
                    <input type="hidden" name="file_id" value={previewFile.id} />
                    <button className="btn btn-sm" type="submit"><Icon name="star" /> {stars.has(previewFile.id) ? "Remove star" : "Star file"}</button>
                  </form>
                  {canManageFile ? (
                    <form action={deleteFileAction}><input type="hidden" name="file_id" value={previewFile.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Move to bin</button></form>
                  ) : null}
                </div>
                {previewFile.mime.startsWith("image/") ? (
                  <img src={`/api/files/${previewFile.id}`} alt={previewFile.name} style={{ maxHeight: 420, maxWidth: "100%", borderRadius: 10, border: "1px solid var(--line)" }} />
                ) : previewFile.mime === "application/pdf" ? (
                  <iframe src={`/api/files/${previewFile.id}`} title={previewFile.name} style={{ width: "100%", height: 480, border: "1px solid var(--line)", borderRadius: 10 }} />
                ) : previewText != null ? (
                  <pre style={{ background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 10, padding: 14, maxHeight: 360, overflow: "auto", fontSize: 12.5, whiteSpace: "pre-wrap" }}>{previewText}</pre>
                ) : <div className="alert alert-info">No inline preview is available for this file type. Download it to open it in the correct application.</div>}

                <div className="grid grid-2 mt-3">
                  <div>
                    <h3 style={{ fontSize: 13, marginBottom: 8 }}>File details</h3>
                    {canManageFile ? <>
                      <form action={renameFileAction} className="stack-sm">
                        <input type="hidden" name="file_id" value={previewFile.id} />
                        <label htmlFor="name">Rename</label>
                        <div className="row"><input id="name" name="name" defaultValue={previewFile.name} /><button className="btn btn-sm" type="submit">Save</button></div>
                      </form>
                      <form action={moveFileAction} className="stack-sm" style={{ marginTop: 12 }}>
                        <input type="hidden" name="file_id" value={previewFile.id} />
                        <label htmlFor="move-folder">Move to folder</label>
                        <select id="move-folder" name="folder_id" defaultValue={previewFile.folder_id || ""}>
                          <option value="">Top level</option>
                          {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                        <button className="btn btn-sm" type="submit"><Icon name="folder" /> Move file</button>
                      </form>
                      <form action={uploadFileVersion} className="stack-sm" style={{ marginTop: 12 }} encType="multipart/form-data">
                        <input type="hidden" name="file_id" value={previewFile.id} />
                        <label htmlFor="version-file">Upload a new version</label>
                        <input id="version-file" name="file" type="file" style={{ width: "100%", minWidth: 0 }} />
                        <button className="btn btn-sm" type="submit"><Icon name="upload" /> Add version</button>
                      </form>
                    </> : <p className="small muted" style={{ margin: 0 }}>Read-only file. Only the owner or a school administrator can rename, move, replace or share it.</p>}
                    {canManageFile ? (
                      <form action={updateFileAccessAction} className="stack-sm" style={{ marginTop: 12 }}>
                        <input type="hidden" name="file_id" value={previewFile.id} />
                        <label htmlFor="file-visibility">Change access</label>
                        <select id="file-visibility" name="visibility" defaultValue={previewFile.visibility}>
                          <option value="private">Private — only me and explicit shares</option>
                          <option value="class">Class — class members only</option>
                          <option value="school">School — anyone in my school</option>
                        </select>
                        {classes.length ? (
                          <select name="class_id" defaultValue={previewFile.class_id || ""} aria-label="Class for class access">
                            <option value="">Choose a class for class access</option>
                            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                        ) : null}
                        <button className="btn btn-sm" type="submit"><Icon name="lock" /> Update access</button>
                      </form>
                    ) : null}
                  </div>
                  <div>
                    <h3 style={{ fontSize: 13, marginBottom: 8 }}>Sharing and versions</h3>
                    {canManageFile ? <form action={shareFileAction} className="stack-sm">
                      <input type="hidden" name="file_id" value={previewFile.id} />
                      <input name="email" type="email" placeholder="name@school.edu" required aria-label="Email address" />
                      <select name="permission" aria-label="Permission"><option value="view">Can view</option><option value="edit">Can edit</option></select>
                      <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                    </form> : null}
                    {fileShares.length ? (
                      <div className="mt-2">
                        <form action="/drive" className="row" style={{ gap: 6, marginBottom: 6 }}>
                          <input type="hidden" name="preview" value={previewFile.id} />
                          <input name="shareq" defaultValue={params.shareq || ""} placeholder="Search people with access" aria-label="Search people with access" style={{ width: 190 }} />
                          <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                        </form>
                        {visibleFileShares.map((s) => (
                          <div key={s.id} className="row-between small" style={{ padding: "4px 0", borderTop: "1px solid var(--line)", gap: 6 }}>
                            <span>{s.name} · {s.permission}</span>
                            {canManageFile ? (
                              <span className="row" style={{ gap: 4 }}>
                                <form action={updateFileShareAction} className="row" style={{ gap: 3 }}>
                                  <input type="hidden" name="share_id" value={s.id} />
                                  <select name="permission" defaultValue={s.permission} aria-label={`Permission for ${s.name}`}><option value="view">View</option><option value="edit">Edit</option></select>
                                  <button className="btn btn-sm btn-ghost" type="submit">Update</button>
                                </form>
                                <form action={revokeFileShareAction}>
                                  <input type="hidden" name="share_id" value={s.id} />
                                  <button className="btn btn-sm btn-ghost" type="submit">Revoke</button>
                                </form>
                              </span>
                            ) : null}
                          </div>
                        ))}
                        {!visibleFileShares.length ? <div className="small muted">No shared person matches this search.</div> : null}
                      </div>
                    ) : null}
                    {fileShareHistory.length ? (
                      <div className="tiny muted" style={{ marginTop: 8 }}>
                        Access history: {fileShareHistory.map((row) => `${row.action.replace("file.share.", "")} by ${row.actor_name || "system"}`).join(" · ")}
                      </div>
                    ) : null}
                    <div className="small muted" style={{ marginTop: 10 }}>Versions: {versions.length}{versions.map((v, i) => (
                      <div key={v.id} className="row-between" style={{ gap: 6 }}>
                        <span><a href={`/api/files/${previewFile.id}?version=${v.id}`}>{formatDateTime(v.created_at)}</a> · {formatBytes(v.size)}{i === 0 ? " · current" : ""}</span>
                        {i > 0 && v.storage_key !== previewFile.storage_key && canManageFile ? (
                          <span className="row" style={{ gap: 4 }}>
                            <form action={restoreFileVersionAction}>
                              <input type="hidden" name="file_id" value={previewFile.id} />
                              <input type="hidden" name="version_id" value={v.id} />
                              <button className="btn btn-sm btn-ghost" type="submit">Restore</button>
                            </form>
                            <form action={deleteFileVersionAction}>
                              <input type="hidden" name="file_id" value={previewFile.id} />
                              <input type="hidden" name="version_id" value={v.id} />
                              <button className="btn btn-sm btn-ghost" type="submit">Remove</button>
                            </form>
                          </span>
                        ) : null}
                      </div>
                    ))}</div>
                  </div>
                </div>
              </div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Upload a file" subtitle="12 MB limit in this deployment" />
            <form action={uploadDriveFile} className="card-body stack-sm" encType="multipart/form-data">
              <div>
                <label htmlFor="file">File</label>
                <input id="file" name="file" type="file" required style={{ width: "100%", minWidth: 0 }} />
              </div>
              <div>
                <label htmlFor="visibility">Access</label>
                <select id="visibility" name="visibility" defaultValue="private">
                  <option value="private">Private — only me and explicit shares</option>
                  <option value="class">Class — class members only</option>
                  <option value="school">School — anyone in my school</option>
                </select>
              </div>
              {classes.length ? (
                <div>
                  <label htmlFor="class_id">Class (for class files)</label>
                  <select id="class_id" name="class_id" defaultValue="">
                    <option value="">No class</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              ) : null}
              {folders.length ? (
                <div>
                  <label htmlFor="folder_id">Folder</label>
                  <select id="folder_id" name="folder_id" defaultValue={folderId}>
                    <option value="">No folder</option>
                    {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                </div>
              ) : null}
              <button className="btn btn-primary" type="submit"><Icon name="upload" /> Upload</button>
              <p className="hint">The download route checks membership on every request. Private files never get a public URL.</p>
            </form>
          </Card>

          <Card>
            <CardHeader title={folderId ? `Folders in ${selectedFolder?.name || "this folder"}` : q ? `Folders matching “${params.q}”` : "Folders"} subtitle={folderId ? "Nested folders stay inside the selected folder." : q ? "Folder search uses the same query as the file list." : "Top-level folders in your Drive and folders shared with you."} />
            <div className="list">
              {folderId ? <Link href={selectedFolder?.parent_id ? `/drive?folder=${selectedFolder.parent_id}` : "/drive"} className="list-item" style={{ textDecoration: "none", color: "inherit" }}><div className="list-icon"><Icon name="chevron-left" /></div><div><div className="title">Up one level</div><div className="sub">{selectedFolder?.parent_id ? folderById.get(selectedFolder.parent_id)?.name || "Parent folder" : "Drive root"}</div></div></Link> : null}
              {folderList.map((f) => {
                const canEditFolder = f.owner_id === user.id || isSchoolAdmin(user);
                const sharedWithMe = f.owner_id !== user.id && sharedFolderIds.has(f.id);
                return (
                  <div key={f.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <Link href={`/drive?folder=${f.id}`} className="list-icon" aria-label={`Open ${f.name}`}><Icon name="folder" /></Link>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row-between"><Link href={`/drive?folder=${f.id}`} className="title" style={{ color: "inherit" }}>{f.name}</Link><span className="row" style={{ gap: 5 }}>{sharedWithMe ? <Badge tone="blue">Shared by {folderOwnerNames.get(f.owner_id) || "owner"}</Badge> : null}<span className="tiny muted">{folderFileCount(f.id)} files</span></span></div>
                      <div className="sub">{f.parent_id ? `Inside ${folderById.get(f.parent_id)?.name || "folder"} · ` : "Top level · "}{subfolderCount(f.id)} subfolder{subfolderCount(f.id) === 1 ? "" : "s"}</div>
                      {canEditFolder ? (
                        <details style={{ marginTop: 4 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Manage folder</summary>
                          <form action={renameFolderAction} className="row" style={{ gap: 4, marginTop: 4 }}>
                            <input type="hidden" name="folder_id" value={f.id} />
                            <input name="name" defaultValue={f.name} aria-label={`Rename ${f.name}`} required />
                            <button className="btn btn-sm" type="submit">Rename</button>
                          </form>
                          <form action={deleteFolderAction} style={{ marginTop: 4 }}>
                            <input type="hidden" name="folder_id" value={f.id} />
                            <button className="btn btn-sm btn-danger" type="submit">Delete empty folder</button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {!folderList.length ? <div className="card-body"><p className="small muted">{folderId ? "No subfolders here." : q ? "No folder name matches this search." : "No top-level folders yet."}</p></div> : null}
              <form action={createFolderAction} className="card-body stack-sm">
                <input name="name" placeholder="New folder name" required aria-label="New folder name" />
                {folders.length ? (
                  <select name="parent_id" defaultValue={folderId} aria-label="Parent folder">
                    <option value="">Top level</option>
                    {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>
                ) : null}
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Create folder</button>
              </form>
            </div>
          </Card>

          <Card>
            <CardHeader title="Latest versions" />
            <div className="card-body">
              {versions.length ? versions.slice(0, 5).map((v, i) => (
                <div key={v.id} className="row-between small" style={{ padding: "4px 0" }}>
                  <span className="muted">{formatDateTime(v.created_at)}{i === 0 ? " · current" : ""}</span>
                  <span className="row" style={{ gap: 6 }}>
                    <a href={`/api/files/${previewFile?.id}?version=${v.id}`}>{formatBytes(v.size)}</a>
                    {previewFile && i > 0 && v.storage_key !== previewFile.storage_key && (previewFile.owner_id === user.id || isSchoolAdmin(user)) ? (
                      <span className="row" style={{ gap: 4 }}>
                        <form action={restoreFileVersionAction}>
                          <input type="hidden" name="file_id" value={previewFile.id} />
                          <input type="hidden" name="version_id" value={v.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">Restore</button>
                        </form>
                        <form action={deleteFileVersionAction}>
                          <input type="hidden" name="file_id" value={previewFile.id} />
                          <input type="hidden" name="version_id" value={v.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">Remove</button>
                        </form>
                      </span>
                    ) : null}
                  </span>
                </div>
              )) : <p className="small muted">Choose a file to see version history.</p>}
              <div className="tiny muted" style={{ marginTop: 8 }}>Each upload keeps the previous object so a file can be recovered.</div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
