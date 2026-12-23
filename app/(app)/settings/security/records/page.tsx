import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createSecurityRecordAction, editSecurityRecordAction, organizeSecurityRecordAction,
  shareSecurityRecordAction, notifySecurityRecordAction, reviewSecurityRecordAction,
} from "@/app/actions/security-wave13";
import {
  SECURITY_KINDS, SECURITY_STATUSES, isSecurityKind, parseSecurityMeta, securityApp, securityKind,
} from "@/lib/security-wave13";
import { Badge, Card, Empty, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Security controls" };

type Row = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  meta: string | null; created_at: string; updated_at: string; owner_id: string;
};
type AuditRow = { id: string; action: string; target: string | null; created_at: string; meta: string | null; actor_name?: string | null };

export default async function SecurityRecordsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const requested = String(params.tab || "");
  const kind = isSecurityKind(requested) ? requested : SECURITY_KINDS[0].id;
  const q = String(params.q || "").trim().slice(0, 80).toLowerCase();

  const rows = await all<Row>(
    `SELECT id, title, subtitle, body, status, meta, created_at, updated_at, owner_id FROM records
     WHERE app = ? AND school_id = ? AND meta::jsonb ->> 'kind' = ? ORDER BY updated_at DESC LIMIT 120`,
    securityApp, user.school_id, kind
  );
  const filtered = rows.filter((row) => {
    if (!q) return true;
    const meta = parseSecurityMeta(row.meta);
    return [row.title, row.body, row.status, meta.subject, meta.note, meta.labels?.join(" ")].join(" ").toLowerCase().includes(q);
  });
  const staff = await all<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name LIMIT 100",
    user.school_id
  );
  const ids = filtered.map((row) => row.id);
  const audits = ids.length
    ? await all<AuditRow>(
      `SELECT a.id, a.action, a.target, a.created_at, a.meta, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id WHERE a.target IN (${ids.map(() => "?").join(",")}) ORDER BY a.created_at DESC LIMIT 200`,
      ...ids
    )
    : [];
  const kindInfo = securityKind(kind);

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/settings/security">Security and privacy</Link><span>/</span><span>Controls</span></div>
      <PageHeader
        title="Security controls"
        subtitle="Governed security records for this school. Policies and approvals are stored; no external identity or scanning provider is connected."
        actions={<a className="btn btn-secondary btn-sm" href={`/api/security/records/export?kind=${kind}`}><Icon name="download" size={14} /> Export CSV</a>}
      />
      <Tabs items={SECURITY_KINDS.map((item) => ({ href: `/settings/security/records?tab=${item.id}`, label: item.label, active: item.id === kind }))} />

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <Card>
          <div className="card-header"><h3>{kindInfo.label} control</h3><Badge>{filtered.length}</Badge></div>
          <div className="card-body">
            {filtered.length === 0 ? <Empty title="No control records" message="Create the first record for this topic." /> : (
              <div className="stack">
                {filtered.map((row) => {
                  const meta = parseSecurityMeta(row.meta);
                  const history = audits.filter((audit) => audit.target === row.id).slice(0, 4);
                  return (
                    <div key={row.id} className="card" style={{ marginBottom: 12 }}>
                      <div className="card-body stack">
                        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
                          <div>
                            <strong>{meta.pin ? "📌 " : ""}{row.title}</strong>
                            <div className="muted small">{meta.subject || kindInfo.subject} · updated {formatDate(row.updated_at)}</div>
                          </div>
                          <div className="row" style={{ gap: 6 }}>
                            <Badge tone={row.status === "active" ? "green" : row.status === "pending" ? "amber" : "default"}>{row.status}</Badge>
                            {meta.review?.status ? <Badge tone={meta.review.status === "approved" ? "green" : "red"}>{meta.review.status}</Badge> : null}
                          </div>
                        </div>
                        {row.body ? <p className="small" style={{ margin: 0 }}>{row.body}</p> : null}
                        {meta.labels?.length ? <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>{meta.labels.map((label) => <Badge key={label} tone="default">{label}</Badge>)}</div> : null}
                        <div className="muted small">
                          Shared with: {meta.shared_with?.length ? meta.shared_with.map((id) => staff.find((s) => s.id === id)?.name || id).join(", ") : "nobody"}
                          {meta.review?.note ? ` · Review: ${meta.review.note}` : ""}
                        </div>

                        <details>
                          <summary className="small">Edit</summary>
                          <form action={editSecurityRecordAction} className="stack" style={{ marginTop: 8 }}>
                            <input type="hidden" name="record_id" value={row.id} />
                            <label className="small">Title<input className="input" name="title" defaultValue={row.title} maxLength={160} required /></label>
                            <label className="small">Subject<input className="input" name="subject" defaultValue={meta.subject || ""} maxLength={160} /></label>
                            <label className="small">Note<textarea className="input" name="body" defaultValue={row.body || ""} rows={2} maxLength={2000} /></label>
                            <label className="small">Status
                              <select className="input" name="status" defaultValue={row.status}>
                                {SECURITY_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                              </select>
                            </label>
                            <button className="btn btn-primary btn-sm" type="submit">Save changes</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Organize</summary>
                          <form action={organizeSecurityRecordAction} className="stack" style={{ marginTop: 8 }}>
                            <input type="hidden" name="record_id" value={row.id} />
                            <label className="small row" style={{ gap: 6 }}><input type="checkbox" name="pin" defaultChecked={!!meta.pin} /> Pin to top</label>
                            <label className="small">Labels (comma separated)<input className="input" name="labels" defaultValue={(meta.labels || []).join(", ")} /></label>
                            <button className="btn btn-secondary btn-sm" type="submit">Save organization</button>
                          </form>
                        </details>

                        <details>
                          <summary className="small">Share and notify</summary>
                          <div className="stack" style={{ marginTop: 8 }}>
                            <form action={shareSecurityRecordAction} className="row" style={{ gap: 8 }}>
                              <input type="hidden" name="record_id" value={row.id} />
                              <select className="input" name="recipient_id" required>
                                <option value="">Choose staff member</option>
                                {staff.map((member) => <option key={member.id} value={member.id}>{member.name} · {ROLE_LABELS[member.role] || member.role}</option>)}
                              </select>
                              <button className="btn btn-secondary btn-sm" type="submit">Share record</button>
                            </form>
                            <form action={notifySecurityRecordAction}>
                              <input type="hidden" name="record_id" value={row.id} />
                              <button className="btn btn-secondary btn-sm" type="submit">Notify admins</button>
                            </form>
                          </div>
                        </details>

                        <details>
                          <summary className="small">Review</summary>
                          <form action={reviewSecurityRecordAction} className="stack" style={{ marginTop: 8 }}>
                            <input type="hidden" name="record_id" value={row.id} />
                            <label className="small">Decision
                              <select className="input" name="decision" defaultValue="approved">
                                <option value="approved">approved</option>
                                <option value="denied">denied</option>
                              </select>
                            </label>
                            <label className="small">Review note<input className="input" name="review_note" maxLength={500} /></label>
                            <button className="btn btn-primary btn-sm" type="submit">Save review</button>
                          </form>
                        </details>

                        <div className="small muted">
                          History: {history.length === 0 ? "no recorded changes" : history.map((audit) => `${audit.action.replace("security13.", "")} ${formatDate(audit.created_at)}`).join(" · ")}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div className="card-header"><h3>New {kindInfo.label.toLowerCase()} record</h3></div>
          <div className="card-body">
            <form className="stack" action={createSecurityRecordAction}>
              <input type="hidden" name="kind" value={kind} />
              <label className="small">Title<input className="input" name="title" required maxLength={160} placeholder={`${kindInfo.label} policy`} /></label>
              <label className="small">{kindInfo.subject}<input className="input" name="subject" maxLength={160} /></label>
              <label className="small">Note<textarea className="input" name="body" rows={4} maxLength={2000} placeholder={kindInfo.note} /></label>
              <label className="small">Status
                <select className="input" name="status" defaultValue="active">
                  {SECURITY_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
              </label>
              <button className="btn btn-primary" type="submit">Create control record</button>
            </form>
            <form className="row" style={{ gap: 8, marginTop: 16 }} action="/settings/security/records" method="get">
              <input type="hidden" name="tab" value={kind} />
              <input className="input" name="q" placeholder="Search these records" defaultValue={q} />
              <button className="btn btn-secondary" type="submit">Search</button>
            </form>
          </div>
        </Card>
      </div>
    </div>
  );
}
