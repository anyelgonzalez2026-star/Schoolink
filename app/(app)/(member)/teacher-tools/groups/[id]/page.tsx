import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { updateDifferentiationGroup, deleteDifferentiationGroup } from "@/app/actions/teacher-tools";
import { Alert, Badge, Card, CardHeader, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

type Group = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type Meta = { class_id?: string | null; tier?: string; strategy?: string; students?: Array<{ id: string; name: string }> };

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function canRead(user: SessionUser, rec: Group, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = metaOf(rec.meta);
  return rec.visibility === "class" && !!meta.class_id && classIds.has(meta.class_id);
}

export default async function DifferentiationGroupPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  const query = await searchParams;
  const rec = await one<Group>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'differentiation_group'`, id
  );
  const classRows = await classesFor(user);
  const classIds = new Set(classRows.map((c) => c.id));
  if (!rec || !canRead(user, rec, classIds)) notFound();
  const meta = metaOf(rec.meta);
  const manage = rec.owner_id === user.id || isSchoolAdmin(user);
  const roster = meta.class_id
    ? await all<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.role = 'student' ORDER BY u.name`, meta.class_id
    )
    : [];
  const history = await all<{ action: string; actor_name: string | null; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? ORDER BY a.created_at DESC LIMIT 20`, rec.id
  );
  const className = meta.class_id ? classRows.find((c) => c.id === meta.class_id)?.name : "";
  const selected = new Set((meta.students || []).map((s) => s.id));

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools?tab=groups">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>{rec.title}</span></div>
      <PageHeader
        eyebrow="Differentiation group"
        title={rec.title}
        subtitle={`${className || "No class"} · ${meta.tier || "Group"} · ${meta.students?.length || 0} students`}
        actions={<div className="row wrap"><Badge tone="purple">{meta.tier || "Group"}</Badge>{manage ? <a className="btn btn-sm" href="#edit-group"><Icon name="edit" /> Edit</a> : null}</div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.saved ? <div className="mb-2"><Alert tone="success">Group saved.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Group plan" subtitle={`Owner: ${rec.owner_name}`} />
            <div className="card-body stack-sm">
              <div><div className="label">Strategy</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{meta.strategy || "No strategy recorded."}</p></div>
              <div><div className="label">Notes</div><p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{rec.body || "No notes."}</p></div>
              <div><div className="label">Students</div><div className="row wrap">{(meta.students || []).map((s) => <Badge key={s.id} tone="blue">{s.name}</Badge>)}</div></div>
            </div>
          </Card>

          {manage ? (
            <Card id="edit-group">
              <CardHeader title="Edit group" subtitle="Only students enrolled in the selected class can be included." />
              <form action={updateDifferentiationGroup}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="group_id" value={rec.id} />
                  <Field label="Group name" htmlFor="edit_group_title" required><input id="edit_group_title" name="title" defaultValue={rec.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Class" htmlFor="edit_group_class" required><select id="edit_group_class" name="class_id" required defaultValue={meta.class_id || ""}><option value="" disabled>Choose a class</option>{classRows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Support tier" htmlFor="edit_group_tier"><input id="edit_group_tier" name="tier" defaultValue={meta.tier || ""} maxLength={80} /></Field>
                  </div>
                  <Field label="Students" htmlFor="edit_group_students" required><select id="edit_group_students" name="student_ids" multiple required defaultValue={[...selected]} size={Math.min(12, Math.max(4, roster.length))}>{roster.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
                  <Field label="Strategy" htmlFor="edit_group_strategy"><textarea id="edit_group_strategy" name="strategy" rows={3} defaultValue={meta.strategy || ""} maxLength={4000} /></Field>
                  <Field label="Notes" htmlFor="edit_group_notes"><textarea id="edit_group_notes" name="notes" rows={3} defaultValue={rec.body || ""} maxLength={6000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save group</button>
                </div>
              </form>
              <div className="card-foot"><form action={deleteDifferentiationGroup}><input type="hidden" name="group_id" value={rec.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete group</button></form></div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{rec.owner_name}</strong></div>
              <div className="row-between"><span>Class</span><span>{className || "No class"}</span></div>
              <div className="row-between"><span>Tier</span><span>{meta.tier || "Group"}</span></div>
              <div className="row-between"><span>Students</span><span>{meta.students?.length || 0}</span></div>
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
