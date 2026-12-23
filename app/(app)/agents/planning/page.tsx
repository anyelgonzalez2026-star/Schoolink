import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { isAgentAdmin, parseJson } from "@/lib/agents-extra";
import {
  archiveAgentRecordAction,
  notifyAgentRecordAction,
  reviewAgentRecordAction,
  saveAgentPlanAction,
  shareAgentRecordAction,
  toggleAgentRecordPinAction,
} from "@/app/actions/agents-extra";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Agent task plans" };

type PlanRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; updated_at: string; owner_name?: string;
};
type Staff = { id: string; name: string };

export default async function AgentPlanningPage({ searchParams }: {
  searchParams: Promise<{ q?: string; plan?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const admin = isAgentAdmin(user.role);
  const staff = ["teacher", "assistant", "substitute", "counselor", "librarian", "principal", "admin", "it_admin"].includes(user.role);
  if (!staff) redirect("/agents");
  const q = (params.q || "").toLowerCase();
  const rows = (await all<PlanRow>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'agent_plan' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1 OR r.meta LIKE ?)
     ORDER BY r.updated_at DESC LIMIT 60`,
    user.school_id, user.id, admin ? 1 : 0, `%${user.id}%`
  )).filter((row) => !q || [row.title, row.body, row.owner_name].some((value) => String(value || "").toLowerCase().includes(q)));
  const selected = params.plan ? rows.find((row) => row.id === params.plan) : undefined;
  const canManageSelected = !!selected && (selected.owner_id === user.id || admin);
  const selectedMeta = parseJson<{ goal?: string; steps?: string; class_id?: string; pinned?: boolean; shared_with?: string[]; review_note?: string }>(selected?.meta, {});
  const targets = await all<Staff>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent' AND id <> ? ORDER BY name",
    user.school_id, user.id
  );
  const classes = await classesFor(user);
  const history = selected ? await all<{ action: string; created_at: string; actor_name: string | null }>(
    `SELECT l.action, l.created_at, u.name AS actor_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.target = ? ORDER BY l.created_at DESC LIMIT 15`, selected.id
  ) : [];

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Task planning</span></div>
      <PageHeader
        eyebrow="Agent governance"
        title="Agent task plans"
        subtitle="Write a scoped plan, review it with staff, and keep the audit trail. A plan does not run an agent by itself."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/agents/reports?type=plans"><Icon name="download" /> CSV report</a><Link className="btn btn-sm" href="/agents/coordination"><Icon name="agents" /> Coordination</Link></div>}
      />
      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Plan {params.saved}.</div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Plans visible" value={rows.length} hint="Owner or administrator scope" icon="agents" />
        <Stat label="Drafts" value={rows.filter((row) => row.status === "draft").length} hint="Not yet reviewed" icon="edit" tone="amber" />
        <Stat label="Reviewed" value={rows.filter((row) => row.status === "reviewed").length} hint="Administrator checked" icon="checkCircle" tone="green" />
        <Stat label="Pinned" value={rows.filter((row) => parseJson<{ pinned?: boolean }>(row.meta, {}).pinned).length} hint="Kept at the top" icon="star" tone="purple" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Find a plan" action={
          <form method="get" action="/agents/planning" className="row wrap" style={{ gap: 6, flexBasis: "100%", minWidth: 0 }}>
            <input name="q" defaultValue={params.q || ""} placeholder="Search plans" aria-label="Search agent plans" style={{ width: "100%", maxWidth: 200, minWidth: 0 }} />
            <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
          </form>
        } />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = parseJson<{ pinned?: boolean; shared_with?: string[] }>(row.meta, {});
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name={meta.pinned ? "star" : "agents"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Link href={`/agents/planning?plan=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link>
                      <Badge tone={row.status === "reviewed" ? "green" : row.status === "archived" ? "default" : "amber"}>{row.status}</Badge>
                      {(meta.shared_with || []).length ? <Badge tone="blue">shared</Badge> : null}
                    </div>
                    <div className="sub">{row.owner_name || "School member"} · updated {formatDateTime(row.updated_at)}</div>
                  </div>
                  <Link className="btn btn-sm" href={`/agents/planning?plan=${row.id}`}>Open</Link>
                </div>
              );
            })}
          </div>
        ) : <div className="card-body"><Empty icon="agents" title="No plans found" message="Create a plan or change the search." /></div>}
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selected.owner_name || "School member"} · ${formatDateTime(selected.created_at)}`} action={<Link className="btn btn-sm" href="/agents/planning">Close</Link>} />
              <div className="card-body stack-sm">
                {selectedMeta.goal ? <p className="small" style={{ margin: 0 }}>{selectedMeta.goal}</p> : null}
                {selected.body ? <pre style={{ whiteSpace: "pre-wrap", background: "var(--surface-2)", padding: 12, borderRadius: 8, fontSize: 12.5 }}>{selected.body}</pre> : null}
                {canManageSelected ? <div className="row wrap" style={{ gap: 6 }}>
                  <form action={toggleAgentRecordPinAction}><input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {selectedMeta.pinned ? "Unpin" : "Pin"}</button></form>
                  {selected.status === "archived" ? (
                    <form action={archiveAgentRecordAction}><input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} /><input type="hidden" name="restore" value="1" /><button className="btn btn-sm" type="submit">Restore</button></form>
                  ) : (
                    <form action={archiveAgentRecordAction}><input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form>
                  )}
                </div> : null}
                {canManageSelected ? <form action={shareAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Share with" htmlFor="plan-share"><select id="plan-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
                  <Field label="Note" htmlFor="plan-share-note"><input id="plan-share-note" name="note" maxLength={500} /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form> : null}
                {canManageSelected ? <form action={notifyAgentRecordAction}><input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify shared staff</button></form> : null}
                {admin ? (
                  <form action={reviewAgentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="record_type" value="plan" /><input type="hidden" name="record_id" value={selected.id} />
                    <Field label="Review note" htmlFor="plan-review"><input id="plan-review" name="review_note" required maxLength={1200} defaultValue={selectedMeta.review_note || ""} /></Field>
                    <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                  </form>
                ) : null}
                {canManageSelected ? <form action={saveAgentPlanAction} className="stack-sm">
                  <input type="hidden" name="plan_id" value={selected.id} />
                  <Field label="Title" htmlFor="plan-edit-title"><input id="plan-edit-title" name="title" defaultValue={selected.title} required maxLength={160} /></Field>
                  <Field label="Goal" htmlFor="plan-edit-goal"><textarea id="plan-edit-goal" name="goal" rows={2} defaultValue={selectedMeta.goal || ""} required maxLength={2000} /></Field>
                  <Field label="Steps" htmlFor="plan-edit-steps"><textarea id="plan-edit-steps" name="steps" rows={5} defaultValue={selectedMeta.steps || selected.body || ""} maxLength={6000} /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="save" /> Save plan</button>
                </form> : null}
                {history.length ? <div className="stack-sm"><h3 style={{ fontSize: 13 }}>History</h3>{history.map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="row-between tiny muted"><span>{entry.action}</span><span>{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span></div>)}</div> : null}
              </div>
            </Card>
          ) : (
            <Card><div className="card-body"><Empty icon="agents" title="Choose a plan" message="Open a plan to edit, share, review, or export it." /></div></Card>
          )}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="Create a task plan" subtitle="Staff-only. Every change is audited." />
            <form action={saveAgentPlanAction}>
              <div className="card-body stack-sm">
                <Field label="Plan title" htmlFor="plan-title" required><input id="plan-title" name="title" required maxLength={160} placeholder="e.g. Week 6 intervention plan" /></Field>
                <Field label="Goal" htmlFor="plan-goal" required><textarea id="plan-goal" name="goal" rows={3} required maxLength={2000} /></Field>
                <Field label="Steps (optional)" htmlFor="plan-steps"><textarea id="plan-steps" name="steps" rows={4} maxLength={6000} placeholder="One step per line" /></Field>
                {classes.length ? <Field label="Class context (optional)" htmlFor="plan-class"><select id="plan-class" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field> : <input type="hidden" name="class_id" value="" />}
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create plan</button>
              </div>
            </form>
          </Card>
          <Card><CardHeader title="Scope" /><div className="card-body small muted">Plans are private until shared with named staff. Students and guardians cannot open this page. An administrator can review any school plan; another school cannot read it.</div></Card>
        </div>
      </div>
    </div>
  );
}
