import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { canRunAgent, coordinationTone, parseJson, type CoordinationMeta } from "@/lib/agents-extra";
import type { AgentRow } from "@/lib/agents";
import {
  archiveAgentRecordAction, archiveCoordinationAction, createCoordinationAction, notifyAgentRecordAction,
  reviewAgentRecordAction, shareAgentRecordAction, toggleAgentRecordPinAction, updateCoordinationAction,
} from "@/app/actions/agents-extra";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Agent coordination" };

type RecordRow = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name?: string;
};
type ChildRun = { id: string; status: string; approval_status: string; goal: string; finished_at: string | null };

export default async function CoordinationPage({ searchParams }: { searchParams: Promise<{ created?: string; archived?: string; error?: string; q?: string; saved?: string; edit?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").toLowerCase();
  const admin = ["admin", "principal", "it_admin"].includes(user.role);
  const schoolId = user.school_id;
  if (!schoolId) {
    return <div className="fade-in"><PageHeader title="Agent coordination" subtitle="A school membership is required." /><Card><Empty icon="agents" title="No school membership" message="Join a school before creating agent teams." /></Card></div>;
  }
  const rows = (await all<RecordRow>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'agent_coordination' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1)
     ORDER BY r.created_at DESC LIMIT 40`,
    schoolId, user.id, admin ? 1 : 0
  )).filter((row) => !q || [row.title, row.body, row.owner_name].some((value) => String(value || "").toLowerCase().includes(q)));
  const targets = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent' AND id <> ? ORDER BY name",
    schoolId, user.id
  );
  const historyRows = rows.length ? await all<{ target: string; action: string; created_at: string }>(
    `SELECT target, action, created_at FROM audit_logs WHERE target IN (${rows.map(() => "?").join(",")}) AND action LIKE 'agent.coordination.%' ORDER BY created_at DESC LIMIT 80`,
    ...rows.map((row) => row.id)
  ) : [];
  const agents = (await all<AgentRow>(
    "SELECT * FROM agents WHERE school_id = ? AND status = 'active' ORDER BY system DESC, name", schoolId
  )).filter((agent) => canRunAgent(user, agent));
  const classes = (await classesFor(user)).filter((c) => c.my_role === "teacher" || c.my_role === "student");
  const childIds = rows.flatMap((row) => parseJson<CoordinationMeta>(row.meta, {}).assignments?.map((a) => a.run_id).filter(Boolean) || []);
  const children = childIds.length
    ? await all<ChildRun>(`SELECT id, status, approval_status, goal, finished_at FROM agent_runs WHERE id IN (${childIds.map(() => "?").join(",")})`, ...childIds)
    : [];
  const childById = new Map(children.map((child) => [child.id, child]));
  const running = rows.filter((row) => ["running", "launched"].includes(row.status)).length;
  const waiting = rows.reduce((count, row) => count + (parseJson<CoordinationMeta>(row.meta, {}).assignments || []).filter((a) => childById.get(a.run_id || "")?.approval_status === "pending").length, 0);

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Coordination</span></div>
      <PageHeader
        eyebrow="Multi-agent work"
        title="Agent coordination"
        subtitle="Give a team goal to two or three agents. Each child run uses the existing permission-checked engine and stops for human approval where required."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/agents/reports?type=coordination"><Icon name="download" /> CSV</a><Link className="btn btn-sm" href="/agents?tab=runs"><Icon name="activity" /> All runs</Link></div>}
      />
      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.created ? <div className="alert alert-success mb-2">Coordination launched. Review each child run and any approvals below.</div> : null}
      {params.archived ? <div className="alert alert-success mb-2">Coordination run archived.</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Coordination plan {params.saved}.</div> : null}
      <Card className="mb-2"><form method="get" action="/agents/coordination" className="card-body row wrap" style={{ gap: 6 }}><input name="q" defaultValue={params.q || ""} placeholder="Search coordination plans" aria-label="Search coordination plans" style={{ width: "100%", maxWidth: 260, minWidth: 0 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button></form></Card>

      <div className="grid grid-4 mb-3">
        <Stat label="Team plans" value={rows.length} hint="Visible to you" icon="agents" />
        <Stat label="Running" value={running} hint="Child runs in progress" icon="activity" tone={running ? "blue" : "green"} />
        <Stat label="Approvals" value={waiting} hint="Child actions waiting" icon="shield" tone={waiting ? "amber" : "green"} />
        <Stat label="Available agents" value={agents.length} hint="Eligible for your role" icon="sparkles" tone="purple" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          {rows.length ? rows.map((row) => {
            const meta = parseJson<CoordinationMeta>(row.meta, {});
            const assignments = meta.assignments || [];
            const canArchive = row.owner_id === user.id || ["admin", "principal", "it_admin"].includes(user.role);
            return (
              <Card key={row.id} id={row.id}>
                <CardHeader
                  title={<span className="row wrap" style={{ gap: 7 }}>{row.title}<Badge tone={coordinationTone(row.status)}>{row.status.replace("_", " ")}</Badge></span>}
                  subtitle={`${row.owner_name || "School member"} · ${formatDateTime(row.created_at)}${meta.class_id ? " · class scoped" : ""}`}
                  action={canArchive && row.status !== "archived" ? (
                    <form action={archiveCoordinationAction}><input type="hidden" name="coordination_id" value={row.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form>
                  ) : <Badge tone="default">Archived</Badge>}
                />
                <div className="card-body">
                  {meta.goal ? <p className="small" style={{ marginTop: 0 }}>{meta.goal}</p> : null}
                  {meta.note ? <p className="tiny muted">{meta.note}</p> : null}
                  <div className="stack-sm" style={{ marginTop: 10 }}>
                    {assignments.map((assignment) => {
                      const child = assignment.run_id ? childById.get(assignment.run_id) : undefined;
                      return (
                        <div key={`${row.id}-${assignment.agent_id}`} className="row-between" style={{ gap: 10, padding: "8px 0", borderTop: "1px solid var(--line)" }}>
                          <div style={{ minWidth: 0 }}>
                            <strong className="small">{assignment.agent_name}</strong>
                            <div className="tiny muted">{assignment.error ? assignment.error : child ? `Run ${child.id}` : "Not launched"}</div>
                          </div>
                          <div className="row wrap" style={{ gap: 5 }}>
                            {child ? <Badge tone={child.status === "completed" ? "green" : child.status === "failed" ? "red" : "blue"}>{child.status.replace("_", " ")}</Badge> : null}
                            {child?.approval_status === "pending" ? <Badge tone="amber">Needs approval</Badge> : null}
                            {child ? <Link className="btn btn-sm" href={`/agents?tab=runs&run=${child.id}`}>Open run</Link> : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                    <form action={toggleAgentRecordPinAction}><input type="hidden" name="record_type" value="coordination" /><input type="hidden" name="record_id" value={row.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {parseJson<{ pinned?: boolean }>(row.meta, {}).pinned ? "Unpin" : "Pin"}</button></form>
                    {canArchive && row.status === "archived" ? <form action={archiveAgentRecordAction}><input type="hidden" name="record_type" value="coordination" /><input type="hidden" name="record_id" value={row.id} /><input type="hidden" name="restore" value="1" /><button className="btn btn-sm" type="submit">Restore</button></form> : null}
                  </div>
                  {canArchive ? (
                    <>
                      <form action={shareAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end", marginTop: 8 }}>
                        <input type="hidden" name="record_type" value="coordination" /><input type="hidden" name="record_id" value={row.id} />
                        <Field label="Share with" htmlFor={`coord-share-${row.id}`}><select id={`coord-share-${row.id}`} name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
                        <Field label="Note" htmlFor={`coord-note-${row.id}`}><input id={`coord-note-${row.id}`} name="note" maxLength={500} /></Field>
                        <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                      </form>
                      <form action={notifyAgentRecordAction} style={{ marginTop: 6 }}><input type="hidden" name="record_type" value="coordination" /><input type="hidden" name="record_id" value={row.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify shared staff</button></form>
                      {admin ? <form action={reviewAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end", marginTop: 6 }}><input type="hidden" name="record_type" value="coordination" /><input type="hidden" name="record_id" value={row.id} /><Field label="Review note" htmlFor={`coord-review-${row.id}`}><input id={`coord-review-${row.id}`} name="review_note" required maxLength={1200} /></Field><button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Review</button></form> : null}
                      <details style={{ marginTop: 6 }}><summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit coordination plan</summary>
                        <form action={updateCoordinationAction} className="stack-sm" style={{ marginTop: 6 }}>
                          <input type="hidden" name="coordination_id" value={row.id} />
                          <Field label="Title" htmlFor={`coord-title-${row.id}`}><input id={`coord-title-${row.id}`} name="title" defaultValue={row.title} required maxLength={160} /></Field>
                          <Field label="Goal" htmlFor={`coord-goal-${row.id}`}><textarea id={`coord-goal-${row.id}`} name="goal" rows={2} defaultValue={meta.goal || ""} required maxLength={2000} /></Field>
                          <Field label="Note" htmlFor={`coord-edit-note-${row.id}`}><input id={`coord-edit-note-${row.id}`} name="note" defaultValue={meta.note || ""} maxLength={1000} /></Field>
                          <button className="btn btn-sm" type="submit"><Icon name="save" /> Save plan</button>
                        </form>
                      </details>
                    </>
                  ) : null}
                  {historyRows.filter((entry) => entry.target === row.id).length ? <details style={{ marginTop: 6 }}><summary className="tiny muted" style={{ cursor: "pointer" }}>History</summary>{historyRows.filter((entry) => entry.target === row.id).slice(0, 8).map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="tiny muted">{entry.action} · {formatDateTime(entry.created_at)}</div>)}</details> : null}
                  <div className="tiny muted" style={{ marginTop: 8 }}>Last updated {timeAgo(row.updated_at)}. A child run may create private drafts; it cannot publish or send without approval.</div>
                </div>
              </Card>
            );
          }) : <Card><Empty icon="agents" title="No team plans yet" message="Choose two or three agents with complementary tools and give them one clear goal." /></Card>}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Launch a coordinated team" subtitle="Runs start immediately and may wait for approval." />
            {agents.length >= 2 ? (
              <form action={createCoordinationAction}>
                <div className="card-body stack-sm">
                  <Field label="Team goal" htmlFor="coordination-goal" required>
                    <textarea id="coordination-goal" name="goal" rows={4} required maxLength={900} placeholder="e.g. Prepare a differentiated lesson package and a family update for next week." />
                  </Field>
                  <Field label="Agents" htmlFor="coordination-agents" required hint="Choose 2 or 3. Each runs separately, in the order shown.">
                    <div className="stack-sm">
                      {agents.map((agent) => (
                        <label className="check" key={agent.id}>
                          <input type="checkbox" name="agent_ids" value={agent.id} /> {agent.name} <span className="tiny muted">· {agent.autonomy}</span>
                        </label>
                      ))}
                    </div>
                  </Field>
                  {classes.length ? (
                    <Field label="Class context (optional)" htmlFor="coordination-class">
                      <select id="coordination-class" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                    </Field>
                  ) : <input type="hidden" name="class_id" value="" />}
                  <Field label="Note (optional)" htmlFor="coordination-note"><input id="coordination-note" name="note" maxLength={1000} placeholder="Why these agents are working together." /></Field>
                  <div className="alert alert-info small">
                    <Icon name="shield" />
                    <div>This creates real child runs. Publishing, sending, grading, and permission changes still require a person. Child failures are recorded as failed, not as complete.</div>
                  </div>
                  <button className="btn btn-primary" type="submit"><Icon name="sparkles" /> Launch team</button>
                </div>
              </form>
            ) : (
              <div className="card-body"><Empty icon="sparkles" title="Two active agents are needed" message="Create or enable another agent that your role can use." /></div>
            )}
          </Card>
          <Card>
            <CardHeader title="How coordination works" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>The school&apos;s existing agent engine creates every child run, so each agent still uses its own approved tools and role limits.</p>
              <p style={{ margin: 0 }}>A team plan is a record, not a new permission. It cannot make an agent use a tool that the requesting person could not use directly.</p>
              <p style={{ margin: 0 }}>Open a child run to review its draft, step log, and approval state. The team record does not approve anything.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
