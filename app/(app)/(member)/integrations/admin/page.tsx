import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { isIntegrationAdmin, parseMeta } from "@/lib/integrations";
import {
  notifyIntegrationPolicyAction,
  reviewIntegrationPolicyAction,
  saveIntegrationPolicyAction,
  shareIntegrationPolicyAction,
} from "@/app/actions/integrations-extra2";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Integration administration" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

const CADENCES = ["weekly", "monthly", "quarterly", "annual"];

export default async function IntegrationAdministrationPage({ searchParams }: {
  searchParams: Promise<{ saved?: string; shared?: string; notified?: string; reviewed?: string; archived?: string; q?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  if (!user.school_id || !isIntegrationAdmin(user.role)) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="School connections" title="Integration administration" subtitle="Only school administrators can manage the integration policy." />
        <Card><Empty icon="lock" title="Administrator access required" message="Ask a school administrator or IT administrator for access." /></Card>
      </div>
    );
  }
  const q = (params.q || "").toLowerCase();
  const policies = await all<RecordRow>(
    "SELECT * FROM records WHERE app = 'integration_policy' AND school_id = ? ORDER BY created_at DESC",
    user.school_id
  );
  const policy = policies.find((row) => row.status !== "archived");
  const policyMeta = parseMeta<Record<string, unknown>>(policy?.meta, {});
  const reviews = Array.isArray(policyMeta.reviews) ? (policyMeta.reviews as Array<{ note?: string; by_name?: string; at?: string }>) : [];
  const sharedWith = Array.isArray(policyMeta.shared_with) ? (policyMeta.shared_with as string[]) : [];
  const staff = await all<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    user.school_id
  );
  const staffById = new Map(staff.map((member) => [member.id, member]));
  const history = policy
    ? await all<{ id: string; action: string; meta: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'integration_policy.%'
       ORDER BY a.created_at DESC LIMIT 25`,
      user.school_id, policy.id
    )
    : [];
  const integrationCount = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM records WHERE app = 'integration' AND school_id = ? AND status = 'connected'",
    user.school_id
  );
  const webhookCount = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM records WHERE app = 'webhook' AND school_id = ? AND status = 'active'",
    user.school_id
  );
  const keyCount = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM records WHERE app = 'api_key' AND school_id = ? AND status = 'active'",
    user.school_id
  );
  const missingReviews = reviews.length === 0;
  const filteredPolicies = q
    ? policies.filter((row) => `${row.title} ${row.body || ""}`.toLowerCase().includes(q))
    : policies;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School connections"
        title="Integration administration"
        subtitle="One school policy for who owns integrations, how often they are reviewed, and what staff can see."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/integrations"><Icon name="arrowLeft" /> Integrations</Link><a className="btn btn-sm" href="/api/integrations/export?type=admin"><Icon name="download" /> Policy CSV</a></div>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Integration policy {params.saved === "created" ? "created" : "updated"}.</Alert></div> : null}
      {params.shared ? <div className="mb-2"><Alert tone="success">Policy shared with the selected staff member.</Alert></div> : null}
      {params.notified ? <div className="mb-2"><Alert tone="success">Active staff received an in-app policy notice.</Alert></div> : null}
      {params.reviewed ? <div className="mb-2"><Alert tone="success">Policy review recorded.</Alert></div> : null}

      <div className="grid grid-3 mb-3">
        <Card className="card-pad"><div className="stat-label">Connected integrations</div><div className="stat-value">{integrationCount?.n || 0}</div><div className="stat-hint">Enabled for this school</div></Card>
        <Card className="card-pad"><div className="stat-label">Active webhooks</div><div className="stat-value">{webhookCount?.n || 0}</div><div className="stat-hint">Delivery subscriptions</div></Card>
        <Card className="card-pad"><div className="stat-label">Active API keys</div><div className="stat-value">{keyCount?.n || 0}</div><div className="stat-hint">Scoped read-only access</div></Card>
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title={policy ? "Edit policy" : "Create policy"} subtitle="Stored on one school record; every save writes an audit entry." action={policy ? <Badge tone={policy.status === "active" ? "green" : "amber"}>{policy.status}</Badge> : null} />
            <form action={saveIntegrationPolicyAction} className="card-body stack-sm">
              <div className="form-grid">
                <Field label="Policy title" htmlFor="policy-title" required>
                  <input id="policy-title" name="title" defaultValue={policy?.title || "School integration policy"} required maxLength={160} />
                </Field>
                <Field label="Policy owner" htmlFor="policy-owner">
                  <select id="policy-owner" name="owner_id" defaultValue={String(policyMeta.owner_id || "")}>
                    <option value="">No named owner</option>
                    {staff.map((member) => <option key={member.id} value={member.id}>{member.name} — {member.role}</option>)}
                  </select>
                </Field>
                <Field label="Review cadence" htmlFor="policy-cadence" required>
                  <select id="policy-cadence" name="review_cadence" defaultValue={String(policyMeta.review_cadence || "quarterly")} required>
                    {CADENCES.map((cadence) => <option key={cadence} value={cadence}>{cadence}</option>)}
                  </select>
                </Field>
                <Field label="Policy status" htmlFor="policy-status">
                  <select id="policy-status" name="status" defaultValue={policy?.status === "paused" ? "paused" : "active"}>
                    <option value="active">Active</option>
                    <option value="paused">Paused</option>
                  </select>
                </Field>
              </div>
              <Field label="Policy notes" htmlFor="policy-notes" hint="What is approved, who reviews it, and how staff request a change.">
                <textarea id="policy-notes" name="notes" rows={5} defaultValue={policy?.body || ""} maxLength={3000} placeholder="Example: Only the IT administrator approves new connections. Review all active keys each quarter." />
              </Field>
              <button className="btn btn-primary" type="submit"><Icon name="save" /> {policy ? "Save policy" : "Create policy"}</button>
            </form>
          </Card>

          {policy ? (
            <>
              <Card>
                <CardHeader title="Share and notify" subtitle="Sharing is in-app only and names the recipient." />
                <div className="card-body stack-sm">
                  <form action={shareIntegrationPolicyAction} className="row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
                    <input type="hidden" name="policy_id" value={policy.id} />
                    <Field label="Share with staff" htmlFor="policy-share-user">
                      <select id="policy-share-user" name="target_user_id" required defaultValue="">
                        <option value="" disabled>Choose a staff member</option>
                        {staff.map((member) => <option key={member.id} value={member.id}>{member.name} — {member.role}</option>)}
                      </select>
                    </Field>
                    <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                  </form>
                  <form action={notifyIntegrationPolicyAction}>
                    <input type="hidden" name="policy_id" value={policy.id} />
                    <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify all active staff</button>
                  </form>
                  <div className="small muted">Shared with: {sharedWith.length ? sharedWith.map((id) => staffById.get(id)?.name || "Staff member").join(", ") : "No one yet"}{policyMeta.notified_at ? ` · last notice ${formatDateTime(String(policyMeta.notified_at))}` : ""}</div>
                </div>
              </Card>

              <Card>
                <CardHeader title="Review record" subtitle="A review note is stored with the reviewer and time." action={<Badge tone={missingReviews ? "amber" : "green"}>{reviews.length} review{reviews.length === 1 ? "" : "s"}</Badge>} />
                <form action={reviewIntegrationPolicyAction} className="card-body stack-sm">
                  <input type="hidden" name="policy_id" value={policy.id} />
                  <Field label="Review note" htmlFor="policy-review-note" required>
                    <textarea id="policy-review-note" name="review_note" rows={3} required maxLength={1200} placeholder="What was checked and what changed?" />
                  </Field>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Record review</button>
                </form>
                {reviews.length ? (
                  <div className="list">
                    {reviews.slice().reverse().map((review, index) => (
                      <div key={index} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="checkCircle" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="title">{review.note || "Review recorded"}</div>
                          <div className="tiny muted">{review.by_name || "Administrator"} · {review.at ? formatDateTime(review.at) : ""}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No policy review recorded yet.</p></div>}
              </Card>
            </>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Policy list" subtitle={`${filteredPolicies.length} record${filteredPolicies.length === 1 ? "" : "s"}`} />
            <form action="/integrations/admin" method="get" className="card-body row wrap" style={{ gap: 6 }}>
              <input name="q" defaultValue={params.q || ""} placeholder="Search policy" aria-label="Search integration policy" style={{ width: "100%", maxWidth: 180 }} />
              <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
            </form>
            {filteredPolicies.length ? (
              <div className="list">
                {filteredPolicies.map((row) => (
                  <div key={row.id} className="list-item">
                    <div className="list-icon"><Icon name="link" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{row.title}</div>
                      <div className="tiny muted">{row.status} · {parseMeta<Record<string, unknown>>(row.meta, {}).review_cadence as string || "no cadence"} · {formatDateTime(row.updated_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No policy matches the search.</p></div>}
          </Card>

          <Card>
            <CardHeader title="Policy history" subtitle="Recent policy actions from the school audit log." />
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
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>Policy changes will appear here.</p></div>}
          </Card>

          <Card>
            <CardHeader title="How this policy is used" />
            <div className="card-body small stack-sm">
              <p style={{ margin: 0 }}>The policy is an internal governance record. It does not grant access by itself.</p>
              <p style={{ margin: 0 }}>Consent, webhooks and API keys stay administrator-controlled on their own pages.</p>
              <p className="tiny muted" style={{ margin: 0 }}>No external provider is contacted from this page.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
