import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { updateLessonPlan, deleteLessonPlan } from "@/app/actions/teacher-tools";
import { duplicateLessonPlanAction } from "@/app/actions/teacher-tools-extra";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

type Plan = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type Meta = { class_id?: string | null; shared_with?: string[]; objectives?: string; standards?: string; materials?: string; differentiation?: string; assessment?: string; version?: number };

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, plan: Plan, classIds: Set<string>): boolean {
  if (!user.school_id || plan.school_id !== user.school_id) return false;
  if (plan.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = metaOf(plan.meta);
  if ((meta.shared_with || []).includes(user.id)) return true;
  if (plan.visibility === "school") return true;
  return plan.visibility === "class" && !!meta.class_id && classIds.has(meta.class_id);
}

export default async function LessonPlanPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  const query = await searchParams;
  const plan = await one<Plan>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'lesson_plan'`, id
  );
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  if (!plan || !canRead(user, plan, classIds)) notFound();
  const meta = metaOf(plan.meta);
  const manage = plan.owner_id === user.id || isSchoolAdmin(user);
  const staff = await all<{ id: string; name: string; role: string }>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
     AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
    user.school_id
  );
  const history = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, plan.id
  );
  const sharedNames = (meta.shared_with || []).map((sid) => staff.find((s) => s.id === sid)?.name).filter(Boolean);
  const className = meta.class_id ? classRows.find((c) => c.id === meta.class_id)?.name : "";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools?tab=plans">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>{plan.title}</span></div>
      <PageHeader
        eyebrow="Lesson plan"
        title={plan.title}
        subtitle={`${className || "No class"} · version ${meta.version || 1} · updated ${timeAgo(plan.updated_at)}`}
        actions={<div className="row wrap"><Badge tone={plan.status === "active" ? "green" : plan.status === "draft" ? "amber" : "default"}>{plan.status}</Badge><Badge tone="blue">{plan.visibility}</Badge><form action={duplicateLessonPlanAction}><input type="hidden" name="lesson_id" value={plan.id} /><button className="btn btn-sm" type="submit"><Icon name="docs" /> Duplicate plan</button></form>{manage ? <a className="btn btn-sm" href="#edit-plan"><Icon name="edit" /> Edit</a> : null}</div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">{query.saved === "duplicated" ? "A private draft copy of this lesson plan is ready." : "Lesson plan saved as a new version."}</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Plan details" subtitle={`Owner: ${plan.owner_name}`} />
            <div className="card-body stack-sm">
              <div><div className="label">Objectives</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.objectives || "No objectives recorded."}</p></div>
              <div><div className="label">Standards</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.standards || "No standards recorded."}</p></div>
              <div><div className="label">Materials</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.materials || "No materials recorded."}</p></div>
              <div><div className="label">Differentiation</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.differentiation || "No differentiation recorded."}</p></div>
              <div><div className="label">Assessment</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.assessment || "No assessment recorded."}</p></div>
              <div><div className="label">Lesson body</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{plan.body || "No lesson body yet."}</p></div>
            </div>
          </Card>

          {manage ? (
            <Card id="edit-plan">
              <CardHeader title="Edit lesson plan" subtitle="Saving creates a new version and notifies shared staff." />
              <form action={updateLessonPlan}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="lesson_id" value={plan.id} />
                  <Field label="Title" htmlFor="edit_plan_title" required><input id="edit_plan_title" name="title" defaultValue={plan.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Class" htmlFor="edit_plan_class"><select id="edit_plan_class" name="class_id" defaultValue={meta.class_id || ""}><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Status" htmlFor="edit_plan_status"><select id="edit_plan_status" name="status" defaultValue={plan.status}><option value="draft">Draft</option><option value="active">Active</option><option value="archived">Archived</option></select></Field>
                  </div>
                  <Field label="Visibility" htmlFor="edit_plan_visibility"><select id="edit_plan_visibility" name="visibility" defaultValue={plan.visibility}><option value="private">Private</option><option value="class">Class staff</option><option value="school">All school staff</option></select></Field>
                  <Field label="Objectives" htmlFor="edit_plan_objectives"><textarea id="edit_plan_objectives" name="objectives" rows={3} defaultValue={meta.objectives || ""} maxLength={4000} /></Field>
                  <Field label="Standards" htmlFor="edit_plan_standards"><input id="edit_plan_standards" name="standards" defaultValue={meta.standards || ""} maxLength={2000} /></Field>
                  <Field label="Materials" htmlFor="edit_plan_materials"><textarea id="edit_plan_materials" name="materials" rows={2} defaultValue={meta.materials || ""} maxLength={3000} /></Field>
                  <Field label="Differentiation" htmlFor="edit_plan_differentiation"><textarea id="edit_plan_differentiation" name="differentiation" rows={2} defaultValue={meta.differentiation || ""} maxLength={3000} /></Field>
                  <Field label="Assessment" htmlFor="edit_plan_assessment"><textarea id="edit_plan_assessment" name="assessment" rows={2} defaultValue={meta.assessment || ""} maxLength={3000} /></Field>
                  <Field label="Lesson body" htmlFor="edit_plan_body"><textarea id="edit_plan_body" name="body" rows={5} defaultValue={plan.body || ""} maxLength={12000} /></Field>
                  <Field label="Share with staff" htmlFor="edit_plan_shared"><select id="edit_plan_shared" name="shared_with" multiple defaultValue={meta.shared_with || []} size={Math.min(6, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name} — {s.role.replace("_", " ")}</option>)}</select></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save new version</button>
                </div>
              </form>
              <div className="card-foot">
                <form action={deleteLessonPlan}><input type="hidden" name="lesson_id" value={plan.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete plan</button></form>
              </div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Access and sharing" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{plan.owner_name}</strong></div>
              <div className="row-between"><span>Class</span><span>{className || "No class"}</span></div>
              <div className="row-between"><span>Visibility</span><Badge tone="blue">{plan.visibility}</Badge></div>
              <div className="row-between"><span>Shared staff</span><span>{sharedNames.length}</span></div>
              {sharedNames.length ? <div className="row wrap">{sharedNames.map((name) => <Badge key={name}>{name}</Badge>)}</div> : <p className="muted" style={{ margin: 0 }}>Not shared with individual staff.</p>}
              <div className="row-between"><span>Created</span><span>{formatDateTime(plan.created_at)}</span></div>
              <div className="row-between"><span>Updated</span><span>{formatDateTime(plan.updated_at)}</span></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="History" subtitle="Audit entries for this plan" />
            {history.length ? <div className="list">{history.map((h, i) => <div key={`${h.created_at}-${i}`} className="list-item"><div style={{ flex: 1 }}><div className="title" style={{ fontSize: 13 }}>{h.action.replaceAll("_", " ")}</div><div className="sub">{h.actor_name || "System"} · {timeAgo(h.created_at)}</div></div></div>)}</div> : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No history yet.</p></div>}
          </Card>
        </div>
      </div>
    </div>
  );
}
