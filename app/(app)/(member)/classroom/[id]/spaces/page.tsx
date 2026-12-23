import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { PageHeader, Card, CardHeader, Empty, Badge, Field, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import {
  createClassSpace, updateClassSpace, organizeClassSpace,
  shareClassSpace, reviewClassSpace, notifyClassSpace,
} from "@/app/actions/classroom-admin";

export const metadata = { title: "Class spaces" };

type SpaceRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; owner_name: string;
};
type SpaceMeta = { location?: string; capacity?: number; archived?: boolean; review_note?: string; pinned?: boolean };

function metaOf(value: string | null): SpaceMeta {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export default async function ClassSpacesPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ space?: string; q?: string; created?: string; updated?: string; organized?: string; shared?: string; reviewed?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", id
  );
  if (!cls || !user.school_id || cls.school_id !== user.school_id) notFound();
  const member = await one<{ role: string }>(
    "SELECT role FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", id, user.id
  );
  const staff = cls.teacher_id === user.id || member?.role === "co_teacher" || member?.role === "teacher" || isSchoolAdmin(user);
  const student = member?.role === "student";
  const family = user.role === "parent" && !!(await one(
    `SELECT 1 FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id
     WHERE e.class_id = ? AND pl.parent_id = ? AND pl.status = 'verified'`, id, user.id
  ));
  if (!staff && !student && !family) notFound();

  const q = (sp.q || "").trim().toLowerCase();
  const rows = await all<SpaceRow>(
    `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'class_space' AND r.school_id = ? AND (r.meta::jsonb ->> 'class_id') = ?
     ORDER BY r.created_at DESC`, cls.school_id, id
  );
  let spaces = rows;
  if (!staff) spaces = spaces.filter((space) => space.status === "published" && !metaOf(space.meta).archived);
  if (q) spaces = spaces.filter((space) => space.title.toLowerCase().includes(q) || (space.body || "").toLowerCase().includes(q) || (metaOf(space.meta).location || "").toLowerCase().includes(q));
  const selected = sp.space ? spaces.find((space) => space.id === sp.space) : spaces[0];
  const selectedMeta = selected ? metaOf(selected.meta) : {};

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} /><Link href={`/classroom/${id}`}>{cls.name}</Link><Icon name="chevron-right" size={12} /><span>Spaces</span></div>
      <PageHeader
        eyebrow={cls.name}
        title="Class spaces"
        subtitle="Named rooms and routines for labs, reading, group work and quiet study. Staff publish; students and families read what is shared."
        actions={<div className="row wrap" style={{ gap: 6 }}>{staff ? <a className="btn btn-sm" href={`/api/classroom/${id}/spaces/export`}><Icon name="download" /> Report CSV</a> : null}<Link href={`/classroom/${id}`} className="btn btn-sm"><Icon name="classroom" /> Back to class</Link></div>}
      />
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      {sp.created ? <div className="mb-2"><Alert tone="success">Space draft created.</Alert></div> : null}
      {sp.updated ? <div className="mb-2"><Alert tone="success">Space updated.</Alert></div> : null}
      {sp.organized ? <div className="mb-2"><Alert tone="success">Space layout updated.</Alert></div> : null}
      {sp.shared ? <div className="mb-2"><Alert tone="success">Space audience saved.</Alert></div> : null}
      {sp.reviewed ? <div className="mb-2"><Alert tone="success">Space review saved.</Alert></div> : null}
      {sp.notified ? <div className="mb-2"><Alert tone="success">Space notice sent to {sp.notified} people.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Spaces" subtitle={`${spaces.length} space${spaces.length === 1 ? "" : "s"}`} action={
              <form action={`/classroom/${id}/spaces`} className="row" style={{ gap: 6 }}>
                <input name="q" defaultValue={sp.q || ""} placeholder="Search spaces" style={{ width: 150 }} aria-label="Search spaces" />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              </form>
            } />
            {spaces.length ? (
              <div className="list">
                {spaces.map((space) => {
                  const meta = metaOf(space.meta);
                  return (
                    <div key={space.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="classroom" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <Link href={`/classroom/${id}/spaces?space=${space.id}`} className="title" style={{ color: "inherit" }}>{space.title}</Link>
                          {space.status !== "published" ? <Badge>{space.status}</Badge> : null}
                          {meta.archived ? <Badge tone="red">Archived</Badge> : null}
                        </div>
                        <div className="sub">{space.subtitle || "Learning space"}{meta.location ? ` · ${meta.location}` : ""}{meta.capacity ? ` · ${meta.capacity} seats` : ""}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="classroom" title="No spaces yet" message={staff ? "Add the first space for this class." : "Your teacher has not shared a class space yet."} />}
          </Card>

          {staff ? (
            <Card>
              <CardHeader title="Create a space" subtitle="Describe how the room or routine is used. It starts as a draft." />
              <form action={createClassSpace}>
                <input type="hidden" name="class_id" value={id} />
                <div className="card-body stack-sm">
                  <div className="form-grid">
                    <Field label="Space name" htmlFor="space-name" required><input id="space-name" name="name" required maxLength={120} placeholder="e.g. Wet lab bench" /></Field>
                    <Field label="Type" htmlFor="space-kind"><input id="space-kind" name="kind" maxLength={60} placeholder="Lab, reading corner, group room" /></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Location" htmlFor="space-location"><input id="space-location" name="location" maxLength={160} placeholder="Room 204, north side" /></Field>
                    <Field label="Seats" htmlFor="space-capacity"><input id="space-capacity" name="capacity" type="number" min={0} max={500} defaultValue={0} /></Field>
                  </div>
                  <Field label="Guidance" htmlFor="space-notes"><textarea id="space-notes" name="notes" rows={4} maxLength={3000} placeholder="What students should do here, and what to leave tidy." /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selected.subtitle || "Learning space"} · ${selected.owner_name}`} action={<Badge tone={selected.status === "published" ? "green" : "default"}>{selected.status}</Badge>} />
              <div className="card-body stack-sm">
                <div className="row wrap" style={{ gap: 6 }}>
                  {selectedMeta.location ? <Badge tone="blue">{selectedMeta.location}</Badge> : null}
                  {selectedMeta.capacity ? <Badge>{selectedMeta.capacity} seats</Badge> : null}
                  <Badge>{selected.visibility} audience</Badge>
                  {selectedMeta.archived ? <Badge tone="red">Archived</Badge> : null}
                </div>
                {selected.body ? <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selected.body}</p> : <p className="small muted" style={{ margin: 0 }}>No extra guidance.</p>}
                <div className="tiny muted">Created {formatDateTime(selected.created_at)}</div>
                {selectedMeta.review_note ? <div className="alert alert-info"><strong>Review note.</strong> {selectedMeta.review_note}</div> : null}
                {staff ? (
                  <>
                    <form action={organizeClassSpace}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="space_id" value={selected.id} />
                      <button className="btn btn-sm" type="submit">{selectedMeta.archived ? "Restore space" : "Archive space"}</button>
                    </form>
                    <form action={shareClassSpace} className="row wrap" style={{ gap: 6 }}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="space_id" value={selected.id} />
                      <select name="audience" defaultValue={selected.visibility} aria-label="Space audience">
                        <option value="class">Class and families</option>
                        <option value="families">Verified families</option>
                        <option value="staff">Class staff</option>
                      </select>
                      <button className="btn btn-sm" type="submit">Save audience</button>
                    </form>
                    <form action={reviewClassSpace} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="space_id" value={selected.id} />
                      <Field label="Review note" htmlFor="space-review"><input id="space-review" name="review_note" maxLength={1000} defaultValue={selectedMeta.review_note || ""} placeholder="Safety or readiness note" /></Field>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button className="btn btn-sm btn-primary" name="decision" value="publish" type="submit">Publish</button>
                        <button className="btn btn-sm" name="decision" value="draft" type="submit">Return to draft</button>
                      </div>
                    </form>
                    {selected.status === "published" && !selectedMeta.archived ? (
                      <form action={notifyClassSpace}>
                        <input type="hidden" name="class_id" value={id} />
                        <input type="hidden" name="space_id" value={selected.id} />
                        <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify audience</button>
                      </form>
                    ) : null}
                    <details>
                      <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit space</summary>
                      <form action={updateClassSpace} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={id} />
                        <input type="hidden" name="space_id" value={selected.id} />
                        <Field label="Name" htmlFor="space-edit-name"><input id="space-edit-name" name="name" defaultValue={selected.title} required maxLength={120} /></Field>
                        <Field label="Type" htmlFor="space-edit-kind"><input id="space-edit-kind" name="kind" defaultValue={selected.subtitle || ""} maxLength={60} /></Field>
                        <Field label="Location" htmlFor="space-edit-location"><input id="space-edit-location" name="location" defaultValue={selectedMeta.location || ""} maxLength={160} /></Field>
                        <Field label="Seats" htmlFor="space-edit-capacity"><input id="space-edit-capacity" name="capacity" type="number" min={0} max={500} defaultValue={selectedMeta.capacity || 0} /></Field>
                        <Field label="Guidance" htmlFor="space-edit-notes"><textarea id="space-edit-notes" name="notes" rows={4} defaultValue={selected.body || ""} maxLength={3000} /></Field>
                        <button className="btn btn-sm" type="submit">Save changes</button>
                      </form>
                    </details>
                  </>
                ) : null}
              </div>
            </Card>
          ) : <Card><Empty icon="classroom" title="Choose a space" message="Select a shared space from the list." /></Card>}
        </div>
      </div>
    </div>
  );
}
