import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { duplicateLearningPathAction, moveLearningStepAction } from "@/app/actions/learning-paths-extra";
import {
  addLearningStep,
  completeLearningStep,
  deleteLearningPath,
  deleteLearningStep,
  learningContext,
  updateLearningPath,
  updateLearningStep,
} from "@/app/actions/learning-paths";
import {
  canManagePath,
  canViewPath,
  pathMeta,
  safeLearningUrl,
  stepMeta,
  type LearningPathRow,
  type LearningStepRow,
} from "@/components/learning-paths/access";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, timeAgo } from "@/lib/utils";

export const metadata = { title: "Learning Path" };

type ResponseRow = { record_id: string; user_id: string; user_name: string; data: string | null; created_at: string };

function responseStatus(value: string | null): string {
  try { return String(JSON.parse(value || "{}").status || ""); } catch { return ""; }
}

export default async function LearningPathDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const path = await one<LearningPathRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = 'learning_path'`, id
  );
  if (!path) notFound();
  const context = await learningContext(user);
  if (!canViewPath(user, path, context)) notFound();
  const meta = pathMeta(path.meta);
  const canManage = canManagePath(user, path);
  const canComplete = user.role === "student";

  const [steps, responses, classInfo, studentInfo] = await Promise.all([
    all<LearningStepRow>("SELECT * FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ? ORDER BY (meta::jsonb ->> 'position')::int, created_at", path.id),
    all<ResponseRow>(
      `SELECT rr.record_id, rr.user_id, u.name AS user_name, rr.data, rr.created_at
       FROM record_responses rr JOIN users u ON u.id = rr.user_id
       WHERE rr.record_id IN (SELECT id FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?)
       ORDER BY rr.created_at ASC`, path.id
    ),
    meta.class_id ? one<{ name: string }>("SELECT name FROM classes WHERE id = ? AND school_id = ?", meta.class_id, path.school_id) : Promise.resolve(undefined),
    meta.student_id ? one<{ name: string }>("SELECT name FROM users WHERE id = ? AND school_id = ?", meta.student_id, path.school_id) : Promise.resolve(undefined),
  ]);

  const completedByUser = new Set(responses.filter((row) => row.user_id === user.id && responseStatus(row.data) === "complete").map((row) => row.record_id));
  const stepStats = new Map<string, { count: number; names: string[] }>();
  for (const row of responses) {
    if (responseStatus(row.data) !== "complete") continue;
    const current = stepStats.get(row.record_id) || { count: 0, names: [] };
    current.count += 1;
    if (!current.names.includes(row.user_name)) current.names.push(row.user_name);
    stepStats.set(row.record_id, current);
  }
  const learnerId = user.role === "student"
    ? user.id
    : meta.student_id || (user.role === "parent" ? [...context.childIds].find((id) => responses.some((row) => row.user_id === id)) || [...context.childIds][0] : undefined);
  const learnerCompleted = new Set(responses.filter((row) => row.user_id === learnerId && responseStatus(row.data) === "complete").map((row) => row.record_id));
  const classCompleted = new Set(steps.filter((step) => (stepStats.get(step.id)?.count || 0) > 0).map((step) => step.id));
  const progressSet = learnerId ? learnerCompleted : isStaff(user) ? classCompleted : completedByUser;
  const completedCount = steps.filter((step) => progressSet.has(step.id)).length;
  const pct = steps.length ? Math.round((completedCount / steps.length) * 100) : 0;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/learning-paths">Learning Paths</Link><Icon name="chevron-right" size={12} /><span>{path.title}</span></div>
      <PageHeader
        eyebrow={meta.kind === "independent" ? "Independent study" : "Learning path"}
        title={path.title}
        subtitle={`${meta.subject || path.subtitle || "Learning"} · ${path.owner_name} · updated ${timeAgo(path.updated_at)}`}
        actions={<div className="row wrap"><Badge tone={path.status === "completed" ? "green" : "blue"}>{path.status}</Badge><Badge>{path.visibility}</Badge><form action={duplicateLearningPathAction}><input type="hidden" name="path_id" value={path.id} /><button className="btn btn-sm" type="submit"><Icon name="docs" /> Duplicate path</button></form></div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">{query.saved === "duplicated" ? "A private copy of this path and its steps is ready." : query.saved === "reordered" ? "Step order saved." : "Changes saved."}</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Steps complete" value={`${completedCount}/${steps.length}`} hint={learnerId ? "Learner progress" : isStaff(user) ? "Class coverage" : "Your progress"} icon="checkCircle" tone={pct === 100 ? "green" : "blue"} />
        <Stat label="Path progress" value={`${pct}%`} hint={meta.due_at ? `Due ${formatDate(meta.due_at)}` : "No due date"} icon="progress" tone="purple" />
        <Stat label="Assigned to" value={studentInfo?.name || classInfo?.name || (path.visibility === "school" ? "School" : "You")} hint={studentInfo ? "Individual student" : classInfo ? "Class path" : "Audience"} icon="users" />
        <Stat label="Resources" value={steps.filter((step) => stepMeta(step.meta).type === "resource").length} hint="Safe links" icon="link" tone="amber" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Path overview" subtitle={path.body || "No description yet."} />
            <div className="card-body">
              <Progress value={pct} label={`${completedCount} of ${steps.length} steps complete`} tone={pct === 100 ? "green" : "blue"} />
              {meta.skills?.length ? <div className="pill-row" style={{ marginTop: 10 }}>{meta.skills.map((skill) => <Badge key={skill} tone="purple">{skill}</Badge>)}</div> : null}
              {meta.due_at ? <p className="small muted" style={{ marginBottom: 0 }}>Target date: {formatDate(meta.due_at)}</p> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Steps" subtitle={`${steps.length} ordered step${steps.length === 1 ? "" : "s"}. Complete each step as you learn.`} />
            <div className="card-body">
              {steps.length ? (
                <div className="stack-sm">
                  {steps.map((step, index) => {
                    const stepData = stepMeta(step.meta);
                    const done = progressSet.has(step.id);
                    const stats = stepStats.get(step.id);
                    const url = safeLearningUrl(stepData.url);
                    return (
                      <div key={step.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 12 }}>
                        <div className="row-between" style={{ alignItems: "flex-start", gap: 8 }}>
                          <div className="row" style={{ gap: 8, alignItems: "flex-start", minWidth: 0 }}>
                            <span className="badge" style={{ minWidth: 26, justifyContent: "center" }}>{index + 1}</span>
                            <div style={{ minWidth: 0 }}>
                              <div className="small strong">{step.title}</div>
                              <div className="tiny muted">{stepData.type || "lesson"}{stepData.estimated_min ? ` · ${stepData.estimated_min} min` : ""}{stepData.skill ? ` · ${stepData.skill}` : ""}</div>
                            </div>
                          </div>
                          <Badge tone={done ? "green" : "default"}>{done ? "Complete" : "Open"}</Badge>
                        </div>
                        {step.body ? <p className="small" style={{ margin: "8px 0 0", whiteSpace: "pre-wrap" }}>{step.body}</p> : null}
                        {url ? <a className="btn btn-sm" href={url} target="_blank" rel="noopener noreferrer" style={{ marginTop: 8 }}><Icon name="link" /> Open resource</a> : null}
                        {isStaff(user) && stats ? <div className="tiny muted" style={{ marginTop: 6 }}>{stats.count} student{stats.count === 1 ? "" : "s"} complete{stats.names.length ? ` · ${stats.names.slice(0, 4).join(", ")}` : ""}</div> : null}
                        {canComplete && !done ? (
                          <form action={completeLearningStep} style={{ marginTop: 8 }}>
                            <input type="hidden" name="step_id" value={step.id} />
                            <input name="note" placeholder="Optional note about this step" maxLength={1000} aria-label="Step note" style={{ marginBottom: 6 }} />
                            <button className="btn btn-sm btn-primary" type="submit"><Icon name="checkCircle" /> Mark complete</button>
                          </form>
                        ) : null}
                        {canManage ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}><Icon name="save" /> Edit step</summary>
                            <form action={updateLearningStep} style={{ marginTop: 8 }}>
                              <input type="hidden" name="step_id" value={step.id} />
                              <div className="form-grid">
                                <Field label="Title" htmlFor={`st-${step.id}`} required><input id={`st-${step.id}`} name="title" defaultValue={step.title} required maxLength={160} /></Field>
                                <Field label="Type" htmlFor={`sy-${step.id}`}><select id={`sy-${step.id}`} name="type" defaultValue={stepData.type || "lesson"}><option value="lesson">Lesson</option><option value="practice">Practice</option><option value="resource">Resource</option><option value="reflection">Reflection</option></select></Field>
                              </div>
                              <Field label="Instructions" htmlFor={`sb-${step.id}`}><textarea id={`sb-${step.id}`} name="body" rows={3} defaultValue={step.body || ""} maxLength={6000} /></Field>
                              <div className="form-grid">
                                <Field label="URL" htmlFor={`su-${step.id}`}><input id={`su-${step.id}`} name="url" type="url" defaultValue={stepData.url || ""} maxLength={500} /></Field>
                                <Field label="Minutes" htmlFor={`sm-${step.id}`}><input id={`sm-${step.id}`} name="estimated_min" type="number" min={0} max={600} defaultValue={stepData.estimated_min || 0} /></Field>
                              </div>
                              <button className="btn btn-sm btn-primary" type="submit">Save step</button>
                            </form>
                            <form action={deleteLearningStep} style={{ marginTop: 6 }}><input type="hidden" name="step_id" value={step.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete step</button></form>
                          </details>
                        ) : null}
                        {canManage ? (
                          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <form action={moveLearningStepAction}><input type="hidden" name="step_id" value={step.id} /><input type="hidden" name="direction" value="up" /><button className="btn btn-sm" type="submit" disabled={index === 0} aria-label={`Move ${step.title} up`}><Icon name="arrowLeft" /> Move up</button></form>
                            <form action={moveLearningStepAction}><input type="hidden" name="step_id" value={step.id} /><input type="hidden" name="direction" value="down" /><button className="btn btn-sm" type="submit" disabled={index === steps.length - 1} aria-label={`Move ${step.title} down`}><Icon name="arrowRight" /> Move down</button></form>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="study" title="No steps yet" message={canManage ? "Add the first step below." : "The path owner has not added steps yet."} />}
            </div>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader title="Add a step" subtitle="Steps are ordered by creation. Resources need an https link." />
              <form action={addLearningStep}>
                <input type="hidden" name="path_id" value={path.id} />
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Step title" htmlFor="step_title" required><input id="step_title" name="title" required maxLength={160} placeholder="e.g. Read section 4.2" /></Field>
                    <Field label="Type" htmlFor="step_type"><select id="step_type" name="type" defaultValue="lesson"><option value="lesson">Lesson</option><option value="practice">Practice</option><option value="resource">Resource</option><option value="reflection">Reflection</option></select></Field>
                  </div>
                  <Field label="Instructions" htmlFor="step_body"><textarea id="step_body" name="body" rows={3} maxLength={6000} placeholder="What should the learner do?" /></Field>
                  <div className="form-grid">
                    <Field label="Resource URL (optional)" htmlFor="step_url"><input id="step_url" name="url" type="url" maxLength={500} placeholder="https://" /></Field>
                    <Field label="Estimated minutes" htmlFor="step_min"><input id="step_min" name="estimated_min" type="number" min={0} max={600} defaultValue={15} /></Field>
                  </div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add step</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Path details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{path.owner_name}</strong></div>
              <div className="row-between"><span>Audience</span><span>{studentInfo?.name || classInfo?.name || (path.visibility === "school" ? "School" : "Private")}</span></div>
              <div className="row-between"><span>Status</span><Badge tone={path.status === "completed" ? "green" : "blue"}>{path.status}</Badge></div>
              <div className="row-between"><span>Created</span><span>{formatDate(path.created_at)}</span></div>
              <div className="row-between"><span>Updated</span><span>{timeAgo(path.updated_at)}</span></div>
            </div>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader title="Edit path" />
              <form action={updateLearningPath}>
                <input type="hidden" name="path_id" value={path.id} />
                <div className="card-body">
                  <Field label="Title" htmlFor="edit_path_title" required><input id="edit_path_title" name="title" defaultValue={path.title} required maxLength={160} /></Field>
                  <Field label="Subject" htmlFor="edit_path_subject"><input id="edit_path_subject" name="subject" defaultValue={meta.subject || ""} maxLength={80} /></Field>
                  <Field label="Description" htmlFor="edit_path_body"><textarea id="edit_path_body" name="description" rows={4} defaultValue={path.body || ""} maxLength={6000} /></Field>
                  <div className="form-grid">
                    <Field label="Status" htmlFor="edit_path_status"><select id="edit_path_status" name="status" defaultValue={path.status}><option value="active">Active</option><option value="completed">Completed</option><option value="archived">Archived</option></select></Field>
                    <Field label="Due date" htmlFor="edit_path_due"><input id="edit_path_due" name="due_at" type="date" defaultValue={meta.due_at || ""} /></Field>
                  </div>
                  <Field label="Visibility" htmlFor="edit_path_visibility"><select id="edit_path_visibility" name="visibility" defaultValue={path.visibility}><option value="private">Private</option><option value="class">Class</option><option value="student">One student</option><option value="school">School</option></select></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save path</button>
                </div>
              </form>
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={deleteLearningPath}><input type="hidden" name="path_id" value={path.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete path</button></form>
                <p className="hint">Deleting removes the path and its steps. This cannot be undone.</p>
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
