import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { updateMaterial, deleteMaterial } from "@/app/actions/teacher-tools";
import { duplicateMaterialAction } from "@/app/actions/teacher-tools-extra";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

type Material = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type Meta = { class_id?: string | null; kind?: string; url?: string; file_id?: string | null; file_name?: string | null; tags?: string[] };

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, rec: Material, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = metaOf(rec.meta);
  if (rec.visibility === "school") return true;
  return rec.visibility === "class" && !!meta.class_id && classIds.has(meta.class_id);
}

export default async function MaterialPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  const query = await searchParams;
  const rec = await one<Material>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'teaching_material'`, id
  );
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  if (!rec || !canRead(user, rec, classIds)) notFound();
  const meta = metaOf(rec.meta);
  const manage = rec.owner_id === user.id || isSchoolAdmin(user);
  const files = await all<{ id: string; name: string }>("SELECT id, name FROM files WHERE school_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100", user.school_id);
  const history = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, rec.id
  );
  const className = meta.class_id ? classRows.find((c) => c.id === meta.class_id)?.name : "";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools?tab=materials">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>{rec.title}</span></div>
      <PageHeader
        eyebrow="Teaching material"
        title={rec.title}
        subtitle={`${className || "No class"} · ${meta.kind || "link"} · updated ${timeAgo(rec.updated_at)}`}
        actions={<div className="row wrap"><Badge tone="blue">{rec.visibility}</Badge><form action={duplicateMaterialAction}><input type="hidden" name="material_id" value={rec.id} /><button className="btn btn-sm" type="submit"><Icon name="docs" /> Duplicate material</button></form>{manage ? <a className="btn btn-sm" href="#edit-material"><Icon name="edit" /> Edit</a> : null}</div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">{query.saved === "duplicated" ? "A private copy of this material is ready." : "Material saved."}</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Material" subtitle={`Added by ${rec.owner_name}`} />
            <div className="card-body stack-sm">
              <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{rec.body || "No description."}</p>
              <div className="row wrap">
                {meta.url ? <a className="btn btn-sm btn-primary" href={meta.url} target="_blank" rel="noreferrer"><Icon name="link" /> Open link</a> : null}
                {meta.file_id ? <a className="btn btn-sm" href={`/api/files/${meta.file_id}`}><Icon name="download" /> {meta.file_name || "Download file"}</a> : null}
              </div>
              <div className="row wrap">{(meta.tags || []).map((tag) => <Badge key={tag}>{tag}</Badge>)}</div>
            </div>
          </Card>

          {manage ? (
            <Card id="edit-material">
              <CardHeader title="Edit material" subtitle="Only the owner or a school administrator can edit." />
              <form action={updateMaterial}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="material_id" value={rec.id} />
                  <Field label="Title" htmlFor="edit_material_title" required><input id="edit_material_title" name="title" defaultValue={rec.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Class" htmlFor="edit_material_class"><select id="edit_material_class" name="class_id" defaultValue={meta.class_id || ""}><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Visibility" htmlFor="edit_material_visibility"><select id="edit_material_visibility" name="visibility" defaultValue={rec.visibility}><option value="private">Private</option><option value="class">Class staff</option><option value="school">All school staff</option></select></Field>
                  </div>
                  <Field label="HTTPS link" htmlFor="edit_material_url"><input id="edit_material_url" name="url" type="url" defaultValue={meta.url || ""} maxLength={700} /></Field>
                  <Field label="School file" htmlFor="edit_material_file"><select id="edit_material_file" name="file_id" defaultValue={meta.file_id || ""}><option value="">No file</option>{files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></Field>
                  <Field label="Tags" htmlFor="edit_material_tags"><input id="edit_material_tags" name="tags" defaultValue={(meta.tags || []).join(", ")} maxLength={300} /></Field>
                  <Field label="Description" htmlFor="edit_material_description"><textarea id="edit_material_description" name="description" rows={4} defaultValue={rec.body || ""} maxLength={6000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save material</button>
                </div>
              </form>
              <div className="card-foot"><form action={deleteMaterial}><input type="hidden" name="material_id" value={rec.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete material</button></form></div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{rec.owner_name}</strong></div>
              <div className="row-between"><span>Kind</span><span>{meta.kind || "link"}</span></div>
              <div className="row-between"><span>Class</span><span>{className || "No class"}</span></div>
              <div className="row-between"><span>Visibility</span><Badge tone="blue">{rec.visibility}</Badge></div>
              <div className="row-between"><span>Created</span><span>{formatDateTime(rec.created_at)}</span></div>
              <div className="row-between"><span>Updated</span><span>{formatDateTime(rec.updated_at)}</span></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="History" />
            {history.length ? <div className="list">{history.map((h, i) => <div key={`${h.created_at}-${i}`} className="list-item"><div style={{ flex: 1 }}><div className="title" style={{ fontSize: 13 }}>{h.action.replaceAll("_", " ")}</div><div className="sub">{h.actor_name || "System"} · {timeAgo(h.created_at)}</div></div></div>)}</div> : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No history yet.</p></div>}
          </Card>
        </div>
      </div>
    </div>
  );
}
