import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  CONNECTOR_CADENCES,
  CONNECTOR_SCOPES,
  CONNECTOR_STATUSES,
  CONNECTOR_TOPICS,
  connectorLabels,
  connectorScopes,
  connectorShared,
  connectorTopic,
  isConnectorAdmin,
  parseConnectorMeta,
  type ConnectorRow,
} from "@/lib/integration-connectors";
import {
  createConnectorAction,
  editConnectorAction,
  notifyConnectorAction,
  organizeConnectorAction,
  reviewConnectorAction,
  shareConnectorAction,
} from "@/app/actions/integrations-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Connector workspaces" };

type AuditRow = { id: string; action: string; actor_name: string | null; created_at: string; meta: string | null };

function tone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (status === "active" || status === "approved") return "green";
  if (status === "paused" || status === "draft") return "amber";
  if (status === "archived") return "default";
  return "blue";
}

function ScopeChecks({ selected }: { selected: string[] }) {
  return (
    <div className="grid grid-2" style={{ gap: 6 }}>
      {CONNECTOR_SCOPES.map((scope) => (
        <label className="check" key={scope.key}>
          <input type="checkbox" name="scopes" value={scope.key} defaultChecked={selected.includes(scope.key)} /> {scope.label}
        </label>
      ))}
    </div>
  );
}

function ConnectorFields({ topic, meta, name, body }: { topic: string; meta: ReturnType<typeof parseConnectorMeta>; name?: string; body?: string | null }) {
  return (
    <>
      <input type="hidden" name="topic" value={topic} />
      <div className="form-grid">
        <Field label="Connector name" htmlFor="connector-name" required>
          <input id="connector-name" name="name" defaultValue={name || ""} required maxLength={160} placeholder="e.g. District Google tenant" />
        </Field>
        <Field label="Account or endpoint" htmlFor="connector-account" hint="Optional HTTPS endpoint or tenant name. No credential goes here.">
          <input id="connector-account" name="account" defaultValue={meta.account || ""} maxLength={200} />
        </Field>
        <Field label="Sync cadence" htmlFor="connector-cadence">
          <select id="connector-cadence" name="cadence" defaultValue={meta.cadence || "manual"}>
            {CONNECTOR_CADENCES.map((cadence) => <option key={cadence} value={cadence}>{cadence}</option>)}
          </select>
        </Field>
        <Field label="Secret reference" htmlFor="connector-secret" hint="A name only. Schoolink never stores or shows the secret value.">
          <input id="connector-secret" name="secret_ref" defaultValue={meta.secret_ref || ""} maxLength={80} placeholder="e.g. district-vault/google" />
        </Field>
      </div>
      <Field label="Approved scopes" htmlFor="connector-scopes" hint="Only these scopes are stored for this connector.">
        <div id="connector-scopes"><ScopeChecks selected={connectorScopes(meta)} /></div>
      </Field>
      <Field label="Notes" htmlFor="connector-notes">
        <textarea id="connector-notes" name="notes" rows={3} maxLength={3000} defaultValue={body || ""} />
      </Field>
    </>
  );
}

