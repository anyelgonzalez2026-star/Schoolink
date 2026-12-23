import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { isIntegrationAdmin, parseMeta } from "@/lib/integrations";
import {
  archiveSyncLogAction,
  notifySyncAdminsAction,
  reviewSyncLogAction,
  saveSyncLogAction,
  shareSyncLogAction,
} from "@/app/actions/integrations-extra2";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Sync record" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

export default async function SyncRecordPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; reviewed?: string; shared?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  if (!user.school_id || !isIntegrationAdmin(user.role)) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Sync monitoring" title="Sync record" subtitle="Only school administrators can open a sync record." />
        <Card><Empty icon="lock" title="Administrator access required" message="Ask a school administrator or IT administrator for access." /></Card>
      </div>
    );
  }
  const row = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'sync_log' AND school_id = ?", id, user.school_id);
  if (!row) notFound();
  const meta = parseMeta<Record<string, unknown>>(row.meta, {});
  const sharedWith = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
  const staff = await all<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    user.school_id
  );
  const staffById = new Map(staff.map((member) => [member.id, member]));
  const history = await all<{ id: string; action: string; meta: string | null; created_at: string; actor_name: string | null }>(
    `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name
     FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'sync.%'
     ORDER BY a.created_at DESC LIMIT 25`,
    user.school_id, row.id
  );
  const counts = meta.counts as Record<string, number> | undefined;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Sync monitoring"
        title={row.title}
        subtitle="Local school-data check. No external provider is contacted."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/integrations?tab=sync"><Icon name="arrowLeft" /> Sync log</Link><a className="btn btn-sm" href="/api/integrations/export?type=sync"><Icon name="download" /> Sync CSV</a></div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Sync note saved.</Alert></div> : null}
      {query.reviewed ? <div className="mb-2"><Alert tone="success">Sync review recorded.</Alert></div> : null}
      {query.shared ? <div className="mb-2"><Alert tone="success">Sync record shared with the selected staff member.</Alert></div> : null}
      {query.notified ? <div className="mb-2"><Alert tone="success">Administrators received an in-app sync notice.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Check result"
              subtitle={formatDateTime(row.created_at)}
              action={<Badge tone={row.status === "success" ? "green" : row.status === "reviewed" ? "blue" : row.status === "archived" ? "default" : "red"}>{row.status}</Badge>}
            />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Provider</span><strong>{String(meta.provider || row.title)}</strong></div>
              <div className="row-between small"><span>Duration</span><strong>{meta.duration_ms != null ? `${String(meta.duration_ms)} ms` : "—"}</strong></div>
              <div className="row-between small"><span>Checked</span><strong>{meta.checked_at ? formatDateTime(String(meta.checked_at)) : formatDateTime(row.created_at)}</strong></div>
              <div className="small muted" style={{ whiteSpace: "pre-wrap" }}>{row.body || "No summary."}</div>
              {counts ? (
                <div className="pill-row">
                  {Object.entries(counts).map(([key, value]) => <Badge key={key}>{`${key}: ${value}`}</Badge>)}
                </div>
              ) : null}
              {meta.note ? <div className="small"><strong>Internal note:</strong> {String(meta.note)}</div> : null}
              {meta.review_note ? <div className="small"><strong>Review:</strong> {String(meta.review_note)}{meta.reviewed_by_name ? ` · ${String(meta.reviewed_by_name)}` : ""}</div> : null}
              <div className="small muted">Shared with: {sharedWith.length ? sharedWith.map((staffId) => staffById.get(staffId)?.name || "Staff member").join(", ") : "No one yet"}</div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Edit sync note" subtitle="The measured result is kept; only the internal note changes." />
            <form action={saveSyncLogAction} className="card-body stack-sm">
              <input type="hidden" name="sync_id" value={row.id} />
              <Field label="Internal note" htmlFor="sync-note">
                <textarea id="sync-note" name="note" rows={3} defaultValue={String(meta.note || "")} maxLength={1200} placeholder="What did this check cover?" />
              </Field>
              <button className="btn btn-sm" type="submit"><Icon name="save" /> Save note</button>
            </form>
          </Card>

          <Card>
            <CardHeader title="Review and share" subtitle="A review sets the status to reviewed. Sharing is in-app only." />
            <div className="card-body stack-sm">
              <form action={reviewSyncLogAction} className="stack-sm">
                <input type="hidden" name="sync_id" value={row.id} />
                <Field label="Review note" htmlFor="sync-review-note" required>
                  <textarea id="sync-review-note" name="review_note" rows={3} required maxLength={1200} placeholder="Was the result expected? What action is needed?" />
                </Field>
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Mark reviewed</button>
              </form>
              <div className="divider" />
              <form action={shareSyncLogAction} className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
                <input type="hidden" name="sync_id" value={row.id} />
                <Field label="Share with staff" htmlFor="sync-share-user">
                  <select id="sync-share-user" name="target_user_id" required defaultValue="">
                    <option value="" disabled>Choose a staff member</option>
                    {staff.map((member) => <option key={member.id} value={member.id}>{member.name} — {member.role}</option>)}
                  </select>
                </Field>
                <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
              </form>
              <form action={notifySyncAdminsAction}>
                <input type="hidden" name="sync_id" value={row.id} />
                <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify administrators</button>
              </form>
            </div>
          </Card>

          <Card>
            <CardHeader title="Organization" subtitle="Archive a finished record to keep the active sync list short." />
            <div className="card-body">
              <form action={archiveSyncLogAction}>
                <input type="hidden" name="sync_id" value={row.id} />
                <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Archive sync record</button>
              </form>
              <p className="tiny muted" style={{ marginBottom: 0 }}>Archived records stay available to administrators through the audit log.</p>
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Sync history" subtitle="Actions recorded for this check." />
            {history.length ? (
              <div className="list">
                {history.map((entry) => (
                  <div key={entry.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{entry.action}</div>
                      <div className="tiny muted">{entry.actor_name || "Administrator"} · {formatDateTime(entry.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No sync audit entries yet.</p></div>}
          </Card>

          <Card>
            <CardHeader title="Safety" />
            <div className="card-body small stack-sm">
              <p style={{ margin: 0 }}>The sync check reads school rows only. It never stores provider credentials.</p>
              <p style={{ margin: 0 }}>A failed check is a local data check, not proof that an external provider is healthy.</p>
              <p className="tiny muted" style={{ margin: 0 }}>Only administrators can view, edit, share or archive this record.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
