import Link from "next/link";
import { all, one } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import {
  createTeachingTemplate,
  notifyTeachingTemplate,
  organizeTeachingTemplate,
  reviewTeachingTemplate,
  shareTeachingTemplate,
  updateTeachingTemplate,
} from "@/app/actions/teaching-templates";
import { applyTeacherTemplate } from "@/app/actions/teacher-tools";
import { Alert, Badge, Card, CardHeader, Empty, Field, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";
import {
  TEACHING_TEMPLATE_APP,
  TEMPLATE_CATEGORIES,
  TEMPLATE_KINDS,
  TEMPLATE_STATUSES,
  canManageTemplate,
  canReadTemplate,
  templateCategory,
  templateKindLabel,
  templateMeta,
  templateStatus,
  templateStatusLabel,
  templateStatusTone,
  type TeachingTemplateRow,
} from "@/lib/teaching-templates";

type Params = {
  template?: string;
  rq?: string;
  rcategory?: string;
  rstatus?: string;
  template_saved?: string;
  template_error?: string;
};

type Staff = { id: string; name: string; role: string };
type HistoryRow = { id: string; action: string; created_at: string; actor_name: string | null; meta: string | null };

function href(params: Params, id: string): string {
  const query = new URLSearchParams({ template: id });
  if (params.rq) query.set("rq", params.rq);
  if (params.rcategory) query.set("rcategory", params.rcategory);
  if (params.rstatus) query.set("rstatus", params.rstatus);
  return `/teacher-tools/templates?${query.toString()}`;
}

function Fields({ row, editing = false }: { row?: TeachingTemplateRow; editing?: boolean }) {
  const meta = templateMeta(row?.meta);
  const id = row?.id || "new";
  return (
    <>
      <Field label="Title" htmlFor={`template-title-${id}`} required>
        <input id={`template-title-${id}`} name="title" required maxLength={160} defaultValue={row?.title || ""} placeholder="e.g. Lab investigation planner" />
      </Field>
      {!editing ? (
        <div className="form-grid">
          <Field label="Template kind" htmlFor={`template-kind-${id}`}>
            <select id={`template-kind-${id}`} name="kind" defaultValue={meta.kind || "lesson"}>
              {TEMPLATE_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
            </select>
          </Field>
          <Field label="Category" htmlFor={`template-category-${id}`}>
            <select id={`template-category-${id}`} name="category" defaultValue={templateCategory(meta.category)}>
              {TEMPLATE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
            </select>
          </Field>
        </div>
      ) : (
        <Field label="Category" htmlFor={`template-category-${id}`}>
          <select id={`template-category-${id}`} name="category" defaultValue={templateCategory(meta.category)}>
            {TEMPLATE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
        </Field>
      )}
      <Field label="Description" htmlFor={`template-description-${id}`} required>
        <textarea id={`template-description-${id}`} name="description" rows={4} required maxLength={5000} defaultValue={row?.body || ""} placeholder="Explain when to use this template and what it contains." />
      </Field>
      <Field label="Tags" htmlFor={`template-tags-${id}`} hint="Comma-separated, up to 8.">
        <input id={`template-tags-${id}`} name="tags" maxLength={240} defaultValue={(meta.tags || []).join(", ")} placeholder="lab, discussion, grade 9" />
      </Field>
      <Field label="Objectives" htmlFor={`template-objectives-${id}`}>
        <textarea id={`template-objectives-${id}`} name="objectives" rows={2} maxLength={4000} defaultValue={meta.objectives || ""} />
      </Field>
      <div className="form-grid">
        <Field label="Standards" htmlFor={`template-standards-${id}`}>
          <input id={`template-standards-${id}`} name="standards" maxLength={2000} defaultValue={meta.standards || ""} />
        </Field>
        <Field label="Materials" htmlFor={`template-materials-${id}`}>
          <input id={`template-materials-${id}`} name="materials" maxLength={3000} defaultValue={meta.materials || ""} />
        </Field>
      </div>
      {editing ? (
        <>
          <div className="form-grid">
            <Field label="Differentiation" htmlFor={`template-differentiation-${id}`}>
              <textarea id={`template-differentiation-${id}`} name="differentiation" rows={2} maxLength={3000} defaultValue={meta.differentiation || ""} />
            </Field>
            <Field label="Assessment" htmlFor={`template-assessment-${id}`}>
              <textarea id={`template-assessment-${id}`} name="assessment" rows={2} maxLength={3000} defaultValue={meta.assessment || ""} />
            </Field>
          </div>
          <Field label="Feedback text" htmlFor={`template-feedback-${id}`} hint="Used by feedback templates.">
            <textarea id={`template-feedback-${id}`} name="feedback_text" rows={2} maxLength={3000} defaultValue={meta.feedback_text || ""} />
          </Field>
          <Field label="Checklist items" htmlFor={`template-items-${id}`} hint="One per line. Used by prep templates.">
            <textarea id={`template-items-${id}`} name="items" rows={3} maxLength={8000} defaultValue={(meta.items || []).join("\n")} />
          </Field>
        </>
      ) : null}
    </>
  );
}

export async function TeachingTemplateBoard({ user, params }: { user: SessionUser; params: Params }) {
  const admin = ["admin", "principal"].includes(user.role);
  const q = (params.rq || "").trim();
  const category = (TEMPLATE_CATEGORIES as readonly string[]).includes(String(params.rcategory || ""))
    ? templateCategory(params.rcategory)
    : "";
  const status = (TEMPLATE_STATUSES as readonly string[]).includes(String(params.rstatus || ""))
    ? templateStatus(params.rstatus)
    : "";
  const selectedId = params.template || "";

  const where = ["r.app = ?", "r.school_id = ?"];
  const args: unknown[] = [TEACHING_TEMPLATE_APP, user.school_id];
  if (!admin) {
    where.push(`(r.owner_id = ? OR (r.status IN ('published','active') AND (
      r.visibility = 'school' OR jsonb_exists(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb), ?)
    )))`);
    args.push(user.id, user.id);
  }
  if (q) {
    where.push("(r.title ILIKE ? OR r.body ILIKE ? OR COALESCE(r.meta,'') ILIKE ? OR COALESCE(u.name,'') ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) {
    where.push("(COALESCE(r.meta::jsonb ->> 'category', '') = ? OR r.subtitle = ?)");
    args.push(category, category);
  }
  if (status) {
    where.push("r.status = ?");
    args.push(status);
  }

  const rows = await all<TeachingTemplateRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC
     LIMIT 100`,
    ...args
  );

  const selected = selectedId
    ? (await one<TeachingTemplateRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.id = ? AND r.app = ? AND r.school_id = ?`,
      selectedId, TEACHING_TEMPLATE_APP, user.school_id
    )) || null
    : null;
  const selectedMeta = selected ? templateMeta(selected.meta) : {};
  const manageable = !!selected && canManageTemplate(user, selected);
  const readable = !!selected && canReadTemplate(user, selected);
  const history: HistoryRow[] = selected && manageable
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.created_at, a.meta, u.name AS actor_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'teacher_template.%'
       ORDER BY a.created_at DESC LIMIT 30`,
      user.school_id, selected.id
    )
    : [];
  const staff = await all<Staff>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin')
       AND id != ? ORDER BY name`,
    user.school_id, user.id
  );
  const countWhere = ["app = ?", "school_id = ?"];
  const countArgs: unknown[] = [TEACHING_TEMPLATE_APP, user.school_id];
  if (!admin) {
    countWhere.push(`(owner_id = ? OR (status IN ('published','active') AND (
      visibility = 'school' OR jsonb_exists(COALESCE(meta::jsonb -> 'shared_with', '[]'::jsonb), ?)
    )))`);
    countArgs.push(user.id, user.id);
  }
  const counts = (await one<{ total: number; published: number; draft: number; shared: number }>(
    `SELECT COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE status IN ('published','active'))::int AS published,
       COUNT(*) FILTER (WHERE status = 'draft')::int AS draft,
       COUNT(*) FILTER (WHERE visibility = 'school' OR jsonb_array_length(COALESCE(meta::jsonb -> 'shared_with','[]'::jsonb)) > 0)::int AS shared
     FROM records WHERE ${countWhere.join(" AND ")}`,
    ...countArgs
  )) || { total: 0, published: 0, draft: 0, shared: 0 };
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (category) query.set("category", category);
  if (status) query.set("status", status);
  const message = params.template_saved ? `Teaching template ${params.template_saved}.` : "";

  return (
    <div className="stack">
      {message ? <Alert tone="success">{message}</Alert> : null}
      {params.template_error ? <Alert tone="danger">{params.template_error}</Alert> : null}

      <div className="grid grid-4">
        <Stat label="Templates" value={counts.total} hint="School library" icon="docs" />
        <Stat label="Published" value={counts.published} hint="Ready to use" icon="checkCircle" tone="green" />
        <Stat label="Drafts" value={counts.draft} hint="Need review" icon="notes" tone={counts.draft ? "amber" : "blue"} />
        <Stat label="Shared" value={counts.shared} hint="Visible beyond the owner" icon="share" tone="purple" />
      </div>

      <Card>
        <CardHeader
          title="Teaching template library"
          subtitle="Reusable structures for lessons, prep, tasks and feedback. Drafts are private until reviewed and shared."
          action={<a className="btn btn-sm" href={`/api/teaching-templates/export?${query.toString()}`}><Icon name="download" /> Export CSV</a>}
        />
        <form method="get" action="/teacher-tools/templates" className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 220px" }}>
            <Field label="Search" htmlFor="template-search"><input id="template-search" name="rq" defaultValue={params.rq || ""} placeholder="Title, content, tags or owner" /></Field>
          </div>
          <div style={{ flex: "0 1 150px" }}>
            <Field label="Category" htmlFor="template-category-filter">
              <select id="template-category-filter" name="rcategory" defaultValue={category}>
                <option value="">All categories</option>
                {TEMPLATE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </select>
            </Field>
          </div>
          <div style={{ flex: "0 1 150px" }}>
            <Field label="Status" htmlFor="template-status-filter">
              <select id="template-status-filter" name="rstatus" defaultValue={status}>
                <option value="">All statuses</option>
                {TEMPLATE_STATUSES.filter((entry) => entry !== "active").map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </select>
            </Field>
          </div>
          <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
          <Link href="/teacher-tools/templates" className="btn" style={{ marginBottom: 13 }}>Clear</Link>
        </form>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title={`${rows.length} matching template${rows.length === 1 ? "" : "s"}`} subtitle="Pinned first" />
            {rows.length ? (
              <div className="list">
                {rows.map((row) => {
                  const meta = templateMeta(row.meta);
                  return (
                    <Link key={row.id} href={href(params, row.id)} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start", background: selected?.id === row.id ? "var(--surface-2)" : undefined }}>
                      <div className="list-icon"><Icon name={meta.pinned ? "star" : "docs"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          {meta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                          <Badge tone={templateStatusTone(row.status)}>{templateStatusLabel(row.status)}</Badge>
                          <Badge>{templateCategory(meta.category)}</Badge>
                        </div>
                        <div className="sub truncate">{row.body || "No description"} · {templateKindLabel(meta.kind)}</div>
                        <div className="tiny muted">{row.owner_name || "Staff"} · {row.visibility === "school" ? "all staff" : (meta.shared_with?.length ? `${meta.shared_with.length} staff` : "private")} · {timeAgo(row.updated_at)}</div>
                      </div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  );
                })}
              </div>
            ) : <Empty icon="docs" title="No templates match" message="Create a draft or clear the filters." />}
          </Card>

          <Card>
            <CardHeader title="Create a template" subtitle="Saved as a private draft. Review and share it when ready." />
            <form action={createTeachingTemplate}>
              <div className="card-body stack-sm">
                <Fields />
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
              </div>
            </form>
          </Card>
        </div>

        <div className="stack">
          {selected && readable ? (
            <>
              <Card>
                <CardHeader
                  title={selected.title}
                  subtitle={`${templateKindLabel(selectedMeta.kind)} · ${templateCategory(selectedMeta.category)} · ${selected.visibility === "school" ? "all school staff" : "private"}`}
                  action={<Badge tone={templateStatusTone(selected.status)}>{templateStatusLabel(selected.status)}</Badge>}
                />
                <div className="card-body stack-sm">
                  <div className="row wrap" style={{ gap: 6 }}>
                    <Badge tone="blue">{templateCategory(selectedMeta.category)}</Badge>
                    {selectedMeta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                    {selectedMeta.tags?.map((tag) => <Badge key={tag}>#{tag}</Badge>)}
                  </div>
                  <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selected.body || "No description."}</p>
                  {selectedMeta.objectives ? <div><div className="label">Objectives</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selectedMeta.objectives}</p></div> : null}
                  {selectedMeta.standards ? <div><div className="label">Standards</div><p className="small" style={{ margin: 0 }}>{selectedMeta.standards}</p></div> : null}
                  {selectedMeta.materials ? <div><div className="label">Materials</div><p className="small" style={{ margin: 0 }}>{selectedMeta.materials}</p></div> : null}
                  {selectedMeta.differentiation ? <div><div className="label">Differentiation</div><p className="small" style={{ margin: 0 }}>{selectedMeta.differentiation}</p></div> : null}
                  {selectedMeta.assessment ? <div><div className="label">Assessment</div><p className="small" style={{ margin: 0 }}>{selectedMeta.assessment}</p></div> : null}
                  {selectedMeta.feedback_text ? <div><div className="label">Feedback text</div><p className="small" style={{ margin: 0 }}>{selectedMeta.feedback_text}</p></div> : null}
                  {selectedMeta.items?.length ? <div><div className="label">Checklist items</div><ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{selectedMeta.items.map((item) => <li key={item}>{item}</li>)}</ul></div> : null}
                  {selectedMeta.review_note ? <Alert tone="info" title="Review note">{selectedMeta.review_note}</Alert> : null}
                  <div className="row wrap">
                    <form action={applyTeacherTemplate}><input type="hidden" name="template_id" value={selected.id} /><button className="btn btn-sm btn-primary" type="submit"><Icon name="plus" /> Use template</button></form>
                    <Link className="btn btn-sm" href={`/teacher-tools/templates?template=${encodeURIComponent(selected.id)}`}>Open full detail</Link>
                  </div>
                  <div className="tiny muted">By {selected.owner_name || "Staff"} · updated {formatDateTime(selected.updated_at)}</div>
                </div>
              </Card>

              {manageable ? (
                <>
                  <Card>
                    <CardHeader title="Edit template" subtitle="Published edits return to draft for review." />
                    <form action={updateTeachingTemplate}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="template_id" value={selected.id} />
                        <Fields row={selected} editing />
                        <button className="btn btn-primary" type="submit"><Icon name="save" /> Save changes</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Review and publish" subtitle="Only the owner or a school administrator can review." />
                    <form action={reviewTeachingTemplate}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="template_id" value={selected.id} />
                        <Field label="Status" htmlFor="template-review-status">
                          <select id="template-review-status" name="status" defaultValue={selected.status === "active" ? "published" : selected.status}>
                            <option value="draft">Draft</option><option value="reviewed">Reviewed</option><option value="published">Published</option><option value="archived">Archived</option>
                          </select>
                        </Field>
                        <Field label="Review note" htmlFor="template-review-note">
                          <textarea id="template-review-note" name="review_note" rows={2} maxLength={2000} defaultValue={selectedMeta.review_note || ""} />
                        </Field>
                        <button className="btn btn-primary" type="submit"><Icon name="check" /> Save review</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Share and notify" subtitle="Published templates can be shared with selected staff or all staff. Notify sends an in-app alert." />
                    <form action={shareTeachingTemplate} className="card-body stack-sm">
                      <input type="hidden" name="template_id" value={selected.id} />
                      <Field label="Audience" htmlFor="template-share-audience">
                        <select id="template-share-audience" name="audience" defaultValue={selected.visibility === "school" ? "school" : "private"}>
                          <option value="private">Selected staff only</option><option value="school">All school staff</option>
                        </select>
                      </Field>
                      <Field label="Staff" htmlFor="template-share-staff" hint="Used for selected-staff sharing. Hold Ctrl or Command to choose more than one.">
                        <select id="template-share-staff" name="shared_with" multiple size={Math.min(7, Math.max(3, staff.length))}>
                          {staff.map((person) => <option key={person.id} value={person.id} selected={(selectedMeta.shared_with || []).includes(person.id)}>{person.name} — {person.role.replace("_", " ")}</option>)}
                        </select>
                      </Field>
                      <button className="btn" type="submit"><Icon name="share" /> Update sharing</button>
                    </form>
                    <form action={notifyTeachingTemplate} className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                      <input type="hidden" name="template_id" value={selected.id} />
                      <button className="btn btn-primary" type="submit" disabled={!["published", "active"].includes(selected.status)}><Icon name="bell" /> Notify shared staff</button>
                      <p className="hint">In-app delivery only. No email, push or SMS provider is configured.</p>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Organize" subtitle="Pin this template to the top of the library." />
                    <form action={organizeTeachingTemplate} className="card-body">
                      <input type="hidden" name="template_id" value={selected.id} />
                      <button className="btn" type="submit"><Icon name="star" /> {selectedMeta.pinned ? "Unpin template" : "Pin template"}</button>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="History" subtitle="Template actions recorded for this school" />
                    {history.length ? (
                      <div className="list">
                        {history.map((entry) => (
                          <div key={entry.id} className="list-item">
                            <div className="list-icon"><Icon name="activity" /></div>
                            <div><div className="title tiny">{entry.action}</div><div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div></div>
                          </div>
                        ))}
                      </div>
                    ) : <div className="card-body small muted">No history entries yet.</div>}
                  </Card>
                </>
              ) : null}
            </>
          ) : (
            <Card><Empty icon="docs" title="Choose a template" message="Open a template from the library to view it, use it, or manage it." /></Card>
          )}
          <Card><div className="card-body"><div className="credit"><Icon name="docs" size={12} /> School-scoped teaching templates · Made By Anyel Gonzalez</div></div></Card>
        </div>
      </div>
    </div>
  );
}
