import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  createLessonPlan, createMaterial, createPrepChecklist, createDifferentiationGroup,
  createTeacherTask, updateTeacherTask, deleteTeacherTask, createFeedbackItem, updateFeedbackItem, deleteFeedbackItem,
  createCollabNote, createTeacherTemplate,
} from "@/app/actions/teacher-tools";
import {
  createTeacherReportAction,
  createTeacherWorkspaceAction,
  runTeacherReportAction,
  updateCollabNoteAction,
  updateTeacherReportAction,
  updateTeacherWorkspaceAction,
} from "@/app/actions/teacher-tools-wave11";
import { RecordActions, RecordBadges } from "@/components/teacher-tools/RecordActions";
import { reviewMeta } from "@/lib/teacher-workspace";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, timeAgo } from "@/lib/utils";
import { PrintButton } from "@/components/teacher-tools/PrintButton";
import { CopyButton } from "@/components/teacher-tools/CopyButton";

export const metadata = { title: "Teacher Tools" };

type Rec = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
  owner_name?: string;
};
type Meta = {
  class_id?: string | null; shared_with?: string[]; objectives?: string; standards?: string; materials?: string;
  differentiation?: string; assessment?: string; version?: number; items?: Array<{ id: string; label: string }>;
  students?: Array<{ id: string; name: string }>; tier?: string; strategy?: string; due_date?: string;
  kind?: string; priority?: string; feedback_text?: string; tags?: string[]; file_name?: string; url?: string;
  archived_at?: string; archived_from?: string; pinned?: boolean; labels?: string[];
  layout?: string; widgets?: string[]; quick_links?: Array<{ label: string; url: string }>; notes?: string;
  scope?: string; recipients?: string[]; range_days?: number; runs?: number; last_count?: number; note?: string;
};
type Staff = { id: string; name: string; role: string };
type Student = { id: string; name: string; class_id: string };

const APPS = ["lesson_plan", "teaching_material", "prep_checklist", "differentiation_group", "teacher_task", "feedback_bank", "teacher_collab", "teacher_template", "teacher_workspace", "teacher_report"] as const;
type HistoryRow = { action: string; actor_name: string | null; created_at: string; target: string };

