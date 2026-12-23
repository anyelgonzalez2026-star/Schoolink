import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  API_SCOPES,
  INTEGRATION_PROVIDERS,
  WEBHOOK_EVENTS,
  integrationStatus,
  isIntegrationAdmin,
  parseMeta,
  type ApiKeyMeta,
  type IntegrationMeta,
  type WebhookMeta,
} from "@/lib/integrations";
import {
  decideIntegrationRequestAction,
  deleteWebhookAction,
  requestIntegrationAction,
  revokeApiKeyAction,
  runSyncCheckAction,
  toggleWebhookAction,
} from "@/app/actions/integrations";
import { ApiKeyCreateForm, WebhookCreateForm } from "@/components/integrations/SecretForms";
import { reviewApiKeyAction, saveApiKeyDetailsAction } from "@/app/actions/integrations-extra2";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Integrations" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

const TABS = ["overview", "requests", "webhooks", "keys", "sync"] as const;
type Tab = (typeof TABS)[number];

function statusTone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (status === "connected" || status === "success" || status === "active" || status === "approved") return "green";
  if (status === "blocked" || status === "failed" || status === "revoked" || status === "rejected") return "red";
  if (status === "available" || status === "pending") return "amber";
  return "default";
}

export default async function IntegrationsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; error?: string; requested?: string; decided?: string; deleted?: string; revoked?: string; checked?: string; saved?: string; reviewed?: string; archived?: string; notified?: string; q?: string; status?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="School connections" title="Integrations" subtitle="Integrations are available inside a school." />
        <Card><Empty icon="lock" title="No school membership" message="A school membership is required to manage integrations." /></Card>
      </div>
    );
  }
  const params = await searchParams;
  const admin = isIntegrationAdmin(user.role);
  const requestedTab = TABS.includes(params.tab as Tab) ? (params.tab as Tab) : "overview";
  const tab: Tab = !admin && ["webhooks", "keys", "sync"].includes(requestedTab) ? "overview" : requestedTab;
  const q = (params.q || "").toLowerCase();
  const statusFilter = params.status || "";
  const matches = (row: RecordRow) =>
    (!q || `${row.title} ${row.subtitle || ""} ${row.body || ""}`.toLowerCase().includes(q)) &&
    (!statusFilter || row.status === statusFilter);

  const integrations = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration' AND school_id = ? ORDER BY title", user.school_id
  );
  const requests = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration_request' AND school_id = ? ORDER BY created_at DESC LIMIT 50", user.school_id
  );
  const webhooks = admin
    ? (await all<RecordRow>("SELECT * FROM records WHERE app = 'webhook' AND school_id = ? ORDER BY created_at DESC", user.school_id)).filter(matches)
    : [];
  const keys = admin
    ? (await all<RecordRow>("SELECT * FROM records WHERE app = 'api_key' AND school_id = ? ORDER BY created_at DESC", user.school_id)).filter(matches)
    : [];
  const syncLogs = admin
    ? (await all<RecordRow>("SELECT * FROM records WHERE app = 'sync_log' AND school_id = ? AND status <> 'archived' ORDER BY created_at DESC LIMIT 30", user.school_id)).filter(matches)
    : [];
  const deliveries = admin
    ? await all<RecordRow>("SELECT * FROM records WHERE app = 'webhook_delivery' AND school_id = ? ORDER BY created_at DESC LIMIT 20", user.school_id)
    : [];

  const byProvider = new Map<string, RecordRow>();
  for (const record of integrations) {
    const meta = parseMeta<IntegrationMeta>(record.meta, {});
    if (meta.provider) byProvider.set(meta.provider, record);
  }
  const connected = INTEGRATION_PROVIDERS.filter((provider) => integrationStatus(provider, byProvider.get(provider.key)) === "connected").length;
  const blocked = INTEGRATION_PROVIDERS.filter((provider) => integrationStatus(provider, byProvider.get(provider.key)) === "blocked").length;
  const pending = requests.filter((request) => request.status === "pending").length;
  const activeHooks = webhooks.filter((hook) => hook.status === "active").length;
  const activeKeys = keys.filter((key) => key.status === "active").length;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School connections"
        title="Integrations"
        subtitle="Connect approved school systems, publish calendar feeds, and manage developer access. No external provider is called without a configured credential."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/integrations/connectors"><Icon name="link" /> Connector workspaces</Link>{admin ? <Link className="btn btn-sm" href="/integrations/admin"><Icon name="shield" /> Administration</Link> : null}<a className="btn btn-sm" href="#request-integration"><Icon name="plus" /> Request integration</a></div>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.requested ? <div className="mb-2"><Alert tone="success">Request sent to your school administrators.</Alert></div> : null}
      {params.decided ? <div className="mb-2"><Alert tone="success">Request {params.decided}. The requester was notified.</Alert></div> : null}
      {params.deleted ? <div className="mb-2"><Alert tone="success">Webhook deleted with its delivery log.</Alert></div> : null}
      {params.revoked ? <div className="mb-2"><Alert tone="success">API key revoked. It can no longer authenticate.</Alert></div> : null}
      {params.checked ? <div className="mb-2"><Alert tone="success">Sync check completed and recorded.</Alert></div> : null}
      {params.saved === "key" ? <div className="mb-2"><Alert tone="success">API key label and scopes updated.</Alert></div> : null}
      {params.reviewed ? <div className="mb-2"><Alert tone="success">Review recorded.</Alert></div> : null}
      {params.archived ? <div className="mb-2"><Alert tone="success">Sync record archived.</Alert></div> : null}
      {params.notified ? <div className="mb-2"><Alert tone="success">Administrators were notified in-app.</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Connected" value={connected} hint="Enabled for your school" icon="link" tone="green" />
        <Stat label="Available" value={INTEGRATION_PROVIDERS.length - connected - blocked} hint="Ready to enable" icon="globe" />
        <Stat label="Blocked" value={blocked} hint="Needs external credentials" icon="lock" tone="red" />
        <Stat label="Pending requests" value={pending} hint={admin ? "Awaiting your review" : "Awaiting administrator review"} icon="clock" tone={pending ? "amber" : "blue"} />
      </div>

      {admin && ["webhooks", "keys", "sync"].includes(tab) ? (
        <form action="/integrations" method="get" className="row wrap mb-2" style={{ gap: 6 }}>
          <input type="hidden" name="tab" value={tab} />
          <input name="q" defaultValue={params.q || ""} placeholder="Search integration records" aria-label="Search integration records" style={{ width: "100%", maxWidth: 220 }} />
          <select name="status" defaultValue={statusFilter} aria-label="Filter by status" style={{ width: "100%", maxWidth: 160 }}>
            <option value="">Any status</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="success">Success</option>
            <option value="failed">Failed</option>
            <option value="reviewed">Reviewed</option>
            <option value="revoked">Revoked</option>
            <option value="archived">Archived</option>
          </select>
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Filter</button>
          <a className="btn btn-sm" href={`/api/integrations/export?type=${tab === "webhooks" ? "webhooks" : tab === "keys" ? "keys" : "sync"}`}><Icon name="download" /> CSV</a>
        </form>
      ) : null}

      <Tabs items={[
        { href: "/integrations", label: "Overview", active: tab === "overview" },
        { href: "/integrations?tab=requests", label: "Requests", active: tab === "requests", count: pending },
        ...(admin ? [
          { href: "/integrations?tab=webhooks", label: "Webhooks", active: tab === "webhooks", count: activeHooks },
          { href: "/integrations?tab=keys", label: "API keys", active: tab === "keys", count: activeKeys },
          { href: "/integrations?tab=sync", label: "Sync log", active: tab === "sync" },
        ] : []),
      ]} />

      {tab === "overview" ? (
        <div className="stack">
          <div className="grid grid-auto">
            {INTEGRATION_PROVIDERS.map((provider) => {
              const record = byProvider.get(provider.key);
              const meta = parseMeta<IntegrationMeta>(record?.meta, {});
              const status = integrationStatus(provider, record);
              return (
                <Card key={provider.key}>
                  <div className="card-body">
                    <div className="row-between" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name={provider.key === "calendar" ? "calendar" : provider.key === "cloud_files" ? "drive" : provider.key === "design" ? "studio" : provider.key === "developer" ? "database" : "globe"} /></div>
                      <Badge tone={statusTone(status)}>{status}</Badge>
                    </div>
                    <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{provider.name}</h3>
                    <div className="tiny muted">{provider.category}</div>
                    <p className="small muted" style={{ margin: "8px 0", minHeight: 54 }}>{provider.description}</p>
                    {provider.blocker ? <div className="alert alert-warn tiny" style={{ marginBottom: 10 }}><Icon name="warning" /> {provider.blocker}</div> : null}
                    <div className="row-between">
                      <span className="tiny muted">{meta.permissions?.length || 0} permission{meta.permissions?.length === 1 ? "" : "s"}{meta.last_sync ? ` · synced ${formatDateTime(meta.last_sync)}` : ""}</span>
                      <Link className="btn btn-sm" href={`/integrations/${provider.key}`}>Open <Icon name="arrowRight" /></Link>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          <Card id="request-integration">
            <CardHeader title="Request an integration" subtitle="Staff can ask a school administrator to enable a connection." />
            {isStaff(user) ? (
              <form action={requestIntegrationAction} className="card-body stack-sm">
                <div className="form-grid">
                  <Field label="Integration" htmlFor="request-provider" required>
                    <select id="request-provider" name="provider" required defaultValue="">
                      <option value="" disabled>Choose an integration</option>
                      {INTEGRATION_PROVIDERS.map((provider) => <option key={provider.key} value={provider.key}>{provider.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Why does your school need it?" htmlFor="request-reason" required>
                    <input id="request-reason" name="reason" required maxLength={1200} placeholder="e.g. Publish the school calendar to families" />
                  </Field>
                </div>
                <button className="btn btn-primary" type="submit"><Icon name="send" /> Send request</button>
              </form>
            ) : (
              <div className="card-body"><p className="small muted" style={{ margin: 0 }}>Only school staff can request integrations. Ask a teacher or administrator.</p></div>
            )}
          </Card>

          <Card>
            <CardHeader title="Security model" subtitle="What this page does and does not do" />
            <div className="card-body small stack-sm">
              <p style={{ margin: 0 }}><strong>No OAuth is started here.</strong> Google and Microsoft stay blocked until a school supplies provider credentials outside this page.</p>
              <p style={{ margin: 0 }}><strong>Webhook secrets are shown once.</strong> Only a SHA-256 hash is stored. API keys work the same way.</p>
              <p style={{ margin: 0 }}><strong>School isolation is enforced on every read and write.</strong> Integration records, webhooks, keys and sync logs are scoped to your school.</p>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "requests" ? (
        <Card>
          <CardHeader title="Integration requests" subtitle={admin ? "Approve or decline requests from your school." : "Requests you and your colleagues sent."} />
          {requests.length ? (
            <div className="list">
              {requests.map((request) => {
                const meta = parseMeta<{ provider?: string; reason?: string; requested_by_name?: string }>(request.meta, {});
                const provider = INTEGRATION_PROVIDERS.find((item) => item.key === meta.provider);
                return (
                  <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="link" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 7 }}>
                        <span className="title">{provider?.name || request.title}</span>
                        <Badge tone={statusTone(request.status)}>{request.status}</Badge>
                      </div>
                      <div className="sub">{meta.reason || request.subtitle}</div>
                      <div className="tiny muted">By {meta.requested_by_name || "School member"} · {formatDateTime(request.created_at)}</div>
                      {admin && request.status === "pending" ? (
                        <form action={decideIntegrationRequestAction} className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button>
                          <button className="btn btn-sm" name="decision" value="rejected" type="submit">Decline</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <Empty icon="link" title="No requests yet" message="Staff requests appear here for administrator review." />}
        </Card>
      ) : null}

      {tab === "webhooks" && admin ? (
        <div className="stack">
          <Card>
            <CardHeader title="Create a webhook" subtitle="Send selected Schoolink events to an approved HTTPS endpoint." />
            <WebhookCreateForm />
          </Card>
          <Card>
            <CardHeader title="Webhook subscriptions" subtitle={`${webhooks.length} subscription${webhooks.length === 1 ? "" : "s"} · ${activeHooks} active`} />
            {webhooks.length ? (
              <div className="list">
                {webhooks.map((hook) => {
                  const meta = parseMeta<WebhookMeta>(hook.meta, {});
                  return (
                    <div key={hook.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="link" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 7 }}>
                          <Link href={`/integrations/webhooks/${hook.id}`} className="title" style={{ color: "var(--text)" }}>{hook.title}</Link>
                          <Badge tone={hook.status === "active" ? "green" : "amber"}>{hook.status}</Badge>
                        </div>
                        <div className="sub" style={{ overflowWrap: "anywhere" }}>{meta.url || hook.subtitle}</div>
                        <div className="tiny muted">{(meta.events || []).length} events · secret stored as hash · {meta.last_delivery_at ? `last ${formatDateTime(meta.last_delivery_at)}` : "no deliveries yet"}</div>
                        {parseMeta<Record<string, unknown>>(hook.meta, {}).review_note ? <div className="tiny muted">Review: {String(parseMeta<Record<string, unknown>>(hook.meta, {}).review_note)}</div> : null}
                        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                          <Link className="btn btn-sm" href={`/integrations/webhooks/${hook.id}`}>Open</Link>
                          <form action={toggleWebhookAction}>
                            <input type="hidden" name="webhook_id" value={hook.id} />
                            <button className="btn btn-sm" type="submit">{hook.status === "active" ? "Pause" : "Resume"}</button>
                          </form>
                          <form action={deleteWebhookAction}>
                            <input type="hidden" name="webhook_id" value={hook.id} />
                            <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete</button>
                          </form>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="link" title="No webhooks" message="Create a webhook to start a delivery log." />}
          </Card>
          <Card>
            <CardHeader title="Recent deliveries" subtitle="The last 20 delivery attempts across your school." />
            {deliveries.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Event</th><th>Result</th><th>Detail</th><th>When</th></tr></thead>
                  <tbody>
                    {deliveries.map((delivery) => (
                      <tr key={delivery.id}>
                        <td className="small">{delivery.subtitle || "event"}</td>
                        <td><Badge tone={delivery.status === "success" ? "green" : "red"}>{delivery.status}</Badge></td>
                        <td className="small">{delivery.body || "—"}</td>
                        <td className="small">{formatDateTime(delivery.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No delivery attempts yet. Open a webhook and send a test event.</p></div>}
          </Card>
        </div>
      ) : null}

      {tab === "keys" && admin ? (
        <div className="stack">
          <Card>
            <CardHeader title="Create an API key" subtitle="Scoped read-only access for approved school systems." />
            <ApiKeyCreateForm />
          </Card>
          <Card>
            <CardHeader title="API keys" subtitle={`${keys.length} key${keys.length === 1 ? "" : "s"} · ${activeKeys} active`} />
            {keys.length ? (
              <div className="list">
                {keys.map((key) => {
                  const meta = parseMeta<ApiKeyMeta>(key.meta, {});
                  return (
                    <div key={key.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="lock" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 7 }}>
                          <span className="title">{key.title}</span>
                          <Badge tone={key.status === "active" ? "green" : "red"}>{key.status}</Badge>
                        </div>
                        <div className="sub"><code>{key.subtitle || "Hashed key"}</code> · {(meta.scopes || []).join(", ") || "no scopes"}</div>
                        <div className="tiny muted">Created {formatDateTime(key.created_at)}{meta.last_used_at ? ` · last used ${formatDateTime(meta.last_used_at)}` : " · never used"}</div>
                        {parseMeta<Record<string, unknown>>(key.meta, {}).review_note ? <div className="tiny muted">Review: {String(parseMeta<Record<string, unknown>>(key.meta, {}).review_note)}</div> : null}
                        {key.status === "active" ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit label and scopes</summary>
                            <form action={saveApiKeyDetailsAction} className="stack-sm" style={{ marginTop: 6 }}>
                              <input type="hidden" name="key_id" value={key.id} />
                              <input name="label" defaultValue={key.title} aria-label="API key label" required maxLength={120} />
                              <div className="grid grid-2" style={{ gap: 6 }}>
                                {API_SCOPES.map((scope) => (
                                  <label className="check" key={scope.key}>
                                    <input type="checkbox" name="scopes" value={scope.key} defaultChecked={(meta.scopes || []).includes(scope.key)} /> {scope.label}
                                  </label>
                                ))}
                              </div>
                              <button className="btn btn-sm" type="submit">Save key details</button>
                            </form>
                            <form action={reviewApiKeyAction} className="stack-sm" style={{ marginTop: 8 }}>
                              <input type="hidden" name="key_id" value={key.id} />
                              <input name="review_note" placeholder="Review note" aria-label="API key review note" required maxLength={1200} />
                              <button className="btn btn-sm" type="submit">Record review</button>
                            </form>
                          </details>
                        ) : null}
                        {key.status === "active" ? (
                          <form action={revokeApiKeyAction} style={{ marginTop: 8 }}>
                            <input type="hidden" name="key_id" value={key.id} />
                            <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Revoke</button>
                          </form>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="lock" title="No API keys" message="Create a scoped key for an approved system." />}
          </Card>
          <Card>
            <CardHeader title="Verify a key" subtitle="Use the status endpoint from a server, never from a browser." />
            <div className="card-body small">
              <p style={{ marginTop: 0 }}>Send <code>Authorization: Bearer &lt;key&gt;</code> to <code>/api/integrations/status</code>. The route hashes the key, checks the school, updates last-used time, and returns the school integration summary.</p>
              <p className="tiny muted" style={{ marginBottom: 0 }}>Keys are read-only. They cannot create, edit or delete school records.</p>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "sync" && admin ? (
        <div className="stack">
          <Card>
            <CardHeader title="Run a sync check" subtitle="Check local school data and record the result. This does not call an external provider." />
            <form action={runSyncCheckAction} className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
              <Field label="Integration" htmlFor="sync-provider">
                <select id="sync-provider" name="provider" defaultValue="calendar">
                  {INTEGRATION_PROVIDERS.map((provider) => <option key={provider.key} value={provider.key}>{provider.name}</option>)}
                </select>
              </Field>
              <button className="btn btn-primary" type="submit"><Icon name="refresh" /> Run check</button>
            </form>
          </Card>
          <Card>
            <CardHeader title="Sync history" subtitle="The last 30 checks for your school." />
            {syncLogs.length ? (
              <div className="table-wrap">
                <table className="data">
                                        <thead><tr><th>Integration</th><th>Result</th><th>Summary</th><th>When</th><th></th></tr></thead>
                  <tbody>
                    {syncLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="small"><Link href={`/integrations/sync/${log.id}`}>{log.title}</Link></td>
                        <td><Badge tone={log.status === "success" ? "green" : log.status === "reviewed" ? "blue" : "red"}>{log.status}</Badge></td>
                        <td className="small">{log.body || "—"}</td>
                        <td className="small">{formatDateTime(log.created_at)}</td>
                        <td><Link className="btn btn-sm btn-ghost" href={`/integrations/sync/${log.id}`}>Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No sync checks yet.</p></div>}
          </Card>
          <Card>
            <CardHeader title="Webhook event catalogue" subtitle="Events a subscription can select." />
            <div className="card-body pill-row">
              {WEBHOOK_EVENTS.map((event) => <Badge key={event.key}>{event.label}</Badge>)}
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