export default async function ConnectorWorkspacePage({ searchParams }: {
  searchParams: Promise<{ topic?: string; q?: string; status?: string; pinned?: string; record?: string; error?: string; created?: string; saved?: string; organized?: string; shared?: string; notified?: string; reviewed?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  if (!isConnectorAdmin(user.role)) redirect("/dashboard");
  const params = await searchParams;
  const requested = connectorTopic(params.topic || "");
  const activeTopic = requested || CONNECTOR_TOPICS[0];
  const q = (params.q || "").trim().toLowerCase();
  const statusFilter = CONNECTOR_STATUSES.includes((params.status || "") as (typeof CONNECTOR_STATUSES)[number]) ? params.status : "";
  const pinnedOnly = params.pinned === "1";

  const rows = await all<ConnectorRow & { owner_name: string }>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'integration_connector' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`,
    user.school_id
  );
  const staff = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    user.school_id
  );
  const selected = params.record ? rows.find((row) => row.id === params.record) : undefined;
  const selectedMeta = selected ? parseConnectorMeta(selected.meta) : {};
  const history = selected
    ? await all<AuditRow>(
        `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_id WHERE a.school_id = ? AND a.target = ? ORDER BY a.created_at DESC LIMIT 20`,
        user.school_id, selected.id
      )
    : [];

  const visible = rows.filter((row) => {
    const meta = parseConnectorMeta(row.meta);
    if (params.topic && meta.topic !== activeTopic.key) return false;
    if (!params.topic && meta.topic !== activeTopic.key) return false;
    if (statusFilter && row.status !== statusFilter) return false;
    if (pinnedOnly && meta.pinned !== true) return false;
    if (!q) return true;
    const scopesText = connectorScopes(meta).join(" ");
    return `${row.title} ${row.subtitle || ""} ${row.body || ""} ${scopesText} ${connectorLabels(meta).join(" ")}`.toLowerCase().includes(q);
  });
  const selectedTopic = selected ? connectorTopic(selectedMeta.topic) || activeTopic : activeTopic;
  const canEdit = selectedTopic.canEdit;
  const canReview = selectedTopic.canReview;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School connections"
        title="Connector workspaces"
        subtitle="Store each integration connector, its approved scopes and its review history. External providers are never called from this page; a connector with no configured credential stays blocked."
        actions={<Link className="btn btn-sm" href="/integrations"><Icon name="arrowLeft" /> Integrations</Link>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.created ? <div className="mb-2"><Alert tone="success">Connector created as a draft.</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Connector details saved.</Alert></div> : null}
      {params.organized ? <div className="mb-2"><Alert tone="success">Connector organization updated.</Alert></div> : null}
      {params.shared ? <div className="mb-2"><Alert tone="success">Connector shared and the staff member was notified.</Alert></div> : null}
      {params.notified ? <div className="mb-2"><Alert tone="success">Staff were notified in-app.</Alert></div> : null}
      {params.reviewed ? <div className="mb-2"><Alert tone="success">Review recorded.</Alert></div> : null}

      <div className="pill-row mb-2">
        {CONNECTOR_TOPICS.map((topic) => (
          <Link key={topic.key} className={`btn btn-sm ${topic.key === activeTopic.key ? "btn-primary" : ""}`} href={`/integrations/connectors?topic=${topic.key}`}>
            {topic.label}
          </Link>
        ))}
      </div>

      <Card className="mb-2">
        <CardHeader title={`${activeTopic.label} connectors`} subtitle={activeTopic.description} />
        <div className="card-body stack-sm">
          <p className="small muted" style={{ margin: 0 }}>
            {visible.length} connector{visible.length === 1 ? "" : "s"} shown. Secrets are never accepted or stored here. Honest provider state: <code>provider not configured</code> until the district adds credentials outside Schoolink.
          </p>
          <form method="get" action="/integrations/connectors" className="row wrap" style={{ gap: 6 }}>
            <input type="hidden" name="topic" value={activeTopic.key} />
            <input name="q" defaultValue={params.q || ""} placeholder="Search connectors, scopes or labels" aria-label="Search connectors" style={{ maxWidth: 260 }} />
            <select name="status" defaultValue={statusFilter} aria-label="Filter by status" style={{ maxWidth: 150 }}>
              <option value="">Any status</option>
              {CONNECTOR_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
            </select>
            <label className="check tiny"><input type="checkbox" name="pinned" value="1" defaultChecked={pinnedOnly} /> Pinned only</label>
            <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
            <a className="btn btn-sm" href={`/api/integrations/connectors/export?topic=${activeTopic.key}`}><Icon name="download" /> CSV</a>
          </form>
        </div>
      </Card>

      {params.record && selected ? (
        <Card className="mb-2">
          <CardHeader
            title={selected.title}
            subtitle={`${selectedTopic.label} · ${selected.status} · owner ${selected.owner_name}`}
            action={<Link className="btn btn-sm" href={`/integrations/connectors?topic=${activeTopic.key}`}>Close</Link>}
          />
          <div className="card-body stack">
            <div className="row wrap" style={{ gap: 8 }}>
              <Badge tone={tone(selected.status)}>{selected.status}</Badge>
              {selectedMeta.pinned ? <Badge tone="blue">pinned</Badge> : null}
              {selectedMeta.review ? <Badge tone={selectedMeta.review.status === "approved" ? "green" : "amber"}>review {selectedMeta.review.status.replace("_", " ")}</Badge> : null}
              {connectorLabels(selectedMeta).map((label) => <Badge key={label}>{label}</Badge>)}
            </div>
            <div className="small muted">
              {selected.subtitle ? <div>Endpoint or account: <code>{selected.subtitle}</code></div> : null}
              <div>Scopes: {connectorScopes(selectedMeta).join(", ") || "none"}</div>
              <div>Cadence: {selectedMeta.cadence || "manual"}{selectedMeta.secret_ref ? ` · secret reference ${selectedMeta.secret_ref}` : " · no secret reference"}</div>
              <div>Shared with {connectorShared(selectedMeta).length} staff member{connectorShared(selectedMeta).length === 1 ? "" : "s"}{selectedMeta.notified_at ? ` · notified ${formatDateTime(selectedMeta.notified_at)}` : ""}</div>
              {selected.body ? <p style={{ margin: "6px 0 0" }}>{selected.body}</p> : null}
            </div>
            {selectedMeta.review ? <div className="alert alert-info tiny">Review by {selectedMeta.review.by_name}: {selectedMeta.review.note}</div> : null}

            {canEdit ? (
              <details>
                <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit connector</summary>
                <form action={editConnectorAction} className="stack-sm" style={{ marginTop: 8 }}>
                  <input type="hidden" name="connector_id" value={selected.id} />
                  <ConnectorFields topic={selectedTopic.key} meta={selectedMeta} name={selected.title} body={selected.body} />
                  <button className="btn btn-sm btn-primary" type="submit">Save connector</button>
                </form>
              </details>
            ) : null}

            <div className="grid grid-2" style={{ gap: 12 }}>
              <form action={organizeConnectorAction} className="stack-sm">
                <input type="hidden" name="connector_id" value={selected.id} />
                <Field label="Organize" htmlFor="connector-labels" hint="Pin and label this connector.">
                  <input id="connector-labels" name="labels" defaultValue={connectorLabels(selectedMeta).join(", ")} maxLength={300} placeholder="e.g. district, reviewed" />
                </Field>
                <label className="check tiny"><input type="checkbox" name="pinned" defaultChecked={selectedMeta.pinned === true} /> Pin connector</label>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button className="btn btn-sm" type="submit" name="mode" value="update">Save organization</button>
                  {selected.status === "archived"
                    ? <button className="btn btn-sm" type="submit" name="mode" value="restore">Restore</button>
                    : <button className="btn btn-sm btn-danger" type="submit" name="mode" value="archive">Archive</button>}
                </div>
              </form>

              <form action={shareConnectorAction} className="stack-sm">
                <input type="hidden" name="connector_id" value={selected.id} />
                <Field label="Share with staff" htmlFor="connector-target" required>
                  <select id="connector-target" name="target_user_id" required defaultValue="">
                    <option value="" disabled>Choose staff</option>
                    {staff.filter((member) => member.id !== user.id).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                  </select>
                </Field>
                <button className="btn btn-sm" type="submit"><Icon name="share" /> Share and notify</button>
              </form>
            </div>

            <div className="row wrap" style={{ gap: 8 }}>
              <form action={notifyConnectorAction}>
                <input type="hidden" name="connector_id" value={selected.id} />
                <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify staff</button>
              </form>
              {canReview ? (
                <form action={reviewConnectorAction} className="row wrap" style={{ gap: 6 }}>
                  <input type="hidden" name="connector_id" value={selected.id} />
                  <input name="review_note" placeholder="Review note" aria-label="Review note" required maxLength={1200} />
                  <select name="decision" aria-label="Review decision" defaultValue="approved">
                    <option value="approved">Approve</option>
                    <option value="changes_requested">Request changes</option>
                  </select>
                  <button className="btn btn-sm" type="submit">Record review</button>
                </form>
              ) : null}
            </div>

            <div>
              <h3 className="small" style={{ marginBottom: 6 }}>History</h3>
              {history.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Action</th><th>Actor</th><th>When</th></tr></thead>
                    <tbody>
                      {history.map((entry) => (
                        <tr key={entry.id}><td className="small">{entry.action}</td><td className="small">{entry.actor_name || "System"}</td><td className="small">{formatDateTime(entry.created_at)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="small muted" style={{ margin: 0 }}>No audit entries yet.</p>}
            </div>
          </div>
        </Card>
      ) : null}

      <div className="grid grid-auto mb-2">
        {visible.map((row) => {
          const meta = parseConnectorMeta(row.meta);
          return (
            <Card key={row.id}>
              <div className="card-body stack-sm">
                <div className="row-between" style={{ alignItems: "flex-start" }}>
                  <h3 style={{ fontSize: 15, margin: 0 }}>{row.title}</h3>
                  <Badge tone={tone(row.status)}>{row.status}</Badge>
                </div>
                <div className="tiny muted">{row.subtitle || "No endpoint stored"} · {meta.cadence || "manual"}</div>
                {meta.review ? <div className="tiny muted">Review: {meta.review.status.replace("_", " ")}</div> : null}
                {meta.pinned ? <div className="tiny muted">Pinned{connectorLabels(meta).length ? ` · ${connectorLabels(meta).join(", ")}` : ""}</div> : null}
                <div className="row-between">
                  <span className="tiny muted">Updated {formatDateTime(row.updated_at)}</span>
                  <Link className="btn btn-sm" href={`/integrations/connectors?topic=${activeTopic.key}&record=${row.id}`}>Open</Link>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
      {!visible.length ? <Card><Empty icon="link" title="No connectors yet" message="Create a connector record to store scopes and a review trail. No provider is contacted." /></Card> : null}

      <Card className="mt-2">
        <CardHeader title={`Create a ${activeTopic.label.toLowerCase()} connector`} subtitle="A stored connector is not a live connection. Add the credential outside Schoolink and record an honest state." />
        <form action={createConnectorAction} className="card-body stack-sm">
          <ConnectorFields topic={activeTopic.key} meta={{}} />
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create connector</button>
            <span className="tiny muted">Administrator access confirmed for {user.school_name || "your school"}.</span>
          </div>
        </form>
      </Card>

      <Card className="mt-2">
        <CardHeader title="Provider limits" subtitle="What this workspace does not do" />
        <div className="card-body small stack-sm">
          <p style={{ margin: 0 }}>Google and Microsoft connectors need a district OAuth client. No OAuth flow starts here, and no token is created.</p>
          <p style={{ margin: 0 }}>A calendar connector records the feed endpoint only. The school ICS feed already exists; this page does not poll a remote calendar.</p>
          <p style={{ margin: 0 }}>Developer secrets are issued as hashes on the API keys tab. A connector record stores a reference name only.</p>
        </div>
      </Card>
    </div>
  );
}
