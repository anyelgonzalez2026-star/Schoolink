import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { createPortfolioItem, updatePortfolioItem, deletePortfolioItem } from "@/app/actions/workspace";
import { revokePortfolioShareAction, sharePortfolioItemAction } from "@/app/actions/portfolio-extra";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Portfolio" };

type Item = {
  id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; visibility: string;
  owner_id: string; owner_name: string; owner_role: string; avatar_color: string; updated_at: string;
};

function tagsOf(meta: string | null): string[] {
  try { const m = JSON.parse(meta || "{}") as { tags?: string[] }; return Array.isArray(m.tags) ? m.tags : []; } catch { return []; }
}

function fileOf(meta: string | null): { id: string; name: string } | null {
  try {
    const m = JSON.parse(meta || "{}") as { file_id?: string; file_name?: string };
    return m.file_id ? { id: m.file_id, name: m.file_name || "Attachment" } : null;
  } catch { return null; }
}

export default async function PortfolioPage({ searchParams }: { searchParams: Promise<{ error?: string; student?: string; q?: string; shared?: string; revoked?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const isTeacherView = ["teacher", "counselor", "admin", "principal", "assistant", "substitute"].includes(user.role);
  const isParentView = user.role === "parent";
  const items = user.school_id && user.role !== "district_admin"
    ? await all<Item>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.meta, r.visibility, r.owner_id, r.updated_at,
         u.name AS owner_name, u.role AS owner_role, u.avatar_color
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'portfolio' AND r.school_id = ? AND (
         r.owner_id = ?
         OR (? = 1 AND r.visibility = 'school' AND u.role = 'student')
         OR (? = 1 AND r.visibility = 'school' AND r.owner_id IN (SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'))
         OR EXISTS (SELECT 1 FROM records ps WHERE ps.app = 'portfolio_share' AND ps.school_id = r.school_id
           AND ps.status = 'active' AND (ps.meta::jsonb ->> 'item_id') = r.id AND (ps.meta::jsonb ->> 'user_id') = ?)
       )
       ORDER BY r.updated_at DESC`,
      user.school_id, user.id, isTeacherView ? 1 : 0, isParentView ? 1 : 0, user.id, user.id
    )
    : [];
  const filtered = (params.student && isTeacherView ? items.filter((i) => i.owner_id === params.student) : items)
    .filter((i) => !q || `${i.title} ${i.subtitle || ""} ${i.body || ""} ${tagsOf(i.meta).join(" ")}`.toLowerCase().includes(q));
  const mine = items.filter((i) => i.owner_id === user.id);
  const staff = canCreateStaff(user.role) && user.school_id
    ? await all<{ id: string; name: string; role: string }>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND id <> ?
         AND role IN ('teacher','counselor','librarian','assistant','substitute','admin','principal','it_admin') ORDER BY name`,
      user.school_id, user.id
    )
    : [];
  const shareRows = user.school_id
    ? await all<{ id: string; subtitle: string | null; meta: string }>(
      "SELECT id, subtitle, meta FROM records WHERE app = 'portfolio_share' AND school_id = ? AND owner_id = ? AND status = 'active' ORDER BY created_at",
      user.school_id, user.id
    )
    : [];
  const sharesByItem = new Map<string, Array<{ id: string; name: string }>>();
  for (const share of shareRows) {
    let meta: { item_id?: string } = {};
    try { meta = JSON.parse(share.meta || "{}"); } catch {}
    if (!meta.item_id) continue;
    sharesByItem.set(meta.item_id, [...(sharesByItem.get(meta.item_id) || []), { id: share.id, name: share.subtitle || "Staff member" }]);
  }
  const students = isTeacherView ? await all<{ id: string; name: string }>(
    `SELECT DISTINCT u.id, u.name FROM users u JOIN records r ON r.owner_id = u.id
     WHERE r.app = 'portfolio' AND r.school_id = ? AND r.visibility = 'school' AND u.role = 'student' ORDER BY u.name`, user.school_id
  ) : [];
  const canCreate = !!user.school_id && user.role !== "district_admin";
  function canCreateStaff(role: string): boolean {
    return ["student", "teacher", "counselor", "librarian", "admin", "principal", "it_admin", "assistant", "substitute"].includes(role);
  }
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Student portfolio"
        title="Portfolio"
        subtitle={isTeacherView ? "Published student work from your school. You only see items students shared with the school." : "Collect your work, reflect on it, and share selected projects with your school."}
        actions={canCreate ? <a className="btn btn-primary" href="#new-item"><Icon name="plus" /> Add item</a> : null}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.shared ? <div className="mb-2"><Alert tone="success">Portfolio item shared with a staff member.</Alert></div> : null}
      {params.revoked ? <div className="mb-2"><Alert tone="success">Staff access revoked.</Alert></div> : null}
      <form method="get" className="row wrap mb-3" style={{ gap: 6 }}>
        <input name="q" defaultValue={params.q || ""} placeholder="Search titles, reflections and tags" aria-label="Search portfolio" style={{ flex: 1, minWidth: 180 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {q ? <Link className="btn btn-sm" href="/portfolio">Clear</Link> : null}
      </form>
      <div className="grid grid-4 mb-3">
        <Stat label="Items visible" value={filtered.length} hint="Authorized records" icon="portfolio" />
        <Stat label="Your items" value={mine.length} hint={`${mine.filter((i) => i.visibility === "school").length} shared`} icon="user" tone="green" />
        <Stat label="Published to school" value={items.filter((i) => i.visibility === "school").length} hint={isTeacherView ? "Student work" : "Visible to staff"} icon="eye" tone="purple" />
        <Stat label="School" value={user.school_name || "—"} hint="Portfolio records are school-scoped" icon="school" />
      </div>

      {isTeacherView && students.length ? (
        <div className="row wrap mb-2">
          <span className="small muted">Filter by student:</span>
          <Link href="/portfolio" className={`badge ${!params.student ? "badge-blue" : ""}`} style={{ padding: "5px 10px" }}>All students</Link>
          {students.map((s) => <Link key={s.id} href={`/portfolio?student=${s.id}`} className={`badge ${params.student === s.id ? "badge-blue" : ""}`} style={{ padding: "5px 10px" }}>{s.name}</Link>)}
        </div>
      ) : null}

      {filtered.length ? (
        <div className="grid grid-auto mb-3">
          {filtered.map((item) => {
            const tags = tagsOf(item.meta);
            const attachment = fileOf(item.meta);
            const own = item.owner_id === user.id;
            const itemShares = sharesByItem.get(item.id) || [];
            return (
              <Card key={item.id}>
                <div className="card-body">
                  <div className="row-between" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon" style={{ background: "var(--purple-soft)", color: "var(--purple)" }}><Icon name="portfolio" /></div>
                    <div className="row" style={{ gap: 4 }}>
                      {itemShares.length ? <Badge tone="blue">{itemShares.length} staff</Badge> : null}
                      <Badge tone={item.visibility === "school" ? "green" : "default"}>{item.visibility === "school" ? "Shared" : "Private"}</Badge>
                    </div>
                  </div>
                  <h3 style={{ fontSize: 14, margin: "10px 0 2px" }}>{item.title}</h3>
                  <div className="small muted">{item.subtitle || "Portfolio item"}</div>
                  {item.body ? <p className="small" style={{ margin: "8px 0", maxHeight: 64, overflow: "hidden" }}>{item.body}</p> : null}
                  {tags.length ? <div className="pill-row" style={{ marginBottom: 8 }}>{tags.map((t) => <span key={t} className="badge">{t}</span>)}</div> : null}
                  {attachment ? <a className="btn btn-sm" href={`/api/files/${attachment.id}`} style={{ marginBottom: 8 }}><Icon name="download" /> {attachment.name}</a> : null}
                  <div className="row" style={{ gap: 7 }}><Avatar name={item.owner_name} color={item.avatar_color} size="sm" /><span className="tiny muted">{item.owner_name} · {formatDate(item.updated_at)}</span></div>
                </div>
                {own ? (
                  <details>
                    <summary className="card-foot" style={{ cursor: "pointer", listStyle: "none" }}>Edit item</summary>
                    <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                      <form action={updatePortfolioItem}>
                        <input type="hidden" name="item_id" value={item.id} />
                        <Field label="Title" htmlFor={`title-${item.id}`} required><input id={`title-${item.id}`} name="title" defaultValue={item.title} required maxLength={140} /></Field>
                        <Field label="Context" htmlFor={`sub-${item.id}`}><input id={`sub-${item.id}`} name="subtitle" defaultValue={item.subtitle || ""} maxLength={160} /></Field>
                        <Field label="Description" htmlFor={`body-${item.id}`}><textarea id={`body-${item.id}`} name="body" rows={3} defaultValue={item.body || ""} maxLength={6000} /></Field>
                        <Field label="Tags" htmlFor={`tags-${item.id}`} hint="Separate with commas."><input id={`tags-${item.id}`} name="tags" defaultValue={tags.join(", ")} maxLength={240} /></Field>
                        <Field label="Visibility" htmlFor={`vis-${item.id}`}>
                          <select id={`vis-${item.id}`} name="visibility" defaultValue={item.visibility}>
                            <option value="private">Private — only me</option>
                            <option value="school">Shared with school staff</option>
                          </select>
                        </Field>
                        <div className="row">
                          <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save</button>
                        </div>
                      </form>
                      <form action={deletePortfolioItem} style={{ marginTop: 8 }}>
                        <input type="hidden" name="item_id" value={item.id} />
                        <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete item</button>
                      </form>
                      {staff.length ? (
                        <details style={{ marginTop: 10 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share with a staff member</summary>
                          <form action={sharePortfolioItemAction} className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                            <input type="hidden" name="item_id" value={item.id} />
                            <select name="staff_id" defaultValue="" required aria-label="Staff member" style={{ flex: 1, minWidth: 160 }}>
                              <option value="" disabled>Choose staff</option>
                              {staff.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.role.replaceAll("_", " ")}</option>)}
                            </select>
                            <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                          </form>
                          {itemShares.length ? (
                            <div className="stack-sm" style={{ marginTop: 8 }}>
                              {itemShares.map((share) => (
                                <div key={share.id} className="row-between small">
                                  <span>{share.name}</span>
                                  <form action={revokePortfolioShareAction}><input type="hidden" name="share_id" value={share.id} /><button className="btn btn-sm btn-ghost" type="submit">Revoke</button></form>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </details>
                      ) : null}
                    </div>
                  </details>
                ) : null}
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mb-3"><Empty icon="portfolio" title="No portfolio items" message={canCreate ? "Add a project, reflection, or piece of work. Share it with staff when you are ready." : "Shared portfolio items will appear here."} /></Card>
      )}

      {canCreate ? (
        <Card id="new-item">
          <CardHeader title="Add a portfolio item" subtitle="Only you can edit it. Private items are never shown to staff or family." />
          <form action={createPortfolioItem} encType="multipart/form-data">
            <div className="card-body">
              <div className="form-grid">
                <Field label="Title" htmlFor="port_title" required><input id="port_title" name="title" required maxLength={140} placeholder="e.g. Cell Model Project" /></Field>
                <Field label="Context" htmlFor="port_subtitle"><input id="port_subtitle" name="subtitle" maxLength={160} placeholder="Course, project, or activity" /></Field>
              </div>
              <Field label="Description or reflection" htmlFor="port_body"><textarea id="port_body" name="body" rows={4} maxLength={6000} placeholder="What did you make or learn? What would you do differently?" /></Field>
              <div className="form-grid">
                <Field label="Tags" htmlFor="port_tags" hint="Separate with commas."><input id="port_tags" name="tags" maxLength={240} placeholder="biology, model, research" /></Field>
                <Field label="Visibility" htmlFor="port_vis">
                  <select id="port_vis" name="visibility" defaultValue="private"><option value="private">Private — only me</option><option value="school">Shared with school staff</option></select>
                </Field>
              </div>
              <Field label="Attachment (optional)" htmlFor="port_file" hint="Add a photo, PDF, or document. 12 MB limit."><input id="port_file" name="file" type="file" style={{ width: "100%", minWidth: 0 }} /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add to portfolio</button>
              <p className="hint">You can change visibility or delete an item at any time. Deleting is permanent.</p>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