function parseMeta(value: string | null | undefined): Meta {
  if (!value) return {};
  try { return JSON.parse(value) as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, rec: Rec, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = parseMeta(rec.meta);
  if ((meta.shared_with || []).includes(user.id)) return true;
  if (rec.app === "teacher_task") return false;
  if (rec.visibility === "school") return true;
  if (rec.visibility === "class" && meta.class_id && classIds.has(meta.class_id)) return true;
  return false;
}


function tone(value: string): "default" | "blue" | "green" | "amber" | "red" | "purple" {
  if (["active", "done", "resolved", "issued"].includes(value)) return "green";
  if (["draft", "open", "doing"].includes(value)) return "amber";
  if (["archived", "closed"].includes(value)) return "default";
  if (["urgent", "high"].includes(value)) return "red";
  if (["normal", "class"].includes(value)) return "blue";
  return "purple";
}

function priorityLabel(value: string | null | undefined): string {
  return value === "urgent" ? "Urgent" : value === "high" ? "High" : value === "low" ? "Low" : "Normal";
}

export default async function TeacherToolsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; q?: string; error?: string; saved?: string; created?: string; deleted?: string; replied?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") redirect("/dashboard");
  const params = await searchParams;
  const tab = ["overview", "plans", "materials", "prep", "groups", "tasks", "feedback", "collab", "templates", "workspace", "workload", "reporting", "report"].includes(params.tab || "") ? String(params.tab) : "overview";
  const q = (params.q || "").trim().toLowerCase();
  const matches = (rec: Rec) => {
    if (!q) return true;
    const meta = parseMeta(rec.meta);
    return [rec.title, rec.subtitle, rec.body, rec.owner_name, meta.objectives, meta.standards, meta.materials, meta.differentiation, meta.assessment, meta.strategy, meta.tier, meta.kind, meta.feedback_text, (meta.tags || []).join(" ")]
      .some((value) => String(value || "").toLowerCase().includes(q));
  };

  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  const classNames = new Map(classRows.map((c) => [c.id, c.name]));
  const staff = await all<Staff>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
     AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
    user.school_id
  );

  async function load(app: string): Promise<Rec[]> {
    return all<Rec>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 100`,
      app, user.school_id
    );
  }

  const counts = await all<{ app: string; status: string; c: number }>(
    `SELECT app, status, COUNT(*)::int AS c FROM records
     WHERE school_id = ? AND app IN (${APPS.map(() => "?").join(",")}) GROUP BY app, status`,
    user.school_id, ...APPS
  );
  const countFor = (app: string, statusValue?: string) => counts
    .filter((c) => c.app === app && (!statusValue || c.status === statusValue))
    .reduce((n, c) => n + Number(c.c), 0);

  const recent = (await all<Rec>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app IN (${APPS.map(() => "?").join(",")})
     ORDER BY r.updated_at DESC LIMIT 12`,
    user.school_id, ...APPS
  )).filter((r) => canRead(user, r, classIds) && matches(r)).slice(0, 8);

  const plans = tab === "plans" ? (await load("lesson_plan")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const materials = tab === "materials" ? (await load("teaching_material")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const prep = tab === "prep" ? (await load("prep_checklist")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const groups = tab === "groups" ? (await load("differentiation_group")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const tasks = tab === "tasks" || tab === "workload" || tab === "report" || tab === "overview" ? (await load("teacher_task")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const feedback = tab === "feedback" ? (await load("feedback_bank")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const collab = tab === "collab" ? (await load("teacher_collab")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const templates = tab === "templates" ? (await load("teacher_template")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const workspaces = tab === "workspace" ? (await load("teacher_workspace")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const reports = tab === "reporting" ? (await load("teacher_report")).filter((r) => canRead(user, r, classIds) && matches(r)) : [];
  const reportRuns = tab === "reporting" && reports.length
    ? await all<{ id: string; title: string; body: string | null; meta: string | null; created_at: string; owner_id: string }>(
      `SELECT id, title, body, meta, created_at, owner_id FROM records
       WHERE app = 'teacher_report_run' AND school_id = ? AND (owner_id = ? OR ? = 1)
       ORDER BY created_at DESC LIMIT 40`,
      user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
    )
    : [];

  const historyIds = [...new Set([...plans, ...materials, ...prep, ...groups, ...tasks, ...feedback, ...collab, ...templates, ...workspaces, ...reports].map((r) => r.id))];
  const historyRows = historyIds.length
    ? await all<HistoryRow>(
      `SELECT a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.target IN (${historyIds.map(() => "?").join(",")}) ORDER BY a.created_at DESC LIMIT 400`,
      ...historyIds
    )
    : [];
  const historyFor = (id: string) => historyRows.filter((row) => row.target === id);
  const workflowProps = { staff, classes: classRows.map((c) => ({ id: c.id, name: c.name })) };

  const prepResponses = prep.length
    ? await all<{ record_id: string; data: string | null }>(
      `SELECT record_id, data FROM record_responses WHERE user_id = ? AND record_id IN (${prep.map(() => "?").join(",")})`,
      user.id, ...prep.map((p) => p.id)
    )
    : [];
  const prepDone = new Map<string, number>();
  for (const row of prepResponses) {
    try {
      const data = JSON.parse(row.data || "{}") as { completed?: string[] };
      prepDone.set(row.record_id, Array.isArray(data.completed) ? data.completed.length : 0);
    } catch { prepDone.set(row.record_id, 0); }
  }

  const collabReplies = collab.length
    ? await all<{ record_id: string; c: number }>(
      `SELECT record_id, COUNT(*)::int AS c FROM record_responses WHERE record_id IN (${collab.map(() => "?").join(",")}) GROUP BY record_id`,
      ...collab.map((c) => c.id)
    )
    : [];
  const replyCount = new Map(collabReplies.map((r) => [r.record_id, Number(r.c)]));

  const files = tab === "materials"
    ? await all<{ id: string; name: string }>("SELECT id, name FROM files WHERE school_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100", user.school_id)
    : [];
  const students = tab === "groups" && classIds.size
    ? await all<Student>(
      `SELECT e.class_id, u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.role = 'student' AND e.class_id IN (${[...classIds].map(() => "?").join(",")}) ORDER BY u.name LIMIT 300`,
      ...[...classIds]
    )
    : [];

  const openTasks = tasks.filter((t) => t.status !== "done");
  const overdueTasks = openTasks.filter((t) => {
    const due = parseMeta(t.meta).due_date;
    return !!due && new Date(`${due}T23:59:59`).getTime() < Date.now();
  });

  const tabs = [
    { href: "/teacher-tools", label: "Overview", active: tab === "overview" },
    { href: "/teacher-tools?tab=plans", label: "Lesson plans", active: tab === "plans" },
    { href: "/teacher-tools?tab=materials", label: "Materials", active: tab === "materials" },
    { href: "/teacher-tools?tab=prep", label: "Prep", active: tab === "prep" },
    { href: "/teacher-tools?tab=groups", label: "Groups", active: tab === "groups" },
    { href: "/teacher-tools?tab=tasks", label: "Tasks", active: tab === "tasks" },
    { href: "/teacher-tools?tab=feedback", label: "Feedback", active: tab === "feedback" },
    { href: "/teacher-tools?tab=collab", label: "Collaboration", active: tab === "collab" },
    { href: "/teacher-tools?tab=templates", label: "Templates", active: tab === "templates" },
    { href: "/teacher-tools?tab=workspace", label: "My workspace", active: tab === "workspace" },
    { href: "/teacher-tools?tab=workload", label: "Workload", active: tab === "workload" },
    { href: "/teacher-tools?tab=reporting", label: "Reporting", active: tab === "reporting" },
    { href: "/teacher-tools?tab=report", label: "Report", active: tab === "report" },
  ];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Teacher workspace"
        title="Teacher Tools"
        subtitle="Plan lessons, prepare classes, organize your workload, and collaborate with colleagues. Every record is school-scoped and checked on the server."
        actions={<Badge tone="blue"><Icon name="shield" size={12} /> Staff only</Badge>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Changes saved.</Alert></div> : null}
      {params.created ? <div className="mb-2"><Alert tone="success">Record created.</Alert></div> : null}
      {params.deleted ? <div className="mb-2"><Alert tone="success">Record deleted.</Alert></div> : null}
      {params.replied ? <div className="mb-2"><Alert tone="success">Reply added.</Alert></div> : null}

      <Tabs items={tabs} wrap />
      <form action="/teacher-tools" className="row wrap mb-2" style={{ gap: 8 }}>
        <input type="hidden" name="tab" value={tab} />
        <input name="q" defaultValue={params.q || ""} placeholder="Search teacher records" aria-label="Search teacher records" style={{ flex: 1, minWidth: 200 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {q ? <Link className="btn btn-sm" href={`/teacher-tools?tab=${tab}`}>Clear</Link> : null}
      </form>

      {tab === "overview" ? (
        <div className="stack">
          <div className="grid grid-4">
            <Stat label="Lesson plans" value={countFor("lesson_plan")} hint={`${countFor("lesson_plan", "active")} active`} icon="bookOpen" />
            <Stat label="Open tasks" value={countFor("teacher_task", "open") + countFor("teacher_task", "doing")} hint={`${overdueTasks.length} overdue`} icon="assignments" tone={overdueTasks.length ? "red" : "blue"} />
            <Stat label="Prep checklists" value={countFor("prep_checklist")} hint="Classroom readiness" icon="checkCircle" tone="green" />
            <Stat label="Shared notes" value={countFor("teacher_collab")} hint="Staff collaboration" icon="comment" tone="purple" />
          </div>
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Recent teacher work" subtitle="Records you can access, newest first" action={<Link className="btn btn-sm" href="/teacher-tools?tab=plans">Open plans <Icon name="arrowRight" /></Link>} />
              {recent.length ? (
                <div className="list">
                  {recent.map((r) => (
                    <Link key={r.id} href={recordHref(r)} className="list-item" style={{ textDecoration: "none", color: "inherit" }}>
                      <div className="list-icon"><Icon name={recordIcon(r.app)} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}><span className="title truncate">{r.title}</span><Badge tone={tone(r.status)}>{r.status}</Badge></div>
                        <div className="sub truncate">{recordLabel(r.app)} · {r.owner_name || "Staff"} · {timeAgo(r.updated_at)}</div>
                      </div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  ))}
                </div>
              ) : <Empty icon="bookOpen" title="No teacher records yet" message="Create a lesson plan, checklist, task, or collaboration note to begin." />}
            </Card>
            <div className="stack">
              <Card>
                <CardHeader title="Workload" subtitle="Your open work at a glance" />
                <div className="card-body stack-sm">
                  <div className="row-between"><span>Open tasks</span><strong>{openTasks.length}</strong></div>
                  <div className="row-between"><span>Overdue tasks</span><strong style={{ color: overdueTasks.length ? "var(--red)" : undefined }}>{overdueTasks.length}</strong></div>
                  <div className="row-between"><span>Draft lesson plans</span><strong>{countFor("lesson_plan", "draft")}</strong></div>
                  <div className="row-between"><span>Materials</span><strong>{countFor("teaching_material")}</strong></div>
                  <div className="row-between"><span>Templates</span><strong>{countFor("teacher_template")}</strong></div>
                  <Link className="btn btn-sm mt-2" href="/teacher-tools?tab=tasks"><Icon name="assignments" /> Open task board</Link>
                </div>
              </Card>
              <Card>
                <CardHeader title="Quick create" />
                <div className="card-body stack-sm">
                  <Link className="btn btn-sm" href="/teacher-tools?tab=plans#create-plan"><Icon name="plus" /> Lesson plan</Link>
                  <Link className="btn btn-sm" href="/teacher-tools?tab=prep#create-prep"><Icon name="checkCircle" /> Prep checklist</Link>
                  <Link className="btn btn-sm" href="/teacher-tools?tab=tasks#create-task"><Icon name="assignments" /> Teacher task</Link>
                  <Link className="btn btn-sm" href="/teacher-tools?tab=collab#create-collab"><Icon name="comment" /> Collaboration note</Link>
                </div>
              </Card>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "plans" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Lesson plans" subtitle={`${plans.length} plan${plans.length === 1 ? "" : "s"} you can access`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=lesson_plan"><Icon name="download" /> Report CSV</a>} />
              {plans.length ? (
                <div className="list">
                  {plans.map((p) => {
                    const meta = parseMeta(p.meta);
                    return (
                      <div key={p.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                        <Link href={`/teacher-tools/plans/${p.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="bookOpen" /></div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="row wrap" style={{ gap: 6 }}><span className="title">{p.title}</span><Badge tone={tone(meta.archived_at ? "archived" : p.status)}>{p.status}</Badge>{meta.class_id ? <Badge tone="blue">{classNames.get(meta.class_id) || "Class"}</Badge> : null}<RecordBadges rec={p} /></div>
                            <div className="sub truncate">{meta.objectives || p.subtitle || "No objectives recorded"}</div>
                            <div className="tiny muted" style={{ marginTop: 3 }}>v{meta.version || 1} · {meta.shared_with?.length || 0} shared · updated {timeAgo(p.updated_at)}</div>
                          </div>
                          <Icon name="chevron-right" className="muted" />
                        </Link>
                        <RecordActions rec={p} history={historyFor(p.id)} returnTo="/teacher-tools?tab=plans" {...workflowProps} />
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="bookOpen" title="No lesson plans" message="Create a plan with objectives, standards, materials, differentiation and assessment." />}
            </Card>
          </div>
          <Card id="create-plan">
            <CardHeader title="Create a lesson plan" subtitle="Staff-only. Class plans are visible to staff who can access that class." />
            <form action={createLessonPlan}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="plan_title" required><input id="plan_title" name="title" required maxLength={160} placeholder="e.g. Photosynthesis investigation" /></Field>
                <div className="form-grid">
                  <Field label="Class" htmlFor="plan_class"><select id="plan_class" name="class_id" defaultValue=""><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <Field label="Status" htmlFor="plan_status"><select id="plan_status" name="status" defaultValue="draft"><option value="draft">Draft</option><option value="active">Active</option><option value="archived">Archived</option></select></Field>
                </div>
                <Field label="Visibility" htmlFor="plan_visibility"><select id="plan_visibility" name="visibility" defaultValue="private"><option value="private">Private to me</option><option value="class">Class staff</option><option value="school">All school staff</option></select></Field>
                <Field label="Objectives" htmlFor="plan_objectives"><textarea id="plan_objectives" name="objectives" rows={3} maxLength={4000} placeholder="What should students know or be able to do?" /></Field>
                <Field label="Standards" htmlFor="plan_standards"><input id="plan_standards" name="standards" maxLength={2000} placeholder="e.g. NGSS MS-LS1-6" /></Field>
                <Field label="Materials" htmlFor="plan_materials"><textarea id="plan_materials" name="materials" rows={2} maxLength={3000} placeholder="One item per line" /></Field>
                <Field label="Differentiation" htmlFor="plan_differentiation"><textarea id="plan_differentiation" name="differentiation" rows={2} maxLength={3000} placeholder="Supports, extensions, groupings" /></Field>
                <Field label="Assessment" htmlFor="plan_assessment"><textarea id="plan_assessment" name="assessment" rows={2} maxLength={3000} placeholder="Exit ticket, observation, quiz" /></Field>
                <Field label="Lesson body" htmlFor="plan_body"><textarea id="plan_body" name="body" rows={4} maxLength={12000} placeholder="Sequence, questions, timing" /></Field>
                {staff.length ? <Field label="Share with staff" htmlFor="plan_shared" hint="Hold Ctrl or Command to select more than one person."><select id="plan_shared" name="shared_with" multiple size={Math.min(6, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name} — {s.role.replace("_", " ")}</option>)}</select></Field> : null}
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create lesson plan</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "materials" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Teaching materials" subtitle={`${materials.length} resource${materials.length === 1 ? "" : "s"}`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teaching_material"><Icon name="download" /> Report CSV</a>} />
              {materials.length ? (
                <div className="grid grid-auto">
                  {materials.map((m) => {
                    const meta = parseMeta(m.meta);
                    return (
                      <Card key={m.id}>
                        <div className="card-body">
                          <div className="row-between"><div className="list-icon"><Icon name={meta.kind === "file" ? "file" : meta.kind === "note" ? "notes" : "link"} /></div><Badge tone={tone(m.visibility)}>{m.visibility}</Badge></div>
                          <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{m.title}</h3>
                          <div className="small muted">{meta.class_id ? classNames.get(meta.class_id) || "Class" : "No class"} · {meta.kind || "link"}</div>
                          <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{m.body ? `${m.body.slice(0, 110)}${m.body.length > 110 ? "…" : ""}` : "No description."}</p>
                          <div className="row wrap" style={{ gap: 5 }}>{(meta.tags || []).slice(0, 4).map((t) => <Badge key={t}>{t}</Badge>)}</div>
                          <div className="row-between mt-2"><span className="tiny muted">{m.owner_name || "Staff"}</span><Link className="btn btn-sm" href={`/teacher-tools/materials/${m.id}`}>Open <Icon name="arrowRight" /></Link></div>
                          <div className="mt-1"><RecordBadges rec={m} /></div>
                          <RecordActions rec={m} history={historyFor(m.id)} returnTo="/teacher-tools?tab=materials" {...workflowProps} />
                        </div>
                      </Card>
                    );
                  })}
                </div>
              ) : <Empty icon="link" title="No materials yet" message="Add a safe https link, a school file reference, or a teaching note." />}
            </Card>
          </div>
          <Card id="create-material">
            <CardHeader title="Add teaching material" subtitle="Links must use https. File references are checked against your school." />
            <form action={createMaterial}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="material_title" required><input id="material_title" name="title" required maxLength={160} /></Field>
                <div className="form-grid">
                  <Field label="Kind" htmlFor="material_kind"><select id="material_kind" name="kind" defaultValue="link"><option value="link">Link</option><option value="file">School file</option><option value="note">Teaching note</option></select></Field>
                  <Field label="Class" htmlFor="material_class"><select id="material_class" name="class_id" defaultValue=""><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                </div>
                <Field label="Visibility" htmlFor="material_visibility"><select id="material_visibility" name="visibility" defaultValue="private"><option value="private">Private</option><option value="class">Class staff</option><option value="school">All school staff</option></select></Field>
                <Field label="HTTPS link" htmlFor="material_url"><input id="material_url" name="url" type="url" placeholder="https://…" maxLength={700} /></Field>
                {files.length ? <Field label="School file (optional)" htmlFor="material_file"><select id="material_file" name="file_id" defaultValue=""><option value="">No file</option>{files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field> : null}
                <Field label="Tags" htmlFor="material_tags" hint="Comma separated"><input id="material_tags" name="tags" maxLength={300} placeholder="lab, video, reading" /></Field>
                <Field label="Description" htmlFor="material_description"><textarea id="material_description" name="description" rows={3} maxLength={6000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add material</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "prep" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Classroom prep checklists" subtitle={`${prep.length} checklist${prep.length === 1 ? "" : "s"}`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=prep_checklist"><Icon name="download" /> Report CSV</a>} />
              {prep.length ? (
                <div className="list">
                  {prep.map((p) => {
                    const meta = parseMeta(p.meta);
                    const total = meta.items?.length || 0;
                    const done = prepDone.get(p.id) || 0;
                    return (
                      <div key={p.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                        <Link href={`/teacher-tools/prep/${p.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="checkCircle" /></div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="row wrap" style={{ gap: 6 }}><span className="title">{p.title}</span>{meta.class_id ? <Badge tone="blue">{classNames.get(meta.class_id) || "Class"}</Badge> : null}{meta.due_date ? <Badge tone="amber">Due {formatDate(meta.due_date)}</Badge> : null}<RecordBadges rec={p} /></div>
                            <div className="sub">{done} of {total} done · {meta.shared_with?.length || 0} shared</div>
                            <div className="mt-1"><Progress value={total ? (done / total) * 100 : 0} tone={done === total && total ? "green" : "blue"} /></div>
                          </div>
                          <Icon name="chevron-right" className="muted" />
                        </Link>
                        <RecordActions rec={p} history={historyFor(p.id)} returnTo="/teacher-tools?tab=prep" {...workflowProps} />
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="checkCircle" title="No prep checklists" message="Create a checklist for materials, room setup, copies and safety." />}
            </Card>
          </div>
          <Card id="create-prep">
            <CardHeader title="Create a prep checklist" subtitle="Each item is saved and can be checked off by you." />
            <form action={createPrepChecklist}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="prep_title" required><input id="prep_title" name="title" required maxLength={160} placeholder="e.g. Lab setup — Period 2" /></Field>
                <div className="form-grid">
                  <Field label="Class" htmlFor="prep_class"><select id="prep_class" name="class_id" defaultValue=""><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <Field label="Due date" htmlFor="prep_due"><input id="prep_due" name="due_date" type="date" /></Field>
                </div>
                <Field label="Checklist items" htmlFor="prep_items" hint="One item per line." required><textarea id="prep_items" name="items" rows={5} required maxLength={8000} placeholder={"Print lab sheets\nSet out goggles\nCheck sink and towels"} /></Field>
                <Field label="Notes" htmlFor="prep_notes"><textarea id="prep_notes" name="notes" rows={2} maxLength={4000} /></Field>
                {staff.length ? <Field label="Share with staff" htmlFor="prep_shared"><select id="prep_shared" name="shared_with" multiple size={Math.min(5, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field> : null}
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create checklist</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "groups" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Differentiation groups" subtitle={`${groups.length} group${groups.length === 1 ? "" : "s"}`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=differentiation_group"><Icon name="download" /> Report CSV</a>} />
              {groups.length ? (
                <div className="grid grid-auto">
                  {groups.map((g) => {
                    const meta = parseMeta(g.meta);
                    return (
                      <Card key={g.id}>
                        <div className="card-body">
                          <div className="row-between"><div className="list-icon"><Icon name="users" /></div><Badge tone="purple">{meta.tier || "Group"}</Badge></div>
                          <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{g.title}</h3>
                          <div className="small muted">{meta.class_id ? classNames.get(meta.class_id) || "Class" : "No class"} · {meta.students?.length || 0} students</div>
                          <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{meta.strategy || g.body || "No strategy recorded."}</p>
                          <div className="row-between"><span className="tiny muted">{g.owner_name || "Staff"}</span><Link className="btn btn-sm" href={`/teacher-tools/groups/${g.id}`}>Open <Icon name="arrowRight" /></Link></div>
                          <div className="mt-1"><RecordBadges rec={g} /></div>
                          <RecordActions rec={g} history={historyFor(g.id)} returnTo="/teacher-tools?tab=groups" {...workflowProps} />
                        </div>
                      </Card>
                    );
                  })}
                </div>
              ) : <Empty icon="users" title="No differentiation groups" message="Group students by a support need and record the strategy." />}
            </Card>
          </div>
          <Card id="create-group">
            <CardHeader title="Create a differentiation group" subtitle="Only students enrolled in the selected class can be added." />
            <form action={createDifferentiationGroup}>
              <div className="card-body stack-sm">
                <Field label="Group name" htmlFor="group_title" required><input id="group_title" name="title" required maxLength={160} placeholder="e.g. Guided reading — support" /></Field>
                <div className="form-grid">
                  <Field label="Class" htmlFor="group_class" required><select id="group_class" name="class_id" required defaultValue=""><option value="" disabled>Choose a class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <Field label="Support tier" htmlFor="group_tier"><input id="group_tier" name="tier" maxLength={80} placeholder="Targeted support" /></Field>
                </div>
                <Field label="Students" htmlFor="group_students" hint="Choose students from one class." required>
                  <select id="group_students" name="student_ids" multiple required size={Math.min(12, Math.max(4, students.length))}>
                    {classRows.map((c) => {
                      const rows = students.filter((s) => s.class_id === c.id);
                      return rows.length ? <optgroup key={c.id} label={c.name}>{rows.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup> : null;
                    })}
                  </select>
                </Field>
                <Field label="Strategy" htmlFor="group_strategy"><textarea id="group_strategy" name="strategy" rows={3} maxLength={4000} placeholder="Scaffolds, grouping, materials, checkpoints" /></Field>
                <Field label="Notes" htmlFor="group_notes"><textarea id="group_notes" name="notes" rows={2} maxLength={6000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create group</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "tasks" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Teacher tasks" subtitle={`${openTasks.length} open · ${overdueTasks.length} overdue`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_task"><Icon name="download" /> Report CSV</a>} />
              {tasks.length ? (
                <div className="list">
                  {tasks.map((t) => {
                    const meta = parseMeta(t.meta);
                    const overdue = t.status !== "done" && meta.due_date && new Date(`${meta.due_date}T23:59:59`).getTime() < Date.now();
                    return (
                      <div key={t.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name={t.status === "done" ? "checkCircle" : "assignments"} /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 6 }}><span className="title">{t.title}</span><Badge tone={tone(t.status)}>{t.status}</Badge><Badge tone={tone(t.subtitle || "normal")}>{priorityLabel(t.subtitle)}</Badge>{overdue ? <Badge tone="red">Overdue</Badge> : null}</div>
                          <div className="sub">{meta.due_date ? `Due ${formatDate(meta.due_date)}` : "No due date"}{meta.class_id ? ` · ${classNames.get(meta.class_id) || "Class"}` : ""}</div>
                          {t.body ? <div className="tiny muted" style={{ marginTop: 3 }}>{t.body.slice(0, 180)}</div> : null}
                          <div className="row wrap mt-1" style={{ gap: 5 }}>
                            {t.status !== "done" ? <form action={updateTeacherTask}><input type="hidden" name="task_id" value={t.id} /><input type="hidden" name="status" value="done" /><button className="btn btn-sm" type="submit">Mark done</button></form> : null}
                            {t.status === "open" ? <form action={updateTeacherTask}><input type="hidden" name="task_id" value={t.id} /><input type="hidden" name="status" value="doing" /><button className="btn btn-sm" type="submit">Start</button></form> : null}
                            <details>
                              <summary className="btn btn-sm">Edit</summary>
                              <form action={updateTeacherTask} className="stack-sm" style={{ marginTop: 8 }}>
                                <input type="hidden" name="task_id" value={t.id} />
                                <input name="title" defaultValue={t.title} maxLength={180} aria-label="Task title" />
                                <div className="form-grid">
                                  <select name="priority" defaultValue={t.subtitle || "normal"} aria-label="Priority"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select>
                                  <input name="due_date" type="date" defaultValue={meta.due_date || ""} aria-label="Due date" />
                                </div>
                                <textarea name="notes" rows={2} defaultValue={t.body || ""} maxLength={3000} aria-label="Task notes" />
                                <button className="btn btn-sm btn-primary" type="submit">Save task</button>
                              </form>
                            </details>
                            <form action={deleteTeacherTask}><input type="hidden" name="task_id" value={t.id} /><button className="btn btn-sm btn-danger" type="submit">Delete</button></form>
                          </div>
                          <RecordActions rec={t} history={historyFor(t.id)} returnTo="/teacher-tools?tab=tasks" {...workflowProps} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="assignments" title="No tasks" message="Add grading, planning, copies, meetings and follow-ups." />}
            </Card>
          </div>
          <Card id="create-task">
            <CardHeader title="Add a teacher task" subtitle="Private to you unless a school administrator reviews the workload." />
            <form action={createTeacherTask}>
              <div className="card-body stack-sm">
                <Field label="Task" htmlFor="task_title" required><input id="task_title" name="title" required maxLength={180} placeholder="e.g. Grade lab reports" /></Field>
                <div className="form-grid">
                  <Field label="Priority" htmlFor="task_priority"><select id="task_priority" name="priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field>
                  <Field label="Due date" htmlFor="task_due"><input id="task_due" name="due_date" type="date" /></Field>
                </div>
                <Field label="Class (optional)" htmlFor="task_class"><select id="task_class" name="class_id" defaultValue=""><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Notes" htmlFor="task_notes"><textarea id="task_notes" name="notes" rows={3} maxLength={3000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add task</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "feedback" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Feedback bank" subtitle={`${feedback.length} reusable comment${feedback.length === 1 ? "" : "s"}`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=feedback_bank"><Icon name="download" /> Report CSV</a>} />
              {feedback.length ? (
                <div className="grid grid-auto">
                  {feedback.map((f) => (
                    <Card key={f.id}>
                      <div className="card-body">
                        <div className="row-between"><Badge tone="purple">{f.subtitle || "General"}</Badge><Badge tone={tone(f.visibility)}>{f.visibility}</Badge></div>
                        <h3 style={{ fontSize: 15, margin: "10px 0 5px" }}>{f.title}</h3>
                        <p className="small" style={{ whiteSpace: "pre-wrap", margin: "0 0 10px" }}>{f.body}</p>
                        <div className="row wrap"><CopyButton text={f.body || ""} /><details><summary className="btn btn-sm">Edit</summary><form action={updateFeedbackItem} className="stack-sm" style={{ marginTop: 8 }}><input type="hidden" name="feedback_id" value={f.id} /><input name="label" defaultValue={f.title} maxLength={120} aria-label="Feedback label" /><div className="form-grid"><input name="category" defaultValue={f.subtitle || "General"} maxLength={80} aria-label="Feedback category" /><select name="visibility" defaultValue={f.visibility} aria-label="Feedback visibility"><option value="private">Private</option><option value="school">All school staff</option></select></div><textarea name="text" rows={3} defaultValue={f.body || ""} maxLength={3000} aria-label="Feedback text" /><button className="btn btn-sm btn-primary" type="submit">Save feedback</button></form></details><form action={deleteFeedbackItem}><input type="hidden" name="feedback_id" value={f.id} /><button className="btn btn-sm btn-danger" type="submit">Delete</button></form></div>
                        <div className="mt-1"><RecordBadges rec={f} /></div>
                        <RecordActions rec={f} history={historyFor(f.id)} returnTo="/teacher-tools?tab=feedback" {...workflowProps} />
                      </div>
                    </Card>
                  ))}
                </div>
              ) : <Empty icon="comment" title="No feedback comments" message="Save clear, reusable feedback for common strengths and next steps." />}
            </Card>
          </div>
          <Card id="create-feedback">
            <CardHeader title="Add feedback" subtitle="Use specific, actionable language." />
            <form action={createFeedbackItem}>
              <div className="card-body stack-sm">
                <Field label="Label" htmlFor="feedback_label" required><input id="feedback_label" name="label" required maxLength={120} placeholder="e.g. Strong evidence use" /></Field>
                <div className="form-grid">
                  <Field label="Category" htmlFor="feedback_category"><input id="feedback_category" name="category" maxLength={80} placeholder="Writing" /></Field>
                  <Field label="Visibility" htmlFor="feedback_visibility"><select id="feedback_visibility" name="visibility" defaultValue="private"><option value="private">Private</option><option value="school">All school staff</option></select></Field>
                </div>
                <Field label="Feedback text" htmlFor="feedback_text" required><textarea id="feedback_text" name="text" rows={4} required maxLength={3000} placeholder="You used evidence from two sources to support your claim…" /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save feedback</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "collab" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Teacher collaboration" subtitle={`${collab.length} note${collab.length === 1 ? "" : "s"}`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_collab"><Icon name="download" /> Report CSV</a>} />
              {collab.length ? (
                <div className="list">
                  {collab.map((c) => {
                    const meta = parseMeta(c.meta);
                    return (
                      <div key={c.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                        <Link href={`/teacher-tools/collab/${c.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="comment" /></div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="row wrap" style={{ gap: 6 }}><span className="title">{c.title}</span><Badge tone={tone(c.status)}>{c.status}</Badge>{meta.class_id ? <Badge tone="blue">{classNames.get(meta.class_id) || "Class"}</Badge> : null}<RecordBadges rec={c} /></div>
                            <div className="sub truncate">{c.body || "No note body"}</div>
                            <div className="tiny muted" style={{ marginTop: 3 }}>{meta.shared_with?.length || 0} shared · {replyCount.get(c.id) || 0} replies · {timeAgo(c.updated_at)}</div>
                          </div>
                          <Icon name="chevron-right" className="muted" />
                        </Link>
                        <details style={{ marginTop: 6 }}>
                          <summary className="btn btn-sm">Edit note</summary>
                          <form action={updateCollabNoteAction} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="note_id" value={c.id} />
                            <input name="title" defaultValue={c.title} maxLength={180} aria-label="Note title" required />
                            <select name="class_id" defaultValue={meta.class_id || ""} aria-label="Note class"><option value="">No class</option>{classRows.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}</select>
                            <textarea name="body" rows={3} defaultValue={c.body || ""} maxLength={8000} aria-label="Note body" required />
                            <button className="btn btn-sm btn-primary" type="submit">Save note</button>
                          </form>
                        </details>
                        <RecordActions rec={c} history={historyFor(c.id)} returnTo="/teacher-tools?tab=collab" {...workflowProps} />
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="comment" title="No collaboration notes" message="Share a planning question, handoff, or co-teaching note with selected staff." />}
            </Card>
          </div>
          <Card id="create-collab">
            <CardHeader title="Start a collaboration note" subtitle="Only selected staff and school administrators can read it." />
            <form action={createCollabNote}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="collab_title" required><input id="collab_title" name="title" required maxLength={180} placeholder="e.g. Co-teaching plan for Thursday" /></Field>
                <Field label="Class (optional)" htmlFor="collab_class"><select id="collab_class" name="class_id" defaultValue=""><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Note" htmlFor="collab_body" required><textarea id="collab_body" name="body" rows={5} required maxLength={8000} placeholder="What do colleagues need to know or decide?" /></Field>
                {staff.length ? <Field label="Share with staff" htmlFor="collab_shared" required><select id="collab_shared" name="shared_with" multiple required size={Math.min(6, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name} — {s.role.replace("_", " ")}</option>)}</select></Field> : null}
                <button className="btn btn-primary" type="submit"><Icon name="share" /> Share note</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "templates" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Reusable templates" subtitle={`${templates.length} template${templates.length === 1 ? "" : "s"}`} action={<div className="row wrap" style={{ gap: 6 }}><Link className="btn btn-sm" href="/teacher-tools/templates">Open template library</Link><a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_template"><Icon name="download" /> Report CSV</a></div>} />
              {templates.length ? (
                <div className="grid grid-auto">
                  {templates.map((t) => {
                    const meta = parseMeta(t.meta);
                    return (
                      <Card key={t.id}>
                        <div className="card-body">
                          <div className="row-between"><div className="list-icon"><Icon name="docs" /></div><Badge tone="purple">{meta.kind || "lesson"}</Badge></div>
                          <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{t.title}</h3>
                          <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{t.body ? `${t.body.slice(0, 110)}${t.body.length > 110 ? "…" : ""}` : "No description."}</p>
                          <div className="row-between"><span className="tiny muted">{t.visibility}</span><Link className="btn btn-sm" href={`/teacher-tools/templates/${t.id}`}>Open <Icon name="arrowRight" /></Link></div>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              ) : <Empty icon="docs" title="No templates" message="Save a lesson, prep, task, or feedback structure for reuse." />}
            </Card>
          </div>
          <Card id="create-template">
            <CardHeader title="Create a template" subtitle="New templates start as private drafts. Review and share them in the template library." />
            <form action={createTeacherTemplate}>
              <div className="card-body stack-sm">
                <Field label="Title" htmlFor="template_title" required><input id="template_title" name="title" required maxLength={160} /></Field>
                <div className="form-grid">
                  <Field label="Kind" htmlFor="template_kind"><select id="template_kind" name="kind" defaultValue="lesson"><option value="lesson">Lesson plan</option><option value="prep">Prep checklist</option><option value="task">Teacher task</option><option value="feedback">Feedback comment</option></select></Field>
                  <Field label="Visibility" htmlFor="template_visibility"><select id="template_visibility" name="visibility" defaultValue="private"><option value="private">Private draft</option><option value="school">All school staff</option></select></Field>
                </div>
                <Field label="Description" htmlFor="template_description"><textarea id="template_description" name="description" rows={2} maxLength={3000} /></Field>
                <Field label="Objectives" htmlFor="template_objectives"><textarea id="template_objectives" name="objectives" rows={2} maxLength={4000} /></Field>
                <div className="form-grid">
                  <Field label="Standards" htmlFor="template_standards"><input id="template_standards" name="standards" maxLength={2000} /></Field>
                  <Field label="Priority" htmlFor="template_priority"><select id="template_priority" name="priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field>
                </div>
                <Field label="Materials" htmlFor="template_materials"><textarea id="template_materials" name="materials" rows={2} maxLength={3000} /></Field>
                <Field label="Differentiation" htmlFor="template_differentiation"><textarea id="template_differentiation" name="differentiation" rows={2} maxLength={3000} /></Field>
                <Field label="Assessment" htmlFor="template_assessment"><textarea id="template_assessment" name="assessment" rows={2} maxLength={3000} /></Field>
                <Field label="Checklist items" htmlFor="template_items" hint="Used by prep templates. One per line."><textarea id="template_items" name="items" rows={3} maxLength={8000} /></Field>
                <Field label="Feedback text" htmlFor="template_feedback"><textarea id="template_feedback" name="feedback_text" rows={2} maxLength={3000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create template</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "workspace" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Saved workspaces" subtitle={`${workspaces.length} workspace${workspaces.length === 1 ? "" : "s"} you can open`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_workspace"><Icon name="download" /> Report CSV</a>} />
              {workspaces.length ? (
                <div className="stack-sm">
                  {workspaces.map((w) => {
                    const meta = parseMeta(w.meta);
                    const links = Array.isArray(meta.quick_links) ? meta.quick_links as Array<{ label: string; url: string }> : [];
                    const widgets = Array.isArray(meta.widgets) ? meta.widgets as string[] : [];
                    const review = reviewMeta(w);
                    return (
                      <div key={w.id} className="list-item" style={{ alignItems: "flex-start", borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                        <div className="list-icon"><Icon name="grid" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 6 }}><span className="title">{w.title}</span><Badge tone="blue">{String(meta.layout || "board")}</Badge><RecordBadges rec={w} /></div>
                          <div className="sub">{(meta.widgets || []).length} widgets · {links.length} quick links · {w.visibility}</div>
                          {links.length ? <div className="row wrap mt-1" style={{ gap: 6 }}>{links.slice(0, 5).map((link) => <a key={`${link.label}-${link.url}`} className="btn btn-sm" href={link.url}>{link.label}</a>)}</div> : null}
                          {review.note ? <div className="tiny muted mt-1">Review: {review.note}</div> : null}
                          <details style={{ marginTop: 6 }}>
                            <summary className="btn btn-sm">Edit workspace</summary>
                            <form action={updateTeacherWorkspaceAction} className="stack-sm" style={{ marginTop: 8 }}>
                              <input type="hidden" name="record_id" value={w.id} />
                              <input name="title" defaultValue={w.title} maxLength={160} aria-label="Workspace title" required />
                              <select name="layout" defaultValue={String(meta.layout || "board")} aria-label="Workspace layout"><option value="board">Board</option><option value="grid">Grid</option><option value="list">List</option></select>
                              <div className="row wrap" style={{ gap: 10 }}>
                                {["lesson_plans", "materials", "prep", "tasks", "collab", "reports", "calendar"].map((widget) => (
                                  <label key={widget} className="row" style={{ gap: 4 }}><input type="checkbox" name="widgets" value={widget} defaultChecked={widgets.includes(widget)} /> <span className="small">{widget.replaceAll("_", " ")}</span></label>
                                ))}
                              </div>
                              <textarea name="quick_links" rows={3} defaultValue={links.map((link) => `${link.label} | ${link.url}`).join("\n")} placeholder="Label | https://example.org" aria-label="Quick links" />
                              <textarea name="notes" rows={2} defaultValue={String(meta.notes || w.body || "")} maxLength={2000} aria-label="Workspace notes" />
                              <select name="visibility" defaultValue={w.visibility} aria-label="Workspace visibility"><option value="private">Private</option><option value="school">All school staff</option></select>
                              <button className="btn btn-sm btn-primary" type="submit">Save workspace</button>
                            </form>
                          </details>
                          <RecordActions rec={w} history={historyFor(w.id)} returnTo="/teacher-tools?tab=workspace" {...workflowProps} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="grid" title="No saved workspaces" message="Build a workspace with the widgets and quick links you use each day." />}
            </Card>
          </div>
          <Card id="create-workspace">
            <CardHeader title="Create a workspace" subtitle="Choose the widgets, links and layout for a teaching day." />
            <form action={createTeacherWorkspaceAction}>
              <div className="card-body stack-sm">
                <Field label="Workspace name" htmlFor="workspace_title" required><input id="workspace_title" name="title" required maxLength={160} placeholder="e.g. Monday grade 10" /></Field>
                <Field label="Layout" htmlFor="workspace_layout"><select id="workspace_layout" name="layout" defaultValue="board"><option value="board">Board</option><option value="grid">Grid</option><option value="list">List</option></select></Field>
                <Field label="Widgets" htmlFor="workspace_widgets" hint="Choose the panels you want on this workspace.">
                  <div id="workspace_widgets" className="row wrap" style={{ gap: 10 }}>
                    {["lesson_plans", "materials", "prep", "tasks", "collab", "reports", "calendar"].map((widget) => (
                      <label key={widget} className="row" style={{ gap: 4 }}><input type="checkbox" name="widgets" value={widget} defaultChecked={["lesson_plans", "tasks"].includes(widget)} /> <span className="small">{widget.replaceAll("_", " ")}</span></label>
                    ))}
                  </div>
                </Field>
                <Field label="Quick links" htmlFor="workspace_links" hint="One per line: Label | https://example.org"><textarea id="workspace_links" name="quick_links" rows={3} maxLength={6000} placeholder={"Plan book | https://example.org/plan\nGrade book | /analytics"} /></Field>
                <Field label="Notes" htmlFor="workspace_notes"><textarea id="workspace_notes" name="notes" rows={2} maxLength={2000} /></Field>
                <Field label="Visibility" htmlFor="workspace_visibility"><select id="workspace_visibility" name="visibility" defaultValue="private"><option value="private">Private</option><option value="school">All school staff</option></select></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create workspace</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "workload" ? (
        <div className="stack">
          <div className="grid grid-4">
            <Stat label="Open tasks" value={openTasks.length} hint="Across your classes" icon="assignments" />
            <Stat label="Due this week" value={openTasks.filter((t) => { const due = parseMeta(t.meta).due_date; return !!due && new Date(`${due}T23:59:59`).getTime() >= Date.now() && new Date(`${due}T23:59:59`).getTime() < Date.now() + 7 * 86400000; }).length} hint="Next 7 days" icon="calendar" tone="blue" />
            <Stat label="Overdue" value={overdueTasks.length} hint="Needs attention" icon="warning" tone={overdueTasks.length ? "red" : "green"} />
            <Stat label="High priority" value={openTasks.filter((t) => ["high", "urgent"].includes(String(t.subtitle))).length} hint="High or urgent" icon="target" tone="amber" />
          </div>
          <Card>
            <CardHeader title="Workload board" subtitle="Your tasks by priority and due date. Share or review a task with a colleague." action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_task"><Icon name="download" /> Report CSV</a>} />
            {tasks.length ? (
              <div className="card-body stack-sm">
                {["urgent", "high", "normal", "low"].map((priority) => {
                  const group = tasks.filter((t) => (t.subtitle || "normal") === priority);
                  if (!group.length) return null;
                  return (
                    <div key={priority}>
                      <div className="row-between mb-1"><strong className="small" style={{ textTransform: "capitalize" }}>{priorityLabel(priority)}</strong><Badge tone={tone(priority)}>{group.length}</Badge></div>
                      {group.map((t) => (
                        <div key={t.id} className="list-item" style={{ alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name={t.status === "done" ? "checkCircle" : "assignments"} /></div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="row wrap" style={{ gap: 6 }}><span className="title">{t.title}</span><Badge tone={tone(t.status)}>{t.status}</Badge><RecordBadges rec={t} /></div>
                            <div className="sub">{parseMeta(t.meta).due_date ? `Due ${formatDate(String(parseMeta(t.meta).due_date))}` : "No due date"}</div>
                            <RecordActions rec={t} history={historyFor(t.id)} returnTo="/teacher-tools?tab=workload" {...workflowProps} />
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="assignments" title="No tasks to plan" message="Add teacher tasks on the Tasks tab, then plan your week here." />}
          </Card>
        </div>
      ) : null}

      {tab === "reporting" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Saved teacher reports" subtitle={`${reports.length} report${reports.length === 1 ? "" : "s"}. Each run stores a snapshot for your scope.`} action={<a className="btn btn-sm" href="/api/teacher-tools/wave11/export?app=teacher_report"><Icon name="download" /> Report CSV</a>} />
              {reports.length ? (
                <div className="stack-sm">
                  {reports.map((r) => {
                    const meta = parseMeta(r.meta);
                    const scope = String(meta.scope || r.subtitle || "lesson_plan");
                    const recipients = Array.isArray(meta.recipients) ? meta.recipients as string[] : [];
                    return (
                      <div key={r.id} className="card" style={{ padding: 12 }}>
                        <div className="row-between"><strong>{r.title}</strong><Badge tone="blue">{scope.replaceAll("_", " ")}</Badge></div>
                        <div className="small muted">{Number(meta.range_days || 30)} days · {recipients.length} recipients · {Number(meta.runs || 0)} runs · last count {Number(meta.last_count || 0)}</div>
                        <div className="row wrap mt-2" style={{ gap: 6 }}>
                          <form action={runTeacherReportAction}><input type="hidden" name="record_id" value={r.id} /><button className="btn btn-sm btn-primary" type="submit"><Icon name="play" /> Run report</button></form>
                          <a className="btn btn-sm" href={`/api/teacher-tools/wave11/export?app=${encodeURIComponent(scope)}`}><Icon name="download" /> CSV</a>
                          <RecordBadges rec={r} />
                        </div>
                        <details style={{ marginTop: 6 }}>
                          <summary className="btn btn-sm">Edit report</summary>
                          <form action={updateTeacherReportAction} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="record_id" value={r.id} />
                            <input name="title" defaultValue={r.title} maxLength={160} aria-label="Report title" required />
                            <div className="form-grid">
                              <select name="scope" defaultValue={scope} aria-label="Report scope">
                                {["lesson_plan", "teaching_material", "prep_checklist", "differentiation_group", "teacher_task", "teacher_collab", "teacher_workspace"].map((s) => <option key={s} value={s}>{s.replaceAll("_", " ")}</option>)}
                              </select>
                              <input name="range_days" type="number" min={7} max={365} defaultValue={Number(meta.range_days || 30)} aria-label="Range days" />
                            </div>
                            <select name="recipients" multiple defaultValue={recipients} size={Math.min(5, Math.max(3, staff.length))} aria-label="Report recipients">{staff.filter((s) => s.id !== r.owner_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                            <textarea name="note" rows={2} defaultValue={String(meta.note || r.body || "")} maxLength={1000} aria-label="Report note" />
                            <button className="btn btn-sm btn-primary" type="submit">Save report</button>
                          </form>
                        </details>
                        <RecordActions rec={r} history={historyFor(r.id)} returnTo="/teacher-tools?tab=reporting" {...workflowProps} />
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="reports" title="No saved reports" message="Save a report scope, range and recipient list, then run it." />}
            </Card>
            <Card>
              <CardHeader title="Recent report runs" subtitle="Stored snapshots for your reports" />
              {reportRuns.length ? <div className="list">{reportRuns.slice(0, 10).map((run) => <div key={run.id} className="list-item"><div style={{ flex: 1 }}><div className="title" style={{ fontSize: 13 }}>{run.title}</div><div className="sub">{run.body || "No summary"} · {timeAgo(run.created_at)}</div></div></div>)}</div> : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>Run a saved report to store a snapshot.</p></div>}
            </Card>
          </div>
          <Card id="create-report">
            <CardHeader title="Create a teacher report" subtitle="The server counts only records you can read in your school." />
            <form action={createTeacherReportAction}>
              <div className="card-body stack-sm">
                <Field label="Report name" htmlFor="report_title" required><input id="report_title" name="title" required maxLength={160} placeholder="e.g. Weekly lesson plan review" /></Field>
                <Field label="Scope" htmlFor="report_scope"><select id="report_scope" name="scope" defaultValue="lesson_plan"><option value="lesson_plan">Lesson plans</option><option value="teaching_material">Teaching materials</option><option value="prep_checklist">Prep checklists</option><option value="differentiation_group">Differentiation groups</option><option value="teacher_task">Teacher tasks</option><option value="teacher_collab">Collaboration notes</option><option value="teacher_workspace">Teacher workspaces</option></select></Field>
                <div className="form-grid">
                  <Field label="Range (days)" htmlFor="report_range"><input id="report_range" name="range_days" type="number" min={7} max={365} defaultValue={30} /></Field>
                  <Field label="Recipients" htmlFor="report_recipients"><select id="report_recipients" name="recipients" multiple size={Math.min(5, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                </div>
                <Field label="Note" htmlFor="report_note"><textarea id="report_note" name="note" rows={2} maxLength={1000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create report</button>
              </div>
            </form>
          </Card>
        </div>
      ) : null}

      {tab === "report" ? (
        <div className="stack">
          <Card>
            <CardHeader title="Teacher workload report" subtitle="A printable summary of your accessible teacher records" action={<PrintButton />} />
            <div className="card-body">
              <div className="grid grid-4 mb-3">
                <Stat label="Lesson plans" value={countFor("lesson_plan")} hint={`${countFor("lesson_plan", "draft")} draft`} icon="bookOpen" />
                <Stat label="Open tasks" value={openTasks.length} hint={`${overdueTasks.length} overdue`} icon="assignments" tone={overdueTasks.length ? "red" : "blue"} />
                <Stat label="Prep checklists" value={countFor("prep_checklist")} hint="Classroom readiness" icon="checkCircle" tone="green" />
                <Stat label="Collaboration" value={countFor("teacher_collab")} hint="Shared notes" icon="comment" tone="purple" />
              </div>
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Area</th><th className="num">Records</th><th>Status summary</th></tr></thead>
                  <tbody>
                    {[
                      ["Lesson plans", "lesson_plan"],
                      ["Teaching materials", "teaching_material"],
                      ["Prep checklists", "prep_checklist"],
                      ["Differentiation groups", "differentiation_group"],
                      ["Teacher tasks", "teacher_task"],
                      ["Feedback comments", "feedback_bank"],
                      ["Collaboration notes", "teacher_collab"],
                      ["Templates", "teacher_template"],
                    ].map(([label, app]) => (
                      <tr key={app}>
                        <td><strong>{label}</strong></td>
                        <td className="num">{countFor(app)}</td>
                        <td className="small muted">{counts.filter((c) => c.app === app).map((c) => `${c.status}: ${c.c}`).join(" · ") || "No records"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint mt-2">This report reads only records your role can access. It does not include another school's data. Use Print report for a paper or PDF copy.</p>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}

function recordHref(rec: Rec): string {
  if (rec.app === "lesson_plan") return `/teacher-tools/plans/${rec.id}`;
  if (rec.app === "teaching_material") return `/teacher-tools/materials/${rec.id}`;
  if (rec.app === "prep_checklist") return `/teacher-tools/prep/${rec.id}`;
  if (rec.app === "differentiation_group") return `/teacher-tools/groups/${rec.id}`;
  if (rec.app === "teacher_collab") return `/teacher-tools/collab/${rec.id}`;
  if (rec.app === "teacher_template") return `/teacher-tools/templates/${rec.id}`;
  if (rec.app === "teacher_task") return "/teacher-tools?tab=tasks";
  if (rec.app === "feedback_bank") return "/teacher-tools?tab=feedback";
  if (rec.app === "teacher_workspace") return "/teacher-tools?tab=workspace";
  if (rec.app === "teacher_report") return "/teacher-tools?tab=reporting";
  return "/teacher-tools";
}

function recordIcon(app: string): "bookOpen" | "link" | "checkCircle" | "users" | "assignments" | "comment" | "docs" | "grid" | "reports" {
  if (app === "lesson_plan") return "bookOpen";
  if (app === "teaching_material") return "link";
  if (app === "prep_checklist") return "checkCircle";
  if (app === "differentiation_group") return "users";
  if (app === "teacher_task") return "assignments";
  if (app === "teacher_collab") return "comment";
  if (app === "teacher_workspace") return "grid";
  if (app === "teacher_report") return "reports";
  return "docs";
}

function recordLabel(app: string): string {
  return app === "lesson_plan" ? "Lesson plan" : app === "teaching_material" ? "Material" : app === "prep_checklist" ? "Prep checklist" : app === "differentiation_group" ? "Differentiation group" : app === "teacher_task" ? "Task" : app === "feedback_bank" ? "Feedback" : app === "teacher_collab" ? "Collaboration" : app === "teacher_workspace" ? "Workspace" : app === "teacher_report" ? "Teacher report" : "Template";
}
