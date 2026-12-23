import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { updatePrepChecklist, togglePrepItem, deletePrepChecklist } from "@/app/actions/teacher-tools";
import { Alert, Badge, Card, CardHeader, Field, PageHeader, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime, timeAgo } from "@/lib/utils";

type Checklist = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type Meta = { class_id?: string | null; due_date?: string; items?: Array<{ id: string; label: string }>; shared_with?: string[] };

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, rec: Checklist, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = metaOf(rec.meta);
  if ((meta.shared_with || []).includes(user.id)) return true;
  return rec.visibility === "class" && !!meta.class_id && classIds.has(meta.class_id);
}

export default async function PrepChecklistPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  const query = await searchParams;
  const rec = await one<Checklist>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'prep_checklist'`, id
  );
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  if (!rec || !canRead(user, rec, classIds)) notFound();
  const meta = metaOf(rec.meta);
  const manage = rec.owner_id === user.id || isSchoolAdmin(user);
  const staff = await all<{ id: string; name: string; role: string }>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
     AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
    user.school_id
  );
  const response = await one<{ data: string | null }>(
    "SELECT data FROM record_responses WHERE record_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", rec.id, user.id
  );
  let completed: string[] = [];
  try { completed = (JSON.parse(response?.data || "{}") as { completed?: string[] }).completed || []; } catch { completed = []; }
  const done = new Set(completed);
  const items = meta.items || [];
  const history = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, rec.id
  );
  const sharedNames = (meta.shared_with || []).map((sid) => staff.find((s) => s.id === sid)?.name).filter(Boolean);
  const className = meta.class_id ? classRows.find((c) => c.id === meta.class_id)?.name : "";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools?tab=prep">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>{rec.title}</span></div>
      <PageHeader
        eyebrow="Prep checklist"
        title={rec.title}
        subtitle={`${className || "No class"}${meta.due_date ? ` · due ${formatDate(meta.due_date)}` : ""} · updated ${timeAgo(rec.updated_at)}`}
        actions={<div className="row wrap"><Badge tone={done.size === items.length && items.length ? "green" : "amber"}>{done.size}/{items.length} done</Badge>{manage ? <a className="btn btn-sm" href="#edit-prep"><Icon name="edit" /> Edit</a> : null}</div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Checklist saved.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Checklist" subtitle="Your completion is saved separately from other staff." />
            <div className="card-body">
              <Progress value={items.length ? (done.size / items.length) * 100 : 0} tone={done.size === items.length && items.length ? "green" : "blue"} label="Your progress" />
              {items.length ? (
                <div className="list mt-2">
                  {items.map((item) => (
                    <div key={item.id} className="list-item" style={{ alignItems: "center" }}>
                      <div className="list-icon" style={{ background: done.has(item.id) ? "var(--green-soft)" : undefined }}><Icon name={done.has(item.id) ? "checkCircle" : "check"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}><div className="title" style={{ textDecoration: done.has(item.id) ? "line-through" : undefined }}>{item.label}</div><div className="sub">{done.has(item.id) ? "Done" : "Not done"}</div></div>
                      <form action={togglePrepItem}><input type="hidden" name="checklist_id" value={rec.id} /><input type="hidden" name="item_id" value={item.id} /><button className="btn btn-sm" type="submit">{done.has(item.id) ? "Reopen" : "Mark done"}</button></form>
                    </div>
                  ))}
                </div>
              ) : <p className="small muted">No items.</p>}
              {rec.body ? <p className="small muted mt-2" style={{ whiteSpace: "pre-wrap" }}>{rec.body}</p> : null}
            </div>
          </Card>

          {manage ? (
            <Card id="edit-prep">
              <CardHeader title="Edit checklist" subtitle="Changing an item label creates a new item. Matching labels keep their completion." />
              <form action={updatePrepChecklist}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="checklist_id" value={rec.id} />
                  <Field label="Title" htmlFor="edit_prep_title" required><input id="edit_prep_title" name="title" defaultValue={rec.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Class" htmlFor="edit_prep_class"><select id="edit_prep_class" name="class_id" defaultValue={meta.class_id || ""}><option value="">No class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Due date" htmlFor="edit_prep_due"><input id="edit_prep_due" name="due_date" type="date" defaultValue={meta.due_date || ""} /></Field>
                  </div>
                  <Field label="Items" htmlFor="edit_prep_items" hint="One per line." required><textarea id="edit_prep_items" name="items" rows={6} required defaultValue={items.map((i) => i.label).join("\n")} maxLength={8000} /></Field>
                  <Field label="Notes" htmlFor="edit_prep_notes"><textarea id="edit_prep_notes" name="notes" rows={2} defaultValue={rec.body || ""} maxLength={4000} /></Field>
                  <Field label="Share with staff" htmlFor="edit_prep_shared"><select id="edit_prep_shared" name="shared_with" multiple defaultValue={meta.shared_with || []} size={Math.min(6, Math.max(3, staff.length))}>{staff.filter((s) => s.id !== user.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save checklist</button>
                </div>
              </form>
              <div className="card-foot"><form action={deletePrepChecklist}><input type="hidden" name="checklist_id" value={rec.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete checklist</button></form></div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{rec.owner_name}</strong></div>
              <div className="row-between"><span>Class</span><span>{className || "No class"}</span></div>
              <div className="row-between"><span>Due</span><span>{meta.due_date ? formatDate(meta.due_date) : "Not set"}</span></div>
              <div className="row-between"><span>Items</span><span>{items.length}</span></div>
              <div className="row-between"><span>Shared staff</span><span>{sharedNames.length}</span></div>
              {sharedNames.length ? <div className="row wrap">{sharedNames.map((name) => <Badge key={name}>{name}</Badge>)}</div> : null}
              <div className="row-between"><span>Created</span><span>{formatDateTime(rec.created_at)}</span></div>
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
