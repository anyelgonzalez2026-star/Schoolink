import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { cloudflareAgentConfigured } from "@/lib/cloudflare-agent";
import { isAgentAdmin, parseJson, type AgentModelMeta } from "@/lib/agents-extra";
import {
  notifyAgentRecordAction, reviewAgentRecordAction, saveAgentModelAction,
  setAgentModelStatusAction, shareAgentRecordAction, toggleAgentRecordPinAction,
} from "@/app/actions/agents-extra";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Agent models" };

type ModelRow = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  meta: string | null; created_at: string; updated_at: string;
};

const PROVIDERS = [
  { key: "cloudflare", label: "Cloudflare Workers AI" },
  { key: "local", label: "School-hosted local model" },
  { key: "school", label: "School-approved endpoint" },
  { key: "other", label: "Other approved provider" },
];

export default async function AgentModelsPage({ searchParams }: { searchParams: Promise<{ saved?: string; updated?: string; error?: string; q?: string }> }) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const admin = isAgentAdmin(user.role);
  const q = (params.q || "").toLowerCase();
  const models = (await all<ModelRow>(
    "SELECT * FROM records WHERE app = 'agent_model' AND school_id = ? ORDER BY created_at DESC", user.school_id
  )).filter((model) => !q || [model.title, model.body, model.subtitle].some((value) => String(value || "").toLowerCase().includes(q)));
  const targets = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent' AND id <> ? ORDER BY name",
    user.school_id, user.id
  );
  const histories = models.length ? await all<{ target: string; action: string; created_at: string }>(
    `SELECT target, action, created_at FROM audit_logs WHERE target IN (${models.map(() => "?").join(",")}) AND action LIKE 'agent.model.%' ORDER BY created_at DESC LIMIT 60`,
    ...models.map((model) => model.id)
  ) : [];
  const approved = models.filter((model) => model.status === "approved").length;
  const liveModel = process.env.CLOUDFLARE_AGENT_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  const cloudflare = cloudflareAgentConfigured();

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Models</span></div>
      <PageHeader
        eyebrow="Model governance"
        title="Agent model controls"
        subtitle="Record the model profiles your school approves. A profile is a governance record; it does not start or call a model by itself."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/agents/reports?type=models"><Icon name="download" /> CSV</a><Link className="btn btn-sm" href="/agents/safety"><Icon name="shield" /> Safety console</Link></div>}
      />
      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Model profile saved and audited.</div> : null}
      {params.updated ? <div className="alert alert-success mb-2">Model profile status updated.</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Model profile {params.saved}.</div> : null}
      <Card className="mb-2"><form method="get" action="/agents/models" className="card-body row wrap" style={{ gap: 6 }}><input name="q" defaultValue={params.q || ""} placeholder="Search model profiles" aria-label="Search model profiles" style={{ width: "100%", maxWidth: 240, minWidth: 0 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button></form></Card>

      <div className="grid grid-4 mb-3">
        <Stat label="Approved profiles" value={approved} hint={`${models.length} total`} icon="database" tone="green" />
        <Stat label="Live planner" value={cloudflare ? "Configured" : "Off"} hint="Cloudflare agent" icon="agents" tone={cloudflare ? "blue" : undefined} />
        <Stat label="Cloudflare model" value="Workers AI" hint={liveModel.split("/").slice(-1)[0]} icon="sparkles" tone="purple" />
        <Stat label="School scope" value="Isolated" hint="No cross-school profiles" icon="shield" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Approved model profiles" subtitle="These records describe policy and limits. They do not prove a provider is serving requests." />
            {models.length ? (
              <div className="list">
                {models.map((model) => {
                  const meta = parseJson<AgentModelMeta>(model.meta, {});
                  return (
                    <div key={model.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="database" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{model.title}</strong>
                          <Badge tone={model.status === "approved" ? "green" : "default"}>{model.status}</Badge>
                          <Badge>{PROVIDERS.find((p) => p.key === meta.provider)?.label || model.subtitle || meta.provider || "Provider"}</Badge>
                        </div>
                        <div className="small muted">{Number(meta.context_limit || 0).toLocaleString()} token context limit</div>
                        {model.body ? <p className="small muted" style={{ margin: "4px 0" }}>{model.body}</p> : null}
                        <div className="tiny muted">Updated {formatDateTime(model.updated_at)}{meta.approved_by ? " · approved by an administrator" : ""}</div>
                        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                          {admin ? <form action={toggleAgentRecordPinAction}><input type="hidden" name="record_type" value="model" /><input type="hidden" name="record_id" value={model.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {parseJson<{ pinned?: boolean }>(model.meta, {}).pinned ? "Unpin" : "Pin"}</button></form> : null}
                          {admin ? <form action={shareAgentRecordAction} className="row wrap" style={{ gap: 4, alignItems: "flex-end" }}><input type="hidden" name="record_type" value="model" /><input type="hidden" name="record_id" value={model.id} /><select name="target_user_id" required defaultValue="" aria-label="Share model profile"><option value="" disabled>Share with staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select><button className="btn btn-sm" type="submit">Share</button></form> : null}
                          {admin ? <form action={notifyAgentRecordAction}><input type="hidden" name="record_type" value="model" /><input type="hidden" name="record_id" value={model.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify staff</button></form> : null}
                          {admin ? <form action={reviewAgentRecordAction} className="row wrap" style={{ gap: 4 }}><input type="hidden" name="record_type" value="model" /><input type="hidden" name="record_id" value={model.id} /><input name="review_note" required placeholder="Review note" aria-label="Model review note" /><button className="btn btn-sm" type="submit">Review</button></form> : null}
                        </div>
                        {histories.filter((entry) => entry.target === model.id).length ? <details style={{ marginTop: 4 }}><summary className="tiny muted" style={{ cursor: "pointer" }}>History</summary>{histories.filter((entry) => entry.target === model.id).slice(0, 8).map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="tiny muted">{entry.action} · {formatDateTime(entry.created_at)}</div>)}</details> : null}
                      </div>
                      {admin && model.status === "approved" ? (
                        <form action={setAgentModelStatusAction}><input type="hidden" name="model_id" value={model.id} /><input type="hidden" name="status" value="disabled" /><button className="btn btn-sm btn-ghost" type="submit">Disable</button></form>
                      ) : null}
                      {admin && model.status !== "approved" ? (
                        <form action={setAgentModelStatusAction}><input type="hidden" name="model_id" value={model.id} /><input type="hidden" name="status" value="approved" /><button className="btn btn-sm" type="submit">Approve</button></form>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : <div className="card-body"><Empty icon="database" title="No model profiles" message={admin ? "Add the first approved model profile for your school." : "An administrator has not approved a model profile yet."} /></div>}
          </Card>

          <Card>
            <CardHeader title="Live Cloudflare planner" subtitle="The agent run engine uses the Cloudflare Worker when configured." />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Status</span><Badge tone={cloudflare ? "green" : "default"}>{cloudflare ? "Configured" : "Not configured"}</Badge></div>
              <div className="row-between small"><span>Provider</span><span>Cloudflare Workers AI</span></div>
              <div className="row-between small"><span>Model reported by deployment</span><span className="mono tiny">{liveModel}</span></div>
              <div className="row-between small"><span>Use</span><span>Planning review only</span></div>
              <p className="tiny muted" style={{ margin: 0 }}>The live planner returns suggested steps and a safety review. It cannot publish, send, grade, or change permissions. If the Worker is not configured, agent runs remain deterministic and do not claim an AI call.</p>
            </div>
          </Card>
        </div>

        <div className="stack">
          {admin ? (
            <Card>
              <CardHeader title="Add or update a profile" subtitle="Administrator-only. Every change is audited." />
              <form action={saveAgentModelAction}>
                <div className="card-body stack-sm">
                  <Field label="Profile name" htmlFor="model-name" required><input id="model-name" name="name" required maxLength={140} placeholder="e.g. School local Llama" /></Field>
                  <div className="form-grid">
                    <Field label="Provider type" htmlFor="model-provider"><select id="model-provider" name="provider" defaultValue="cloudflare">{PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></Field>
                    <Field label="Context limit" htmlFor="model-context"><input id="model-context" name="context_limit" type="number" min={1000} max={2000000} defaultValue={128000} /></Field>
                  </div>
                  <Field label="Status" htmlFor="model-status"><select id="model-status" name="status" defaultValue="approved"><option value="approved">Approved</option><option value="disabled">Disabled</option></select></Field>
                  <Field label="Notes" htmlFor="model-notes"><textarea id="model-notes" name="notes" rows={4} maxLength={1200} placeholder="Who approved it, what data it may receive, and any retention limits." /></Field>
                  <div className="alert alert-info small"><Icon name="info" /><div>Do not put API keys or secrets in this note. Provider credentials belong in deployment secrets, not school records.</div></div>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save profile</button>
                </div>
              </form>
            </Card>
          ) : <Card><div className="card-body small muted">Only a school administrator or IT administrator can add or disable model profiles.</div></Card>}

          <Card>
            <CardHeader title="Local model boundary" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>A local or school-hosted profile records approval and context limits only. This app does not download, serve, or route inference to a local model.</p>
              <p style={{ margin: 0 }}>Do not claim a model is active unless its provider is configured and a real test request succeeded. The live planner status above reflects server configuration only.</p>
              <p style={{ margin: 0 }}>Model profiles are school-scoped. Another school cannot see or reuse them.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
