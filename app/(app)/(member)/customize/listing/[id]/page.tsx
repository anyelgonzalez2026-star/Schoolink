import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { one } from "@/lib/db";
import { archiveListing, decideListing, installListing, submitListing, updateListing } from "@/app/actions/customize";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import { LISTING_CATEGORIES, canManageListing, canViewListing, listingMeta, type CustomizeRecord } from "@/lib/customize";

export const metadata = { title: "Marketplace listing" };

export default async function ListingPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const rec = await one<CustomizeRecord>(
    `SELECT r.*, u.name AS owner_name, s.name AS school_name
     FROM records r JOIN users u ON u.id = r.owner_id LEFT JOIN schools s ON s.id = r.school_id
     WHERE r.id = ? AND r.app = 'marketplace_listing'`, id
  );
  if (!rec || !canViewListing(user, rec)) notFound();
  const meta = listingMeta(rec);
  const canManage = canManageListing(user, rec);
  const canApprove = isSchoolAdmin(user) && rec.school_id === user.school_id && rec.status === "pending";
  const canInstall = rec.status === "published" && canViewListing(user, rec);
  const savedText: Record<string, string> = {
    created: "Draft created.",
    updated: "Listing updated.",
    submitted: "Submitted for review.",
    reviewed: "Review saved.",
  };

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Marketplace"
        title={rec.title}
        subtitle={`${meta.category || rec.subtitle || "Resource"} · ${rec.school_name || "School"} · updated ${formatDate(rec.updated_at)}`}
        actions={<Link className="btn btn-sm" href="/customize?tab=marketplace"><Icon name="arrowLeft" /> Back to marketplace</Link>}
      />
      {query.saved ? <div className="mb-2"><Alert tone="success">{savedText[query.saved] || "Changes saved."}</Alert></div> : null}
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Listing" subtitle={`By ${rec.owner_name || "School staff"} · ${rec.visibility === "public" ? "Public after approval" : "School only"}`} action={<Badge tone={rec.status === "published" ? "green" : rec.status === "pending" ? "amber" : rec.status === "rejected" ? "red" : "default"}>{rec.status}</Badge>} />
            <div className="card-body">
              <p className="small" style={{ marginTop: 0 }}>{rec.body || "No description."}</p>
              <div className="pill-row mb-2">
                <Badge tone="blue">{meta.category || "Resource"}</Badge>
                {meta.subject ? <Badge>{meta.subject}</Badge> : null}
                {meta.grade ? <Badge>{meta.grade}</Badge> : null}
                <Badge>v{meta.version || 1}</Badge>
                {meta.public ? <Badge tone="green"><Icon name="globe" size={11} /> Public</Badge> : <Badge><Icon name="lock" size={11} /> School</Badge>}
              </div>
              {(meta.tags || []).length ? <div className="tiny muted mb-2">Tags: {(meta.tags || []).join(", ")}</div> : null}
              {meta.content ? <div className="divider" /> : null}
              {meta.content ? <div className="small" style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflowY: "auto" }}>{meta.content}</div> : null}
              {canInstall ? (
                <form action={installListing} style={{ marginTop: 16 }}>
                  <input type="hidden" name="listing_id" value={rec.id} />
                  <button className="btn btn-primary" type="submit"><Icon name="download" /> Copy to my Docs</button>
                </form>
              ) : null}
              {canApprove ? (
                <div className="row wrap" style={{ gap: 6, marginTop: 16 }}>
                  <form action={decideListing}><input type="hidden" name="listing_id" value={rec.id} /><button className="btn btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button></form>
                  <form action={decideListing}><input type="hidden" name="listing_id" value={rec.id} /><button className="btn" name="decision" value="rejected" type="submit">Request changes</button></form>
                </div>
              ) : null}
              {canManage && ["draft", "rejected"].includes(rec.status) ? (
                <form action={submitListing} style={{ marginTop: 12 }}>
                  <input type="hidden" name="listing_id" value={rec.id} />
                  <button className="btn" type="submit"><Icon name="send" /> Submit for review</button>
                </form>
              ) : null}
              {canManage ? (
                <form action={archiveListing} style={{ marginTop: 12 }}>
                  <input type="hidden" name="listing_id" value={rec.id} />
                  <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Archive listing</button>
                </form>
              ) : null}
            </div>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader title="Edit listing" subtitle="Editing a published listing sends it back for review." />
              <form action={updateListing}>
                <div className="card-body">
                  <input type="hidden" name="listing_id" value={rec.id} />
                  <Field label="Title" htmlFor="edit-title" required><input id="edit-title" name="title" defaultValue={rec.title} required maxLength={140} /></Field>
                  <div className="form-grid">
                    <Field label="Category" htmlFor="edit-category">
                      <select id="edit-category" name="category" defaultValue={meta.category || "Resource"}>{LISTING_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                    </Field>
                    <Field label="Visibility" htmlFor="edit-visibility">
                      <select id="edit-visibility" name="visibility" defaultValue={rec.visibility === "public" ? "public" : "school"}><option value="school">My school only</option><option value="public">Public after approval</option></select>
                    </Field>
                  </div>
                  <Field label="Description" htmlFor="edit-description" required><textarea id="edit-description" name="description" rows={3} defaultValue={rec.body || ""} required maxLength={3000} /></Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="edit-subject"><input id="edit-subject" name="subject" defaultValue={meta.subject || ""} maxLength={80} /></Field>
                    <Field label="Grade range" htmlFor="edit-grade"><input id="edit-grade" name="grade" defaultValue={meta.grade || ""} maxLength={80} /></Field>
                  </div>
                  <Field label="Tags" htmlFor="edit-tags"><input id="edit-tags" name="tags" defaultValue={(meta.tags || []).join(", ")} maxLength={240} /></Field>
                  <Field label="Content" htmlFor="edit-content"><textarea id="edit-content" name="content" rows={8} defaultValue={meta.content || ""} maxLength={12000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save listing</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Status</span><Badge tone={rec.status === "published" ? "green" : rec.status === "pending" ? "amber" : rec.status === "rejected" ? "red" : "default"}>{rec.status}</Badge></div>
              <div className="row-between"><span>Owner</span><span>{rec.owner_name || "—"}</span></div>
              <div className="row-between"><span>School</span><span>{rec.school_name || "—"}</span></div>
              <div className="row-between"><span>Visibility</span><span>{rec.visibility}</span></div>
              <div className="row-between"><span>Version</span><span>{meta.version || 1}</span></div>
              <div className="row-between"><span>Created</span><span>{formatDate(rec.created_at)}</span></div>
              <div className="row-between"><span>Updated</span><span>{formatDate(rec.updated_at)}</span></div>
            </div>
          </Card>
          <Card><div className="card-body small muted">Marketplace content is reviewed by a school administrator before students can use it. Public listings are visible to other schools only after approval.</div></Card>
        </div>
      </div>
    </div>
  );
}
