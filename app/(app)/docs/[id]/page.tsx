import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { canEditDoc, canReadDoc, type DocRow } from "@/components/productivity/access";
import { sanitizeHtml } from "@/components/productivity/sanitize";
import { DocEditor } from "@/components/productivity/DocEditor";
import {
  snapshotDocAction, updateDocSettingsAction, deleteDocAction, restoreRevisionAction,
  addDocCommentAction, deleteDocCommentAction, shareDocAction, revokeDocShareAction,
} from "@/app/actions/productivity";
import { reviewDocumentAction, notifyDocPermissionsAction } from "@/app/actions/docs-wave12";
import { duplicateDocAction, notifyDocAction } from "@/app/actions/documents";
import { editDocCommentAction, pinDocCommentAction, reviewDocCommentAction, shareDocCommentAction, updateDocSharePermissionAction } from "@/app/actions/docs-comments";
import { PageHeader, Card, CardHeader, Badge, Alert, Avatar } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

export default async function DocPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string; cq?: string; sq?: string; error?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const cq = (sp.cq || "").toLowerCase();
  const sq = (sp.sq || "").toLowerCase();
  const doc = await one<DocRow>(`SELECT d.*, u.name AS owner_name FROM docs d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`, id);
  if (!doc || !(await canReadDoc(user, doc))) notFound();
  const editable = await canEditDoc(user, doc);
  const canManage = doc.owner_id === user.id || (!!user.school_id && doc.school_id === user.school_id && isSchoolAdmin(user));
  const revisions = await all<{ id: string; title: string; content: string; created_at: string; author_id: string; name: string }>(
    `SELECT r.id, r.title, r.content, r.created_at, r.author_id, u.name FROM doc_revisions r LEFT JOIN users u ON u.id = r.author_id WHERE r.doc_id = ? ORDER BY r.created_at DESC LIMIT 20`, id
  );
  const allComments = await all<{ id: string; owner_id: string; body: string; status: string; created_at: string; meta: string; name: string; avatar_color: string }>(
    `SELECT r.id, r.owner_id, r.body, r.status, r.created_at, r.meta, u.name, u.avatar_color FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'doc_comment' AND r.school_id = ? ORDER BY r.created_at`, user.school_id
  );
  const comments = allComments
    .filter((c) => { try { return JSON.parse(c.meta || "{}").doc_id === id; } catch { return false; } })
    .filter((c) => !cq || c.body.toLowerCase().includes(cq) || c.name.toLowerCase().includes(cq))
    .sort((a, b) => {
      const ap = (() => { try { return JSON.parse(a.meta || "{}").pinned ? 1 : 0; } catch { return 0; } })();
      const bp = (() => { try { return JSON.parse(b.meta || "{}").pinned ? 1 : 0; } catch { return 0; } })();
      return bp - ap;
    });
  const commentIds = allComments.map((c) => c.id);
  const commentHistory = canManage && user.school_id && commentIds.length
    ? await all<{ id: string; action: string; created_at: string; actor_id: string; target: string }>(
      `SELECT id, action, created_at, actor_id, target FROM audit_logs
       WHERE school_id = ? AND action LIKE 'doc.comment.%' AND target IN (${commentIds.map(() => "?").join(",")})
       ORDER BY created_at DESC LIMIT 12`, user.school_id, ...commentIds
    )
    : [];
  const shareHistory = canManage && user.school_id
    ? await all<{ id: string; action: string; created_at: string; actor_id: string; meta: string | null }>(
      "SELECT id, action, created_at, actor_id, meta FROM audit_logs WHERE school_id = ? AND action LIKE 'doc.share%' AND target = ? ORDER BY created_at DESC LIMIT 12",
      user.school_id, id
    )
    : [];
  const staff = canManage && user.school_id
    ? await all<{ id: string; name: string }>(
      "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name", user.school_id
    )
    : [];
  const classes: Array<{ id: string; name: string }> = [];
  if (user.school_id) {
    for (const c of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, c.id)) classes.push(c);
    }
  }
  const docReview = user.school_id ? await one<{ id: string; status: string; body: string | null; updated_at: string; reviewer: string }>(
    `SELECT r.id, r.status, r.body, r.updated_at, u.name AS reviewer FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'doc_review' AND r.school_id = ? AND (r.meta::jsonb ->> 'doc_id') = ? ORDER BY r.updated_at DESC LIMIT 1`,
    user.school_id, id
  ) : undefined;
  const docHistory = user.school_id ? await all<{ id: string; action: string; created_at: string; actor: string }>(
    `SELECT a.id, a.action, a.created_at, COALESCE(u.name, 'System') AS actor FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id WHERE a.school_id = ? AND a.target = ? ORDER BY a.created_at DESC LIMIT 12`,
    user.school_id, id
  ) : [];
  const docShares = canManage && user.school_id ? (await all<{ id: string; name: string; email: string; permission: string }>(
    `SELECT r.id, u.name, u.email, r.body AS permission FROM records r
     JOIN users u ON u.id = (r.meta::jsonb ->> 'user_id')
     WHERE r.app = 'doc_share' AND r.school_id = ? AND r.status = 'active'
       AND (r.meta::jsonb ->> 'doc_id') = ? ORDER BY u.name`, user.school_id, id
  )).filter((s) => !sq || s.name.toLowerCase().includes(sq) || s.email.toLowerCase().includes(sq)) : [];

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/docs">Docs</Link><Icon name="chevron-right" size={12} /><span>{doc.title}</span></div>
      <PageHeader
        eyebrow={`${doc.visibility} document`}
        title={doc.title}
        subtitle={`Owned by ${doc.owner_name} · updated ${formatDateTime(doc.updated_at)}`}
        actions={
          <div className="row wrap">
            <Badge tone={doc.visibility === "class" ? "purple" : doc.visibility === "school" ? "blue" : "default"}>{doc.visibility}</Badge>
            <a className="btn btn-sm" href={`/api/docs/${doc.id}/export?format=md`} title="Download as Markdown"><Icon name="download" /> .md</a>
            <a className="btn btn-sm" href={`/api/docs/${doc.id}/export?format=html`} title="Download as HTML"><Icon name="file" /> .html</a>
            <form action={duplicateDocAction}><input type="hidden" name="doc_id" value={doc.id} /><button className="btn btn-sm" type="submit"><Icon name="plus" /> Duplicate</button></form>
            {canManage ? (
              <form action={snapshotDocAction}>
                <input type="hidden" name="doc_id" value={doc.id} />
                <button className="btn btn-sm" type="submit"><Icon name="save" /> Save version</button>
              </form>
            ) : null}
            {canManage ? (
              <form action={deleteDocAction}><input type="hidden" name="doc_id" value={doc.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete</button></form>
            ) : null}
          </div>
        }
      />
      {sp.saved ? <div className="mb-2"><Alert tone="success">{sp.saved === "restored" ? "Version restored." : sp.saved === "settings" ? "Sharing updated." : sp.saved === "share" ? "Document shared with that person." : sp.saved === "share-revoked" ? "Personal access removed." : sp.saved === "share-updated" ? "Personal access changed and the person was notified." : sp.saved === "duplicate" ? "A private copy was created in your Docs." : sp.saved === "notified" ? "People with access were notified." : sp.saved === "comment-edited" ? "Comment updated." : sp.saved === "comment-organized" ? "Comment pin changed." : sp.saved === "comment-reviewed" ? "Comment reviewed." : sp.saved === "comment-shared" ? "Comment shared with that staff member." : "Version saved."}</Alert></div> : null}
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}

      <DocEditor id={doc.id} initialTitle={doc.title} initialContent={sanitizeHtml(doc.content)} canEdit={editable} updatedAt={doc.updated_at} />

      <div className="grid grid-2 mt-3">
        <Card>
          <CardHeader title="Review and history" subtitle={docReview ? `${docReview.status} · ${docReview.reviewer} · ${formatDateTime(docReview.updated_at)}` : `${docHistory.length} recorded changes`} />
          <div className="card-body stack-sm">
            {docReview ? <p className="small" style={{ margin: 0 }}>{docReview.body || "No review note."}</p> : <p className="small muted" style={{ margin: 0 }}>No review yet.</p>}
            <form action={reviewDocumentAction} className="stack-sm">
              <input type="hidden" name="doc_id" value={doc.id} />
              <div>
                <label htmlFor="doc-review-decision">Review decision</label>
                <select id="doc-review-decision" name="decision" defaultValue="approved">
                  <option value="approved">Approve</option>
                  <option value="changes">Request changes</option>
                </select>
              </div>
              <input name="note" placeholder="Review note" />
              <div><button className="btn btn-sm" type="submit"><Icon name="check" /> Save review</button></div>
            </form>
            {canManage ? (
              <form action={notifyDocPermissionsAction} className="stack-sm">
                <input type="hidden" name="doc_id" value={doc.id} />
                <input name="message" placeholder="Permission notice (optional)" />
                <div><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify people with access</button></div>
              </form>
            ) : null}
            <div className="list" style={{ maxHeight: 220, overflowY: "auto" }}>
              {docHistory.map((entry) => (
                <div key={entry.id} className="list-item">
                  <div className="list-icon"><Icon name="clock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title truncate">{entry.action}</div>
                    <div className="sub">{entry.actor} · {formatDateTime(entry.created_at)}</div>
                  </div>
                </div>
              ))}
              {!docHistory.length ? <p className="tiny muted" style={{ padding: 10 }}>No document history yet.</p> : null}
            </div>
          </div>
        </Card>
        <Card id="comments">
          <CardHeader title="Comments" subtitle={`${comments.length} on this document`} action={
            <div className="row wrap" style={{ gap: 6 }}>
              <form method="get" action={`/docs/${doc.id}`} className="row wrap" style={{ gap: 4, minWidth: 0 }}>
                <input name="cq" defaultValue={sp.cq || ""} placeholder="Search comments" aria-label="Search comments" style={{ width: "100%", maxWidth: 150, minWidth: 0 }} />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              </form>
              {canManage ? <a className="btn btn-sm" href={`/api/docs/${doc.id}/comments/export`}><Icon name="download" /> CSV</a> : null}
            </div>
          } />
          <div className="card-body">
            {comments.length ? comments.map((c) => {
              let meta: { pinned?: boolean; edited_at?: string; review_note?: string; reviewed_by?: string; shared_with?: string[] } = {};
              try { meta = JSON.parse(c.meta || "{}"); } catch {}
              return (
                <div className="comment" key={c.id} style={{ alignItems: "flex-start" }}>
                  <Avatar name={c.name} color={c.avatar_color} size="sm" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row-between"><strong className="small">{c.name}</strong><span className="tiny muted">{timeAgo(c.created_at)}{meta.edited_at ? " · edited" : ""}</span></div>
                    <p className="small" style={{ margin: "2px 0 0" }}>{c.body}</p>
                    <div className="row wrap" style={{ gap: 5, marginTop: 5 }}>
                      {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                      {c.status === "reviewed" ? <Badge tone="green">Reviewed</Badge> : null}
                      {(meta.shared_with || []).length ? <Badge>{meta.shared_with?.length} staff shared</Badge> : null}
                    </div>
                    {meta.review_note ? <div className="tiny muted" style={{ marginTop: 4 }}>Review: {meta.review_note}</div> : null}
                    <div className="row wrap" style={{ gap: 8, marginTop: 6 }}>
                      {c.owner_id === user.id ? (
                        <details>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit</summary>
                          <form action={editDocCommentAction} className="stack-sm" style={{ marginTop: 6 }}>
                            <input type="hidden" name="doc_id" value={doc.id} /><input type="hidden" name="comment_id" value={c.id} />
                            <textarea name="body" rows={2} defaultValue={c.body} aria-label="Edit comment" required />
                            <button className="btn btn-sm" type="submit">Save comment</button>
                          </form>
                        </details>
                      ) : null}
                      {canManage ? (
                        <>
                          <form action={pinDocCommentAction}>
                            <input type="hidden" name="doc_id" value={doc.id} /><input type="hidden" name="comment_id" value={c.id} />
                            <button className="btn btn-sm btn-ghost" type="submit">{meta.pinned ? "Unpin" : "Pin"}</button>
                          </form>
                          <details>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Review</summary>
                            <form action={reviewDocCommentAction} className="stack-sm" style={{ marginTop: 6 }}>
                              <input type="hidden" name="doc_id" value={doc.id} /><input type="hidden" name="comment_id" value={c.id} />
                              <input name="review_note" placeholder="Review note" aria-label="Comment review note" required />
                              <button className="btn btn-sm" type="submit">Save review</button>
                            </form>
                          </details>
                          <details>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share</summary>
                            <form action={shareDocCommentAction} className="stack-sm" style={{ marginTop: 6 }}>
                              <input type="hidden" name="doc_id" value={doc.id} /><input type="hidden" name="comment_id" value={c.id} />
                              <select name="target_user_id" aria-label="Share comment with staff" required defaultValue=""><option value="" disabled>Choose staff</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                              <button className="btn btn-sm" type="submit">Share comment</button>
                            </form>
                          </details>
                        </>
                      ) : null}
                      {c.owner_id === user.id ? (
                        <form action={deleteDocCommentAction}>
                          <input type="hidden" name="comment_id" value={c.id} /><input type="hidden" name="doc_id" value={doc.id} />
                          <button className="btn-link" type="submit">Remove</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            }) : <p className="small muted">No comments yet. Comments help reviewers discuss a draft without changing the text.</p>}
            {canManage && commentHistory.length ? (
              <details style={{ marginTop: 12 }}>
                <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Comment review history</summary>
                <div className="stack-sm" style={{ marginTop: 6 }}>
                  {commentHistory.map((h) => <div key={h.id} className="tiny muted">{timeAgo(h.created_at)} · {h.action}</div>)}
                </div>
              </details>
            ) : null}
            <form action={addDocCommentAction} className="stack-sm" style={{ marginTop: 14 }}>
              <input type="hidden" name="doc_id" value={doc.id} />
              <label htmlFor="body">Add a comment</label>
              <textarea id="body" name="body" rows={3} placeholder="Write a clear, specific comment…" required />
              <button className="btn btn-sm btn-primary" type="submit"><Icon name="comment" /> Post comment</button>
            </form>
          </div>
        </Card>

        <div className="stack">
          {canManage ? (
            <Card>
              <CardHeader title="Sharing" subtitle="Only the owner or a school administrator can change access." action={
                <div className="row wrap" style={{ gap: 6 }}>
                  <form method="get" action={`/docs/${doc.id}`} className="row wrap" style={{ gap: 4, minWidth: 0 }}>
                    <input name="sq" defaultValue={sp.sq || ""} placeholder="Search people" aria-label="Search people with access" style={{ width: "100%", maxWidth: 130, minWidth: 0 }} />
                    <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                  </form>
                  <a className="btn btn-sm" href={`/api/docs/${doc.id}/permissions/export`}><Icon name="download" /> CSV</a>
                </div>
              } />
              <form action={updateDocSettingsAction} className="card-body stack-sm">
                <input type="hidden" name="doc_id" value={doc.id} />
                <div>
                  <label htmlFor="visibility">Access</label>
                  <select id="visibility" name="visibility" defaultValue={doc.visibility}>
                    <option value="private">Private — owner only</option>
                    <option value="class">Class — class members</option>
                    <option value="school">School — same school</option>
                  </select>
                </div>
                {classes.length ? (
                  <div>
                    <label htmlFor="class_id">Class</label>
                    <select id="class_id" name="class_id" defaultValue={doc.class_id || ""}><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                  </div>
                ) : null}
                <button className="btn btn-sm" type="submit">Update sharing</button>
              </form>
              <div className="card-body stack-sm" style={{ paddingTop: 0 }}>
                <div className="divider" />
                <strong className="small">Share with a person</strong>
                <form action={shareDocAction} className="stack-sm">
                  <input type="hidden" name="doc_id" value={doc.id} />
                  <input name="email" type="email" placeholder="name@school.edu" required aria-label="Email address for document share" />
                  <select name="permission" aria-label="Permission"><option value="view">Can view</option><option value="edit">Can edit</option></select>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share document</button>
                </form>
                {docShares.length ? (
                  <div className="stack-sm">
                    {docShares.map((s) => (
                      <div key={s.id} className="row-between small" style={{ gap: 8 }}>
                        <span className="truncate">{s.name} <span className="tiny muted">{s.email}</span></span>
                        <span className="row wrap" style={{ gap: 6 }}>
                          <form action={updateDocSharePermissionAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="share_id" value={s.id} /><input type="hidden" name="doc_id" value={doc.id} />
                            <select name="permission" defaultValue={s.permission} aria-label={`Permission for ${s.name}`} style={{ maxWidth: 90 }}>
                              <option value="view">View</option><option value="edit">Edit</option>
                            </select>
                            <button className="btn btn-sm" type="submit">Update</button>
                          </form>
                          <form action={revokeDocShareAction}>
                            <input type="hidden" name="share_id" value={s.id} /><input type="hidden" name="doc_id" value={doc.id} />
                            <button className="btn-link" type="submit">Remove</button>
                          </form>
                        </span>
                      </div>
                    ))}
                  </div>
                ) :                 <p className="tiny muted" style={{ margin: 0 }}>No individual shares yet.</p>}
                {(docShares.length > 0 || (doc.visibility === "class" && doc.class_id) || doc.visibility === "school") ? (
                  <form action={notifyDocAction} style={{ marginTop: 8 }}>
                    <input type="hidden" name="doc_id" value={doc.id} />
                    <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify people with access</button>
                  </form>
                ) : null}
                {shareHistory.length ? (
                  <details style={{ marginTop: 8 }}>
                    <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share history</summary>
                    <div className="stack-sm" style={{ marginTop: 6 }}>
                      {shareHistory.map((h) => <div key={h.id} className="tiny muted">{timeAgo(h.created_at)} · {h.action}</div>)}
                    </div>
                  </details>
                ) : null}
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Version history" subtitle={`${revisions.length} saved points`} />
            <div className="list" style={{ maxHeight: 360, overflowY: "auto" }}>
              {revisions.map((r) => (
                <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="clock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{formatDateTime(r.created_at)}</div>
                    <div className="sub">{r.name || "System"} · {(r.content || "").replace(/<[^>]*>/g, " ").trim().split(/\s+/).filter(Boolean).length} words</div>
                  </div>
                  {canManage ? (
                    <form action={restoreRevisionAction}>
                      <input type="hidden" name="doc_id" value={doc.id} /><input type="hidden" name="revision_id" value={r.id} />
                      <button className="btn btn-sm" type="submit">Restore</button>
                    </form>
                  ) : null}
                </div>
              ))}
              {!revisions.length ? <div className="card-body"><p className="small muted">No versions yet. Use Save version to create one.</p></div> : null}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
