import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { PageHeader, Card, CardHeader, Empty, Badge, Progress, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { formatBytes } from "@/components/productivity/access";
import { saveStorageQuotaAction, saveRetentionPolicyAction, purgeExpiredFilesAction } from "@/app/actions/drive-admin";

export const metadata = { title: "Drive administration" };

type OwnerUsage = { id: string; name: string; email: string; files: number; bytes: number; shares: number };
type StorageFile = { id: string; name: string; owner_name: string; size: number; deleted_at: string | null; created_at: string };
type AuditRow = { id: string; action: string; actor_name: string | null; meta: string | null; created_at: string };

function metaDays(meta: string | null): number {
  try {
    const days = Math.floor(Number(JSON.parse(meta || "{}").retention_days));
    return Number.isFinite(days) && days >= 1 ? days : 30;
  } catch {
    return 30;
  }
}

export default async function DriveAdminPage({ searchParams }: {
  searchParams: Promise<{ q?: string; saved?: string; count?: string }>;
}) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) redirect("/drive");
  const params = await searchParams;
  const q = (params.q || "").trim().slice(0, 80);
  const school = await one<{ name: string; storage_limit_mb: number }>(
    "SELECT name, storage_limit_mb FROM schools WHERE id = ?", user.school_id
  );
  const policy = await one<{ meta: string | null; updated_at: string }>(
    "SELECT meta, updated_at FROM records WHERE id = ? AND app = 'storage_policy'", `retention_${user.school_id}`
  );
  const retentionDays = metaDays(policy?.meta || null);
  const totals = await one<{ active: number; active_bytes: number; trashed: number; trashed_bytes: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active,
       COALESCE(SUM(size) FILTER (WHERE deleted_at IS NULL),0)::bigint AS active_bytes,
       COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trashed,
       COALESCE(SUM(size) FILTER (WHERE deleted_at IS NOT NULL),0)::bigint AS trashed_bytes
     FROM files WHERE school_id = ?`, user.school_id
  );
  const owners = await all<OwnerUsage>(
    `SELECT u.id, u.name, u.email,
       COUNT(f.id) FILTER (WHERE f.deleted_at IS NULL)::int AS files,
       COALESCE(SUM(f.size) FILTER (WHERE f.deleted_at IS NULL),0)::bigint AS bytes,
       (SELECT COUNT(*)::int FROM file_shares fs JOIN files sf ON sf.id = fs.file_id
          WHERE sf.owner_id = u.id AND sf.deleted_at IS NULL) AS shares
     FROM users u LEFT JOIN files f ON f.owner_id = u.id
     WHERE u.school_id = ? AND u.status = 'active'
       ${q ? "AND (lower(u.name) LIKE ? OR lower(u.email) LIKE ?)" : ""}
     GROUP BY u.id, u.name, u.email
     ORDER BY bytes DESC, u.name LIMIT 100`,
    ...(q ? [user.school_id, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`] : [user.school_id])
  );
  const largest = await all<StorageFile>(
    `SELECT f.id, f.name, u.name AS owner_name, f.size, f.deleted_at, f.created_at
     FROM files f JOIN users u ON u.id = f.owner_id
     WHERE f.school_id = ? ORDER BY f.size DESC LIMIT 10`, user.school_id
  );
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const expired = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM files WHERE school_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?",
    user.school_id, cutoff
  );
  const history = await all<AuditRow>(
    `SELECT al.id, al.action, u.name AS actor_name, al.meta, al.created_at
     FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
     WHERE al.school_id = ? AND al.action LIKE 'storage.%'
     ORDER BY al.created_at DESC LIMIT 12`, user.school_id
  );
  const limitBytes = (school?.storage_limit_mb || 10240) * 1024 * 1024;
  const usedBytes = Number(totals?.active_bytes || 0);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Cloud storage"
        title="Drive administration"
        subtitle="School quota, owner usage, sharing totals and recycle-bin retention."
        actions={<div className="row wrap"><Link href="/drive" className="btn btn-sm"><Icon name="drive" /> Open Drive</Link><a className="btn btn-sm" href="/api/drive/storage-report"><Icon name="download" /> Storage CSV</a><a className="btn btn-sm" href="/api/drive/share-report"><Icon name="download" /> Shares CSV</a><a className="btn btn-sm" href="/api/drive/folder-report"><Icon name="download" /> Folders CSV</a></div>}
      />
      {params.saved === "quota" ? <div className="mb-2"><Alert tone="success">Storage quota updated and audited.</Alert></div> : null}
      {params.saved === "retention" ? <div className="mb-2"><Alert tone="success">Retention policy updated and audited.</Alert></div> : null}
      {params.saved === "purged" ? <div className="mb-2"><Alert tone="success">Retention purge removed {params.count || "0"} expired file{params.count === "1" ? "" : "s"}.</Alert></div> : null}

      <div className="grid grid-3 mb-2">
        <Card className="card-pad">
          <div className="stat-label">School quota</div>
          <div className="stat-value">{school?.storage_limit_mb || 10240} MB</div>
          <Progress value={Math.min(100, (usedBytes / limitBytes) * 100)} label={`${formatBytes(usedBytes)} used`} />
        </Card>
        <Card className="card-pad">
          <div className="stat-label">Active files</div>
          <div className="stat-value">{totals?.active || 0}</div>
          <div className="stat-hint">{formatBytes(Number(totals?.active_bytes || 0))} across the school</div>
        </Card>
        <Card className="card-pad">
          <div className="stat-label">Recycle bin</div>
          <div className="stat-value">{totals?.trashed || 0}</div>
          <div className="stat-hint">{formatBytes(Number(totals?.trashed_bytes || 0))} · {expired?.n || 0} past retention</div>
        </Card>
      </div>

      <div className="grid grid-2 mb-2">
        <Card>
          <CardHeader title="Storage quota" subtitle="The limit applies to active files. It is checked on every upload." />
          <form action={saveStorageQuotaAction} className="card-body stack-sm">
            <label htmlFor="storage-limit">School quota (MB)</label>
            <input id="storage-limit" name="storage_limit_mb" type="number" min={100} max={1024000} step={100} defaultValue={school?.storage_limit_mb || 10240} required />
            <button className="btn btn-primary" type="submit"><Icon name="database" /> Save quota</button>
          </form>
        </Card>
        <Card>
          <CardHeader title="Retention and recovery" subtitle={`Recycle-bin files older than ${retentionDays} days can be purged. Restore stays available until then.`} />
          <form action={saveRetentionPolicyAction} className="card-body stack-sm">
            <label htmlFor="retention-days">Retention period (days)</label>
            <input id="retention-days" name="retention_days" type="number" min={1} max={3650} defaultValue={retentionDays} required />
            <button className="btn btn-sm" type="submit"><Icon name="clock" /> Save policy</button>
          </form>
          <form action={purgeExpiredFilesAction} className="card-body" style={{ paddingTop: 0 }}>
            <input type="hidden" name="retention_days" value={retentionDays} />
            <button className="btn btn-sm btn-danger" type="submit" disabled={!expired?.n}><Icon name="trash" /> Purge {expired?.n || 0} expired file{expired?.n === 1 ? "" : "s"}</button>
          </form>
          <div className="card-body tiny muted" style={{ paddingTop: 0 }}>
            Policy updated {policy ? formatDateTime(policy.updated_at) : "never"}. Purge removes expired recycle-bin files and their stored objects permanently.
          </div>
        </Card>
      </div>

      <Card className="mb-2">
        <CardHeader
          title="Owner usage"
          subtitle={`${owners.length} owner${owners.length === 1 ? "" : "s"}${q ? ` matching “${q}”` : ""}`}
          action={<form action="/drive/admin" className="row" style={{ gap: 6 }}><input name="q" defaultValue={q} placeholder="Search owner" aria-label="Search owners" /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button></form>}
        />
        {owners.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Owner</th><th>Email</th><th>Files</th><th>Storage</th><th>Shares</th></tr></thead>
              <tbody>
                {owners.map((owner) => (
                  <tr key={owner.id}>
                    <td className="small"><strong>{owner.name}</strong></td>
                    <td className="small">{owner.email}</td>
                    <td className="small">{owner.files}</td>
                    <td className="small">{formatBytes(Number(owner.bytes))}</td>
                    <td className="small">{owner.shares}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty icon="users" title="No owners match" message="Clear the search to see every school owner." />}
      </Card>

      <div className="grid grid-2">
        <Card>
          <CardHeader title="Largest files" subtitle="Active and recycled files count toward the school quota report." />
          <div className="list">
            {largest.map((file) => (
              <div key={file.id} className="list-item">
                <div className="list-icon"><Icon name="file" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row-between"><Link href={`/drive?preview=${file.id}`} className="title" style={{ color: "inherit" }}>{file.name}</Link><span className="tiny muted">{formatBytes(file.size)}</span></div>
                  <div className="sub">{file.owner_name} · {file.deleted_at ? "Recycle bin" : "Active"}</div>
                </div>
                {file.deleted_at ? <Badge tone="amber">Bin</Badge> : null}
              </div>
            ))}
            {!largest.length ? <div className="card-body"><p className="small muted">No files yet.</p></div> : null}
          </div>
        </Card>
        <Card>
          <CardHeader title="Storage history" subtitle="Administrator quota, retention and purge actions." />
          <div className="list">
            {history.map((row) => (
              <div key={row.id} className="list-item">
                <div className="list-icon"><Icon name="clock" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title">{row.action.replace("storage.", "").replace(/\./g, " ")}</div>
                  <div className="sub">{row.actor_name || "System"} · {formatDateTime(row.created_at)}</div>
                </div>
              </div>
            ))}
            {!history.length ? <div className="card-body"><p className="small muted">No storage changes recorded yet.</p></div> : null}
          </div>
        </Card>
      </div>
    </div>
  );
}
