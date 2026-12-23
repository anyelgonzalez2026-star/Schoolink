import Link from "next/link";
import { requireUser, canAccessClass, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { canReadDoc, type DocRow } from "@/components/productivity/access";
import {
  saveDocsItemAction,
  organizeDocsItemAction,
  shareDocsItemAction,
  notifyDocsItemAction,
  reviewDocsItemAction,
  restoreDocVersionAction,
} from "@/app/actions/docs-wave12";
import { Alert, Badge, Card, CardHeader, Empty, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";
import {
  DOC_FORMATS,
  DOC_LAYOUTS,
  DOC_SCOPES,
  DOC_WORKSPACE_KINDS,
  docMetaList,
  docMetaReview,
  kindByKey,
  parseDocMeta,
} from "@/lib/docs-tools";

export const metadata = { title: "Documents workspace" };

type Rec = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};

function statusTone(value: string): "green" | "amber" | "red" | "blue" | "default" {
  if (value === "approved" || value === "active") return "green";
  if (value === "changes") return "amber";
  if (value === "archived") return "default";
  return "blue";
}

export default async function DocsWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; q?: string; edit?: string; saved?: string; error?: string; sent?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const kind = kindByKey(sp.kind || "collab") || DOC_WORKSPACE_KINDS[0];
  const q = (sp.q || "").trim().toLowerCase();
  const editId = sp.edit || "";

  if (!isStaff(user)) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Documents" title="Documents workspace" subtitle="Staff only." />
        <Alert tone="danger">Only school staff can open the documents workspace.</Alert>
      </div>
    );
  }

  const rows = user.school_id
    ? await all<Rec>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 120`,
      kind.app, user.school_id
    )
    : [];

  const readable: Rec[] = [];
  for (const row of rows) {
    const meta = parseDocMeta(row.meta);
    if (meta.archived === true && !q) continue;
    if (row.owner_id === user.id || isSchoolAdmin(user) || row.visibility === "school") { readable.push(row); continue; }
    if (docMetaList(meta.shared_with).includes(user.id)) { readable.push(row); continue; }
    const classId = String(meta.shared_class_id || "");
    if (row.visibility === "class" && classId && (await canAccessClass(user, classId))) readable.push(row);
  }
  const items = q
    ? readable.filter((row) => {
      const meta = parseDocMeta(row.meta);
      return [row.title, row.subtitle, row.body, row.owner_name, String(meta.purpose || ""), String(meta.category || ""), String(meta.filter || ""), docMetaList(meta.tags).join(" ")]
        .some((value) => String(value || "").toLowerCase().includes(q));
    })
    : readable;

  const staff = user.school_id
    ? await all<{ id: string; name: string }>(
      "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
      user.school_id
    )
    : [];
  const classes: Array<{ id: string; name: string }> = [];
  if (user.school_id) {
    for (const c of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, c.id)) classes.push(c);
    }
  }
  const docs: Array<{ id: string; title: string }> = [];
  if (user.school_id) {
    for (const doc of await all<DocRow & { title: string }>("SELECT * FROM docs WHERE school_id = ? ORDER BY updated_at DESC LIMIT 80", user.school_id)) {
      if (await canReadDoc(user, doc)) docs.push({ id: doc.id, title: doc.title });
    }
  }

  const historyTargets = items.map((row) => row.id);
  const history = historyTargets.length && user.school_id
    ? await all<{ id: string; action: string; target: string; created_at: string; actor: string }>(
      `SELECT a.id, a.action, a.target, a.created_at, COALESCE(u.name, 'System') AS actor
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target IN (${historyTargets.map(() => "?").join(",")})
       ORDER BY a.created_at DESC LIMIT 120`,
      user.school_id, ...historyTargets
    )
    : [];

  const editing = editId ? readable.find((row) => row.id === editId) : undefined;
  const editingMeta = editing ? parseDocMeta(editing.meta) : {};
  const isCollab = kind.key === "collab";
  const isVersion = kind.key === "version";
  const isTransfer = kind.key === "transfer";
  const isView = kind.key === "view";
  const needsDoc = isCollab || isVersion;

  const emptyForm = (
    <form action={saveDocsItemAction} className="card-body stack-sm">
      <input type="hidden" name="kind" value={kind.key} />
      {editing ? <input type="hidden" name="item_id" value={editing.id} /> : null}
      <div className="form-grid">
        <div>
          <label htmlFor={`${kind.key}-title`}>{isVersion ? "Version label" : "Title"}</label>
          <input id={`${kind.key}-title`} name="title" defaultValue={editing?.title || ""} placeholder={isVersion ? "Week 5 review" : "Name this item"} required />
        </div>
        {needsDoc ? (
          <div>
            <label htmlFor={`${kind.key}-doc`}>Document</label>
            <select id={`${kind.key}-doc`} name="doc_id" defaultValue={String(editingMeta.doc_id || "")} required={isVersion}>
              <option value="">Choose a document</option>
              {docs.map((doc) => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
            </select>
          </div>
        ) : null}
        {isCollab ? (
          <>
            <div>
              <label htmlFor="collab-purpose">Purpose</label>
              <input id="collab-purpose" name="purpose" defaultValue={String(editingMeta.purpose || "")} placeholder="Lab report review" />
            </div>
            <div>
              <label htmlFor="collab-due">Due date</label>
              <input id="collab-due" name="due_date" type="date" defaultValue={String(editingMeta.due_date || "")} />
            </div>
          </>
        ) : null}
        {isCollab ? (
          <div className="span-2">
            <label htmlFor="collab-members">Invite staff</label>
            <select id="collab-members" name="members" multiple defaultValue={docMetaList(editingMeta.members)} style={{ minHeight: 96 }}>
              {staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </div>
        ) : null}
        {kind.key === "template" ? (
          <>
            <div>
              <label htmlFor="template-category">Category</label>
              <input id="template-category" name="category" defaultValue={String(editingMeta.category || "general")} />
            </div>
            <div>
              <label htmlFor="template-scope">Use with</label>
              <select id="template-scope" name="scope" defaultValue={String(editingMeta.scope || "document")}>
                {DOC_SCOPES.map((scope) => <option key={scope} value={scope}>{scope}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="template-tags">Tags</label>
              <input id="template-tags" name="tags" defaultValue={docMetaList(editingMeta.tags).join(", ")} placeholder="lab, report" />
            </div>
            <div>
              <label htmlFor="template-url">Source link (https)</label>
              <input id="template-url" name="url" type="url" defaultValue={String(editingMeta.url || "")} />
            </div>
          </>
        ) : null}
        {isTransfer ? (
          <>
            <div>
              <label htmlFor="transfer-format">Format</label>
              <select id="transfer-format" name="format" defaultValue={String(editingMeta.format || "markdown")}>
                {DOC_FORMATS.map((format) => <option key={format} value={format}>{format}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="transfer-scope">Scope</label>
              <select id="transfer-scope" name="scope" defaultValue={String(editingMeta.scope || "document")}>
                {DOC_SCOPES.map((scope) => <option key={scope} value={scope}>{scope}</option>)}
              </select>
            </div>
            <div className="span-2">
              <label htmlFor="transfer-include">Include sections</label>
              <input id="transfer-include" name="include" defaultValue={docMetaList(editingMeta.include).join(", ")} placeholder="body, comments, revisions" />
            </div>
          </>
        ) : null}
        {isView ? (
          <>
            <div>
              <label htmlFor="view-filter">Saved filter</label>
              <input id="view-filter" name="filter" defaultValue={String(editingMeta.filter || "")} placeholder="mine, shared, class" />
            </div>
            <div>
              <label htmlFor="view-layout">Layout</label>
              <select id="view-layout" name="layout" defaultValue={String(editingMeta.layout || "list")}>
                {DOC_LAYOUTS.map((layout) => <option key={layout} value={layout}>{layout}</option>)}
              </select>
            </div>
          </>
        ) : null}
      </div>
      {isVersion ? (
        <div>
          <label htmlFor="version-note">Note</label>
          <input id="version-note" name="note" defaultValue={String(editingMeta.note || "")} placeholder="Why this snapshot matters" />
        </div>
      ) : (
        <div>
          <label htmlFor={`${kind.key}-body`}>{isCollab ? "Room notes" : kind.key === "template" ? "Template content" : "Notes"}</label>
          <textarea id={`${kind.key}-body`} name={isCollab ? "notes" : "body"} rows={3} defaultValue={editing?.body || ""} />
        </div>
      )}
      <div className="row wrap">
        <button className="btn btn-sm" type="submit"><Icon name="save" /> {editing ? "Save changes" : `Create ${kind.singular}`}</button>
        {editing ? <Link className="btn btn-sm" href={`/docs/workspace?kind=${kind.key}`}>Cancel</Link> : null}
      </div>
    </form>
  );

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/docs">Docs</Link><Icon name="chevron-right" size={12} /><span>Workspace</span></div>
      <PageHeader
        eyebrow="Documents and productivity"
        title="Documents workspace"
        subtitle="Collaboration rooms, reusable assets, versions, transfers and saved views. Every write is school-scoped and audited."
        actions={<a className="btn btn-sm" href={`/api/docs/workspace/export?kind=${kind.key}`}><Icon name="download" /> {kind.label} CSV</a>}
      />
      {sp.saved ? <div className="mb-2"><Alert tone="success">Saved: {sp.saved}{sp.sent ? ` · ${sp.sent} people notified` : ""}.</Alert></div> : null}
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      <Tabs items={DOC_WORKSPACE_KINDS.map((entry) => ({ href: `/docs/workspace?kind=${entry.key}`, label: entry.label, active: entry.key === kind.key }))} />
      <div className="grid grid-wide">
        <div>
          <Card className="mb-2">
            <CardHeader title={editing ? `Edit ${kind.singular}` : `New ${kind.singular}`} subtitle={kind.description} />
            {emptyForm}
          </Card>
          <div className="row mb-2" style={{ maxWidth: 520 }}>
            <form action="/docs/workspace" className="row" style={{ width: "100%" }}>
              <input type="hidden" name="kind" value={kind.key} />
              <input name="q" defaultValue={sp.q || ""} placeholder={`Search ${kind.label.toLowerCase()}`} aria-label={`Search ${kind.label}`} />
              <button className="btn" type="submit" aria-label="Search"><Icon name="search" /></button>
            </form>
          </div>
          {items.length ? (
            <div className="stack">
              {items.map((row) => {
                const meta = parseDocMeta(row.meta);
                const review = docMetaReview(meta.review);
                const rowHistory = history.filter((entry) => entry.target === row.id).slice(0, 6);
                const canManage = row.owner_id === user.id || isSchoolAdmin(user);
                return (
                  <Card key={row.id}>
                    <CardHeader
                      title={row.title}
                      subtitle={`${row.subtitle || kind.label} · ${row.owner_name} · updated ${formatDate(row.updated_at)}`}
                      action={<div className="row wrap">
                        <Badge tone={statusTone(row.status)}>{meta.archived === true ? "archived" : row.status}</Badge>
                        {meta.pinned === true ? <Badge tone="amber">Pinned</Badge> : null}
                        {review ? <Badge tone={statusTone(review.status)}>{review.status}</Badge> : null}
                      </div>}
                    />
                    <div className="card-body stack-sm">
                      {row.body ? <p className="small muted" style={{ margin: 0 }}>{String(row.body).slice(0, 260)}</p> : null}
                      {isCollab ? <p className="tiny muted" style={{ margin: 0 }}>{docMetaList(meta.members).length} invited staff{meta.due_date ? ` · due ${meta.due_date}` : ""}</p> : null}
                      {kind.key === "template" && meta.url ? <p className="tiny"><a href={String(meta.url)} rel="noreferrer noopener" target="_blank">Source link</a></p> : null}
                      {review ? <p className="tiny muted" style={{ margin: 0 }}>Review by {review.status === "approved" ? "staff" : "staff"}: {review.note || "No note"}</p> : null}
                      {canManage ? (
                        <div className="row wrap">
                          <Link className="btn btn-sm" href={`/docs/workspace?kind=${kind.key}&edit=${row.id}`}>Edit</Link>
                          <form action={organizeDocsItemAction}>
                            <input type="hidden" name="kind" value={kind.key} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <input type="hidden" name="mode" value={meta.pinned === true ? "unpin" : "pin"} />
                            <button className="btn btn-sm" type="submit">{meta.pinned === true ? "Unpin" : "Pin"}</button>
                          </form>
                          <form action={organizeDocsItemAction}>
                            <input type="hidden" name="kind" value={kind.key} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <input type="hidden" name="mode" value={meta.archived === true ? "restore" : "archive"} />
                            <button className="btn btn-sm" type="submit">{meta.archived === true ? "Restore" : "Archive"}</button>
                          </form>
                          <form action={notifyDocsItemAction}>
                            <input type="hidden" name="kind" value={kind.key} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button>
                          </form>
                          {isVersion ? (
                            <form action={restoreDocVersionAction}>
                              <input type="hidden" name="item_id" value={row.id} />
                              <button className="btn btn-sm" type="submit"><Icon name="clock" /> Restore document</button>
                            </form>
                          ) : null}
                        </div>
                      ) : null}
                      {canManage ? (
                        <details>
                          <summary className="small">Share</summary>
                          <form action={shareDocsItemAction} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="kind" value={kind.key} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <div className="form-grid">
                              <div>
                                <label htmlFor={`share-audience-${row.id}`}>Audience</label>
                                <select id={`share-audience-${row.id}`} name="audience" defaultValue="staff">
                                  <option value="staff">Selected staff</option>
                                  <option value="class">One class</option>
                                  <option value="school">Whole school</option>
                                </select>
                              </div>
                              <div>
                                <label htmlFor={`share-class-${row.id}`}>Class</label>
                                <select id={`share-class-${row.id}`} name="class_id" defaultValue={String(meta.shared_class_id || "")}>
                                  <option value="">Choose a class</option>
                                  {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                              </div>
                              <div className="span-2">
                                <label htmlFor={`share-staff-${row.id}`}>Staff</label>
                                <select id={`share-staff-${row.id}`} name="staff_ids" multiple defaultValue={docMetaList(meta.shared_with)} style={{ minHeight: 88 }}>
                                  {staff.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
                                </select>
                              </div>
                            </div>
                            <input name="message" placeholder="Optional message" />
                            <label className="check"><input type="checkbox" name="notify" /> Notify the audience</label>
                            <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                          </form>
                        </details>
                      ) : null}
                      {isStaff(user) ? (
                        <details>
                          <summary className="small">Review</summary>
                          <form action={reviewDocsItemAction} className="stack-sm" style={{ marginTop: 8 }}>
                            <input type="hidden" name="kind" value={kind.key} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <div>
                              <label htmlFor={`review-decision-${row.id}`}>Decision</label>
                              <select id={`review-decision-${row.id}`} name="decision" defaultValue="approved">
                                <option value="approved">Approve</option>
                                <option value="changes">Request changes</option>
                              </select>
                            </div>
                            <input name="note" placeholder="Review note" />
                            <button className="btn btn-sm" type="submit">Save review</button>
                          </form>
                        </details>
                      ) : null}
                      <details>
                        <summary className="small">History ({rowHistory.length})</summary>
                        <div className="list" style={{ marginTop: 8 }}>
                          {rowHistory.map((entry) => (
                            <div key={entry.id} className="list-item">
                              <div className="list-icon"><Icon name="clock" /></div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="title truncate">{entry.action}</div>
                                <div className="sub">{entry.actor} · {formatDateTime(entry.created_at)}</div>
                              </div>
                            </div>
                          ))}
                          {!rowHistory.length ? <p className="tiny muted" style={{ padding: 10 }}>No history yet.</p> : null}
                        </div>
                      </details>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Card><Empty icon="docs" title={`No ${kind.label.toLowerCase()}`} message={q ? "Nothing matches your search." : `Create the first ${kind.singular}.`} /></Card>}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="How this area works" subtitle="These are real saved records, not placeholders." />
            <div className="card-body stack-sm small muted">
              <p style={{ margin: 0 }}>Share sends an in-app notice only when you ask. Nothing leaves Schoolink.</p>
              <p style={{ margin: 0 }}>Review decisions and every change are written to the school audit log.</p>
              <p style={{ margin: 0 }}>A version restore copies the saved snapshot back into the document and creates a new revision.</p>
              <p style={{ margin: 0 }}>Another school, a student and an unrelated parent cannot open this workspace.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Open documents" />
            <div className="card-body stack-sm">
              {docs.slice(0, 8).map((doc) => <Link key={doc.id} className="small" href={`/docs/${doc.id}`}>{doc.title}</Link>)}
              {!docs.length ? <p className="tiny muted" style={{ margin: 0 }}>No readable documents yet.</p> : null}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
