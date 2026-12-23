import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { DeckEditor } from "@/components/productivity/DeckEditor";
import { deleteDeckAction, restoreDeckVersionAction } from "@/app/actions/productivity";
import { duplicateDeckAction, updateDeckAccessAction } from "@/app/actions/documents";
import { editDeckAction, reviewDeckAction } from "@/app/actions/docs-wave12";
import { Alert, Badge, Card, CardHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export default async function DeckPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const deck = await one<{ id: string; school_id: string | null; owner_id: string; title: string; theme: string; visibility: string; class_id: string | null; updated_at: string; owner_name: string }>(
    `SELECT d.*, u.name AS owner_name FROM decks d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`, id
  );
  if (!deck) notFound();
  const sameSchool = !!user.school_id && deck.school_id === user.school_id;
  const classAllowed = deck.visibility === "class" && !!deck.class_id ? await canAccessClass(user, deck.class_id) : false;
  const allowed = deck.owner_id === user.id || (sameSchool && (isSchoolAdmin(user) || deck.visibility === "school" || classAllowed));
  if (!allowed) notFound();
  const canEdit = deck.owner_id === user.id || (sameSchool && isSchoolAdmin(user));
  const slides = await all<{ id: string; title: string; body: string; notes: string; layout: string; bg: string | null }>(
    `SELECT id, title, body, ${canEdit ? "notes" : "'' AS notes"}, layout, bg FROM slides WHERE deck_id = ? ORDER BY position`, id
  );
  const versions = canEdit ? await all<{ id: string; title: string; subtitle: string | null; created_at: string }>(
    `SELECT id, title, subtitle, created_at FROM records
     WHERE app = 'deck_version' AND (meta::jsonb ->> 'deck_id') = ? ORDER BY created_at DESC LIMIT 20`, id
  ) : [];
  const reviews = await all<{ id: string; status: string; body: string | null; created_at: string; reviewer: string }>(
    `SELECT r.id, r.status, r.body, r.created_at, u.name AS reviewer FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'deck_review' AND r.school_id = ? AND (r.meta::jsonb ->> 'deck_id') = ? ORDER BY r.created_at DESC LIMIT 8`,
    user.school_id, id
  );
  const deckHistory = user.school_id ? await all<{ id: string; action: string; created_at: string; actor: string }>(
    `SELECT a.id, a.action, a.created_at, COALESCE(u.name, 'System') AS actor FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id WHERE a.school_id = ? AND a.target = ? ORDER BY a.created_at DESC LIMIT 12`,
    user.school_id, id
  ) : [];
  const classes: Array<{ id: string; name: string }> = [];
  if (canEdit && user.school_id) {
    for (const row of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, row.id)) classes.push(row);
    }
  }
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/slides">Slides</Link><Icon name="chevron-right" size={12} /><span>{deck.title}</span></div>
      <div className="row-between wrap mb-2">
        <div>
          <div className="page-eyebrow">Presentation</div>
          <div className="row wrap" style={{ gap: 8 }}><Badge tone={deck.visibility === "class" ? "purple" : deck.visibility === "school" ? "blue" : "default"}>{deck.visibility}</Badge><span className="tiny muted">Owned by {deck.owner_name} · updated {formatDateTime(deck.updated_at)} · {slides.length} slides</span></div>
        </div>
        <div className="row wrap">
          <Link className="btn btn-sm" href={`/slides/${deck.id}/print`}><Icon name="download" /> Print / PDF</Link>
          <form action={duplicateDeckAction}><input type="hidden" name="deck_id" value={deck.id} /><button className="btn btn-sm" type="submit"><Icon name="plus" /> Duplicate</button></form>
          {canEdit ? (
            <form action={deleteDeckAction}><input type="hidden" name="deck_id" value={deck.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete deck</button></form>
          ) : null}
        </div>
      </div>
      {sp.saved === "restored" ? <div className="mb-2"><Alert tone="success">Presentation version restored.</Alert></div> : null}
      {sp.saved === "access" ? <div className="mb-2"><Alert tone="success">Presentation sharing updated.</Alert></div> : null}
      {sp.saved === "edited" ? <div className="mb-2"><Alert tone="success">Presentation title and theme updated.</Alert></div> : null}
      {sp.saved === "reviewed" ? <div className="mb-2"><Alert tone="success">Presentation review saved.</Alert></div> : null}
      <Card className="card-pad">
        <DeckEditor deckId={deck.id} initialTitle={deck.title} initialTheme={deck.theme} initialSlides={slides} canEdit={canEdit} />
      </Card>
      <div className="grid grid-2 mt-3">
        {canEdit ? (
          <Card>
            <CardHeader title="Presentation details" subtitle="Change the title and theme. Slide content is edited above." />
            <form action={editDeckAction} className="card-body stack-sm">
              <input type="hidden" name="deck_id" value={deck.id} />
              <div>
                <label htmlFor="deck-title-edit">Title</label>
                <input id="deck-title-edit" name="title" defaultValue={deck.title} required />
              </div>
              <div>
                <label htmlFor="deck-theme-edit">Theme</label>
                <input id="deck-theme-edit" name="theme" defaultValue={deck.theme} />
              </div>
              <div><button className="btn btn-sm" type="submit"><Icon name="save" /> Save details</button></div>
            </form>
          </Card>
        ) : null}
        <Card>
          <CardHeader title="Review" subtitle={reviews.length ? `${reviews.length} recorded reviews` : "No reviews yet"} />
          <div className="card-body stack-sm">
            <form action={reviewDeckAction} className="stack-sm">
              <input type="hidden" name="deck_id" value={deck.id} />
              <div>
                <label htmlFor="deck-review-decision">Decision</label>
                <select id="deck-review-decision" name="decision" defaultValue="approved">
                  <option value="approved">Approve</option>
                  <option value="changes">Request changes</option>
                </select>
              </div>
              <input name="note" placeholder="Review note" />
              <div><button className="btn btn-sm" type="submit">Save review</button></div>
            </form>
            {reviews.map((review) => (
              <div key={review.id} className="small"><strong>{review.status}</strong> · {review.reviewer}: {review.body || "No note"}</div>
            ))}
          </div>
        </Card>
        <Card>
          <CardHeader title="Presentation history" subtitle={`${deckHistory.length} recorded changes`} />
          <div className="list" style={{ maxHeight: 240, overflowY: "auto" }}>
            {deckHistory.map((entry) => (
              <div key={entry.id} className="list-item">
                <div className="list-icon"><Icon name="clock" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title truncate">{entry.action}</div>
                  <div className="sub">{entry.actor} · {formatDateTime(entry.created_at)}</div>
                </div>
              </div>
            ))}
            {!deckHistory.length ? <p className="tiny muted" style={{ padding: 10 }}>No presentation history yet.</p> : null}
          </div>
        </Card>
      </div>
      {!canEdit ? <p className="small muted" style={{ marginTop: 10 }}>This presentation is read-only for your role.</p> : null}
      {canEdit ? (
        <Card className="mt-3">
          <CardHeader title="Share presentation" subtitle="School or class access is read-only for other users." />
          <form action={updateDeckAccessAction} className="card-body stack-sm">
            <input type="hidden" name="deck_id" value={deck.id} />
            <div className="form-grid">
              <div>
                <label htmlFor="deck-visibility">Who can view</label>
                <select id="deck-visibility" name="visibility" defaultValue={deck.visibility}>
                  <option value="private">Only me</option>
                  <option value="class">One class</option>
                  <option value="school">Everyone in my school</option>
                </select>
              </div>
              {classes.length ? (
                <div>
                  <label htmlFor="deck-class">Class</label>
                  <select id="deck-class" name="class_id" defaultValue={deck.class_id || ""}>
                    <option value="">Choose a class</option>
                    {classes.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                  </select>
                </div>
              ) : null}
            </div>
            <label className="check"><input type="checkbox" name="notify" /> Notify the new audience</label>
            <div><button className="btn btn-sm" type="submit"><Icon name="share" /> Update sharing</button></div>
          </form>
        </Card>
      ) : null}
      {canEdit ? (
        <Card className="mt-3">
          <CardHeader title="Version history" subtitle={`${versions.length} saved snapshots · newest first`} />
          <div className="list" style={{ maxHeight: 340, overflowY: "auto" }}>
            {versions.map((version, i) => (
              <div key={version.id} className="list-item" style={{ alignItems: "center" }}>
                <div className="list-icon"><Icon name="clock" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title truncate">{version.title}{i === 0 ? " · latest" : ""}</div>
                  <div className="sub">{version.subtitle || "Saved snapshot"} · {formatDateTime(version.created_at)}</div>
                </div>
                {i > 0 ? (
                  <form action={restoreDeckVersionAction}>
                    <input type="hidden" name="deck_id" value={deck.id} />
                    <input type="hidden" name="version_id" value={version.id} />
                    <button className="btn btn-sm" type="submit">Restore</button>
                  </form>
                ) : <Badge tone="green">Current</Badge>}
              </div>
            ))}
            {!versions.length ? <div className="card-body"><p className="small muted">Save the deck to create the first snapshot.</p></div> : null}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
