import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isTeacher } from "@/lib/auth";
import { all } from "@/lib/db";
import { createMarketplaceItem, installMarketplaceItem, reviseMarketplaceItem } from "@/app/actions/operations";
import {
  archiveMarketplaceItemAction, rateMarketplaceItemAction, reportMarketplaceItemAction,
  reviewMarketplaceItemAction, toggleFavoriteMarketplaceItem,
} from "@/app/actions/marketplace-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Marketplace" };

type Item = {
  id: string; school_id: string; owner_id: string; title: string; type: string; description: string;
  content: string; status: string; version: string; downloads: number; created_at: string;
  owner_name: string; school_name: string;
};

type Content = { body?: string; public?: boolean; subject?: string; grade?: string };
type Review = { id: string; owner_id: string; body: string | null; meta: string | null; created_at: string; reviewer_name: string };

function ratingOf(meta: string | null): number {
  try { return Math.max(0, Math.min(5, Number(JSON.parse(meta || "{}").rating) || 0)); } catch { return 0; }
}

export default async function MarketplacePage({ searchParams }: { searchParams: Promise<{ q?: string; type?: string; item?: string; submitted?: number; revised?: number; reviewed?: string; rated?: number; reported?: number; archived?: number }> }) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const typeFilter = params.type || "";
  const canPublish = isTeacher(user) || isSchoolAdmin(user) || ["librarian", "counselor"].includes(user.role);

  const approved = (await all<Item>(
    `SELECT mi.*, u.name AS owner_name, s.name AS school_name
     FROM marketplace_items mi JOIN users u ON u.id = mi.owner_id JOIN schools s ON s.id = mi.school_id
     WHERE mi.status = 'approved' ORDER BY mi.downloads DESC, mi.created_at DESC`
  )).filter((i) => {
    let content: Content = {};
    try { content = JSON.parse(i.content || "{}"); } catch {}
    return i.school_id === user.school_id || content.public === true;
  }).filter((i) => (!q || i.title.toLowerCase().includes(q) || i.description.toLowerCase().includes(q)) && (!typeFilter || i.type === typeFilter));

  const pending = await all<Item>(
    `SELECT mi.*, u.name AS owner_name, s.name AS school_name
     FROM marketplace_items mi JOIN users u ON u.id = mi.owner_id JOIN schools s ON s.id = mi.school_id
     WHERE mi.school_id = ? AND mi.status = 'pending' AND (? = 1 OR mi.owner_id = ?) ORDER BY mi.created_at DESC`,
    user.school_id, isSchoolAdmin(user) ? 1 : 0, user.id
  );
  const mine = await all<Item>(
    `SELECT mi.*, u.name AS owner_name, s.name AS school_name
     FROM marketplace_items mi JOIN users u ON u.id = mi.owner_id JOIN schools s ON s.id = mi.school_id
     WHERE mi.owner_id = ? ORDER BY mi.created_at DESC`, user.id
  );
  const detail = params.item
    ? (await all<Item>(
      `SELECT mi.*, u.name AS owner_name, s.name AS school_name
       FROM marketplace_items mi JOIN users u ON u.id = mi.owner_id JOIN schools s ON s.id = mi.school_id
       WHERE mi.id = ?`, params.item
    ))[0]
    : undefined;
  let detailContent: Content = {};
  if (detail) { try { detailContent = JSON.parse(detail.content || "{}"); } catch {} }
  const detailAllowed = detail && (
    detail.owner_id === user.id || (detail.school_id === user.school_id && isSchoolAdmin(user)) ||
    (detail.status === "approved" && (detail.school_id === user.school_id || detailContent.public === true))
  );
  const publicCount = approved.filter((i) => { try { return JSON.parse(i.content || "{}").public === true; } catch { return false; } }).length;
  const favoriteIds = new Set((await all<{ title: string }>(
    "SELECT title FROM records WHERE app = 'marketplace_favorite' AND owner_id = ? AND status = 'active'", user.id
  )).map((row) => row.title));
  const detailReviews = detail ? await all<Review>(
    `SELECT r.id, r.owner_id, r.body, r.meta, r.created_at, u.name AS reviewer_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'marketplace_rating' AND r.title = ? AND r.status = 'active'
     ORDER BY r.created_at DESC LIMIT 50`, detail.id
  ) : [];
  const myReview = detail ? detailReviews.find((review) => review.owner_id === user.id) : undefined;
  const averageRating = detailReviews.length ? detailReviews.reduce((sum, review) => sum + ratingOf(review.meta), 0) / detailReviews.length : 0;
  const canExport = isSchoolAdmin(user) || ["teacher", "librarian", "counselor", "assistant"].includes(user.role);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Shared libraries"
        title="Marketplace"
        subtitle="School-approved resources, templates, and activities. Students only see what their school approves."
        actions={<div className="row wrap">{canExport ? <a className="btn btn-sm" href="/api/marketplace/export"><Icon name="download" /> CSV report</a> : null}{canPublish ? <a className="btn btn-primary btn-sm" href="#publish"><Icon name="plus" /> Publish resource</a> : null}</div>}
      />
      {params.submitted ? <div className="mb-2"><Alert tone="success">Submitted for approval. A school administrator will review it before students can use it.</Alert></div> : null}
      {params.revised ? <div className="mb-2"><Alert tone="info">New version submitted. The previous approved version stays visible until review.</Alert></div> : null}
      {params.reviewed ? <div className="mb-2"><Alert tone="success">Review saved. The author was notified.</Alert></div> : null}
      {params.rated ? <div className="mb-2"><Alert tone="success">Your rating and review were saved.</Alert></div> : null}
      {params.reported ? <div className="mb-2"><Alert tone="info">Report sent to your school administrators.</Alert></div> : null}
      {params.archived ? <div className="mb-2"><Alert tone="success">Resource archived.</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Available resources" value={approved.length} hint="Approved for your school" icon="marketplace" />
        <Stat label="Public library" value={publicCount} hint="Shared across schools" icon="globe" tone="green" />
        <Stat label="Your resources" value={mine.length} hint="Created by you" icon="user" tone="purple" />
        <Stat label="Awaiting review" value={pending.length} hint={isSchoolAdmin(user) ? "In your school" : "Your submissions"} icon="clock" tone={pending.length ? "amber" : "blue"} />
      </div>

      <div className={`grid ${detail && detailAllowed ? "grid-wide" : ""}`}>
        <div className="stack">
          <Card>
            <CardHeader title="School and public library" subtitle={`${approved.length} approved resources`} />
            <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
              <form action="/marketplace" method="get" className="row wrap">
                <input name="q" defaultValue={params.q || ""} placeholder="Search resources" aria-label="Search marketplace" style={{ maxWidth: 300 }} />
                <select name="type" defaultValue={typeFilter} aria-label="Resource type" style={{ maxWidth: 180 }}>
                  <option value="">All types</option>
                  <option value="template">Template</option><option value="resource">Resource</option><option value="worksheet">Worksheet</option>
                  <option value="activity">Activity</option><option value="agent">Agent</option><option value="design">Design</option>
                </select>
                <button className="btn" type="submit"><Icon name="search" /> Search</button>
                {(q || typeFilter) ? <Link className="btn" href="/marketplace">Clear</Link> : null}
              </form>
            </div>
            {approved.length ? (
              <div className="grid grid-auto card-body">
                {approved.map((i) => {
                  let c: Content = {};
                  try { c = JSON.parse(i.content || "{}"); } catch {}
                  return (
                    <div key={i.id} className="class-card" style={{ boxShadow: "none" }}>
                      <div className="class-banner" style={{ background: i.school_id === user.school_id ? "linear-gradient(125deg,#1d4ed8,#2563eb)" : "linear-gradient(125deg,#0e7490,#0891b2)", height: 64 }}>
                        <div className="row-between"><Badge tone="navy" >{i.type}</Badge><span className="badge" style={{ background: "rgba(255,255,255,.16)", borderColor: "rgba(255,255,255,.25)", color: "#fff" }}>{c.public ? "Public" : "School"}</span></div>
                        <h3 style={{ marginTop: 6 }}>{i.title}</h3>
                      </div>
                      <div className="class-body">
                        <p className="small muted" style={{ marginBottom: 8 }}>{i.description}</p>
                        <div className="tiny muted">By {i.owner_name}{i.school_id !== user.school_id ? ` · ${i.school_name}` : ""} · v{i.version} · {i.downloads} uses</div>
                      </div>
                      <div className="class-foot">
                        <div className="row" style={{ gap: 6 }}>
                          <Link className="btn btn-sm" href={`/marketplace?item=${i.id}`}>View</Link>
                          <form action={toggleFavoriteMarketplaceItem}><input type="hidden" name="item_id" value={i.id} /><button className="btn btn-sm btn-ghost" type="submit" aria-label={favoriteIds.has(i.id) ? "Remove saved resource" : "Save resource"} title={favoriteIds.has(i.id) ? "Saved" : "Save"}><Icon name="star" /></button></form>
                        </div>
                        <span className="tiny">{formatDate(i.created_at)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="marketplace" title="No approved resources" message="Resources appear after a school administrator approves them." />}
          </Card>

          {canPublish ? (
            <Card id="publish">
              <CardHeader title="Publish a resource" subtitle="New and revised resources need school approval before students can access them." />
              <form action={createMarketplaceItem}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Title" htmlFor="mk-title" required><input id="mk-title" name="title" required placeholder="e.g. Lab report template" /></Field>
                    <Field label="Type" htmlFor="mk-type">
                      <select id="mk-type" name="type" defaultValue="template">
                        <option value="template">Template</option><option value="resource">Resource</option><option value="worksheet">Worksheet</option>
                        <option value="activity">Activity</option><option value="agent">Agent</option><option value="design">Design</option>
                      </select>
                    </Field>
                  </div>
                  <Field label="Description" htmlFor="mk-desc" required><textarea id="mk-desc" name="description" rows={2} required placeholder="What it is and who it is for." /></Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="mk-subject"><input id="mk-subject" name="subject" placeholder="e.g. Biology" /></Field>
                    <Field label="Grade range" htmlFor="mk-grade"><input id="mk-grade" name="grade" placeholder="e.g. Grades 9-12" /></Field>
                  </div>
                  <Field label="Content" htmlFor="mk-body" hint="Plain text. Installing copies it into the user's Docs."><textarea id="mk-body" name="body" rows={5} placeholder="Write the template or resource content…" /></Field>
                  <label className="check"><input type="checkbox" name="public" /> Share to the public library after approval (inter-school sharing). Leave unchecked for this school only.</label>
                  <button className="btn btn-primary" type="submit">Submit for approval</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>

        {detail ? (
          <div className="stack">
            {!detailAllowed ? (
              <Card><Empty icon="lock" title="Not available" message="This resource is not approved for your school." /></Card>
            ) : (
              <Card>
                <CardHeader title={detail.title} subtitle={`${detail.type} · v${detail.version} · ${detail.status}`} action={<Link href="/marketplace" className="btn btn-sm btn-ghost" aria-label="Close marketplace"><Icon name="close" /></Link>} />
                <div className="card-body">
                  <p className="small">{detail.description}</p>
                  <div className="pill-row mb-2">
                    <Badge tone={detail.status === "approved" ? "green" : detail.status === "pending" ? "amber" : "red"}>{detail.status}</Badge>
                    <Badge tone={detail.school_id === user.school_id ? "blue" : "purple"}>{detail.school_id === user.school_id ? "Your school" : detail.school_name}</Badge>
                    {detailContent.public ? <Badge tone="green"><Icon name="globe" size={11} /> Public</Badge> : <Badge><Icon name="lock" size={11} /> School only</Badge>}
                  </div>
                  <div className="row-between wrap mb-2">
                    <div className="tiny muted">By {detail.owner_name} · {detail.downloads} uses · {formatDate(detail.created_at)}</div>
                    {detail.status === "approved" ? <form action={toggleFavoriteMarketplaceItem}><input type="hidden" name="item_id" value={detail.id} /><button className="btn btn-sm" type="submit" aria-label="Save resource"><Icon name="star" /> {favoriteIds.has(detail.id) ? "Saved" : "Save"}</button></form> : null}
                  </div>
                  {detail.status === "approved" ? <div className="row wrap mb-2" style={{ gap: 5 }}><Badge tone={averageRating ? "green" : "default"}>{averageRating ? `${averageRating.toFixed(1)} / 5` : "No ratings"}</Badge><span className="tiny muted">{detailReviews.length} review{detailReviews.length === 1 ? "" : "s"}</span></div> : null}
                  {detailContent.body ? <div className="divider" /> : null}
                  {detailContent.body ? <div className="small" style={{ whiteSpace: "pre-wrap", maxHeight: 260, overflowY: "auto" }}>{detailContent.body}</div> : null}
                  {detail.status === "approved" ? (
                    <form action={installMarketplaceItem} style={{ marginTop: 14 }}>
                      <input type="hidden" name="item_id" value={detail.id} />
                      <button className="btn btn-primary btn-block" type="submit"><Icon name="download" /> Use this resource (copy to Docs)</button>
                    </form>
                  ) : null}
                  {detailReviews.length ? (
                    <div className="mt-3">
                      <div className="divider" />
                      <h3 style={{ fontSize: 13, marginBottom: 8 }}>Reviews</h3>
                      <div className="stack-sm">
                        {detailReviews.map((review) => (
                          <div key={review.id} className="comment">
                            <div style={{ minWidth: 0 }}>
                              <div className="small"><strong>{review.reviewer_name}</strong> <span className="tiny muted">· {ratingOf(review.meta)}/5 · {formatDate(review.created_at)}</span></div>
                              {review.body ? <div className="small" style={{ whiteSpace: "pre-wrap" }}>{review.body}</div> : null}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {detail.status === "approved" && detail.owner_id !== user.id ? (
                    <details style={{ marginTop: 14 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>{myReview ? "Edit your review" : "Rate and review this resource"}</summary>
                      <form action={rateMarketplaceItemAction} className="stack-sm" style={{ marginTop: 10 }}>
                        <input type="hidden" name="item_id" value={detail.id} />
                        <div className="field"><label htmlFor="mk-rating">Rating</label><select id="mk-rating" name="rating" defaultValue={String(myReview ? ratingOf(myReview.meta) : 5)}><option value="5">5 — Excellent</option><option value="4">4 — Good</option><option value="3">3 — Fair</option><option value="2">2 — Needs work</option><option value="1">1 — Poor</option></select></div>
                        <div className="field"><label htmlFor="mk-review">Review (optional)</label><textarea id="mk-review" name="review" rows={2} defaultValue={myReview?.body || ""} maxLength={1500} /></div>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="star" /> Save review</button>
                      </form>
                    </details>
                  ) : null}
                  {detail.status === "approved" && detail.owner_id !== user.id ? (
                    <details style={{ marginTop: 10 }}>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--red, #dc2626)" }}>Report this resource</summary>
                      <form action={reportMarketplaceItemAction} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="item_id" value={detail.id} />
                        <textarea name="reason" rows={2} required placeholder="Describe the problem for school administrators." aria-label="Report reason" />
                        <button className="btn btn-sm" type="submit"><Icon name="shield" /> Send report</button>
                      </form>
                    </details>
                  ) : null}
                  {isSchoolAdmin(user) && detail.school_id === user.school_id && detail.status === "pending" ? (
                    <form action={reviewMarketplaceItemAction} className="stack-sm mt-2">
                      <input type="hidden" name="item_id" value={detail.id} />
                      <div className="field"><label htmlFor="mk-note">Review note for the author</label><textarea id="mk-note" name="note" rows={2} maxLength={1200} placeholder="Say what is good or what needs changes." /></div>
                      <div className="row" style={{ gap: 6 }}>
                        <button className="btn btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button>
                        <button className="btn" name="decision" value="rejected" type="submit">Reject</button>
                      </div>
                    </form>
                  ) : null}
                  {(detail.owner_id === user.id || isSchoolAdmin(user)) && detail.status !== "archived" ? (
                    <form action={archiveMarketplaceItemAction} style={{ marginTop: 12 }}>
                      <input type="hidden" name="item_id" value={detail.id} />
                      <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Archive resource</button>
                    </form>
                  ) : null}
                  {(detail.owner_id === user.id || isSchoolAdmin(user)) ? (
                    <details style={{ marginTop: 14 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Revise this resource</summary>
                      <form action={reviseMarketplaceItem} style={{ marginTop: 10 }}>
                        <input type="hidden" name="item_id" value={detail.id} />
                        <Field label="Title" htmlFor="rev-title"><input id="rev-title" name="title" defaultValue={detail.title} required /></Field>
                        <Field label="Description" htmlFor="rev-desc"><textarea id="rev-desc" name="description" rows={2} defaultValue={detail.description} /></Field>
                        <Field label="Content" htmlFor="rev-body"><textarea id="rev-body" name="body" rows={4} defaultValue={detailContent.body || ""} /></Field>
                        <label className="check"><input type="checkbox" name="public" defaultChecked={!!detailContent.public} /> Public library after approval</label>
                        <button className="btn btn-sm btn-primary" type="submit">Submit new version</button>
                      </form>
                    </details>
                  ) : null}
                </div>
              </Card>
            )}
          </div>
        ) : null}
      </div>

      {pending.length ? (
        <Card className="mt-3">
          <CardHeader title={isSchoolAdmin(user) ? "Approval queue" : "Your pending resources"} subtitle={isSchoolAdmin(user) ? "Approve only resources that are appropriate for your school." : "A school administrator will review these."} />
          <div className="list">
            {pending.map((i) => (
              <div key={i.id} className="list-item" style={{ alignItems: "center" }}>
                <div className="list-icon"><Icon name="clock" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title">{i.title}</div>
                  <div className="sub">{i.owner_name} · {i.type} · submitted {formatDate(i.created_at)} · v{i.version}</div>
                </div>
                <Link className="btn btn-sm" href={`/marketplace?item=${i.id}`}>Review</Link>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {mine.length ? (
        <Card className="mt-3">
          <CardHeader title="Your resources" subtitle={`${mine.length} created`} />
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Title</th><th>Type</th><th>Status</th><th className="num">Version</th><th className="num">Uses</th><th>Created</th></tr></thead>
              <tbody>
                {mine.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/marketplace?item=${i.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{i.title}</Link></td>
                    <td className="small">{i.type}</td>
                    <td><Badge tone={i.status === "approved" ? "green" : i.status === "pending" ? "amber" : "red"}>{i.status}</Badge></td>
                    <td className="num">{i.version}</td>
                    <td className="num">{i.downloads}</td>
                    <td className="small">{formatDate(i.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      <p className="tiny muted" style={{ marginTop: 16 }}>School resources stay inside your school unless an administrator approves public sharing. Marketplace use never affects grades or enrollment.</p>
    </div>
  );
}
