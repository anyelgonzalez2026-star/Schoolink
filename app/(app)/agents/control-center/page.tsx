import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { TOOL_LABELS } from "@/lib/agents";
import { CONTROL_KINDS, CONTROL_TABS, controlKind, controlMeta } from "@/lib/agent-controls";
import {
  createAgentControl, editAgentControl, notifyAgentControl, organizeAgentControl,
  reviewAgentControl, shareAgentControl,
} from "@/app/actions/agents-wave13";
import { Badge, Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Agent control center" };

type AgentRow = {
  id: string; name: string; description: string | null; instructions: string | null;
  tools: string | null; autonomy: string; visibility: string; status: string; owner_id: string | null;
  min_age: number; system: number;
};
type Rec = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  visibility: string; meta: string | null; updated_at: string;
};
type HistoryRow = { target: string; action: string; created_at: string };

const TOOL_KEYS = Object.keys(TOOL_LABELS);

export default async function AgentControlCenterPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  if (!isStaff(user) || user.role === "student" || user.role === "parent") redirect("/dashboard");
  const params = await searchParams;
  const tab = controlKind(params.tab || "profile");
  const admin = isSchoolAdmin(user) || user.role === "it_admin";
  if (CONTROL_KINDS[tab].adminOnly && !admin) redirect("/agents/control-center?tab=profile&error=Administrator+access+required");
  const q = (params.q || "").trim().toLowerCase();
  const agentTab = tab === "profile" || tab === "instruction" || tab === "tool";

  const agents = agentTab
    ? (await all<AgentRow>("SELECT * FROM agents WHERE school_id = ? AND status <> 'archived' ORDER BY name", user.school_id))
        .filter((a) => !q || `${a.name} ${a.description || ""} ${a.instructions || ""}`.toLowerCase().includes(q))
    : [];
  const records = agentTab
    ? []
    : (await all<Rec>(
        "SELECT id, title, subtitle, body, status, visibility, meta, updated_at FROM records WHERE app = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 80",
        CONTROL_KINDS[tab].app, user.school_id
      )).filter((r) => !q || `${r.title} ${r.body || ""} ${r.subtitle || ""}`.toLowerCase().includes(q));
  const controls = agentTab && agents.length
    ? await all<Rec>(
        `SELECT id, title, subtitle, body, status, visibility, meta, updated_at FROM records
         WHERE app = 'agent_control' AND school_id = ? AND (meta::jsonb ->> 'kind') = ?
           AND (meta::jsonb ->> 'agent_id') IN (${agents.map(() => "?").join(",")})`,
        user.school_id, tab, ...agents.map((a) => a.id)
      )
    : [];
  const targets = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') AND id <> ? ORDER BY name LIMIT 30",
    user.school_id, user.id
  );
  const controlByAgent = new Map(controls.map((c) => [controlMeta(c.meta).agent_id || "", c]));
  const targetsForHistory = agentTab
    ? [...agents.map((a) => a.id), ...controls.map((c) => c.id)]
    : [...records.map((r) => r.id)];
  const history = targetsForHistory.length
    ? await all<HistoryRow>(
        `SELECT target, action, created_at FROM audit_logs WHERE target IN (${targetsForHistory.map(() => "?").join(",")})
           AND action LIKE 'agent.control.%' ORDER BY created_at DESC LIMIT 120`,
        ...targetsForHistory
      )
    : [];

  const historyFor = (target: string) => history.filter((h) => h.target === target).slice(0, 6);

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Control center</span>
      </div>
      <PageHeader
        eyebrow="Agent governance"
        title="Agent control center"
        subtitle="Profiles, instructions, tool grants, approvals, memory, marketplace and model policy. These records govern behaviour; they never grant a model permissions or prove a model call."
        actions={<a className="btn btn-sm" href={`/api/agents/control/export?tab=${tab}`}><Icon name="download" /> CSV</a>}
      />
      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.ok ? <div className="alert alert-success mb-2">{params.ok} and audited.</div> : null}

      <div className="tabs mb-2" style={{ overflowX: "auto" }}>
        {CONTROL_TABS.map((key) => (
          <Link key={key} className={key === tab ? "tab active" : "tab"} href={`/agents/control-center?tab=${key}`}>
            {CONTROL_KINDS[key].label}
          </Link>
        ))}
      </div>

      <Card className="mb-2">
        <form method="get" action="/agents/control-center" className="card-body row wrap" style={{ gap: 6 }}>
          <input type="hidden" name="tab" value={tab} />
          <input name="q" defaultValue={params.q || ""} placeholder={`Search ${CONTROL_KINDS[tab].label.toLowerCase()}`} aria-label="Search" style={{ maxWidth: 280 }} />
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        </form>
        <div className="card-body tiny muted" style={{ paddingTop: 0 }}>{CONTROL_KINDS[tab].description}</div>
      </Card>

      {!agentTab ? (
        <Card className="mb-2">
          <CardHeader title={`New ${CONTROL_KINDS[tab].label.toLowerCase().replace(/s$/, "")}`} subtitle="Saved as a real record in this school." />
          <form action={createAgentControl} className="card-body stack-sm">
            <input type="hidden" name="kind" value={tab} />
            <input name="title" required minLength={3} placeholder="Name" aria-label="Name" />
            <input name="summary" placeholder="Short summary" aria-label="Summary" />
            {tab === "marketplace" ? <input name="listing_category" placeholder="Category" aria-label="Category" /> : null}
            {tab === "model" ? <input name="provider" placeholder="Provider (local, school, other)" aria-label="Provider" /> : null}
            {tab === "memory" ? (
              <select name="memory_scope" aria-label="Memory scope" defaultValue="term">
                <option value="session">Session only</option><option value="term">One term</option><option value="year">One school year</option><option value="none">No memory</option>
              </select>
            ) : null}
            <textarea name="body" rows={2} placeholder={tab === "approval" ? "Approval steps" : "Details"} aria-label="Details" />
            {tab === "marketplace" ? <label className="small"><input type="checkbox" name="public" /> List publicly after approval</label> : null}
            <div><button className="btn btn-sm" type="submit"><Icon name="plus" /> Create</button></div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader
          title={`${controls.length || records.length || agents.length} ${CONTROL_KINDS[tab].label.toLowerCase()}`}
          subtitle="Every change writes an audit entry. Shared staff receive in-app notices."
        />
        {agentTab && agents.length ? (
          <div className="list">
            {agents.map((agent) => {
              const control = controlByAgent.get(agent.id);
              const meta = controlMeta(control?.meta);
              const tools = (() => { try { return JSON.parse(agent.tools || "[]") as string[]; } catch { return []; } })();
              return (
                <div key={agent.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="agents" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <strong className="small">{agent.name}</strong>
                      <Badge tone={agent.status === "active" ? "green" : "default"}>{agent.status}</Badge>
                      <Badge>{agent.visibility}</Badge>
                      {agent.system ? <Badge>system</Badge> : null}
                      {meta.pinned ? <Badge tone="amber">pinned</Badge> : null}
                      {(meta.labels || []).map((label) => <Badge key={label}>{label}</Badge>)}
                    </div>
                    <div className="small muted">{tab === "instruction" ? (agent.instructions || "No instructions") : tab === "tool" ? (tools.map((t) => TOOL_LABELS[t] || t).join(", ") || "No tools") : (agent.description || "No description")}</div>
                    <div className="tiny muted">Autonomy {agent.autonomy}{agent.min_age ? ` · minimum age ${agent.min_age}` : ""}{meta.shared_with?.length ? ` · shared with ${meta.shared_with.length}` : ""}{meta.review ? ` · reviewed ${meta.review.status}` : ""}{meta.notified ? ` · ${meta.notified} notice(s)` : ""}</div>
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      <form action={editAgentControl} className="row wrap" style={{ gap: 4, alignItems: "flex-end" }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="agent_id" value={agent.id} />
                        {tab === "tool" ? TOOL_KEYS.map((tool) => (
                          <label key={tool} className="tiny"><input type="checkbox" name="tools" value={tool} defaultChecked={tools.includes(tool)} /> {TOOL_LABELS[tool]}</label>
                        )) : <textarea name="body" rows={2} defaultValue={tab === "instruction" ? agent.instructions || "" : agent.description || ""} aria-label={`Edit ${agent.name}`} style={{ minWidth: 200 }} />}
                        <button className="btn btn-sm" type="submit">Save</button>
                      </form>
                      <form action={organizeAgentControl} className="row wrap" style={{ gap: 4 }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="agent_id" value={agent.id} />
                        <input name="labels" placeholder="Labels" aria-label="Labels" defaultValue={(meta.labels || []).join(",")} />
                        <label className="tiny"><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin</label>
                        <button className="btn btn-sm" type="submit">Organize</button>
                      </form>
                      <form action={shareAgentControl} className="row wrap" style={{ gap: 4 }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="agent_id" value={agent.id} />
                        <select name="target_user_id" required defaultValue="" aria-label="Share with staff">
                          <option value="" disabled>Share with staff</option>
                          {targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                        </select>
                        <button className="btn btn-sm" type="submit">Share</button>
                      </form>
                      <form action={notifyAgentControl}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="agent_id" value={agent.id} />
                        <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button>
                      </form>
                      {admin ? (
                        <form action={reviewAgentControl} className="row wrap" style={{ gap: 4 }}>
                          <input type="hidden" name="kind" value={tab} /><input type="hidden" name="agent_id" value={agent.id} />
                          <select name="decision" defaultValue="approved" aria-label="Review decision"><option value="approved">Approve</option><option value="changes_requested">Changes</option><option value="rejected">Reject</option></select>
                          <input name="review_note" placeholder="Review note" aria-label="Review note" required />
                          <button className="btn btn-sm" type="submit">Review</button>
                        </form>
                      ) : null}
                    </div>
                    {[...historyFor(agent.id), ...(control ? historyFor(control.id) : [])].length ? (
                      <details style={{ marginTop: 4 }}><summary className="tiny muted" style={{ cursor: "pointer" }}>History</summary>
                        {[...historyFor(agent.id), ...(control ? historyFor(control.id) : [])].map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="tiny muted">{entry.action} · {formatDateTime(entry.created_at)}</div>)}
                      </details>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {!agentTab && records.length ? (
          <div className="list">
            {records.map((rec) => {
              const meta = controlMeta(rec.meta);
              return (
                <div key={rec.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name={tab === "model" ? "database" : tab === "marketplace" ? "marketplace" : tab === "approval" ? "check" : "lock"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <strong className="small">{rec.title}</strong>
                      <Badge tone={rec.status === "approved" || rec.status === "active" ? "green" : "default"}>{rec.status}</Badge>
                      {meta.pinned ? <Badge tone="amber">pinned</Badge> : null}
                      {(meta.labels || []).map((label) => <Badge key={label}>{label}</Badge>)}
                      {meta.review ? <Badge tone={meta.review.status === "approved" ? "green" : "amber"}>{meta.review.status}</Badge> : null}
                    </div>
                    {rec.subtitle ? <div className="small muted">{rec.subtitle}</div> : null}
                    <div className="small" style={{ whiteSpace: "pre-wrap" }}>{tab === "approval" ? meta.workflow_steps || rec.body : rec.body}</div>
                    <div className="tiny muted">Updated {formatDateTime(rec.updated_at)}{meta.shared_with?.length ? ` · shared with ${meta.shared_with.length}` : ""}{meta.notified ? ` · ${meta.notified} notice(s)` : ""}{meta.memory_scope ? ` · scope ${meta.memory_scope}` : ""}{meta.provider ? ` · provider ${meta.provider}` : ""}</div>
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      <form action={editAgentControl} className="row wrap" style={{ gap: 4, alignItems: "flex-end" }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="id" value={rec.id} />
                        <input name="title" defaultValue={rec.title} aria-label="Title" />
                        <textarea name="body" rows={2} defaultValue={rec.body || ""} aria-label={`Edit ${rec.title}`} style={{ minWidth: 200 }} />
                        {tab === "marketplace" ? <input name="summary" defaultValue={meta.summary || ""} placeholder="Summary" aria-label="Summary" /> : null}
                        {tab === "marketplace" ? <input name="listing_category" defaultValue={meta.listing_category || ""} placeholder="Category" aria-label="Category" /> : null}
                        {tab === "model" ? <input name="provider" defaultValue={meta.provider || ""} placeholder="Provider" aria-label="Provider" /> : null}
                        {tab === "memory" ? <select name="memory_scope" defaultValue={meta.memory_scope || "term"} aria-label="Memory scope"><option value="session">Session</option><option value="term">Term</option><option value="year">Year</option><option value="none">None</option></select> : null}
                        <button className="btn btn-sm" type="submit">Save</button>
                      </form>
                      <form action={organizeAgentControl} className="row wrap" style={{ gap: 4 }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="id" value={rec.id} />
                        <input name="labels" placeholder="Labels" aria-label="Labels" defaultValue={(meta.labels || []).join(",")} />
                        <label className="tiny"><input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin</label>
                        <button className="btn btn-sm" type="submit">Organize</button>
                      </form>
                      <form action={shareAgentControl} className="row wrap" style={{ gap: 4 }}>
                        <input type="hidden" name="kind" value={tab} /><input type="hidden" name="id" value={rec.id} />
                        <select name="target_user_id" required defaultValue="" aria-label="Share with staff"><option value="" disabled>Share with staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                        <button className="btn btn-sm" type="submit">Share</button>
                      </form>
                      <form action={notifyAgentControl}><input type="hidden" name="kind" value={tab} /><input type="hidden" name="id" value={rec.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button></form>
                      {admin ? (
                        <form action={reviewAgentControl} className="row wrap" style={{ gap: 4 }}>
                          <input type="hidden" name="kind" value={tab} /><input type="hidden" name="id" value={rec.id} />
                          <select name="decision" defaultValue="approved" aria-label="Review decision"><option value="approved">Approve</option><option value="changes_requested">Changes</option><option value="rejected">Reject</option></select>
                          <input name="review_note" placeholder="Review note" aria-label="Review note" required />
                          <button className="btn btn-sm" type="submit">Review</button>
                        </form>
                      ) : null}
                    </div>
                    {historyFor(rec.id).length ? (
                      <details style={{ marginTop: 4 }}><summary className="tiny muted" style={{ cursor: "pointer" }}>History</summary>
                        {historyFor(rec.id).map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="tiny muted">{entry.action} · {formatDateTime(entry.created_at)}</div>)}
                      </details>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {!agentTab && !records.length ? (
          <div className="card-body"><Empty icon="agents" title={`No ${CONTROL_KINDS[tab].label.toLowerCase()}`} message={CONTROL_KINDS[tab].adminOnly && !admin ? "An administrator has not created one yet." : "Create the first record above."} /></div>
        ) : null}
        {agentTab && !agents.length ? (
          <div className="card-body"><Empty icon="agents" title="No agents" message="Create an agent first, then return to its controls." /></div>
        ) : null}
      </Card>
    </div>
  );
}
