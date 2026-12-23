import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { allowedToolsFor, TOOL_LABELS, safeParse, canUseAgent, type AgentRow } from "@/lib/agents";
import {
  runAgentAction, createAgentAction, updateAgentAction, approveRunAction, rejectRunAction, deleteAgentAction,
  setAgentStatusAction, addAgentMemoryAction, deleteAgentMemoryAction,
} from "@/app/actions/agents";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Schoolink Agents" };

type Run = {
  id: string; agent_id: string; agent_name: string; user_id: string; user_name: string; goal: string; plan: string | null;
  status: string; result: string | null; approval_status: string; created_at: string; finished_at: string | null;
};
type Step = { run_id: string; position: number; tool: string; input: string | null; output: string | null; status: string; created_at: string };
type ResultShape = { summary?: string; items?: Array<{ type: string; id: string; title: string; href: string }>; action?: { type?: string; className?: string }; ai?: { title: string; summary: string; steps: Array<{ title: string; detail: string }>; safety: string[]; model: string } };

const statusTone = (s: string): "green" | "amber" | "red" | "blue" | "default" =>
  s === "completed" ? "green" : s === "awaiting_approval" ? "amber" : s === "failed" || s === "rejected" ? "red" : s === "running" ? "blue" : "default";

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ tab?: string; agent?: string; run?: string; error?: string; created?: string; deleted?: string; approved?: string; saved?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const tab = sp.tab || "agents";
  const isAdmin = ["admin", "principal"].includes(user.role);
  const agents = (await all<AgentRow>(
    `SELECT * FROM agents WHERE school_id = ? AND (
       system = 1 OR owner_id = ? OR (visibility = 'school' AND status = 'active') OR ? = 1
     ) ORDER BY system DESC, status, name`, user.school_id, user.id, isAdmin ? 1 : 0
  )).filter((a) => !a.system || canUseAgent(user, a));
  const runRows = await all<Run>(
    `SELECT r.*, a.name AS agent_name, u.name AS user_name FROM agent_runs r
     JOIN agents a ON a.id = r.agent_id JOIN users u ON u.id = r.user_id
     WHERE a.school_id = ? AND (r.user_id = ? OR ? = 1)
     ORDER BY r.created_at DESC LIMIT 30`, user.school_id, user.id, isAdmin ? 1 : 0
  );
  const runIds = runRows.map((r) => r.id);
  const steps = runIds.length
    ? await all<Step>(`SELECT * FROM agent_steps WHERE run_id IN (${runIds.map(() => "?").join(",")}) ORDER BY position`, ...runIds)
    : [];
  const stepsByRun = new Map<string, Step[]>();
  for (const s of steps) {
    const list = stepsByRun.get(s.run_id) || [];
    list.push(s);
    stepsByRun.set(s.run_id, list);
  }
  const pending = runRows.filter((r) => r.approval_status === "pending" && (r.user_id === user.id || isAdmin));
  const memory = await all<{ id: string; agent_id: string; agent_name: string; title: string; value: string; created_at: string }>(
    `SELECT m.*, a.name AS agent_name FROM agent_memory m JOIN agents a ON a.id = m.agent_id WHERE m.user_id = ? ORDER BY m.created_at DESC`, user.id
  );
  const classes = (await classesFor(user)).filter((c) => c.my_role === "teacher" || c.my_role === "student");
  const selectedAgent = agents.find((a) => a.id === sp.agent) || agents[0];
  const roleTools = allowedToolsFor(user.role);
  const toolChoices = (agent: AgentRow) => [...new Set([...roleTools, ...safeParse<string[]>(agent.tools, [])])];
  const systemAgents = agents.filter((a) => a.system === 1);
  const customAgents = agents.filter((a) => a.system !== 1);
  const pendingAgents = customAgents.filter((a) => a.status === "pending");

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Agent platform"
        title="Schoolink Agents"
        subtitle="Agents plan work and use real Schoolink tools. Guided mode is the default, and consequential actions wait for a person."
        actions={<Badge tone="green"><Icon name="shield" size={12} /> Permission-checked tools</Badge>}
      />
      {sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div> : null}
      {sp.created ? <div className="alert alert-success mb-2">Agent created. Private agents are ready now; school-visible agents wait for administrator approval.</div> : null}
      {sp.deleted ? <div className="alert alert-success mb-2">Agent deleted.</div> : null}
      {sp.approved ? <div className="alert alert-success mb-2">Approval action completed.</div> : null}
      {sp.approved === "0" ? <div className="alert alert-warn mb-2">The approval could not run. The action may be outside your class or school.</div> : null}
      {sp.saved === "agent" ? <div className="alert alert-success mb-2">Agent settings updated.</div> : sp.saved ? <div className="alert alert-success mb-2">Agent memory saved.</div> : null}
      <div className="grid grid-4 mb-3">
        <Stat label="Agents available" value={agents.filter((a) => a.status === "active").length} hint={`${customAgents.length} custom`} icon="agents" />
        <Stat label="Your runs" value={runRows.length} hint="Agent task history" icon="activity" tone="purple" />
        <Stat label="Awaiting approval" value={pending.length} hint="Nothing sent yet" icon="shield" tone={pending.length ? "amber" : "green"} />
        <Stat label="Memory notes" value={memory.length} hint="You control them" icon="database" tone="blue" />
      </div>
      <Tabs wrap items={[
        { href: "/agents?tab=agents", label: "Agents", active: tab === "agents", count: agents.length },
        { href: "/agents?tab=run", label: "Run a task", active: tab === "run" },
        { href: "/agents?tab=runs", label: "Run history", active: tab === "runs", count: runRows.length },
        { href: "/agents?tab=approvals", label: "Approvals", active: tab === "approvals", count: pending.length },
        { href: "/agents?tab=memory", label: "Memory", active: tab === "memory" },
      ]} />

      <div className="row wrap mb-3" style={{ gap: 6 }}>
        <Link className="btn btn-sm" href="/agents/coordination"><Icon name="users" /> Coordination</Link>
        <Link className="btn btn-sm" href="/agents/marketplace"><Icon name="marketplace" /> Marketplace</Link>
        {isAdmin || user.role === "it_admin" ? <Link className="btn btn-sm" href="/agents/safety"><Icon name="shield" /> Safety and audit</Link> : null}
        {isAdmin || user.role === "it_admin" ? <Link className="btn btn-sm" href="/agents/models"><Icon name="database" /> Model controls</Link> : null}
      </div>

      {tab === "agents" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <div className="grid grid-3">
              {systemAgents.map((a) => (
                <Card key={a.id} className="card-pad">
                  <div className="row" style={{ alignItems: "flex-start", marginBottom: 10 }}>
                    <div className="stat-icon" style={{ background: "linear-gradient(140deg,#1d4ed8,#7c3aed)", color: "#fff" }}><Icon name="agents" /></div>
                    <div><h3 style={{ fontSize: 14 }}>{a.name}</h3><Badge tone="blue">{a.autonomy}</Badge></div>
                  </div>
                  <p className="small muted" style={{ minHeight: 48 }}>{a.description}</p>
                  <div className="pill-row" style={{ marginBottom: 10 }}>
                    {safeParse<string[]>(a.tools, []).slice(0, 5).map((t) => <span key={t} className="badge">{TOOL_LABELS[t] || t}</span>)}
                  </div>
                  <Link href={`/agents?tab=run&agent=${a.id}`} className="btn btn-primary btn-sm btn-block">Use this agent</Link>
                </Card>
              ))}
            </div>
            <Card>
              <CardHeader title="Custom agents" subtitle="School approval is required before a custom agent is shared with students." />
              {customAgents.length ? (
                <div className="list">
                  {customAgents.map((a) => (
                    <div key={a.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="sparkles" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{a.name}</strong>
                          <Badge tone={a.status === "active" ? "green" : a.status === "pending" ? "amber" : "red"}>{a.status === "pending" ? "Awaiting approval" : a.status}</Badge>
                          <Badge>{a.visibility === "school" ? "School" : "Private"}</Badge>
                          <Badge tone="purple">{a.autonomy}</Badge>
                          <Badge>{a.memory === "off" ? "Memory off" : "Memory on"}</Badge>
                          {a.min_age ? <Badge>Age {a.min_age}+</Badge> : null}
                        </div>
                        <div className="sub">{a.description}</div>
                        <div className="pill-row" style={{ marginTop: 5 }}>
                          {safeParse<string[]>(a.tools, []).map((t) => <span key={t} className="badge">{TOOL_LABELS[t] || t}</span>)}
                        </div>
                        <div className="tiny muted" style={{ marginTop: 4 }}>Created {timeAgo(a.created_at)}</div>
                        {a.owner_id === user.id || isAdmin ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm">Edit agent</summary>
                            <form action={updateAgentAction} className="stack-sm" style={{ marginTop: 10 }}>
                              <input type="hidden" name="agent_id" value={a.id} />
                              <Field label="Name" htmlFor={`edit-name-${a.id}`} required><input id={`edit-name-${a.id}`} name="name" defaultValue={a.name} required maxLength={80} /></Field>
                              <Field label="Description" htmlFor={`edit-description-${a.id}`}><input id={`edit-description-${a.id}`} name="description" defaultValue={a.description || ""} maxLength={400} /></Field>
                              <Field label="Instructions" htmlFor={`edit-instructions-${a.id}`}><textarea id={`edit-instructions-${a.id}`} name="instructions" rows={3} defaultValue={a.instructions || ""} maxLength={4000} /></Field>
                              <Field label="Tools" htmlFor={`edit-tools-${a.id}`}>
                                <div className="grid grid-2" style={{ gap: 2 }}>
                                  {toolChoices(a).map((t) => <label key={t} className="check"><input type="checkbox" name="tools" value={t} defaultChecked={safeParse<string[]>(a.tools, []).includes(t)} /> {TOOL_LABELS[t] || t}</label>)}
                                </div>
                              </Field>
                              <div className="form-grid">
                                <Field label="Autonomy" htmlFor={`edit-autonomy-${a.id}`}>
                                  <select id={`edit-autonomy-${a.id}`} name="autonomy" defaultValue={a.autonomy}><option value="manual">Manual</option><option value="guided">Guided</option><option value="autonomous">Autonomous</option></select>
                                </Field>
                                <Field label="Memory" htmlFor={`edit-memory-${a.id}`} hint="Memory off stops the agent from reading your saved notes.">
                                  <select id={`edit-memory-${a.id}`} name="memory" defaultValue={a.memory === "off" ? "off" : "on"}><option value="on">Use saved memory notes</option><option value="off">Memory off</option></select>
                                </Field>
                              </div>
                              <div className="form-grid">
                                <Field label="Visibility" htmlFor={`edit-visibility-${a.id}`}>
                                  <select id={`edit-visibility-${a.id}`} name="visibility" defaultValue={a.visibility} disabled={user.role === "student"}><option value="private">Private to owner</option>{user.role !== "student" ? <option value="school">School (needs approval)</option> : null}</select>
                                </Field>
                                <Field label="Minimum age" htmlFor={`edit-age-${a.id}`}><input id={`edit-age-${a.id}`} name="min_age" type="number" min="0" max="18" defaultValue={a.min_age} /></Field>
                              </div>
                              <button className="btn btn-primary btn-sm" type="submit">Save changes</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                      <div className="stack-sm" style={{ alignItems: "flex-end" }}>
                        {a.status === "active" ? <Link href={`/agents?tab=run&agent=${a.id}`} className="btn btn-sm">Run</Link> : null}
                        {isAdmin && a.status === "pending" ? (
                          <>
                            <form action={setAgentStatusAction}><input type="hidden" name="agent_id" value={a.id} /><input type="hidden" name="status" value="active" /><button className="btn btn-sm btn-primary" type="submit">Approve</button></form>
                            <form action={setAgentStatusAction}><input type="hidden" name="agent_id" value={a.id} /><input type="hidden" name="status" value="disabled" /><button className="btn btn-sm" type="submit">Disable</button></form>
                          </>
                        ) : null}
                        {(a.owner_id === user.id || isAdmin) ? (
                          <form action={deleteAgentAction}><input type="hidden" name="agent_id" value={a.id} /><button className="btn btn-sm btn-ghost" type="submit">Delete</button></form>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="agents" title="No custom agents yet" message="Create one below. You choose its instructions, tools, autonomy, memory, and visibility." />}
            </Card>
          </div>

          <div className="stack">
            <Card>
              <CardHeader title="Create a custom agent" subtitle="Tools are filtered to what your role can use." />
              <form action={createAgentAction}>
                <div className="card-body">
                  <Field label="Name" htmlFor="name" required><input id="name" name="name" placeholder="e.g. Lab Report Coach" required maxLength={80} /></Field>
                  <Field label="Description" htmlFor="description"><input id="description" name="description" placeholder="What does this agent help with?" maxLength={400} /></Field>
                  <Field label="Instructions" htmlFor="instructions" hint="Stored with the agent. This deployment uses a local planner engine, not a language model.">
                    <textarea id="instructions" name="instructions" rows={3} placeholder="How should this agent work? What should it never do?" maxLength={4000} />
                  </Field>
                  <Field label="Tools" htmlFor="tools">
                    <div className="grid grid-2" style={{ gap: 2 }}>
                      {roleTools.map((t) => <label key={t} className="check"><input type="checkbox" name="tools" value={t} defaultChecked={["docs", "study"].includes(t)} /> {TOOL_LABELS[t] || t}</label>)}
                    </div>
                  </Field>
                  <div className="form-grid">
                    <Field label="Autonomy" htmlFor="autonomy">
                      <select id="autonomy" name="autonomy" defaultValue="guided"><option value="manual">Manual</option><option value="guided">Guided (recommended)</option><option value="autonomous">Autonomous</option></select>
                    </Field>
                    <Field label="Memory" htmlFor="memory" hint="Agents read your private memory notes when this is on.">
                      <select id="memory" name="memory" defaultValue="on"><option value="on">Use saved memory notes</option><option value="off">Memory off</option></select>
                    </Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Visibility" htmlFor="visibility">
                      <select id="visibility" name="visibility" defaultValue="private" disabled={user.role === "student"}>
                        <option value="private">Private to me</option>
                        {user.role !== "student" ? <option value="school">School (needs approval)</option> : null}
                      </select>
                    </Field>
                  </div>
                  <Field label="Minimum age" htmlFor="min_age" hint="0 means no extra restriction beyond school policy.">
                    <input id="min_age" name="min_age" type="number" min="0" max="18" defaultValue={0} />
                  </Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create agent</button>
                </div>
              </form>
            </Card>
            <Card>
              <CardHeader title="How agents work here" />
              <div className="card-body small muted stack-sm">
                <p>Agents select approved tools, run a plan against real Schoolink data, and write a step-by-step log.</p>
                <p>Grades, messages, publishing, and permissions always require a person. The agent cannot approve its own action.</p>
                <p>Planning uses a deterministic engine. When Cloudflare AI is configured, each run also gets an AI review with suggested steps.</p>
                <p>The AI review cannot grade, send, publish, or change permissions. Those actions still wait for a person.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "run" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Give an agent a goal" subtitle="The agent will use only approved tools and report each step." />
            <form action={runAgentAction}>
              <div className="card-body">
                <Field label="Agent" htmlFor="agent_id" required>
                  <select id="agent_id" name="agent_id" defaultValue={selectedAgent?.id || ""} required>
                    {agents.filter((a) => a.status === "active").map((a) => <option key={a.id} value={a.id}>{a.name}{a.system ? "" : " (custom)"}</option>)}
                  </select>
                </Field>
                <Field label="Goal" htmlFor="goal" required hint="Example: “Create a lesson package about photosynthesis” or “Make a study plan for cell biology”.">
                  <textarea id="goal" name="goal" rows={4} required placeholder="What should the agent do?" maxLength={1200} />
                </Field>
                {classes.length ? (
                  <Field label="Class (optional)" htmlFor="class_id" hint="Publishing or class announcements need approval after the draft is ready.">
                    <select id="class_id" name="class_id" defaultValue="">
                      <option value="">No class</option>
                      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                ) : null}
                <div className="alert alert-info" style={{ marginBottom: 12 }}>
                  <div>Guided mode: drafts are created for you. Publishing to a class or sending a message stops for approval. The agent cannot grade or change permissions.</div>
                </div>
                <button className="btn btn-primary btn-lg" type="submit"><Icon name="sparkles" /> Run agent</button>
              </div>
            </form>
          </Card>
          <div className="stack">
            {selectedAgent ? (
              <Card>
                <CardHeader title={selectedAgent.name} subtitle={selectedAgent.system ? "Built-in agent" : "Custom agent"} />
                <div className="card-body stack-sm">
                  <p className="small muted">{selectedAgent.description}</p>
                  <div className="pill-row">{safeParse<string[]>(selectedAgent.tools, []).map((t) => <span key={t} className="badge">{TOOL_LABELS[t] || t}</span>)}</div>
                  <div className="row-between small"><span>Autonomy</span><Badge tone="blue">{selectedAgent.autonomy}</Badge></div>
                  <div className="row-between small"><span>Approval</span><span>Required for publish and send</span></div>
                  {selectedAgent.instructions ? <div><div className="label">Instructions</div><p className="small muted" style={{ whiteSpace: "pre-wrap" }}>{selectedAgent.instructions}</p></div> : null}
                </div>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Recent runs" />
              <div className="list">
                {runRows.slice(0, 5).map((r) => (
                  <div key={r.id} className="list-item">
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div style={{ minWidth: 0, flex: 1 }}><div className="title truncate">{r.goal}</div><div className="sub">{r.agent_name} · {timeAgo(r.created_at)}</div></div>
                    <Badge tone={statusTone(r.status)}>{r.status.replace("_", " ")}</Badge>
                  </div>
                ))}
                {!runRows.length ? <p className="card-body small muted">No runs yet.</p> : null}
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "runs" ? (
        <div className="stack">
          {runRows.length ? runRows.map((r) => {
            const result = safeParse<ResultShape>(r.result, {});
            const runSteps = stepsByRun.get(r.id) || [];
            return (
              <Card key={r.id} id={`run-${r.id}`}>
                <CardHeader
                  title={<span className="row wrap" style={{ gap: 7 }}>{r.goal}<Badge tone={statusTone(r.status)}>{r.status.replace("_", " ")}</Badge>{r.approval_status === "pending" ? <Badge tone="amber">Needs approval</Badge> : null}</span>}
                  subtitle={`${r.agent_name} · ${r.user_name} · ${formatDateTime(r.created_at)}`}
                  action={r.approval_status === "pending" ? <Link href="/agents?tab=approvals" className="btn btn-sm">Review</Link> : undefined}
                />
                <div className="card-body">
                  {result.summary ? <p className="small">{result.summary}</p> : null}
                  {result.ai ? (
                    <div className="alert alert-info" style={{ marginTop: 12 }}>
                      <div>
                        <strong>{result.ai.title}</strong>
                        <div className="small">{result.ai.summary}</div>
                        <ol className="small" style={{ margin: "6px 0 0 18px" }}>
                          {result.ai.steps.map((s) => <li key={s.title}><strong>{s.title}</strong> — {s.detail}</li>)}
                        </ol>
                        <div className="tiny muted" style={{ marginTop: 6 }}>Cloudflare Workers AI · {result.ai.model}</div>
                      </div>
                    </div>
                  ) : null}
                  {runSteps.length ? (
                    <div className="timeline" style={{ marginTop: 12 }}>
                      {runSteps.map((s) => {
                        const input = safeParse<{ agent?: string; description?: string }>(s.input, {});
                        return (
                          <div key={`${r.id}-${s.position}`} className="timeline-item">
                            <div className="row wrap" style={{ gap: 6 }}>
                              <strong className="small">{input.agent || s.tool}</strong>
                              <Badge tone={s.status === "done" ? "green" : s.status === "skipped" ? "default" : "red"}>{s.status}</Badge>
                              <span className="tiny muted">{TOOL_LABELS[s.tool] || s.tool}</span>
                            </div>
                            <div className="small muted">{input.description}</div>
                            <div className="tiny" style={{ whiteSpace: "pre-wrap", marginTop: 2 }}>{s.output}</div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  {result.items?.length ? (
                    <div className="row wrap" style={{ marginTop: 12 }}>
                      {result.items.map((it) => <Link key={`${it.type}-${it.id}`} href={it.href} className="btn btn-sm"><Icon name={it.type === "Slides" ? "slides" : it.type === "Assessment" ? "assess" : it.type === "Study set" ? "study" : it.type === "Task" ? "planner" : "docs"} /> {it.title}</Link>)}
                    </div>
                  ) : null}
                  {r.approval_status === "pending" ? (
                    <div className="alert alert-warn mt-2">
                      <div>
                        <strong>Nothing has been published or sent.</strong>
                        <div className="small">{result.action?.type === "publish_package" ? `Approve to publish this package to ${result.action?.className || "the class"}.` : "Approve to send this announcement."}</div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </Card>
            );
          }) : <Card><Empty icon="agents" title="No agent runs yet" message="Give an agent a goal to see its plan and tool log." action={<Link href="/agents?tab=run" className="btn btn-primary">Run a task</Link>} /></Card>}
        </div>
      ) : null}

      {tab === "approvals" ? (
        <div className="stack">
          {pending.length ? pending.map((r) => {
            const result = safeParse<ResultShape>(r.result, {});
            return (
              <Card key={r.id}>
                <CardHeader title={r.goal} subtitle={`${r.agent_name} · requested by ${r.user_name} · ${formatDateTime(r.created_at)}`} action={<Badge tone="amber">Awaiting approval</Badge>} />
                <div className="card-body">
                  <p className="small">{result.summary}</p>
                  {result.items?.length ? <div className="row wrap" style={{ margin: "8px 0" }}>{result.items.map((it) => <Link key={it.id} href={it.href} className="btn btn-sm">{it.title}</Link>)}</div> : null}
                  <div className="alert alert-info" style={{ marginBottom: 10 }}>Approval runs the action with your account. The original agent cannot approve itself.</div>
                  <div className="row">
                    <form action={approveRunAction}><input type="hidden" name="run_id" value={r.id} /><button className="btn btn-primary" type="submit"><Icon name="check" /> Approve and {result.action?.type === "publish_package" ? "publish" : "send"}</button></form>
                    <form action={rejectRunAction}><input type="hidden" name="run_id" value={r.id} /><button className="btn" type="submit">Reject</button></form>
                  </div>
                </div>
              </Card>
            );
          }) : <Card><Empty icon="shield" title="No approvals waiting" message="Consequential agent actions will stop here for review." /></Card>}
        </div>
      ) : null}

      {tab === "memory" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Agent memory" subtitle="Only you can see these notes. Agents use them as context for drafts." />
            {memory.length ? (
              <div className="list">
                {memory.map((m) => (
                  <div key={m.id} className="list-item">
                    <div className="list-icon"><Icon name="database" /></div>
                    <div style={{ flex: 1 }}><div className="title">{m.title}</div><div className="sub">{m.value}</div><div className="tiny muted">{m.agent_name} · {timeAgo(m.created_at)}</div></div>
                    <form action={deleteAgentMemoryAction}><input type="hidden" name="memory_id" value={m.id} /><button className="btn btn-sm btn-ghost" type="submit">Delete</button></form>
                  </div>
                ))}
              </div>
            ) : <Empty icon="database" title="No memory yet" message="Add a preference or context note below. Delete it at any time." />}
          </Card>
          <Card>
            <CardHeader title="Add memory" />
            <form action={addAgentMemoryAction}>
              <div className="card-body">
                <Field label="Agent" htmlFor="agent_id">
                  <select id="agent_id" name="agent_id" defaultValue={agents[0]?.id}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
                </Field>
                <Field label="Title" htmlFor="title" required><input id="title" name="title" required placeholder="e.g. Preferred lesson format" /></Field>
                <Field label="Value" htmlFor="value" required hint="Do not store sensitive student information here."><textarea id="value" name="value" required rows={4} placeholder="e.g. Use a 60-minute lesson with a short exit ticket." /></Field>
                <button className="btn btn-primary" type="submit">Save memory</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Agent approval queue" subtitle="School-visible custom agents" />
            <div className="card-body">
              {pendingAgents.length ? pendingAgents.map((a) => (
                <div key={a.id} className="row-between" style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                  <div><strong className="small">{a.name}</strong><div className="tiny muted">{a.description}</div></div>
                  {isAdmin ? <form action={setAgentStatusAction}><input type="hidden" name="agent_id" value={a.id} /><input type="hidden" name="status" value="active" /><button className="btn btn-sm btn-primary" type="submit">Approve</button></form> : <Badge tone="amber">Pending</Badge>}
                </div>
              )) : <p className="small muted">No custom agents are waiting for school approval.</p>}
              <div className="tiny muted" style={{ marginTop: 8 }}>Students can create private agents only. A school administrator approves school-visible agents.</div>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
