import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  INTEGRATION_PERMISSIONS,
  integrationStatus,
  isIntegrationAdmin,
  parseMeta,
  providerByKey,
  type IntegrationMeta,
} from "@/lib/integrations";
import {
  linkIntegrationResourceAction,
  requestIntegrationAction,
  unlinkIntegrationResourceAction,
} from "@/app/actions/integrations";
import { changeIntegrationConsentAction } from "@/app/actions/integrations-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Integration" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

type Resource = { id: string; name: string; detail?: string };

type ConsentMeta = IntegrationMeta & {
  consent_status?: "granted" | "revoked";
  consent_granted_at?: string;
  consent_granted_by?: string;
  consent_granted_by_name?: string;
  consent_revoked_at?: string;
  consent_revoked_by?: string;
  consent_revoked_by_name?: string;
  consent_revocation_reason?: string;
};

export default async function IntegrationDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; linked?: string; unlinked?: string; error?: string; requested?: string; consent?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const provider = providerByKey(id);
  if (!provider) notFound();
  if (!user.school_id) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="School connections" title={provider.name} subtitle="A school membership is required." />
        <Card><Empty icon="lock" title="No school membership" message="Ask your school administrator for access." /></Card>
      </div>
    );
  }
  const admin = isIntegrationAdmin(user.role);
  const record = await one<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration' AND school_id = ? AND meta::jsonb ->> 'provider' = ? ORDER BY updated_at DESC LIMIT 1",
    user.school_id, provider.key
  );
  const meta = parseMeta<ConsentMeta>(record?.meta, {});
  const status = integrationStatus(provider, record);
  const consentHistory = record
    ? await all<{ id: string; action: string; meta: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'integration.consent.%'
       ORDER BY a.created_at DESC LIMIT 10`,
      user.school_id, record.id
    )
    : [];
  const requests = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration_request' AND school_id = ? AND meta::jsonb ->> 'provider' = ? ORDER BY created_at DESC LIMIT 10",
    user.school_id, provider.key
  );

  let resources: Resource[] = [];
  let resourceKind = "";
  if (provider.key === "cloud_files") {
    resourceKind = "file";
    resources = (await all<{ id: string; name: string; mime: string | null }>(
      "SELECT id, name, mime FROM files WHERE school_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20",
      user.school_id
    )).map((file) => ({ id: file.id, name: file.name, detail: file.mime || "file" }));
  } else if (provider.key === "design") {
    resourceKind = "design";
    resources = (await all<{ id: string; title: string; subtitle: string | null }>(
      "SELECT id, title, subtitle FROM records WHERE app = 'studio' AND school_id = ? ORDER BY created_at DESC LIMIT 20",
      user.school_id
    )).map((design) => ({ id: design.id, name: design.title, detail: design.subtitle || "Studio design" }));
  } else if (provider.key === "calendar") {
    resourceKind = "event";
    resources = (await all<{ id: string; title: string; starts_at: string }>(
      "SELECT id, title, starts_at FROM events WHERE school_id = ? ORDER BY starts_at DESC LIMIT 20",
      user.school_id
    )).map((event) => ({ id: event.id, name: event.title, detail: formatDateTime(event.starts_at) }));
  }

  const linked = meta.links || [];
  const pendingRequest = requests.find((request) => request.status === "pending");

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow={provider.category}
        title={provider.name}
        subtitle={provider.description}
        actions={<Link className="btn btn-sm" href="/integrations"><Icon name="arrowLeft" /> All integrations</Link>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Integration settings saved.</Alert></div> : null}
      {query.consent === "granted" ? <div className="mb-2"><Alert tone="success">School consent granted. The integration is enabled and the decision is in the audit log.</Alert></div> : null}
      {query.consent === "revoked" ? <div className="mb-2"><Alert tone="success">School consent revoked. The integration is disabled and the reason is in the audit log.</Alert></div> : null}
      {query.consent === "saved" ? <div className="mb-2"><Alert tone="success">Permissions and notes saved without changing consent.</Alert></div> : null}
      {query.consent === "already-revoked" ? <div className="mb-2"><Alert tone="info">This integration is already disabled.</Alert></div> : null}
      {query.linked ? <div className="mb-2"><Alert tone="success">Resource linked.</Alert></div> : null}
      {query.unlinked ? <div className="mb-2"><Alert tone="success">Resource unlinked.</Alert></div> : null}
      {query.requested ? <div className="mb-2"><Alert tone="success">Request sent to your school administrators.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Connection status"
              subtitle={meta.last_sync ? `Last sync ${formatDateTime(meta.last_sync)}` : "No sync recorded yet."}
              action={<Badge tone={status === "connected" ? "green" : status === "blocked" ? "red" : "amber"}>{status}</Badge>}
            />
            <div className="card-body stack-sm">
              {provider.blocker ? <div className="alert alert-warn"><Icon name="warning" /><div><strong>External blocker</strong><div className="small">{provider.blocker}</div></div></div> : null}
              <div className="row-between small"><span>Category</span><strong>{provider.category}</strong></div>
              <div className="row-between small"><span>Permissions</span><strong>{meta.permissions?.length || 0}</strong></div>
              <div className="row-between small"><span>Consent</span><strong>{meta.consent_status || (meta.enabled ? "granted" : "not granted")}</strong></div>
              <div className="row-between small"><span>Granted</span><strong>{meta.consent_granted_at ? `${formatDateTime(meta.consent_granted_at)}${meta.consent_granted_by_name ? ` · ${meta.consent_granted_by_name}` : ""}` : "—"}</strong></div>
              {meta.consent_revoked_at ? <div className="row-between small"><span>Revoked</span><strong>{`${formatDateTime(meta.consent_revoked_at)}${meta.consent_revoked_by_name ? ` · ${meta.consent_revoked_by_name}` : ""}`}</strong></div> : null}
              {meta.consent_revocation_reason ? <div className="small muted">Revocation reason: {meta.consent_revocation_reason}</div> : null}
              <div className="row-between small"><span>Configured by</span><strong>{meta.configured_by ? "School administrator" : "Not configured"}</strong></div>
              <div className="row-between small"><span>Configured at</span><strong>{meta.configured_at ? formatDateTime(meta.configured_at) : "—"}</strong></div>
              {meta.notes ? <div className="small muted" style={{ whiteSpace: "pre-wrap" }}>{meta.notes}</div> : null}
            </div>
          </Card>

          {admin ? (
            <Card>
              <CardHeader title="Administrator settings" subtitle="Only a school administrator or IT administrator can change this connection." />
              <form action={changeIntegrationConsentAction} className="card-body stack-sm">
                <input type="hidden" name="provider" value={provider.key} />
                {provider.availability === "blocked" ? <div className="hint">This connection cannot be enabled until the external credentials are supplied.</div> : null}
                <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend className="small strong" style={{ marginBottom: 6 }}>Allowed permissions</legend>
                  <div className="grid grid-2" style={{ gap: 6 }}>
                    {INTEGRATION_PERMISSIONS.map((permission) => (
                      <label className="check" key={permission.key}>
                        <input
                          type="checkbox"
                          name="permissions"
                          value={permission.key}
                          defaultChecked={(meta.permissions || provider.defaultPermissions).includes(permission.key)}
                        /> {permission.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <Field label="Internal notes" htmlFor="integration-notes" hint="Visible to school administrators only.">
                  <textarea id="integration-notes" name="notes" rows={3} defaultValue={meta.notes || ""} maxLength={1200} placeholder="Who approved this connection and what it is used for." />
                </Field>
                {meta.enabled ? (
                  <Field label="Revocation reason" htmlFor="integration-revoke-reason" hint="Stored with the revocation audit entry.">
                    <input id="integration-revoke-reason" name="reason" maxLength={500} placeholder="Why is this connection being disabled?" />
                  </Field>
                ) : null}
                <div className="row wrap" style={{ gap: 8 }}>
                  <button className="btn" name="intent" value="save" type="submit"><Icon name="save" /> Save settings</button>
                  {!meta.enabled ? (
                    <button className="btn btn-primary" name="intent" value="grant" type="submit" disabled={provider.availability === "blocked"}>
                      <Icon name="checkCircle" /> Grant consent and enable
                    </button>
                  ) : (
                    <button className="btn btn-danger" name="intent" value="revoke" type="submit">
                      <Icon name="lock" /> Revoke consent
                    </button>
                  )}
                </div>
                <p className="tiny muted" style={{ margin: 0 }}>Grant and revoke decisions are written to the audit log with the actor, time, permissions and reason.</p>
              </form>
            </Card>
          ) : (
            <Card>
              <CardHeader title="Request access" subtitle="A school administrator reviews every request." />
              {isStaff(user) ? (
                pendingRequest ? (
                  <div className="card-body"><Alert tone="info">Your request is pending administrator review.</Alert></div>
                ) : (
                  <form action={requestIntegrationAction} className="card-body stack-sm">
                    <input type="hidden" name="provider" value={provider.key} />
                    <Field label="Why does your school need it?" htmlFor="integration-reason" required>
                      <textarea id="integration-reason" name="reason" rows={3} required maxLength={1200} placeholder="Describe the school workflow this connection supports." />
                    </Field>
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Request integration</button>
                  </form>
                )
              ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>Only school staff can request integrations.</p></div>}
            </Card>
          )}

          {provider.key === "calendar" ? (
            <Card>
              <CardHeader title="Calendar feed" subtitle="Authenticated ICS feed for your school calendar and assignment deadlines." />
              <div className="card-body stack-sm">
                <p className="small" style={{ margin: 0 }}>Add this URL to a calendar app that supports ICS subscriptions. The feed requires your Schoolink session.</p>
                <code style={{ overflowWrap: "anywhere" }}>/api/calendar/ics</code>
                <a className="btn btn-sm" href="/api/calendar/ics" target="_blank" rel="noreferrer"><Icon name="download" /> Download current ICS</a>
              </div>
            </Card>
          ) : null}

          {resourceKind ? (
            <Card>
              <CardHeader title="Linked resources" subtitle={`${linked.length} linked ${resourceKind}${linked.length === 1 ? "" : "s"}. Links store a reference only; file permissions still apply.`} />
              {linked.length ? (
                <div className="list">
                  {linked.map((link) => (
                    <div key={`${link.kind}-${link.id}`} className="list-item">
                      <div className="list-icon"><Icon name={link.kind === "file" ? "file" : link.kind === "design" ? "studio" : "calendar"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{link.label}</div>
                        <div className="tiny muted">{link.kind} · added {link.added_at ? formatDateTime(link.added_at) : "earlier"}</div>
                      </div>
                      {admin ? (
                        <form action={unlinkIntegrationResourceAction}>
                          <input type="hidden" name="provider" value={provider.key} />
                          <input type="hidden" name="kind" value={link.kind} />
                          <input type="hidden" name="resource_id" value={link.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">Unlink</button>
                        </form>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No resources linked yet.</p></div>}
              {admin && meta.enabled ? (
                <form action={linkIntegrationResourceAction} className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end", borderTop: "1px solid var(--line)" }}>
                  <input type="hidden" name="provider" value={provider.key} />
                  <input type="hidden" name="kind" value={resourceKind} />
                  <Field label={`Choose a ${resourceKind}`} htmlFor="resource-id">
                    <select id="resource-id" name="resource_id" required defaultValue="">
                      <option value="" disabled>Select a {resourceKind}</option>
                      {resources.map((resource) => <option key={resource.id} value={resource.id}>{resource.name}{resource.detail ? ` — ${resource.detail}` : ""}</option>)}
                    </select>
                  </Field>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="link" /> Link resource</button>
                </form>
              ) : null}
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader
              title="Consent history"
              subtitle="Grant and revoke decisions for this connection."
              action={admin ? <Link className="btn btn-sm btn-ghost" href="/admin/audit?q=integration.consent">Open audit</Link> : null}
            />
            {consentHistory.length ? (
              <div className="list">
                {consentHistory.map((entry) => {
                  let detail: { reason?: string; permissions?: string[] } = {};
                  try { detail = JSON.parse(entry.meta || "{}"); } catch {}
                  const granted = entry.action.endsWith(".grant");
                  return (
                    <div key={entry.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name={granted ? "checkCircle" : "lock"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <span className="title">{granted ? "Consent granted" : "Consent revoked"}</span>
                          <Badge tone={granted ? "green" : "red"}>{granted ? "granted" : "revoked"}</Badge>
                        </div>
                        <div className="sub">{entry.actor_name || "School administrator"} · {formatDateTime(entry.created_at)}</div>
                        {detail.permissions?.length ? <div className="tiny muted">{detail.permissions.join(", ")}</div> : null}
                        {detail.reason ? <div className="tiny muted">Reason: {detail.reason}</div> : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No consent decision recorded yet.</p></div>}
          </Card>

          <Card>
            <CardHeader title="Request history" subtitle="The last 10 requests for this integration." />
            {requests.length ? (
              <div className="list">
                {requests.map((request) => (
                  <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}><span className="title">{request.status}</span><Badge tone={request.status === "approved" ? "green" : request.status === "rejected" ? "red" : "amber"}>{request.status}</Badge></div>
                      <div className="sub">{request.subtitle || "No reason recorded."}</div>
                      <div className="tiny muted">{formatDateTime(request.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No requests yet.</p></div>}
          </Card>

          <Card>
            <CardHeader title="What is stored" subtitle="No provider secret is stored on this page." />
            <div className="card-body small stack-sm">
              <p style={{ margin: 0 }}>The integration record stores the provider key, enabled state, permissions, notes and linked resource references.</p>
              <p style={{ margin: 0 }}>Webhook secrets and API keys are stored as SHA-256 hashes only. The raw value is shown once at creation.</p>
              <p className="tiny muted" style={{ margin: 0 }}>Google and Microsoft credentials are never collected here. They must be configured in the provider and Supabase Auth by an authorized administrator.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
