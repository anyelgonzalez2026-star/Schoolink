import Link from "next/link";
import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";
import {
  acknowledgeFamilyUpdate,
  archiveFamilyUpdate,
  createFamilyUpdate,
  editFamilyUpdate,
  notifyFamilyUpdate,
  pinFamilyUpdate,
  publishFamilyUpdate,
  shareFamilyUpdate,
} from "@/app/actions/family-updates";
import {
  FAMILY_UPDATE_CATEGORIES,
  familyAudienceLabel,
  familyStatusTone,
  parseFamilyMeta,
  type FamilyUpdateRow,
} from "@/lib/family-updates";
import { Alert, Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, timeAgo } from "@/lib/utils";

type ClassOption = { id: string; name: string };

type Props = {
  user: SessionUser;
  classes: ClassOption[];
  params: {
    family_update?: string;
    family_q?: string;
    family_status?: string;
    family_category?: string;
    family_class?: string;
    family_saved?: string;
    family_error?: string;
  };
};

type HistoryRow = { id: string; action: string; created_at: string; actor_name: string | null; meta: string | null };

const STATUSES = ["all", "draft", "published", "archived"] as const;

export async function FamilyUpdateBoard({ user, classes, params }: Props) {
  const schoolId = user.school_id || "";
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);
  const parent = user.role === "parent";
  const q = (params.family_q || "").trim();
  const status = (STATUSES as readonly string[]).includes(String(params.family_status || ""))
    ? String(params.family_status)
    : "all";
  const category = (FAMILY_UPDATE_CATEGORIES as readonly string[]).includes(String(params.family_category || ""))
    ? String(params.family_category)
    : "";
  const classFilter = (params.family_class || "").trim();

  const where = ["r.app = 'family_update'", "r.school_id = ?"];
  const args: unknown[] = [schoolId];
  if (parent) {
    where.push("r.status = 'published'");
    where.push(`(r.visibility = 'school' OR (r.meta::jsonb ->> 'class_id') IN (
      SELECT e.class_id FROM parent_links pl JOIN enrollments e ON e.user_id = pl.student_id
      WHERE pl.parent_id = ? AND pl.status = 'verified' AND e.role = 'student'
    ))`);
    args.push(user.id);
  } else if (staff) {
    if (!admin) {
      where.push(`(r.owner_id = ? OR (r.status = 'published' AND (
        r.visibility = 'school' OR (r.meta::jsonb ->> 'class_id') IN (
          SELECT c.id FROM classes c WHERE c.teacher_id = ?
          UNION SELECT e.class_id FROM enrollments e WHERE e.user_id = ? AND e.role = 'co_teacher'
        )
      )))`);
      args.push(user.id, user.id, user.id);
    }
  } else {
    where.push("1 = 0");
  }
  if (status !== "all" && !parent) { where.push("r.status = ?"); args.push(status); }
  if (category) { where.push("r.subtitle = ?"); args.push(category); }
  if (classFilter) { where.push("(r.meta::jsonb ->> 'class_id') = ?"); args.push(classFilter); }
  if (q) {
    where.push("(r.title ILIKE ? OR r.body ILIKE ? OR COALESCE(u.name, '') ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }

  const rows = await all<FamilyUpdateRow>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC,
       COALESCE((r.meta::jsonb ->> 'published_at')::timestamptz, r.updated_at) DESC
     LIMIT 100`,
    ...args
  );

  const selected = params.family_update ? rows.find((r) => r.id === params.family_update) : undefined;
  const meta = selected ? parseFamilyMeta(selected.meta) : null;
  const canManage = !!selected && (selected.owner_id === user.id || admin);
  const history = selected && staff
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.created_at, u.name AS actor_name, a.meta FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'family_update.%' AND a.target = ?
       ORDER BY a.created_at DESC LIMIT 40`,
      schoolId, selected.id
    )
    : [];
  const ackCount = selected
    ? (await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM record_responses WHERE record_id = ?", selected.id))?.c ?? 0
    : 0;
  const acknowledged = selected && parent
    ? !!(await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = ?", selected.id, user.id))
    : false;

  const saved = params.family_saved || "";
  const query = new URLSearchParams();
  if (q) query.set("family_q", q);
  if (status !== "all") query.set("family_status", status);
  if (category) query.set("family_category", category);
  if (classFilter) query.set("family_class", classFilter);
  const reportHref = `/api/family-updates/export?${query.toString()}`;

  return (
    <div className="stack">
      {saved ? <Alert tone="success">Family update {saved}.</Alert> : null}
      {params.family_error ? <Alert tone="danger">{params.family_error}</Alert> : null}

      <Card>
        <CardHeader
          title="Family updates"
          subtitle={parent
            ? "Official updates from your child's teachers and school. Search, read and acknowledge where the school asks."
            : "A school-controlled family communication record. Draft, review, publish, notify and report from one place."}
          action={<a className="btn btn-sm" href={reportHref}><Icon name="download" /> CSV report</a>}
        />
        <form method="get" action="/connect" className="card-body row wrap" style={{ gap: 8 }}>
          <input type="hidden" name="tab" value="family" />
          <input name="family_q" defaultValue={q} placeholder="Search title, message or author" aria-label="Search family updates" style={{ flex: 1, minWidth: 220 }} />
          <select name="family_category" defaultValue={category} aria-label="Filter by category">
            <option value="">All categories</option>
            {FAMILY_UPDATE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
          </select>
          {staff ? (
            <select name="family_status" defaultValue={status} aria-label="Filter by status">
              <option value="all">All statuses</option><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option>
            </select>
          ) : null}
          <select name="family_class" defaultValue={classFilter} aria-label="Filter by class">
            <option value="">All classes</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Filter</button>
          <Link className="btn btn-sm" href="/connect?tab=family">Clear</Link>
        </form>
      </Card>

      {selected ? (
        <Card>
          <CardHeader
            title={selected.title}
            subtitle={`${meta?.category || "General"} · ${familyAudienceLabel(selected.visibility)}${meta?.class_name ? ` · ${meta.class_name}` : ""}`}
            action={<Link className="btn btn-sm" href="/connect?tab=family">Close</Link>}
          />
          <div className="card-body stack-sm">
            <div className="row wrap" style={{ gap: 6 }}>
              <Badge tone={familyStatusTone(selected.status)}>{selected.status}</Badge>
              {meta?.pinned ? <Badge tone="blue">Pinned</Badge> : null}
              {meta?.priority && meta.priority !== "normal" ? <Badge tone={meta.priority === "urgent" ? "red" : "amber"}>{meta.priority}</Badge> : null}
              {meta?.require_ack ? <Badge tone="purple">Acknowledgement requested</Badge> : null}
              {meta?.notified_at ? <Badge tone="green">Families notified</Badge> : <Badge>Not notified</Badge>}
            </div>
            <div className="small muted">
              By {selected.owner_name || "School staff"} · created {formatDate(selected.created_at)}
              {meta?.published_at ? ` · published ${formatDate(meta.published_at)}` : ""}
            </div>
            <p style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selected.body || "No message."}</p>

            {parent ? (
              meta?.require_ack ? (
                acknowledged ? <Badge tone="green"><Icon name="check" size={11} /> Acknowledged</Badge> : (
                  <form action={acknowledgeFamilyUpdate}>
                    <input type="hidden" name="update_id" value={selected.id} />
                    <button className="btn btn-primary" type="submit"><Icon name="check" /> I have read this update</button>
                  </form>
                )
              ) : null
            ) : null}

            {canManage ? (
              <div className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
                <div className="row wrap" style={{ gap: 6 }}>
                  {selected.status === "draft" ? (
                    <form action={publishFamilyUpdate} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="update_id" value={selected.id} />
                      <input type="hidden" name="confirmed" value="1" />
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Review and publish</button>
                    </form>
                  ) : null}
                  <form action={notifyFamilyUpdate}>
                    <input type="hidden" name="update_id" value={selected.id} />
                    <button className="btn btn-sm" type="submit" disabled={selected.status !== "published"}><Icon name="bell" /> Notify families</button>
                  </form>
                  <form action={pinFamilyUpdate}>
                    <input type="hidden" name="update_id" value={selected.id} />
                    <button className="btn btn-sm" type="submit">{meta?.pinned ? "Unpin" : "Pin"}</button>
                  </form>
                  <form action={archiveFamilyUpdate}>
                    <input type="hidden" name="update_id" value={selected.id} />
                    <button className="btn btn-sm" type="submit">{selected.status === "archived" ? "Restore" : "Archive"}</button>
                  </form>
                </div>

                <div className="grid grid-2">
                  <form action={shareFamilyUpdate} className="stack-sm">
                    <input type="hidden" name="update_id" value={selected.id} />
                    <h3 style={{ fontSize: 13, margin: 0 }}>Share with an audience</h3>
                    <Field label="Audience" htmlFor={`share-audience-${selected.id}`}>
                      <select id={`share-audience-${selected.id}`} name="audience" defaultValue={selected.visibility}>
                        {admin ? <option value="school">Whole school</option> : null}
                        <option value="class">One class</option>
                      </select>
                    </Field>
                    <Field label="Class" htmlFor={`share-class-${selected.id}`}>
                      <select id={`share-class-${selected.id}`} name="class_id" defaultValue={meta?.class_id || ""}>
                        <option value="">Choose a class</option>
                        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </Field>
                    <button className="btn btn-sm" type="submit">Update audience</button>
                  </form>

                  <form action={editFamilyUpdate} className="stack-sm">
                    <input type="hidden" name="update_id" value={selected.id} />
                    <h3 style={{ fontSize: 13, margin: 0 }}>Edit update</h3>
                    <Field label="Title" htmlFor={`edit-title-${selected.id}`}><input id={`edit-title-${selected.id}`} name="title" defaultValue={selected.title} maxLength={180} required /></Field>
                    <Field label="Message" htmlFor={`edit-body-${selected.id}`}><textarea id={`edit-body-${selected.id}`} name="body" rows={5} defaultValue={selected.body || ""} maxLength={8000} required /></Field>
                    <div className="form-grid">
                      <Field label="Category" htmlFor={`edit-category-${selected.id}`}>
                        <select id={`edit-category-${selected.id}`} name="category" defaultValue={meta?.category || "General"}>
                          {FAMILY_UPDATE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                        </select>
                      </Field>
                      <Field label="Priority" htmlFor={`edit-priority-${selected.id}`}>
                        <select id={`edit-priority-${selected.id}`} name="priority" defaultValue={meta?.priority || "normal"}>
                          <option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
                        </select>
                      </Field>
                    </div>
                    <label className="check"><input type="checkbox" name="require_ack" defaultChecked={!!meta?.require_ack} /> Ask guardians to acknowledge</label>
                    <button className="btn btn-sm btn-primary" type="submit">Save changes</button>
                  </form>
                </div>

                <div>
                  <div className="row-between small"><strong>Acknowledgement receipts</strong><span>{ackCount}</span></div>
                  <p className="tiny muted" style={{ margin: "4px 0 0" }}>A receipt is written only after a verified guardian reads and acknowledges a published update.</p>
                </div>
              </div>
            ) : null}

            {staff ? <div style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
              <h3 style={{ fontSize: 13, marginBottom: 8 }}>History</h3>
              {history.length ? (
                <div className="list">
                  {history.map((entry) => (
                    <div key={entry.id} className="list-item">
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div><div className="title tiny">{entry.action}</div><div className="sub">{entry.actor_name || "System"} · {timeAgo(entry.created_at)}</div></div>
                    </div>
                  ))}
                </div>
              ) : <p className="small muted" style={{ margin: 0 }}>No activity is recorded for this update yet.</p>}
            </div> : null}
          </div>
        </Card>
      ) : null}

      {staff ? (
        <Card>
          <CardHeader title="Create a family update" subtitle="Save a draft first. A second, confirmed action publishes it. Notifications go only to verified guardians and the class team." />
          <form action={createFamilyUpdate}>
            <div className="card-body stack-sm">
              <div className="form-grid">
                <Field label="Title" htmlFor="family-title" required><input id="family-title" name="title" maxLength={180} required /></Field>
                <Field label="Category" htmlFor="family-category">
                  <select id="family-category" name="category" defaultValue="General">
                    {FAMILY_UPDATE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Message" htmlFor="family-body" required hint="Write the information a family needs. Do not include private details about another student.">
                <textarea id="family-body" name="body" rows={5} maxLength={8000} required />
              </Field>
              <div className="form-grid">
                <Field label="Audience" htmlFor="family-audience">
                  <select id="family-audience" name="audience" defaultValue={admin ? "school" : "class"}>
                    {admin ? <option value="school">Whole school families</option> : null}
                    <option value="class">One class</option>
                  </select>
                </Field>
                <Field label="Class" htmlFor="family-class">
                  <select id="family-class" name="class_id" defaultValue="">
                    <option value="">Choose a class</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="Priority" htmlFor="family-priority">
                  <select id="family-priority" name="priority" defaultValue="normal">
                    <option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
                  </select>
                </Field>
              </div>
              <label className="check"><input type="checkbox" name="require_ack" /> Ask verified guardians to acknowledge</label>
              <button className="btn btn-primary" type="submit"><Icon name="save" /> Save draft</button>
              <p className="tiny muted" style={{ margin: 0 }}>Only authorized staff can create updates. Every create, edit, share, publish, notify and acknowledgement action is audited.</p>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Update library" subtitle={`${rows.length} matching update${rows.length === 1 ? "" : "s"} · pinned first`} />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const item = parseFamilyMeta(row.meta);
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="users" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Link href={`/connect?tab=family${query.toString() ? `&${query.toString()}` : ""}&family_update=${row.id}`} style={{ color: "var(--text)", fontWeight: 600 }}>{row.title}</Link>
                      {item.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                      <Badge tone={familyStatusTone(row.status)}>{row.status}</Badge>
                      <Badge>{item.category || row.subtitle || "General"}</Badge>
                    </div>
                    <div className="sub truncate">{row.body}</div>
                    <div className="tiny muted">
                      {familyAudienceLabel(row.visibility)}{item.class_name ? ` · ${item.class_name}` : ""} · {row.owner_name || "School staff"} · {timeAgo(row.updated_at)}
                    </div>
                  </div>
                  {staff && (row.owner_id === user.id || admin) ? (
                    <form action={pinFamilyUpdate}>
                      <input type="hidden" name="update_id" value={row.id} />
                      <button className="btn btn-sm" type="submit" aria-label={item.pinned ? `Unpin ${row.title}` : `Pin ${row.title}`}>{item.pinned ? "Unpin" : "Pin"}</button>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : <Empty icon="connect" title="No family updates match" message={parent ? "Your school has not published an update for your family yet." : "Create the first family update, or clear the filters."} />}
      </Card>
    </div>
  );
}
