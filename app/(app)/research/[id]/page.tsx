import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff } from "@/lib/auth";
import { one } from "@/lib/db";
import { addResearchSource, deleteResearchSource, deleteResearchProject, updateResearchProject } from "@/app/actions/workspace";
import { reviewResearchProjectAction, updateResearchSourceAction } from "@/app/actions/research-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

type Project = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; updated_at: string; created_at: string; owner_name: string;
};
type Source = { id: string; author: string; year: string; title: string; publisher: string; url: string };

function normalizeSources(value: unknown): Source[] {
  if (!Array.isArray(value)) return [];
  return value.map((raw, i) => {
    if (typeof raw === "string") {
      return { id: `legacy-${i}`, author: "Unknown author", year: "", title: raw, publisher: "", url: "" };
    }
    const s = (raw || {}) as Partial<Source>;
    return {
      id: String(s.id || `legacy-${i}`), author: String(s.author || "Unknown author"),
      year: String(s.year || ""), title: String(s.title || "Untitled source"),
      publisher: String(s.publisher || ""), url: String(s.url || ""),
    };
  });
}

function apacitation(s: Source): string {
  const author = s.author.trim() || "Unknown author";
  const year = s.year ? `(${s.year}).` : "(n.d.).";
  const title = s.title.replace(/\.$/, "") + ".";
  const publisher = s.publisher ? ` ${s.publisher.replace(/\.$/, "")}.` : "";
  const url = s.url ? ` ${s.url}` : "";
  return `${author}. ${year} ${title}${publisher}${url}`.replace(/\s+/g, " ").trim();
}

