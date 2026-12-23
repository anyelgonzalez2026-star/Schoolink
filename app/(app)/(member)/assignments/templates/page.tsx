import Link from "next/link";
import { redirect } from "next/navigation";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { PageHeader, Card, CardHeader, Empty, Badge, Field, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import {
  createAssignmentTemplateAction, updateAssignmentTemplateAction, organizeAssignmentTemplateAction,
  shareAssignmentTemplateAction, reviewAssignmentTemplateAction, notifyAssignmentTemplateAction,
  applyAssignmentTemplateAction,
} from "@/app/actions/assignments-extra";

export const metadata = { title: "Assignment templates" };

type TemplateRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; owner_name: string;
};
type TemplateMeta = { type?: string; points?: number; rubric?: string; shared_with?: string[]; review_note?: string };

function metaOf(value: string | null): TemplateMeta {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export default async function AssignmentTemplatesPage({ searchParams }: {
  searchParams: Promise<{ template?: string; q?: string; created?: string; updated?: string; organized?: string; shared?: string; reviewed?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!["teacher", "assistant", "substitute", "admin", "principal", "it_admin"].includes(user.role)) redirect("/dashboard");
  if (!user.school_id) redirect("/dashboard");
  const sp = await searchParams;
  const q = (sp.q || "").trim().toLowerCase();
  const ownerOrAdmin = (row: TemplateRow) => row.owner_id === user.id || isSchoolAdmin(user);
  const rows = await all<TemplateRow>(
    `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'assignment_template' AND r.school_id = ? ORDER BY r.created_at DESC`, user.school_id
  );
  let templates = rows.filter((row) => ownerOrAdmin(row) || (metaOf(row.meta).shared_with || []).includes(user.id));
  if (q) templates = templates.filter((row) => row.title.toLowerCase().includes(q) || (row.body || "").toLowerCase().includes(q) || (row.subtitle || "").toLowerCase().includes(q));
  const selected = sp.template ? templates.find((row) => row.id === sp.template) : templates[0];
  const meta = selected ? metaOf(selected.meta) : {};
  const canManage = !!selected && (selected.owner_id === user.id || isSchoolAdmin(user));

  const sources = await all<{ id: string; title: string; class_name: string }>(
    `SELECT a.id, a.title, c.name AS class_name FROM assignments a JOIN classes c ON c.id = a.class_id
     WHERE a.school_id = ? AND (c.teacher_id = ? OR ? = 1) ORDER BY a.created_at DESC LIMIT 40`,
    user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
  );
  const staff = await all<{ id: string; name: string; role: string }>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND id <> ?
     AND role IN ('teacher','assistant','substitute','admin','principal','it_admin') ORDER BY name`,
    user.school_id, user.id
  );
  const classes = await all<{ id: string; name: string }>(
    `SELECT c.id, c.name FROM classes c WHERE c.school_id = ? AND c.archived = 0
     AND (c.teacher_id = ? OR ? = 1 OR EXISTS (
       SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.role = 'co_teacher'))
     ORDER BY c.name`,
    user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0, user.id
  );

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Assignments"
        title="Teaching templates"
        subtitle="Reusable assignment briefs, rubrics and points. Share with staff, review, then add the work to a class."
        actions={<Link href="/assignments" className="btn btn-sm"><Icon name="assignments" /> Assignments</Link>}
      />
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      {sp.created ? <div className="mb-2"><Alert tone="success">Template draft created.</Alert></div> : null}
      {sp.updated ? <div className="mb-2"><Alert tone="success">Template updated.</Alert></div> : null}
      {sp.organized ? <div className="mb-2"><Alert tone="success">Template duplicated as a private draft.</Alert></div> : null}
      {sp.shared ? <div className="mb-2"><Alert tone="success">Template sharing saved.</Alert></div> : null}
      {sp.reviewed ? <div className="mb-2"><Alert tone="success">Template review saved.</Alert></div> : null}
      {sp.notified ? <div className="mb-2"><Alert tone="success">Staff notified: {sp.notified} recipients.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Templates" subtitle={`${templates.length} available to you`} action={
              <form action="/assignments/templates" className="row" style={{ gap: 6 }}>
                <input name="q" defaultValue={sp.q || ""} placeholder="Search templates" style={{ width: 160 }} aria-label="Search templates" />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              </form>
            } />
            {templates.length ? (
              <div className="list">
                {templates.map((row) => {
                  const template = metaOf(row.meta);
                  return (
                    <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="assignments" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <Link href={`/assignments/templates?template=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link>
                          <Badge tone={row.status === "published" ? "green" : "default"}>{row.status}</Badge>
                          {row.visibility === "staff" ? <Badge tone="blue">Shared</Badge> : null}
                        </div>
                        <div className="sub">{row.subtitle || template.type || "homework"} · {template.points || 100} points · {row.owner_name} · {formatDateTime(row.created_at)}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="assignments" title="No templates yet" message="Create a blank template or copy an existing assignment." />}
          </Card>

          <Card>
            <CardHeader title="Create a template" subtitle="Start blank or copy an existing assignment with its rubric." />
            <form action={createAssignmentTemplateAction} className="card-body stack-sm">
              <Field label="Title" htmlFor="tpl-title" required><input id="tpl-title" name="title" required maxLength={180} placeholder="e.g. Lab report with evidence rubric" /></Field>
              <div className="form-grid">
                <Field label="Type" htmlFor="tpl-type">
                  <select id="tpl-type" name="type" defaultValue="homework">
                    <option value="homework">Homework</option><option value="lab">Lab</option><option value="worksheet">Worksheet</option><option value="project">Project</option><option value="reading">Reading</option><option value="quiz">Quiz prep</option>
                  </select>
                </Field>
                <Field label="Points" htmlFor="tpl-points"><input id="tpl-points" name="points" type="number" min={1} max={1000} defaultValue={100} /></Field>
              </div>
              <Field label="Instructions" htmlFor="tpl-instructions"><textarea id="tpl-instructions" name="instructions" rows={4} maxLength={8000} placeholder="What students must do." /></Field>
              <Field label="Rubric" htmlFor="tpl-rubric" hint="One criterion per line: Criterion | Points."><textarea id="tpl-rubric" name="rubric" rows={3} maxLength={4000} placeholder={"Argument | 40\nEvidence | 40\nWriting | 20"} /></Field>
              <Field label="Copy an existing assignment (optional)" htmlFor="tpl-source">
                <select id="tpl-source" name="assignment_id" defaultValue="">
                  <option value="">Start blank</option>
                  {sources.map((source) => <option key={source.id} value={source.id}>{source.title} · {source.class_name}</option>)}
                </select>
              </Field>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
            </form>
          </Card>
        </div>

        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selected.subtitle || meta.type || "homework"} · ${meta.points || 100} points · ${selected.owner_name}`} action={<Badge tone={selected.status === "published" ? "green" : "default"}>{selected.status}</Badge>} />
              <div className="card-body stack-sm">
                {selected.body ? <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selected.body}</p> : <p className="small muted" style={{ margin: 0 }}>No instructions saved.</p>}
                {meta.rubric ? (
                  <div>
                    <h3 style={{ fontSize: 13, margin: "4px 0" }}>Rubric</h3>
                    <pre className="small" style={{ whiteSpace: "pre-wrap", margin: 0, background: "var(--surface-2)", padding: 10, borderRadius: 8 }}>{meta.rubric}</pre>
                  </div>
                ) : null}
                {meta.review_note ? <div className="alert alert-info"><strong>Review note.</strong> {meta.review_note}</div> : null}
                <div className="row wrap" style={{ gap: 6 }}>
                  <Badge>{selected.visibility}</Badge>
                  <Badge>{(meta.shared_with || []).length} staff shared</Badge>
                </div>
                {selected.status === "published" && classes.length ? (
                  <form action={applyAssignmentTemplateAction} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                    <input type="hidden" name="template_id" value={selected.id} />
                    <Field label="Add to a class" htmlFor="tpl-apply-class">
                      <select id="tpl-apply-class" name="class_id" defaultValue={classes[0]?.id || ""} required>
                        {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Due date (optional)" htmlFor="tpl-apply-due"><input id="tpl-apply-due" name="due_at" type="datetime-local" /></Field>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Create assignment and notify class</button>
                  </form>
                ) : selected.status !== "published" ? <p className="tiny muted" style={{ margin: 0 }}>Publish this template before adding it to a class.</p> : null}
                {canManage ? (
                  <>
                    <form action={organizeAssignmentTemplateAction}>
                      <input type="hidden" name="template_id" value={selected.id} />
                      <button className="btn btn-sm" type="submit"><Icon name="docs" /> Duplicate template</button>
                    </form>
                    <form action={shareAssignmentTemplateAction} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                      <input type="hidden" name="template_id" value={selected.id} />
                      <span className="small strong">Share with staff</span>
                      <div className="stack-sm" style={{ maxHeight: 180, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: 8 }}>
                        {staff.map((person) => <label key={person.id} className="check"><input type="checkbox" name="staff_ids" value={person.id} defaultChecked={(meta.shared_with || []).includes(person.id)} /> {person.name} ({person.role.replace("_", " ")})</label>)}
                        {!staff.length ? <span className="small muted">No other staff accounts.</span> : null}
                      </div>
                      <button className="btn btn-sm" type="submit">Save sharing</button>
                    </form>
                    <form action={reviewAssignmentTemplateAction} className="stack-sm">
                      <input type="hidden" name="template_id" value={selected.id} />
                      <Field label="Review note" htmlFor="tpl-review"><input id="tpl-review" name="review_note" maxLength={1000} defaultValue={meta.review_note || ""} placeholder="Quality or readiness note" /></Field>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button className="btn btn-sm btn-primary" name="decision" value="publish" type="submit">Publish</button>
                        <button className="btn btn-sm" name="decision" value="draft" type="submit">Return to draft</button>
                      </div>
                    </form>
                    {selected.status === "published" && (meta.shared_with || []).length ? (
                      <form action={notifyAssignmentTemplateAction}>
                        <input type="hidden" name="template_id" value={selected.id} />
                        <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify shared staff</button>
                      </form>
                    ) : null}
                    <details>
                      <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit template</summary>
                      <form action={updateAssignmentTemplateAction} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="template_id" value={selected.id} />
                        <Field label="Title" htmlFor="tpl-edit-title"><input id="tpl-edit-title" name="title" defaultValue={selected.title} required maxLength={180} /></Field>
                        <div className="form-grid">
                          <Field label="Type" htmlFor="tpl-edit-type"><input id="tpl-edit-type" name="type" defaultValue={selected.subtitle || meta.type || "homework"} maxLength={40} /></Field>
                          <Field label="Points" htmlFor="tpl-edit-points"><input id="tpl-edit-points" name="points" type="number" min={1} max={1000} defaultValue={meta.points || 100} /></Field>
                        </div>
                        <Field label="Instructions" htmlFor="tpl-edit-instructions"><textarea id="tpl-edit-instructions" name="instructions" rows={4} defaultValue={selected.body || ""} maxLength={8000} /></Field>
                        <Field label="Rubric" htmlFor="tpl-edit-rubric"><textarea id="tpl-edit-rubric" name="rubric" rows={3} defaultValue={meta.rubric || ""} maxLength={4000} /></Field>
                        <button className="btn btn-sm" type="submit">Save changes</button>
                      </form>
                    </details>
                  </>
                ) : <p className="tiny muted" style={{ margin: 0 }}>Read-only. The owner or an administrator can edit, share and review this template.</p>}
                <a className="btn btn-sm" href="/api/assignments/templates/export"><Icon name="download" /> Template report CSV</a>
              </div>
            </Card>
          ) : <Card><Empty icon="assignments" title="Choose a template" message="Select a template from the list." /></Card>}
        </div>
      </div>
    </div>
  );
}
