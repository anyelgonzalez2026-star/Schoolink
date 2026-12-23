import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { addCareerResource, saveCareerPlan } from "@/app/actions/workspace";
import { archiveCareerResourceAction, shareCareerPlanAction, updateCareerResourceAction } from "@/app/actions/career-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { InterestSurvey } from "@/components/workspace/InterestSurvey";
import { Icon } from "@/components/icons";

export const metadata = { title: "Career" };

type CareerRecord = {
  id: string; title: string; subtitle: string | null; body: string | null; meta: string | null;
  visibility: string; owner_id: string; owner_name: string;
};

export default async function CareerPage({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string; q?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().slice(0, 120);
  const canUse = !!user.school_id && user.role !== "district_admin";
  const records = canUse && user.school_id
    ? await all<CareerRecord>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.meta, r.visibility, r.owner_id, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'career' AND r.school_id = ?
         AND (r.owner_id = ? OR r.visibility = 'school')
       ORDER BY r.updated_at DESC`,
      user.school_id, user.id
    )
    : [];
  const plan = records.find((r) => r.owner_id === user.id && (() => { try { return JSON.parse(r.meta || "{}").kind === "plan"; } catch { return false; } })());
  const interest = records.find((r) => r.owner_id === user.id && (() => { try { return JSON.parse(r.meta || "{}").kind === "interest"; } catch { return false; } })());
  const resources = records.filter((r) => {
    try {
      const meta = JSON.parse(r.meta || "{}") as { kind?: string; archived?: boolean };
      const matches = !q || [r.title, r.subtitle || "", r.body || ""].some((value) => value.toLowerCase().includes(q.toLowerCase()));
      return r.visibility === "school" && meta.kind !== "plan" && meta.kind !== "interest" && !meta.archived && matches;
    } catch { return r.visibility === "school"; }
  });
  const shareTargets = plan && user.school_id
    ? await all<{ id: string; name: string; role: string }>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
         AND role IN ('counselor','teacher','admin','principal') AND id <> ? ORDER BY name`,
      user.school_id, user.id
    )
    : [];
  const sharedPlans = user.school_id && isStaff(user)
    ? await all<CareerRecord>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.meta, r.visibility, r.owner_id, u.name AS owner_name
       FROM records s JOIN records r ON r.id = s.meta::jsonb ->> 'plan_id' AND r.app = 'career'
       JOIN users u ON u.id = r.owner_id
       WHERE s.app = 'career_share' AND s.school_id = ? AND s.status = 'active'
         AND s.meta::jsonb ->> 'target_id' = ? AND r.school_id = ?
       ORDER BY s.created_at DESC`,
      user.school_id, user.id, user.school_id
    )
    : [];
  let planMeta: Record<string, string> = {};
  try { planMeta = JSON.parse(plan?.meta || "{}"); } catch {}
  let interestMeta: { top?: string; scores?: Record<string, number> } = {};
  try { interestMeta = JSON.parse(interest?.meta || "{}"); } catch {}
  const canAdd = !!user.school_id && ["teacher", "counselor", "admin", "principal"].includes(user.role);
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Career exploration"
        title="Career"
        subtitle="Explore interests, build a plan, and find school-approved career resources. The survey is a conversation starter, not a verdict."
        actions={canAdd ? <a className="btn btn-sm" href="/api/career/export"><Icon name="download" /> Resource CSV</a> : undefined}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Saved.</Alert></div> : null}
      <form action="/career" className="row mb-2" style={{ gap: 6 }}>
        <input name="q" defaultValue={q} placeholder="Search career resources" aria-label="Search career resources" style={{ maxWidth: 320 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {q ? <a className="btn btn-sm btn-ghost" href="/career">Clear</a> : null}
      </form>
      <div className="grid grid-4 mb-3">
        <Stat label="Interest result" value={interestMeta.top || "Not taken"} hint={interest ? "Saved to your account" : "Take the survey below"} icon="target" />
        <Stat label="Career plan" value={plan ? "Started" : "Not started"} hint={plan ? plan.subtitle || "In progress" : "Build one in minutes"} icon="portfolio" tone="green" />
        <Stat label="Resources" value={resources.length} hint="School-approved" icon="library" tone="purple" />
        <Stat label="School" value={user.school_name || "—"} hint="Career records are school-scoped" icon="school" />
      </div>

      <div className="grid grid-wide mb-3">
        <Card>
          <CardHeader title="Interest survey" subtitle="Ten questions. Your result is stored privately and can be replaced at any time." action={<Badge tone="purple">Self-report</Badge>} />
          <div className="card-body">
            <InterestSurvey initialTop={interestMeta.top || null} />
          </div>
        </Card>
        <div className="stack">
          <Card>
            <CardHeader title="My career plan" subtitle="Private to you unless you choose to share it with a counselor." />
            <form action={saveCareerPlan}>
              <div className="card-body">
                <Field label="Pathway or field" htmlFor="career_pathway"><input id="career_pathway" name="pathway" defaultValue={planMeta.pathway || interestMeta.top || ""} maxLength={80} placeholder="e.g. Marine biology" /></Field>
                <Field label="Goal" htmlFor="career_goal"><input id="career_goal" name="goal" defaultValue={planMeta.goal || ""} maxLength={1000} placeholder="What do you want to achieve this year?" /></Field>
                <Field label="Skills to build" htmlFor="career_skills"><textarea id="career_skills" name="skills" rows={2} defaultValue={planMeta.skills || ""} maxLength={1000} placeholder="e.g. data analysis, public speaking" /></Field>
                <Field label="Next steps" htmlFor="career_steps"><textarea id="career_steps" name="steps" rows={3} defaultValue={planMeta.steps || ""} maxLength={3000} placeholder="1. Talk to the counselor&#10;2. Choose science electives&#10;3. Apply for a summer programme" /></Field>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save plan</button>
              </div>
            </form>
            {plan && shareTargets.length ? (
              <form action={shareCareerPlanAction} className="card-foot stack-sm">
                <label htmlFor="career_share_target" className="small">Share a read-only copy with one staff member</label>
                <div className="row" style={{ gap: 6 }}>
                  <select id="career_share_target" name="target_id" required style={{ flex: 1 }}>
                    <option value="">Choose a counselor or teacher</option>
                    {shareTargets.map((target) => <option key={target.id} value={target.id}>{target.name} · {target.role}</option>)}
                  </select>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share plan</button>
                </div>
                <p className="hint">Your plan stays private. Only the selected staff member can read this shared copy.</p>
              </form>
            ) : null}
          </Card>
          {interestMeta.scores ? (
            <Card>
              <CardHeader title="Saved interest profile" />
              <div className="card-body stack-sm">
                {Object.entries(interestMeta.scores).sort((a, b) => b[1] - a[1]).map(([k, v]) => (
                  <div key={k}>
                    <div className="row-between tiny"><span>{k}</span><span className="strong">{v}%</span></div>
                    <div className="progress"><span style={{ width: `${v}%` }} /></div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      </div>

      {sharedPlans.length ? (
        <>
          <h2 style={{ fontSize: 15, margin: "4px 0 10px" }}>Career plans shared with you</h2>
          <div className="grid grid-auto mb-3">
            {sharedPlans.map((shared) => {
              let sharedMeta: Record<string, string> = {};
              try { sharedMeta = JSON.parse(shared.meta || "{}") as Record<string, string>; } catch {}
              return (
                <Card key={shared.id}>
                  <div className="card-body stack-sm">
                    <div className="row-between"><Badge tone="purple">Shared plan</Badge><span className="tiny muted">{shared.owner_name}</span></div>
                    <h3 style={{ fontSize: 14, margin: 0 }}>{sharedMeta.pathway || shared.subtitle || "Career plan"}</h3>
                    {sharedMeta.goal ? <div><strong className="tiny">Goal</strong><p className="small" style={{ margin: "2px 0 0" }}>{sharedMeta.goal}</p></div> : null}
                    {sharedMeta.skills ? <div><strong className="tiny">Skills</strong><p className="small" style={{ margin: "2px 0 0", whiteSpace: "pre-wrap" }}>{sharedMeta.skills}</p></div> : null}
                    {sharedMeta.steps ? <div><strong className="tiny">Next steps</strong><p className="small" style={{ margin: "2px 0 0", whiteSpace: "pre-wrap" }}>{sharedMeta.steps}</p></div> : null}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      ) : null}

      <h2 style={{ fontSize: 15, margin: "4px 0 10px" }}>Career paths and resources</h2>
      {resources.length ? (
        <div className="grid grid-auto mb-3">
          {resources.map((r) => {
            let meta: Record<string, string> = {};
            try { meta = JSON.parse(r.meta || "{}"); } catch {}
            const safeUrl = typeof meta.url === "string" && /^https?:\/\//i.test(meta.url) ? meta.url : null;
            const canManageResource = r.owner_id === user.id || isSchoolAdmin(user);
            return (
              <Card key={r.id}>
                <div className="card-body">
                  <div className="row-between"><div className="list-icon" style={{ background: "var(--green-soft)", color: "var(--green)" }}><Icon name={meta.url ? "link" : "target"} /></div><Badge>{meta.pathway || "Career"}</Badge></div>
                  <h3 style={{ fontSize: 14, margin: "10px 0 3px" }}>{r.title}</h3>
                  <div className="small muted">{r.subtitle}</div>
                  <p className="small" style={{ margin: "8px 0" }}>{r.body || "No description."}</p>
                  <div className="row-between">
                    <span className="tiny muted">Added by {r.owner_name}</span>
                    {safeUrl ? <a className="btn btn-sm" href={safeUrl} target="_blank" rel="noopener noreferrer">Open <Icon name="arrowRight" /></a> : null}
                  </div>
                  {canManageResource ? (
                    <details style={{ marginTop: 8 }}>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Manage resource</summary>
                      <form action={updateCareerResourceAction} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="resource_id" value={r.id} />
                        <Field label="Title" htmlFor={`career_edit_title_${r.id}`} required><input id={`career_edit_title_${r.id}`} name="title" defaultValue={r.title} required maxLength={160} /></Field>
                        <Field label="Pathway" htmlFor={`career_edit_path_${r.id}`}><input id={`career_edit_path_${r.id}`} name="pathway" defaultValue={meta.pathway || ""} maxLength={80} /></Field>
                        <Field label="Description" htmlFor={`career_edit_desc_${r.id}`}><textarea id={`career_edit_desc_${r.id}`} name="description" rows={3} defaultValue={r.body || ""} maxLength={3000} /></Field>
                        <Field label="Link" htmlFor={`career_edit_url_${r.id}`}><input id={`career_edit_url_${r.id}`} name="url" type="url" defaultValue={typeof meta.url === "string" ? meta.url : ""} maxLength={500} /></Field>
                        <button className="btn btn-sm" type="submit"><Icon name="save" /> Save resource</button>
                      </form>
                      <form action={archiveCareerResourceAction} style={{ marginTop: 6 }}>
                        <input type="hidden" name="resource_id" value={r.id} />
                        <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Archive resource</button>
                      </form>
                    </details>
                  ) : null}
                </div>
              </Card>
            );
          })}
        </div>
      ) : <Card className="mb-3"><Empty icon="target" title={q ? "No matching career resources" : "No career resources yet"} message={q ? "Try another pathway or keyword." : "A counselor or teacher can add school-approved pathways and resources."} /></Card>}

      {canAdd ? (
        <Card>
          <CardHeader title="Add a career resource" subtitle="Visible to everyone in your school. Links must use http or https." />
          <form action={addCareerResource}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Title" htmlFor="career_res_title" required><input id="career_res_title" name="title" required maxLength={160} placeholder="e.g. Marine biology internship" /></Field>
                <Field label="Pathway" htmlFor="career_res_path"><input id="career_res_path" name="pathway" maxLength={80} placeholder="Science and environment" /></Field>
              </div>
              <Field label="Description" htmlFor="career_res_desc"><textarea id="career_res_desc" name="description" rows={3} maxLength={3000} placeholder="What is this resource, and who is it for?" /></Field>
              <Field label="Link" htmlFor="career_res_url" hint="Optional. Must start with https://"><input id="career_res_url" name="url" type="url" maxLength={500} placeholder="https://" /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add resource</button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
