import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { ROLE_TOOLS, TOOL_LABELS } from "@/lib/agents";
import { isAgentAdmin } from "@/lib/agents-extra";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, TableWrap } from "@/components/ui";
import {
  archiveAgentRecordAction, notifyAgentRecordAction, reviewAgentRecordAction,
  saveAgentSafetyRuleAction, shareAgentRecordAction, toggleAgentRecordPinAction,
} from "@/app/actions/agents-extra";
import { parseJson } from "@/lib/agents-extra";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Agent safety" };

type RunRow = {
  id: string; agent_name: string; user_name: string; goal: string; status: string; approval_status: string;
  approved_by: string | null; approved_by_name: string | null; created_at: string; finished_at: string | null;
};
type StepRow = { id: string; run_id: string; tool: string; status: string; output: string | null; goal: string; agent_name: string; created_at: string };

const ROLE_ORDER = ["teacher", "assistant", "substitute", "principal", "admin", "counselor", "librarian", "it_admin", "student", "parent", "district_admin"];

export default async function AgentSafetyPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; rule?: string; saved?: string; error?: string }> }) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  if (!isAgentAdmin(user.role)) redirect("/agents");
  const params = await searchParams;
  const q = (params.q || "").toLowerCase();
  const schoolId = user.school_id;
  const runs = await all<RunRow>(
    `SELECT r.id, a.name AS agent_name, u.name AS user_name, r.goal, r.status, r.approval_status,
       r.approved_by, ab.name AS approved_by_name, r.created_at, r.finished_at
     FROM agent_runs r JOIN agents a ON a.id = r.agent_id JOIN users u ON u.id = r.user_id
     LEFT JOIN users ab ON ab.id = r.approved_by
     WHERE a.school_id = ? ORDER BY r.created_at DESC LIMIT 50`, schoolId
  );
  const blocked = await all<StepRow>(
    `SELECT s.id, s.run_id, s.tool, s.status, s.output, r.goal, a.name AS agent_name, s.created_at
     FROM agent_steps s JOIN agent_runs r ON r.id = s.run_id JOIN agents a ON a.id = r.agent_id
     WHERE a.school_id = ? AND s.status IN ('failed','skipped') ORDER BY s.created_at DESC LIMIT 30`, schoolId
  );
  const counts = await all<{ status: string; c: number }>(
    `SELECT r.status, COUNT(*)::int AS c FROM agent_runs r JOIN agents a ON a.id = r.agent_id
     WHERE a.school_id = ? GROUP BY r.status`, schoolId
  );
  const models = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM records WHERE app = 'agent_model' AND school_id = ? AND status = 'approved'", schoolId);
  const memory = await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM agent_memory m JOIN agents a ON a.id = m.agent_id WHERE a.school_id = ?", schoolId);
  const runCount = (status: string) => counts.find((row) => row.status === status)?.c ?? 0;
  const rules = (await all<{ id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; updated_at: string; owner_id: string }>(
    "SELECT id, title, subtitle, body, status, meta, updated_at, owner_id FROM records WHERE app = 'agent_safety_rule' AND school_id = ? ORDER BY updated_at DESC LIMIT 60", schoolId
  )).filter((rule) => !q || [rule.title, rule.body, rule.subtitle].some((value) => String(value || "").toLowerCase().includes(q)));
  const selectedRule = params.rule ? rules.find((rule) => rule.id === params.rule) : undefined;
  const ruleMeta = parseJson<{ severity?: string; pinned?: boolean; shared_with?: string[]; review_note?: string }>(selectedRule?.meta, {});
  const targets = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent' AND id <> ? ORDER BY name", schoolId, user.id
  );
  const ruleHistory = selectedRule ? await all<{ action: string; created_at: string; actor_name: string | null }>(
    "SELECT l.action, l.created_at, u.name AS actor_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id WHERE l.target = ? ORDER BY l.created_at DESC LIMIT 12", selectedRule.id
  ) : [];

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Safety</span></div>
      <PageHeader
        eyebrow="Governance"
        title="Agent safety and audit"
        subtitle="Review permissions, run outcomes, approval decisions, and blocked tool steps. This page does not change run results."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/agents/models"><Icon name="database" /> Models</Link><a className="btn btn-sm" href="/agents/safety/export"><Icon name="download" /> Export CSV</a></div>}
      />

      <div className="grid grid-4 mb-3">
        <Stat label="Runs recorded" value={runs.length} hint="Latest 50" icon="activity" />
        <Stat label="Awaiting approval" value={runs.filter((run) => run.approval_status === "pending").length} hint="Human decision required" icon="shield" tone={runs.some((run) => run.approval_status === "pending") ? "amber" : "green"} />
        <Stat label="Failed or skipped steps" value={blocked.length} hint="Last 30" icon="warning" tone={blocked.length ? "red" : "green"} />
        <Stat label="Approved models" value={models?.c ?? 0} hint={`${memory?.c ?? 0} memory notes`} icon="database" tone="blue" />
      </div>

      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Safety rule {params.saved}.</div> : null}
      <Card className="mb-2">
        <CardHeader title="Agent safety register" subtitle="School rules and controls. Administrator-only and audited." action={<div className="row wrap" style={{ gap: 6 }}><a className="btn btn-sm" href="/api/agents/reports?type=safety"><Icon name="download" /> CSV</a><form method="get" action="/agents/safety" className="row wrap" style={{ gap: 4 }}><input type="hidden" name="tab" value="register" /><input name="q" defaultValue={params.q || ""} placeholder="Search safety rules" aria-label="Search safety rules" style={{ width: 160 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button></form></div>} />
        <div className="card-body stack-sm">
          {rules.length ? rules.map((rule) => {
            const meta = parseJson<{ pinned?: boolean; shared_with?: string[] }>(rule.meta, {});
            return <div key={rule.id} className="list-item" style={{ alignItems: "flex-start" }}><div className="list-icon"><Icon name={meta.pinned ? "star" : "shield"} /></div><div style={{ flex: 1, minWidth: 0 }}><div className="row wrap" style={{ gap: 6 }}><Link href={`/agents/safety?tab=register&rule=${rule.id}`} className="title" style={{ color: "inherit" }}>{rule.title}</Link><Badge tone={rule.status === "archived" ? "default" : rule.status === "reviewed" ? "green" : "amber"}>{rule.status}</Badge><Badge tone={ruleMeta.severity === "high" ? "red" : "amber"}>{parseJson<{ severity?: string }>(rule.meta, {}).severity || "medium"}</Badge>{meta.shared_with?.length ? <Badge tone="blue">shared</Badge> : null}</div><div className="sub">{rule.body || "No details."}</div></div></div>;
          }) : <Empty icon="shield" title="No safety rules" message="Create the first school rule below." />}
          {selectedRule ? (
            <div className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <div className="row wrap" style={{ gap: 6 }}><strong>{selectedRule.title}</strong><Badge>{ruleMeta.severity || "medium"}</Badge><Badge>{selectedRule.status}</Badge></div>
              <p className="small" style={{ margin: 0 }}>{selectedRule.body}</p>
              <div className="row wrap" style={{ gap: 6 }}>
                <form action={toggleAgentRecordPinAction}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {ruleMeta.pinned ? "Unpin" : "Pin"}</button></form>
                {selectedRule.status === "archived" ? <form action={archiveAgentRecordAction}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><input type="hidden" name="restore" value="1" /><button className="btn btn-sm" type="submit">Restore</button></form> : <form action={archiveAgentRecordAction}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form>}
              </div>
              <form action={shareAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><Field label="Share with" htmlFor="rule-share"><select id="rule-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field><Field label="Note" htmlFor="rule-note"><input id="rule-note" name="note" maxLength={500} /></Field><button className="btn btn-sm" type="submit">Share</button></form>
              <form action={notifyAgentRecordAction}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify staff</button></form>
              <form action={reviewAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}><input type="hidden" name="record_type" value="safety" /><input type="hidden" name="record_id" value={selectedRule.id} /><Field label="Review note" htmlFor="rule-review"><input id="rule-review" name="review_note" required maxLength={1200} defaultValue={ruleMeta.review_note || ""} /></Field><button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Review rule</button></form>
              <form action={saveAgentSafetyRuleAction} className="stack-sm"><input type="hidden" name="rule_id" value={selectedRule.id} /><Field label="Title" htmlFor="rule-edit-title"><input id="rule-edit-title" name="title" defaultValue={selectedRule.title} required maxLength={160} /></Field><Field label="Details" htmlFor="rule-edit-details"><textarea id="rule-edit-details" name="details" rows={3} defaultValue={selectedRule.body || ""} required maxLength={4000} /></Field><Field label="Severity" htmlFor="rule-edit-severity"><select id="rule-edit-severity" name="severity" defaultValue={ruleMeta.severity || "medium"}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field><button className="btn btn-sm" type="submit"><Icon name="save" /> Save rule</button></form>
              {ruleHistory.length ? <div className="stack-sm"><strong className="small">History</strong>{ruleHistory.map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="tiny muted">{entry.action} · {entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>)}</div> : null}
            </div>
          ) : null}
          <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            <form action={saveAgentSafetyRuleAction} className="stack-sm"><Field label="New safety rule" htmlFor="rule-title" required><input id="rule-title" name="title" required maxLength={160} placeholder="e.g. No external recording" /></Field><Field label="Details" htmlFor="rule-details" required><textarea id="rule-details" name="details" rows={2} required maxLength={4000} /></Field><div className="form-grid" style={{ gridTemplateColumns: "1fr" }}><Field label="Severity" htmlFor="rule-severity"><select id="rule-severity" name="severity" defaultValue="medium"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field></div><button className="btn btn-primary" type="submit"><Icon name="plus" /> Create safety rule</button></form>
          </div>
        </div>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Role and tool matrix" subtitle="A custom agent cannot grant a tool outside the requester's role list." />
            <TableWrap>
              <table className="data">
                <thead><tr><th>Role</th><th>Allowed agent tools</th></tr></thead>
                <tbody>
                  {ROLE_ORDER.map((role) => (
                    <tr key={role}>
                      <td className="small strong" style={{ textTransform: "capitalize" }}>{role.replace("_", " ")}</td>
                      <td><div className="pill-row">{(ROLE_TOOLS[role] || []).map((tool) => <Badge key={tool}>{TOOL_LABELS[tool] || tool}</Badge>)}{!(ROLE_TOOLS[role] || []).length ? <span className="tiny muted">No agent tools</span> : null}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </Card>

          <Card>
            <CardHeader title="Recent approval history" subtitle="Who approved or rejected a run, and when it finished." />
            {runs.length ? (
              <TableWrap>
                <table className="data">
                  <thead><tr><th>Run</th><th>Requester</th><th>Status</th><th>Approval</th><th>Decided by</th><th>Finished</th></tr></thead>
                  <tbody>
                    {runs.filter((run) => run.approval_status !== "not_required").slice(0, 20).map((run) => (
                      <tr key={run.id}>
                        <td><Link href={`/agents?tab=runs&run=${run.id}`} className="small strong" style={{ color: "var(--text)" }}>{run.agent_name}</Link><div className="tiny muted truncate" style={{ maxWidth: 260 }}>{run.goal}</div></td>
                        <td className="small">{run.user_name}</td>
                        <td><Badge tone={run.status === "completed" ? "green" : run.status === "failed" || run.status === "rejected" ? "red" : "amber"}>{run.status.replace("_", " ")}</Badge></td>
                        <td><Badge tone={run.approval_status === "approved" ? "green" : run.approval_status === "pending" ? "amber" : "default"}>{run.approval_status.replace("_", " ")}</Badge></td>
                        <td className="small">{run.approved_by_name || "Not decided"}</td>
                        <td className="small">{run.finished_at ? formatDateTime(run.finished_at) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            ) : <div className="card-body small muted">No runs recorded.</div>}
          </Card>

          <Card>
            <CardHeader title="Blocked, failed, or skipped steps" subtitle="The engine stops or records a skip when a tool is outside the agent's scope or fails." />
            {blocked.length ? (
              <div className="list">
                {blocked.map((step) => (
                  <div key={step.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name={step.status === "failed" ? "warning" : "lock"} /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}><strong className="small">{step.agent_name}</strong><Badge tone={step.status === "failed" ? "red" : "amber"}>{step.status}</Badge><Badge>{TOOL_LABELS[step.tool] || step.tool}</Badge></div>
                      <div className="small muted">{step.goal}</div>
                      <div className="tiny" style={{ whiteSpace: "pre-wrap", marginTop: 3 }}>{step.output || "No detail recorded."}</div>
                      <div className="tiny muted">{formatDateTime(step.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><Empty icon="shield" title="No blocked steps" message="No failed or skipped tool step is recorded for this school." /></div>}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Current run counts" />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Completed</span><Badge tone="green">{runCount("completed")}</Badge></div>
              <div className="row-between small"><span>Awaiting approval</span><Badge tone="amber">{runCount("awaiting_approval")}</Badge></div>
              <div className="row-between small"><span>Failed</span><Badge tone="red">{runCount("failed")}</Badge></div>
              <div className="row-between small"><span>Rejected</span><Badge tone="red">{runCount("rejected")}</Badge></div>
              <div className="row-between small"><span>Other</span><Badge>{runs.length - runCount("completed") - runCount("awaiting_approval") - runCount("failed") - runCount("rejected")}</Badge></div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Human approval policy" />
            <div className="card-body small stack-sm">
              <div className="row" style={{ gap: 7 }}><Icon name="shield" size={14} /><span>Publishing, sending, grading, and permission changes require a person.</span></div>
              <div className="row" style={{ gap: 7 }}><Icon name="lock" size={14} /><span>The agent cannot approve its own run.</span></div>
              <div className="row" style={{ gap: 7 }}><Icon name="users" size={14} /><span>Only the requester or a school administrator can decide an approval.</span></div>
              <p className="muted" style={{ margin: 0 }}>Rejected runs are retained with the decision actor and timestamp so the school can audit what did not happen.</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Data and retention" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Run records keep the goal, plan, result, step log, requester, and approval actor. Memory notes are visible to their owner and can be deleted by that owner.</p>
              <p style={{ margin: 0 }}>This deployment does not sell data, train models on school records, or send agent data to an unapproved provider.</p>
              <p style={{ margin: 0 }}>The safety view shows the latest 50 runs and 30 blocked steps. Audit logs remain available to administrators in the school audit view.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