export default async function ResearchDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; saved?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const project = await one<Project>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = 'research'`, id
  );
  if (!project) notFound();
  const owner = project.owner_id === user.id;
  const staffRead = isStaff(user) && project.visibility === "school";
  if (!user.school_id || user.school_id !== project.school_id || user.role === "district_admin" || (!owner && !staffRead)) notFound();
  let meta: { sources?: Source[]; progress?: number; subject?: string; review_status?: string; review_note?: string; reviewed_by_name?: string; reviewed_at?: string } = {};
  try { meta = JSON.parse(project.meta || "{}"); } catch {}
  const sources = normalizeSources(meta.sources);
  const progress = Number(meta.progress || 0);
  const canReview = isStaff(user) && !owner && project.visibility === "school" && project.status !== "draft";
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/research">Research</Link><Icon name="chevron-right" size={12} /><span>{project.title}</span></div>
      <PageHeader
        eyebrow="Research project"
        title={project.title}
        subtitle={`${meta.subject || project.subtitle || "Research"} · ${project.owner_name} · updated ${formatDate(project.updated_at)}`}
        actions={
          <div className="row">
            <Badge tone={project.visibility === "school" ? "green" : "default"}>{project.visibility === "school" ? "Shared with staff" : "Private draft"}</Badge>
            <Badge tone={project.status === "complete" ? "green" : "amber"}>{project.status}</Badge>
          </div>
        }
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Saved.</Alert></div> : null}
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Project notes" subtitle="Draft freely. This body is stored with the project." />
            <div className="card-body">
              {owner ? (
                <form action={updateResearchProject}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <Field label="Title" htmlFor="edit_title" required><input id="edit_title" name="title" defaultValue={project.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="edit_subject"><input id="edit_subject" name="subject" defaultValue={meta.subject || ""} maxLength={80} /></Field>
                    <Field label="Progress" htmlFor="edit_progress" hint="0-100"><input id="edit_progress" name="progress" type="number" min={0} max={100} defaultValue={progress} /></Field>
                  </div>
                  <Field label="Notes and research question" htmlFor="edit_body"><textarea id="edit_body" name="body" rows={9} defaultValue={project.body || ""} maxLength={8000} /></Field>
                  <div className="form-grid">
                    <Field label="Status" htmlFor="edit_status">
                      <select id="edit_status" name="status" defaultValue={project.status}>
                        <option value="draft">Draft</option><option value="submitted">Submitted</option><option value="complete">Complete</option>
                      </select>
                    </Field>
                    <Field label="Visibility" htmlFor="edit_visibility">
                      <select id="edit_visibility" name="visibility" defaultValue={project.visibility}>
                        <option value="private">Private — only me</option><option value="school">Share with school staff</option>
                      </select>
                    </Field>
                  </div>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save project</button>
                </form>
              ) : (
                <p className="small" style={{ whiteSpace: "pre-wrap" }}>{project.body || "No notes yet."}</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Bibliography" subtitle={`${sources.length} source${sources.length === 1 ? "" : "s"} · APA-style reference list`} />
            <div className="card-body">
              {sources.length ? (
                <div className="stack-sm">
                  {sources.map((s) => (
                    <div key={s.id} className="row" style={{ alignItems: "flex-start", gap: 10, borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
                      <div style={{ flex: 1 }}>
                        <div className="small">{apacitation(s)}</div>
                        {s.url ? (/^https?:\/\//i.test(s.url)
                          ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="tiny">{s.url}</a>
                          : <span className="tiny muted">{s.url}</span>) : null}
                        {owner ? (
                          <details style={{ marginTop: 5 }}>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit source</summary>
                            <form action={updateResearchSourceAction} className="stack-sm" style={{ marginTop: 8 }}>
                              <input type="hidden" name="project_id" value={project.id} />
                              <input type="hidden" name="source_id" value={s.id} />
                              <div className="form-grid">
                                <Field label="Author" htmlFor={`src_author_${s.id}`} required><input id={`src_author_${s.id}`} name="author" defaultValue={s.author} required maxLength={200} /></Field>
                                <Field label="Year" htmlFor={`src_year_${s.id}`}><input id={`src_year_${s.id}`} name="year" defaultValue={s.year} maxLength={8} /></Field>
                              </div>
                              <Field label="Source title" htmlFor={`src_title_${s.id}`} required><input id={`src_title_${s.id}`} name="source_title" defaultValue={s.title} required maxLength={300} /></Field>
                              <div className="form-grid">
                                <Field label="Publisher" htmlFor={`src_publisher_${s.id}`}><input id={`src_publisher_${s.id}`} name="publisher" defaultValue={s.publisher} maxLength={200} /></Field>
                                <Field label="URL" htmlFor={`src_url_${s.id}`}><input id={`src_url_${s.id}`} name="url" defaultValue={s.url} type="url" maxLength={500} /></Field>
                              </div>
                              <button className="btn btn-sm" type="submit"><Icon name="save" /> Save source</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                      {owner ? (
                        <form action={deleteResearchSource}>
                          <input type="hidden" name="project_id" value={project.id} />
                          <input type="hidden" name="source_id" value={s.id} />
                          <button className="icon-btn" type="submit" aria-label="Remove source" title="Remove source"><Icon name="trash" /></button>
                        </form>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : <Empty icon="library" title="No sources yet" message="Add a book, article, or website to build your reference list." />}
              {owner ? (
                <details style={{ marginTop: 14 }}>
                  <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}><Icon name="plus" /> Add a source</summary>
                  <form action={addResearchSource} style={{ marginTop: 12 }}>
                    <input type="hidden" name="project_id" value={project.id} />
                    <Field label="Author" htmlFor="src_author" required><input id="src_author" name="author" required maxLength={200} placeholder="Skloot, Rebecca" /></Field>
                    <div className="form-grid">
                      <Field label="Year" htmlFor="src_year"><input id="src_year" name="year" maxLength={8} placeholder="2010" /></Field>
                      <Field label="Publisher" htmlFor="src_publisher"><input id="src_publisher" name="publisher" maxLength={200} placeholder="Crown Publishing" /></Field>
                    </div>
                    <Field label="Source title" htmlFor="src_title" required><input id="src_title" name="source_title" required maxLength={300} placeholder="The Immortal Life of Henrietta Lacks" /></Field>
                    <Field label="URL (optional)" htmlFor="src_url"><input id="src_url" name="url" type="url" maxLength={500} placeholder="https://" /></Field>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Add source</button>
                    <p className="hint">Citations are formatted from the fields you enter. Check the style required by your school before submitting.</p>
                  </form>
                </details>
              ) : null}
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Project status" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{project.owner_name}</strong></div>
              <div className="row-between"><span>Status</span><Badge tone={project.status === "complete" ? "green" : "amber"}>{project.status}</Badge></div>
              <div className="row-between"><span>Visibility</span><span>{project.visibility === "school" ? "School staff" : "Private"}</span></div>
              <div className="row-between"><span>Sources</span><span>{sources.length}</span></div>
              <div className="row-between"><span>Created</span><span>{formatDate(project.created_at)}</span></div>
              <div className="mt-1"><Progress value={progress} label="Progress" /></div>
            </div>
          </Card>
          {owner ? (
            <Card>
              <CardHeader title="Project controls" />
              <div className="card-body">
                <form action={deleteResearchProject}>
                  <input type="hidden" name="project_id" value={project.id} />
                  <button className="btn btn-danger btn-sm" type="submit"><Icon name="trash" /> Delete project</button>
                </form>
                <p className="hint">Deleting removes the notes and bibliography. This cannot be undone.</p>
              </div>
            </Card>
          ) : null}
          {(meta.review_note || canReview) ? (
            <Card>
              <CardHeader title="Staff review" subtitle={meta.reviewed_by_name ? `${meta.reviewed_by_name} · ${formatDate(meta.reviewed_at || "")}` : "A staff reviewer can leave one note after submission."} />
              <div className="card-body stack-sm">
                {meta.review_note ? <p className="small" style={{ margin: 0, whiteSpace: "pre-wrap" }}>{meta.review_note}</p> : null}
                {canReview ? (
                  <form action={reviewResearchProjectAction}>
                    <input type="hidden" name="project_id" value={project.id} />
                    <Field label="Review note" htmlFor="review_note" required><textarea id="review_note" name="review_note" rows={4} maxLength={2000} placeholder="What is strong, and what should the student improve?" required /></Field>
                    <button className="btn btn-sm btn-primary" type="submit"><Icon name="checkCircle" /> Save review</button>
                  </form>
                ) : null}
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Citation format" />
            <div className="card-body small muted">
              <p style={{ marginTop: 0 }}>References use a simple APA-style pattern: Author. (Year). Title. Publisher. URL.</p>
              <p style={{ marginBottom: 0 }}>Always confirm the exact edition required by your teacher or school. The generator does not guess missing names.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
