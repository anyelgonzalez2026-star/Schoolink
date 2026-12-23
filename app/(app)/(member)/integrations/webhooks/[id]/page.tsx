import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { WEBHOOK_EVENTS, isIntegrationAdmin, parseMeta, type WebhookMeta } from "@/lib/integrations";
import { deleteWebhookAction, testWebhookAction, toggleWebhookAction, updateWebhookAction } from "@/app/actions/integrations";
import { notifyWebhookFailuresAction, saveWebhookReviewAction } from "@/app/actions/integrations-extra2";
import { Alert, Badge, Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Webhook" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

export default async function WebhookDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tested?: string; saved?: string; error?: string; reviewed?: string; notified?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  if (!user.school_id || !isIntegrationAdmin(user.role)) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Developer integrations" title="Webhook" subtitle="Only school administrators can manage webhooks." />
        <Card><Empty icon="lock" title="Administrator access required" message="Ask a school administrator or IT administrator for access." /></Card>
      </div>
    );
  }
  const webhook = await one<RecordRow>(
    "SELECT * FROM records WHERE id = ? AND app = 'webhook' AND school_id = ?", id, user.school_id
  );
  if (!webhook) notFound();
  const meta = parseMeta<WebhookMeta>(webhook.meta, {});
  const deliveries = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'webhook_delivery' AND school_id = ? AND title = ? ORDER BY created_at DESC LIMIT 50",
    user.school_id, webhook.id
  );
  const history = await all<{ id: string; action: string; meta: string | null; created_at: string; actor_name: string | null }>(
    `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name
     FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'webhook.%'
     ORDER BY a.created_at DESC LIMIT 25`,
    user.school_id, webhook.id
  );

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Developer integrations"
        title={webhook.title}
        subtitle="Delivery endpoint, event selection and recent attempts."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/integrations?tab=webhooks"><Icon name="arrowLeft" /> Webhooks</Link><a className="btn btn-sm" href="/api/integrations/export?type=webhooks"><Icon name="download" /> CSV</a></div>}
      />
      {query.tested === "success" ? <div className="mb-2"><Alert tone="success">Test event delivered. The endpoint returned a success status.</Alert></div> : null}
      {query.tested === "failed" ? <div className="mb-2"><Alert tone="danger">Test delivery failed. Check the delivery log for the exact result.</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Webhook updated.</Alert></div> : null}
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.reviewed ? <div className="mb-2"><Alert tone="success">Webhook review recorded.</Alert></div> : null}
      {query.notified ? <div className="mb-2"><Alert tone="success">Administrators received an in-app failure notice.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Endpoint"
              subtitle={meta.url || webhook.subtitle || "No URL"}
              action={<Badge tone={webhook.status === "active" ? "green" : "amber"}>{webhook.status}</Badge>}
            />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Secret</span><code>stored as hash</code></div>
              <div className="row-between small"><span>Events</span><strong>{(meta.events || []).length}</strong></div>
              <div className="row-between small"><span>Last delivery</span><strong>{meta.last_delivery_at ? formatDateTime(meta.last_delivery_at) : "Never"}</strong></div>
              <div className="row-between small"><span>Last result</span><Badge tone={meta.last_status === "success" ? "green" : meta.last_status === "failed" ? "red" : "default"}>{meta.last_status || "none"}</Badge></div>
              <div className="row-between small"><span>Failures since last success</span><strong>{meta.failure_count || 0}</strong></div>
              <div className="row-between small"><span>Last notice</span><strong>{String(parseMeta<Record<string, unknown>>(webhook.meta, {}).notified_at || "Never")}</strong></div>
              {parseMeta<Record<string, unknown>>(webhook.meta, {}).review_note ? <div className="small"><strong>Review:</strong> {String(parseMeta<Record<string, unknown>>(webhook.meta, {}).review_note)}</div> : null}
              <div className="pill-row" style={{ marginTop: 4 }}>
                {(meta.events || []).map((event) => <Badge key={event}>{event}</Badge>)}
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Delivery log" subtitle={`${deliveries.length} recent attempt${deliveries.length === 1 ? "" : "s"}.`} />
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
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No deliveries yet. Send a test event to check the endpoint.</p></div>}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Actions" subtitle="Changes are audited and take effect immediately." />
            <div className="card-body stack-sm">
              <form action={testWebhookAction}>
                <input type="hidden" name="webhook_id" value={webhook.id} />
                <button className="btn btn-primary btn-block" type="submit"><Icon name="send" /> Send test event</button>
              </form>
              <form action={toggleWebhookAction}>
                <input type="hidden" name="webhook_id" value={webhook.id} />
                <button className="btn btn-block" type="submit">{webhook.status === "active" ? "Pause deliveries" : "Resume deliveries"}</button>
              </form>
              <form action={deleteWebhookAction}>
                <input type="hidden" name="webhook_id" value={webhook.id} />
                <button className="btn btn-danger btn-block" type="submit"><Icon name="trash" /> Delete webhook</button>
              </form>
            </div>
          </Card>

          <Card>
            <CardHeader title="Review and notify" subtitle="Record a review or tell administrators about failed deliveries." />
            <div className="card-body stack-sm">
              <form action={saveWebhookReviewAction} className="stack-sm">
                <input type="hidden" name="webhook_id" value={webhook.id} />
                <div className="field">
                  <label htmlFor="webhook-review-note">Review note</label>
                  <textarea id="webhook-review-note" name="review_note" rows={3} required maxLength={1200} placeholder="What did you check about this endpoint?" />
                </div>
                <button className="btn btn-sm" type="submit"><Icon name="check" /> Record review</button>
              </form>
              <form action={notifyWebhookFailuresAction}>
                <input type="hidden" name="webhook_id" value={webhook.id} />
                <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify administrators of failures</button>
              </form>
            </div>
          </Card>

          <Card>
            <CardHeader title="Webhook history" subtitle="Audit entries for this subscription." />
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
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No webhook audit entries yet.</p></div>}
          </Card>

          <Card>
            <CardHeader title="Edit subscription" subtitle="Change the endpoint or event selection. The secret stays the same." />
            <form action={updateWebhookAction} className="card-body stack-sm">
              <input type="hidden" name="webhook_id" value={webhook.id} />
              <div className="field">
                <label htmlFor="edit-hook-name">Name</label>
                <input id="edit-hook-name" name="name" defaultValue={webhook.title} required maxLength={120} />
              </div>
              <div className="field">
                <label htmlFor="edit-hook-url">HTTPS endpoint</label>
                <input id="edit-hook-url" name="url" type="url" defaultValue={meta.url || webhook.subtitle || ""} required />
              </div>
              <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="small strong" style={{ marginBottom: 6 }}>Events</legend>
                <div className="grid grid-2" style={{ gap: 6 }}>
                  {WEBHOOK_EVENTS.map((event) => (
                    <label className="check" key={event.key}>
                      <input type="checkbox" name="events" value={event.key} defaultChecked={(meta.events || []).includes(event.key)} /> {event.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save subscription</button>
            </form>
          </Card>

          <Card>
            <CardHeader title="Receiver checklist" />
            <div className="card-body small stack-sm">
              <p style={{ margin: 0 }}>Accept only HTTPS POST requests from Schoolink.</p>
              <p style={{ margin: 0 }}>Read the <code>X-Schoolink-Event</code> header and the JSON <code>event</code> field.</p>
              <p style={{ margin: 0 }}>Return a 2xx status quickly. A non-2xx response is recorded as a failed delivery.</p>
              <p className="tiny muted" style={{ margin: 0 }}>The full secret is shown only once at creation. Store it in the receiving system and compare it out of band.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
