import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  applyAssessmentWorkflowAction,
  notifyAssessmentRecordAction,
  organizeAssessmentRecordAction,
  reviewAssessmentRecordAction,
  saveAssessmentAnalysisAction,
  saveAssessmentWorkflowAction,
  shareAssessmentRecordAction,
} from "@/app/actions/assess-analytics-advanced";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Assessment insights" };

type Meta = {
  class_id?: string; assignment_id?: string; quiz_id?: string; note?: string;
  criteria?: Array<{ label: string; points: number }>; passing_score?: number; late_penalty?: number;
  shared_with?: string[]; review_note?: string; pinned?: boolean;
  metrics?: Record<string, string | number | null>;
  applications?: Array<{ submission_id: string; score: number; at: string; by: string }>;
};
type Row = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; updated_at: string; owner_name?: string;
};
function parse(value: string | null): Meta {
  try { const row = JSON.parse(value || "{}"); return row && typeof row === "object" ? row as Meta : {}; } catch { return {}; }
}
function visible(row: Row, userId: string, admin: boolean): boolean {
  return row.owner_id === userId || admin || (parse(row.meta).shared_with || []).includes(userId);
}

export default async function AssessmentInsightsPage({ searchParams }: {
  searchParams: Promise<{ q?: string; workflow?: string; analysis?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) redirect("/assess");
  const sp = await searchParams;
  const admin = isSchoolAdmin(user);
  const q = (sp.q || "").trim().toLowerCase().slice(0, 120);
  const [workflows, analyses, classes] = await Promise.all([
    all<Row>(`SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.app = 'assessment_workflow' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 100`, user.school_id),
    all<Row>(`SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.app = 'assessment_analysis' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 100`, user.school_id),
    classesFor(user),
  ]);
  const myWorkflows = workflows.filter((row) => visible(row, user.id, admin) && (!q || `${row.title} ${row.subtitle || ""} ${row.body || ""}`.toLowerCase().includes(q)));
  const myAnalyses = analyses.filter((row) => visible(row, user.id, admin) && (!q || `${row.title} ${row.subtitle || ""} ${row.body || ""}`.toLowerCase().includes(q)));
  const selectedWorkflow = sp.workflow ? myWorkflows.find((row) => row.id === sp.workflow) : undefined;
  const selectedAnalysis = sp.analysis ? myAnalyses.find((row) => row.id === sp.analysis) : undefined;
  const workflowMeta = parse(selectedWorkflow?.meta || null);
  const analysisMeta = parse(selectedAnalysis?.meta || null);
  const canManageWorkflow = !!selectedWorkflow && (selectedWorkflow.owner_id === user.id || admin);
  const canManageAnalysis = !!selectedAnalysis && (selectedAnalysis.owner_id === user.id || admin);
  const targets = await all<{ id: string; name: string }>(
    `SELECT id, name FROM users WHERE school_id = ? AND status = 'active'
       AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name`,
    user.school_id, user.id
  );
  const assignments = workflowMeta.class_id ? await all<{ id: string; title: string; points: number }>(
    "SELECT id, title, points FROM assignments WHERE class_id = ? AND school_id = ? ORDER BY created_at DESC LIMIT 60",
    workflowMeta.class_id, user.school_id
  ) : await all<{ id: string; title: string; points: number }>(
    `SELECT a.id, a.title, a.points FROM assignments a JOIN classes c ON c.id = a.class_id
     WHERE a.school_id = ? AND (c.teacher_id = ? OR ? = 1) ORDER BY a.created_at DESC LIMIT 60`,
    user.school_id, user.id, admin ? 1 : 0
  );
  const submissions = workflowMeta.assignment_id ? await all<{ id: string; student_name: string; status: string; grade: number | null; submitted_at: string | null }>(
    `SELECT s.id, u.name AS student_name, s.status, s.grade, s.submitted_at FROM submissions s
     JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? ORDER BY u.name`, workflowMeta.assignment_id
  ) : [];
  const quizzes = await all<{ id: string; title: string }>(
    `SELECT id, title FROM quizzes WHERE school_id = ? AND (class_id IS NULL OR class_id = ?) ORDER BY created_at DESC LIMIT 80`,
    user.school_id, workflowMeta.class_id || analysisMeta.class_id || ""
  );
  const historyFor = async (id: string | undefined) => id ? all<{ action: string; created_at: string; actor_name: string | null }>(
    `SELECT l.action, l.created_at, u.name AS actor_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.target = ? ORDER BY l.created_at DESC LIMIT 15`, id
  ) : [];
  const history = selectedWorkflow ? await historyFor(selectedWorkflow.id) : await historyFor(selectedAnalysis?.id);
  const notice = sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div>
    : sp.saved ? <div className="alert alert-success mb-2">Assessment record {sp.saved}.</div> : null;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/assess">Assess</Link><Icon name="chevron-right" size={12} /><span>Insights</span></div>
      <PageHeader
        eyebrow="Advanced assessment"
        title="Grading workflows and assessment analytics"
        subtitle="Score against a real rubric, send feedback, and keep computed assessment snapshots inside your school."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/assess"><Icon name="assess" /> Assessments</Link><a className="btn btn-sm" href="/api/assess-advanced/export?type=workflow"><Icon name="download" /> Workflow CSV</a></div>}
      />
      {notice}
      <div className="grid grid-4 mb-3">
        <Stat label="Workflows" value={myWorkflows.length} hint="Visible to you" icon="checkCircle" tone="green" />
        <Stat label="Analyses" value={myAnalyses.length} hint="Computed snapshots" icon="reports" tone="purple" />
        <Stat label="Reviewed" value={[...myWorkflows, ...myAnalyses].filter((row) => row.status === "reviewed").length} hint="Administrator checked" icon="star" tone="amber" />
        <Stat label="Shared" value={[...myWorkflows, ...myAnalyses].filter((row) => (parse(row.meta).shared_with || []).length).length} hint="Named staff" icon="share" />
      </div>

      <Card className="mb-3">
        <CardHeader title="Find a record" action={
          <form method="get" action="/assess/insights" className="row wrap" style={{ gap: 6, flexBasis: "100%", minWidth: 0 }}>
            <input name="q" defaultValue={sp.q || ""} placeholder="Search workflows and analyses" aria-label="Search assessment insights" style={{ width: "100%", maxWidth: 240, minWidth: 0 }} />
            <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
          </form>
        } />
        <div className="grid grid-wide">
          <div className="stack">
            <h3 style={{ fontSize: 14 }}>Grading workflows</h3>
            {myWorkflows.length ? myWorkflows.map((row) => {
              const meta = parse(row.meta);
              return (
                <div key={row.id} className="list-item" style={{ borderTop: "1px solid var(--line)" }}>
                  <div className="list-icon"><Icon name={meta.pinned ? "star" : "checkCircle"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}><Link href={`/assess/insights?workflow=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link><Badge tone={row.status === "reviewed" ? "green" : row.status === "archived" ? "default" : "blue"}>{row.status}</Badge></div>
                    <div className="sub">{row.subtitle || "Assignment"} · {row.owner_name || "Staff"} · updated {formatDateTime(row.updated_at)}</div>
                  </div>
                  <Link className="btn btn-sm" href={`/assess/insights?workflow=${row.id}`}>Open</Link>
                </div>
              );
            }) : <Empty icon="checkCircle" title="No grading workflows" message="Create one below from a class assignment." />}
          </div>
          <div className="stack">
            <h3 style={{ fontSize: 14 }}>Assessment analyses</h3>
            {myAnalyses.length ? myAnalyses.map((row) => {
              const meta = parse(row.meta);
              return (
                <div key={row.id} className="list-item" style={{ borderTop: "1px solid var(--line)" }}>
                  <div className="list-icon"><Icon name={meta.pinned ? "star" : "reports"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}><Link href={`/assess/insights?analysis=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link><Badge tone={row.status === "reviewed" ? "green" : row.status === "archived" ? "default" : "purple"}>{row.status}</Badge></div>
                    <div className="sub">{String(meta.metrics?.attempts ?? 0)} attempts · {String(meta.metrics?.average_score ?? "—")}% average · {row.owner_name || "Staff"}</div>
                  </div>
                  <Link className="btn btn-sm" href={`/assess/insights?analysis=${row.id}`}>Open</Link>
                </div>
              );
            }) : <Empty icon="reports" title="No assessment analyses" message="Create a snapshot from real attempts and grades." />}
          </div>
        </div>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          {selectedWorkflow ? (
            <Card>
              <CardHeader title={selectedWorkflow.title} subtitle={`${selectedWorkflow.subtitle || "Assignment"} · ${selectedWorkflow.owner_name || "Staff"}`} action={<Link className="btn btn-sm" href="/assess/insights">Close</Link>} />
              <div className="card-body stack-sm">
                {workflowMeta.note ? <p className="small" style={{ margin: 0 }}>{workflowMeta.note}</p> : null}
                <div className="row wrap" style={{ gap: 6 }}><Badge>Passing {workflowMeta.passing_score ?? "—"}</Badge><Badge tone={(workflowMeta.late_penalty || 0) > 0 ? "amber" : "default"}>Late penalty {workflowMeta.late_penalty || 0}%</Badge><Badge>{workflowMeta.criteria?.length || 0} criteria</Badge>{workflowMeta.pinned ? <Badge tone="purple">pinned</Badge> : null}</div>
                <div className="table-wrap">
                  <table className="data"><thead><tr><th>Criterion</th><th className="num">Points</th></tr></thead><tbody>
                    {(workflowMeta.criteria || []).map((criterion) => <tr key={criterion.label}><td>{criterion.label}</td><td className="num">{criterion.points}</td></tr>)}
                  </tbody></table>
                </div>
                {canManageWorkflow ? <div className="row wrap" style={{ gap: 6 }}>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="workflow" /><input type="hidden" name="record_id" value={selectedWorkflow.id} /><input type="hidden" name="mode" value="pin" /><button className="btn btn-sm" type="submit"><Icon name="star" /> {workflowMeta.pinned ? "Unpin" : "Pin"}</button></form>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="workflow" /><input type="hidden" name="record_id" value={selectedWorkflow.id} /><input type="hidden" name="mode" value={selectedWorkflow.status === "archived" ? "restore" : "archive"} /><button className="btn btn-sm btn-ghost" type="submit">{selectedWorkflow.status === "archived" ? "Restore" : "Archive"}</button></form>
                </div> : null}
                {canManageWorkflow ? <form action={shareAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="workflow" /><input type="hidden" name="record_id" value={selectedWorkflow.id} />
                  <Field label="Share with" htmlFor="workflow-share"><select id="workflow-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form> : null}
                {canManageWorkflow ? <form action={notifyAssessmentRecordAction}><input type="hidden" name="record_type" value="workflow" /><input type="hidden" name="record_id" value={selectedWorkflow.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify shared staff</button></form> : null}
                {admin ? <form action={reviewAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="workflow" /><input type="hidden" name="record_id" value={selectedWorkflow.id} />
                  <Field label="Review note" htmlFor="workflow-review"><input id="workflow-review" name="review_note" required maxLength={1200} defaultValue={workflowMeta.review_note || ""} /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                </form> : null}
                {canManageWorkflow && selectedWorkflow.status !== "archived" ? (
                  <form action={applyAssessmentWorkflowAction} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                    <input type="hidden" name="workflow_id" value={selectedWorkflow.id} />
                    <h3 style={{ fontSize: 13 }}>Score a submission</h3>
                    <Field label="Submission" htmlFor="workflow-submission"><select id="workflow-submission" name="submission_id" required defaultValue=""><option value="" disabled>Choose a student submission</option>{submissions.map((row) => <option key={row.id} value={row.id}>{row.student_name} · {row.status}{row.grade != null ? ` · ${row.grade}` : ""}</option>)}</select></Field>
                    <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
                      {(workflowMeta.criteria || []).map((criterion, index) => (
                        <Field key={`${criterion.label}-${index}`} label={`${criterion.label} (0-${criterion.points})`} htmlFor={`criterion-${index}`}>
                          <input id={`criterion-${index}`} name={`criterion_${index}`} type="number" min={0} max={criterion.points} step={0.5} defaultValue={0} required />
                        </Field>
                      ))}
                    </div>
                    <Field label="Feedback" htmlFor="workflow-feedback"><textarea id="workflow-feedback" name="feedback" rows={3} required maxLength={3000} placeholder="What is strong, and what should change next?" /></Field>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="checkCircle" /> Save score and feedback</button>
                    {workflowMeta.applications?.length ? <p className="tiny muted" style={{ margin: 0 }}>{workflowMeta.applications.length} score{workflowMeta.applications.length === 1 ? "" : "s"} saved · last {formatDateTime(workflowMeta.applications[workflowMeta.applications.length - 1].at)}</p> : null}
                  </form>
                ) : null}
                {canManageWorkflow ? <details><summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit workflow</summary>
                  <form action={saveAssessmentWorkflowAction} className="stack-sm mt-1">
                    <input type="hidden" name="workflow_id" value={selectedWorkflow.id} />
                    <Field label="Title" htmlFor="workflow-edit-title"><input id="workflow-edit-title" name="title" defaultValue={selectedWorkflow.title} required maxLength={160} /></Field>
                    <Field label="Class" htmlFor="workflow-edit-class"><select id="workflow-edit-class" name="class_id" defaultValue={workflowMeta.class_id || ""} required>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Assignment" htmlFor="workflow-edit-assignment"><select id="workflow-edit-assignment" name="assignment_id" defaultValue={workflowMeta.assignment_id || ""} required>{assignments.map((a) => <option key={a.id} value={a.id}>{a.title} ({a.points} pts)</option>)}</select></Field>
                    <Field label="Rubric (one criterion per line: Label | Points)" htmlFor="workflow-edit-criteria"><textarea id="workflow-edit-criteria" name="criteria" rows={5} required defaultValue={(workflowMeta.criteria || []).map((c) => `${c.label} | ${c.points}`).join("\n")} /></Field>
                    <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}><Field label="Passing score" htmlFor="workflow-edit-pass"><input id="workflow-edit-pass" name="passing_score" type="number" min={0} defaultValue={workflowMeta.passing_score || 60} /></Field><Field label="Late penalty (%)" htmlFor="workflow-edit-late"><input id="workflow-edit-late" name="late_penalty" type="number" min={0} max={100} defaultValue={workflowMeta.late_penalty || 0} /></Field></div>
                    <Field label="Note" htmlFor="workflow-edit-note"><textarea id="workflow-edit-note" name="note" rows={2} defaultValue={workflowMeta.note || ""} /></Field>
                    <button className="btn btn-sm" type="submit"><Icon name="save" /> Save workflow</button>
                  </form>
                </details> : null}
                {history.length ? <div className="stack-sm"><h3 style={{ fontSize: 13 }}>History</h3>{history.map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="row-between tiny muted"><span>{entry.action}</span><span>{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span></div>)}</div> : null}
              </div>
            </Card>
          ) : selectedAnalysis ? (
            <Card>
              <CardHeader title={selectedAnalysis.title} subtitle={`${selectedAnalysis.subtitle || "School"} scope · ${selectedAnalysis.owner_name || "Staff"}`} action={<Link className="btn btn-sm" href="/assess/insights">Close</Link>} />
              <div className="card-body stack-sm">
                {analysisMeta.note ? <p className="small" style={{ margin: 0 }}>{analysisMeta.note}</p> : null}
                <div className="grid grid-4">
                  <Stat label="Attempts" value={String(analysisMeta.metrics?.attempts ?? 0)} hint="Submitted" icon="assess" />
                  <Stat label="Average" value={analysisMeta.metrics?.average_score != null ? `${analysisMeta.metrics.average_score}%` : "—"} hint="Quiz scores" icon="progress" tone="green" />
                  <Stat label="Students" value={String(analysisMeta.metrics?.students ?? 0)} hint="Distinct" icon="users" tone="purple" />
                  <Stat label="Graded work" value={String(analysisMeta.metrics?.graded_submissions ?? 0)} hint={analysisMeta.metrics?.grade_average != null ? `${analysisMeta.metrics.grade_average}% average` : "No grade data"} icon="checkCircle" tone="amber" />
                </div>
                {canManageAnalysis ? <div className="row wrap" style={{ gap: 6 }}>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="analysis" /><input type="hidden" name="record_id" value={selectedAnalysis.id} /><input type="hidden" name="mode" value="pin" /><button className="btn btn-sm" type="submit"><Icon name="star" /> {analysisMeta.pinned ? "Unpin" : "Pin"}</button></form>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="analysis" /><input type="hidden" name="record_id" value={selectedAnalysis.id} /><input type="hidden" name="mode" value={selectedAnalysis.status === "archived" ? "restore" : "archive"} /><button className="btn btn-sm btn-ghost" type="submit">{selectedAnalysis.status === "archived" ? "Restore" : "Archive"}</button></form>
                  <a className="btn btn-sm" href="/api/assess-advanced/export?type=analysis"><Icon name="download" /> Analysis CSV</a>
                </div> : null}
                {canManageAnalysis ? <form action={shareAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="analysis" /><input type="hidden" name="record_id" value={selectedAnalysis.id} />
                  <Field label="Share with" htmlFor="analysis-share"><select id="analysis-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form> : null}
                {canManageAnalysis ? <form action={notifyAssessmentRecordAction}><input type="hidden" name="record_type" value="analysis" /><input type="hidden" name="record_id" value={selectedAnalysis.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify shared staff</button></form> : null}
                {admin ? <form action={reviewAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="analysis" /><input type="hidden" name="record_id" value={selectedAnalysis.id} />
                  <Field label="Review note" htmlFor="analysis-review"><input id="analysis-review" name="review_note" required maxLength={1200} defaultValue={analysisMeta.review_note || ""} /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                </form> : null}
                {canManageAnalysis ? <details><summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit analysis</summary>
                  <form action={saveAssessmentAnalysisAction} className="stack-sm mt-1">
                    <input type="hidden" name="analysis_id" value={selectedAnalysis.id} />
                    <Field label="Title" htmlFor="analysis-edit-title"><input id="analysis-edit-title" name="title" defaultValue={selectedAnalysis.title} required maxLength={160} /></Field>
                    <Field label="Class" htmlFor="analysis-edit-class"><select id="analysis-edit-class" name="class_id" defaultValue={analysisMeta.class_id || ""}><option value="">All authorized classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Quiz" htmlFor="analysis-edit-quiz"><select id="analysis-edit-quiz" name="quiz_id" defaultValue={analysisMeta.quiz_id || ""}><option value="">All quizzes in scope</option>{quizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}</select></Field>
                    <Field label="Note" htmlFor="analysis-edit-note"><textarea id="analysis-edit-note" name="note" rows={3} defaultValue={analysisMeta.note || ""} /></Field>
                    <button className="btn btn-sm" type="submit"><Icon name="save" /> Save analysis</button>
                  </form>
                </details> : null}
                {history.length ? <div className="stack-sm"><h3 style={{ fontSize: 13 }}>History</h3>{history.map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="row-between tiny muted"><span>{entry.action}</span><span>{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span></div>)}</div> : null}
              </div>
            </Card>
          ) : (
            <Card><div className="card-body"><Empty icon="checkCircle" title="Choose a workflow or analysis" message="Open a record to edit, score, share, review, or export it." /></div></Card>
          )}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Create a grading workflow" subtitle="Use real assignment points and a rubric. Scoring updates the submission." />
            <form action={saveAssessmentWorkflowAction}>
              <div className="card-body stack-sm">
                <Field label="Workflow title" htmlFor="workflow-title" required><input id="workflow-title" name="title" required maxLength={160} placeholder="e.g. Lab report rubric" /></Field>
                <Field label="Class" htmlFor="workflow-class" required><select id="workflow-class" name="class_id" required defaultValue=""><option value="" disabled>Choose a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Assignment" htmlFor="workflow-assignment" required><select id="workflow-assignment" name="assignment_id" required defaultValue=""><option value="" disabled>Choose an assignment</option>{assignments.map((a) => <option key={a.id} value={a.id}>{a.title} ({a.points} pts)</option>)}</select></Field>
                <Field label="Rubric criteria (one per line: Label | Points)" htmlFor="workflow-criteria" required><textarea id="workflow-criteria" name="criteria" rows={4} required placeholder={"Evidence | 40\nExplanation | 40\nConventions | 20"} /></Field>
                <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}><Field label="Passing score" htmlFor="workflow-pass"><input id="workflow-pass" name="passing_score" type="number" min={0} defaultValue={60} /></Field><Field label="Late penalty (%)" htmlFor="workflow-late"><input id="workflow-late" name="late_penalty" type="number" min={0} max={100} defaultValue={0} /></Field></div>
                <Field label="Note" htmlFor="workflow-note"><textarea id="workflow-note" name="note" rows={2} maxLength={2000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create workflow</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Create an assessment analysis" subtitle="The snapshot uses real attempts and graded submissions." />
            <form action={saveAssessmentAnalysisAction}>
              <div className="card-body stack-sm">
                <Field label="Analysis title" htmlFor="analysis-title" required><input id="analysis-title" name="title" required maxLength={160} placeholder="e.g. Unit 3 check-in" /></Field>
                <Field label="Class" htmlFor="analysis-class"><select id="analysis-class" name="class_id" defaultValue=""><option value="">All authorized classes</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Quiz" htmlFor="analysis-quiz"><select id="analysis-quiz" name="quiz_id" defaultValue=""><option value="">All quizzes in scope</option>{quizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}</select></Field>
                <Field label="Note" htmlFor="analysis-note"><textarea id="analysis-note" name="note" rows={3} maxLength={3000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create analysis</button>
              </div>
            </form>
          </Card>
          <Card><CardHeader title="Privacy boundary" /><div className="card-body small muted stack-sm"><p style={{ margin: 0 }}>Workflows and analyses are private to the owner, shared staff, and school administrators.</p><p style={{ margin: 0 }}>Students see their own score and feedback, not this workspace. Another school cannot read these records.</p><Badge tone="green">School isolation on</Badge></div></Card>
        </div>
      </div>
    </div>
  );
}
