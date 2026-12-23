import Link from "next/link";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createStudioDesignAction,
  duplicateStudioDesignAction,
  updateStudioDesignAccessAction,
} from "@/app/actions/productivity";
import { organizeStudioAction, shareStudioAction, reviewStudioAction } from "@/app/actions/docs-wave12";
import { StudioEditor } from "@/components/productivity/StudioEditor";
import { PageHeader, Card, CardHeader, Empty, Badge, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import type { StudioData, StudioElement } from "@/components/productivity/types";

export const metadata = { title: "Studio" };

type Design = {
  id: string;
  owner_id: string;
  title: string;
  meta: string | null;
  visibility: string;
  updated_at: string;
  owner_name: string;
};
const EMPTY: StudioData = { width: 1000, height: 625, background: "#eef4ff", elements: [] };

function designMeta(meta: string | null): { class_id?: string | null; pinned?: boolean; archived?: boolean } & StudioData {
  try { return { ...EMPTY, ...(JSON.parse(meta || "{}") as StudioData & { class_id?: string | null; pinned?: boolean; archived?: boolean }) }; }
  catch { return { ...EMPTY }; }
}

function DesignCanvas({ data }: { data: StudioData }) {
  return (
    <div
      style={{
        width: "100%",
        aspectRatio: `${data.width} / ${data.height}`,
        background: data.background,
        position: "relative",
        overflow: "hidden",
        border: "1px solid var(--line)",
        borderRadius: 12,
        boxShadow: "var(--shadow)",
        containerType: "inline-size",
      }}
    >
      {data.elements.map((el: StudioElement) => (
        <div
          key={el.id}
          style={{
            position: "absolute",
            left: `${(el.x / data.width) * 100}%`,
            top: `${(el.y / data.height) * 100}%`,
            width: `${(el.w / data.width) * 100}%`,
            height: `${(el.h / data.height) * 100}%`,
            background: el.type === "text" ? "transparent" : el.bg || el.color,
            color: el.color,
            borderRadius: el.type === "circle" ? "50%" : el.radius ? `${(el.radius / data.width) * 100}cqw` : 0,
            fontSize: el.type === "text" ? `${((el.fontSize || 32) / data.width) * 100}cqw` : undefined,
            fontWeight: el.fontWeight || 400,
            lineHeight: 1.2,
            whiteSpace: "pre-wrap",
            overflow: "hidden",
            display: "flex",
            alignItems: "flex-start",
            padding: el.type === "text" ? `${(8 / data.width) * 100}cqw` : 0,
            boxSizing: "border-box",
          }}
        >
          {el.type === "text" ? el.text : null}
        </div>
      ))}
      {!data.elements.length ? <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#64748b" }}>Empty design</div> : null}
    </div>
  );
}

export default async function StudioPage({ searchParams }: { searchParams: Promise<{ design?: string; saved?: string; q?: string; error?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const q = (sp.q || "").trim().toLowerCase();
  const rows = user.school_id
    ? await all<Design>(
      `SELECT r.id, r.owner_id, r.title, r.meta, r.visibility, r.updated_at, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'studio' AND r.school_id = ? ORDER BY r.updated_at DESC`, user.school_id
    )
    : [];
  const accessible: Design[] = [];
  for (const design of rows) {
    if (design.owner_id === user.id || isSchoolAdmin(user) || design.visibility === "school") {
      accessible.push(design);
      continue;
    }
    if (design.visibility === "class") {
      const classId = designMeta(design.meta).class_id;
      if (classId && await canAccessClass(user, classId)) accessible.push(design);
    }
  }
  const matching = q ? accessible.filter((design) => [design.title, design.owner_name].some((value) => String(value || "").toLowerCase().includes(q))) : [...accessible];
  accessible.length = 0;
  accessible.push(...matching);
  const editableDesigns = accessible.filter((d) => d.owner_id === user.id || isSchoolAdmin(user));
  const sharedDesigns = accessible.filter((d) => d.owner_id !== user.id && !isSchoolAdmin(user));
  const selected = accessible.find((d) => d.id === sp.design) || editableDesigns[0] || sharedDesigns[0];
  const data = selected ? designMeta(selected.meta) : EMPTY;
  const canEdit = !!selected && (selected.owner_id === user.id || isSchoolAdmin(user));
  const classes: Array<{ id: string; name: string }> = [];
  if (user.school_id) {
    for (const c of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, c.id)) classes.push(c);
    }
  }
  const designHistory = selected && user.school_id ? await all<{ id: string; action: string; created_at: string; actor: string }>(
    `SELECT a.id, a.action, a.created_at, COALESCE(u.name, 'System') AS actor FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id WHERE a.school_id = ? AND a.target = ? ORDER BY a.created_at DESC LIMIT 10`,
    user.school_id, selected.id
  ) : [];
  const designReviews = selected && user.school_id ? await all<{ id: string; status: string; body: string | null; created_at: string; reviewer: string }>(
    `SELECT r.id, r.status, r.body, r.created_at, u.name AS reviewer FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'studio_review' AND r.school_id = ? AND (r.meta::jsonb ->> 'design_id') = ? ORDER BY r.created_at DESC LIMIT 6`,
    user.school_id, selected.id
  ) : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Design studio"
        title="Studio"
        subtitle="Posters, worksheets, certificates, and classroom graphics. Real canvas editing, saved to your school workspace."
        actions={
          <div className="row wrap">
            <a className="btn btn-sm" href="/api/docs/studio/export"><Icon name="download" /> Design CSV</a>
            <span className="badge"><Icon name="image" size={12} /> Exports 2× PNG</span>
            {selected && canEdit ? (
              <form action={duplicateStudioDesignAction}>
                <input type="hidden" name="design_id" value={selected.id} />
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Duplicate design</button>
              </form>
            ) : null}
          </div>
        }
      />
      {sp.saved === "access" ? <div className="mb-2"><Alert tone="success">Design sharing updated.</Alert></div> : null}
      {sp.saved === "shared" ? <div className="mb-2"><Alert tone="success">Design sharing and notice saved.</Alert></div> : null}
      {sp.saved === "organized" ? <div className="mb-2"><Alert tone="success">Design organization saved.</Alert></div> : null}
      {sp.saved === "reviewed" ? <div className="mb-2"><Alert tone="success">Design review saved.</Alert></div> : null}
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      <div className="grid" style={{ gridTemplateColumns: "240px minmax(0,1fr)", gap: 16, alignItems: "start" }}>
        <div className="stack">
          <Card>
            <CardHeader title="New design" />
            <form action={createStudioDesignAction} className="card-body stack-sm">
              <div><label htmlFor="title">Design name</label><input id="title" name="title" placeholder="e.g. Science Fair poster" required /></div>
              <div>
                <label htmlFor="template">Start from</label>
                <select id="template" name="template" defaultValue="blank">
                  <option value="blank">Blank canvas</option>
                  <option value="poster">Event poster</option>
                  <option value="worksheet">Worksheet</option>
                  <option value="certificate">Certificate</option>
                  <option value="social">Social announcement</option>
                </select>
              </div>
              <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Create</button>
            </form>
          </Card>
          <Card>
            <CardHeader title="Find a design" />
            <form action="/studio" className="card-body row wrap">
              <input name="q" defaultValue={sp.q || ""} placeholder="Search designs" aria-label="Search designs" style={{ minWidth: 0 }} />
              <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
            </form>
          </Card>
          <Card>
            <CardHeader title={`${isSchoolAdmin(user) ? "Designs you can edit" : "Your designs"}${editableDesigns.length ? ` (${editableDesigns.length})` : ""}`} />
            <div className="list">
              {editableDesigns.map((d) => (
                <Link key={d.id} href={`/studio?design=${d.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", background: selected?.id === d.id ? "var(--blue-soft)" : undefined }}>
                  <div className="list-icon"><Icon name="studio" /></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="title truncate">{d.title}</div>
                    <div className="sub">{formatDate(d.updated_at)} · {d.visibility === "private" ? "Private" : d.visibility}</div>
                  </div>
                </Link>
              ))}
              {!editableDesigns.length ? <Empty icon="studio" title="No designs" message="Create a design to start." /> : null}
            </div>
          </Card>
          {sharedDesigns.length ? (
            <Card>
              <CardHeader title={`Shared with you (${sharedDesigns.length})`} subtitle="Read-only unless you own the design." />
              <div className="list">
                {sharedDesigns.map((d) => (
                  <Link key={d.id} href={`/studio?design=${d.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", background: selected?.id === d.id ? "var(--blue-soft)" : undefined }}>
                    <div className="list-icon"><Icon name="studio" /></div>
                    <div style={{ minWidth: 0 }}>
                      <div className="title truncate">{d.title}</div>
                      <div className="sub">By {d.owner_name} · {formatDate(d.updated_at)}</div>
                    </div>
                  </Link>
                ))}
              </div>
            </Card>
          ) : null}
          {selected && canEdit ? (
            <Card>
              <CardHeader title="Share design" subtitle="School or class access is read-only for other users." />
              <form action={updateStudioDesignAccessAction} className="card-body stack-sm">
                <input type="hidden" name="design_id" value={selected.id} />
                <div>
                  <label htmlFor="design-visibility">Who can view</label>
                  <select id="design-visibility" name="visibility" defaultValue={selected.visibility || "private"}>
                    <option value="private">Only me</option>
                    <option value="school">Everyone in my school</option>
                    <option value="class">One class</option>
                  </select>
                </div>
                {classes.length ? (
                  <div>
                    <label htmlFor="design-class">Class</label>
                    <select id="design-class" name="class_id" defaultValue={designMeta(selected.meta).class_id || ""}>
                      <option value="">Choose a class</option>
                      {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                ) : null}
                <button className="btn btn-sm" type="submit"><Icon name="share" /> Update sharing</button>
              </form>
            </Card>
          ) : null}
          {selected && canEdit ? (
            <Card>
              <CardHeader title="Organize and review" subtitle="Pin, archive, notify and review the selected design." />
              <div className="card-body stack-sm">
                <div className="row wrap">
                  <form action={organizeStudioAction}>
                    <input type="hidden" name="design_id" value={selected.id} />
                    <input type="hidden" name="mode" value={designMeta(selected.meta).pinned ? "unpin" : "pin"} />
                    <button className="btn btn-sm" type="submit">{designMeta(selected.meta).pinned ? "Unpin" : "Pin"}</button>
                  </form>
                  <form action={organizeStudioAction}>
                    <input type="hidden" name="design_id" value={selected.id} />
                    <input type="hidden" name="mode" value={designMeta(selected.meta).archived ? "restore" : "archive"} />
                    <button className="btn btn-sm" type="submit">{designMeta(selected.meta).archived ? "Restore" : "Archive"}</button>
                  </form>
                </div>
                <form action={shareStudioAction} className="stack-sm">
                  <input type="hidden" name="design_id" value={selected.id} />
                  <input type="hidden" name="visibility" value={selected.visibility} />
                  <input type="hidden" name="class_id" value={designMeta(selected.meta).class_id || ""} />
                  <input name="message" placeholder="Notice for the current audience" />
                  <label className="check"><input type="checkbox" name="notify" /> Notify the current audience</label>
                  <button className="btn btn-sm" type="submit"><Icon name="bell" /> Send notice</button>
                </form>
                <form action={reviewStudioAction} className="stack-sm">
                  <input type="hidden" name="design_id" value={selected.id} />
                  <div>
                    <label htmlFor="studio-review-decision">Review decision</label>
                    <select id="studio-review-decision" name="decision" defaultValue="approved">
                      <option value="approved">Approve</option>
                      <option value="changes">Request changes</option>
                    </select>
                  </div>
                  <input name="note" placeholder="Review note" />
                  <button className="btn btn-sm" type="submit">Save review</button>
                </form>
                {designReviews.map((review) => (
                  <p key={review.id} className="tiny muted" style={{ margin: 0 }}><strong>{review.status}</strong> · {review.reviewer}: {review.body || "No note"}</p>
                ))}
                <div className="list" style={{ maxHeight: 200, overflowY: "auto" }}>
                  {designHistory.map((entry) => (
                    <div key={entry.id} className="list-item">
                      <div className="list-icon"><Icon name="clock" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title truncate">{entry.action}</div>
                        <div className="sub">{entry.actor} · {formatDate(entry.created_at)}</div>
                      </div>
                    </div>
                  ))}
                  {!designHistory.length ? <p className="tiny muted" style={{ padding: 10 }}>No design history yet.</p> : null}
                </div>
              </div>
            </Card>
          ) : null}
          <Card>
            <div className="card-body tiny muted">
              <strong style={{ display: "block", color: "var(--text-2)", marginBottom: 4 }}>Design tips</strong>
              Keep text large enough for the back of the room. Use one accent colour. Move elements by dragging them on the canvas.
            </div>
          </Card>
        </div>
        <div>
          {selected ? (
            canEdit ? (
              <StudioEditor id={selected.id} initialTitle={selected.title} initialData={data} />
            ) : (
              <Card className="card-pad">
                <div className="row-between wrap mb-2">
                  <div>
                    <h2 style={{ fontSize: 18 }}>{selected.title}</h2>
                    <div className="tiny muted">Shared by {selected.owner_name} · read-only</div>
                  </div>
                  <Badge tone={selected.visibility === "class" ? "purple" : "blue"}>{selected.visibility}</Badge>
                </div>
                <DesignCanvas data={data} />
                <p className="small muted" style={{ marginTop: 10 }}>Only the owner or a school administrator can edit this design.</p>
              </Card>
            )
          ) : (
            <Card><Empty icon="studio" title="Start with a blank canvas" message="Create a design name in the panel on the left." /></Card>
          )}
        </div>
      </div>
    </div>
  );
}
