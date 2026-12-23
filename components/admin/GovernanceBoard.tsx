import Link from "next/link";
import type { SessionUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, Empty, Field, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";
import {
  createGovernanceAction,
  notifyGovernanceAction,
  organizeGovernanceAction,
  reviewGovernanceAction,
  shareGovernanceAction,
  updateGovernanceAction,
} from "@/app/actions/admin-wave12";
import {
  GOVERNANCE_KINDS,
  GOVERNANCE_ORDER,
  governanceKind,
  parseObject,
  type GovernanceField,
  type GovernanceKind,
} from "@/lib/admin-tools";

type Row = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  visibility: string; meta: string | null; owner_id: string; owner_name: string;
  created_at: string; updated_at: string; shared_count: number;
};
type Staff = { id: string; name: string; role: string };
type AuditRow = { id: string; action: string; target: string | null; created_at: string; actor_name: string | null };
type HistoryRow = { id: string; action: string; target: string | null; meta: string | null; created_at: string; actor_name: string | null };

function statusTone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (["approved", "active", "resolved"].includes(status)) return "green";
  if (["draft", "open", "in_review", "changes_requested"].includes(status)) return "amber";
  if (["archived", "inactive"].includes(status)) return "default";
  return "blue";
}

function renderField(field: GovernanceField, index: string, options: { staff: Staff[]; audits: AuditRow[] }) {
  const id = `${field.name}-${index}`;
  if (field.type === "textarea") {
    return (
      <div className="field" key={field.name}>
        <label className="label" htmlFor={id}>{field.label}{field.required ? " *" : ""}</label>
        <textarea id={id} name={field.name} rows={field.rows || 4} required={field.required} placeholder={field.placeholder} />
      </div>
    );
  }
  if (field.type === "select") {
    return (
      <Field key={field.name} label={field.label} htmlFor={id}>
        <select id={id} name={field.name} defaultValue={field.options?.[0]?.value}>
          {(field.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </Field>
    );
  }
  if (field.type === "user") {
    return (
      <Field key={field.name} label={field.label} htmlFor={id}>
        <select id={id} name={field.name} required={field.required} defaultValue="">
          <option value="">Choose a staff member</option>
          {options.staff.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}
        </select>
      </Field>
    );
  }
  if (field.type === "audit") {
    return (
      <Field key={field.name} label={field.label} htmlFor={id}>
        <select id={id} name={field.name} required={field.required} defaultValue="">
          <option value="">Choose an audit entry</option>
          {options.audits.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.action} · {entry.target || "no target"} · {formatDateTime(entry.created_at)}</option>
          ))}
        </select>
      </Field>
    );
  }
  return (
    <Field key={field.name} label={field.label} htmlFor={id}>
      <input id={id} name={field.name} required={field.required} placeholder={field.placeholder} maxLength={field.name === "title" ? 180 : 400} />
    </Field>
  );
}

export async function GovernanceBoard({
  user,
  params,
}: {
  user: SessionUser;
  params: { kind?: string; q?: string; saved?: string; error?: string };
}) {
  const kind: GovernanceKind = governanceKind(params.kind);
  const config = GOVERNANCE_KINDS[kind];
  const schoolId = user.school_id || "";
  const q = (params.q || "").trim().toLowerCase();

  const rows = await all<Row>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.owner_id, r.created_at, r.updated_at,
            u.name AS owner_name,
            COALESCE((SELECT COUNT(*)::int FROM users x WHERE x.school_id = r.school_id AND x.status = 'active'
              AND ((r.meta::jsonb ->> 'shared_all') = 'true' OR x.id IN (
                SELECT jsonb_array_elements_text(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb))
              ))), 0) AS shared_count
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ?
     ORDER BY (r.meta::jsonb ->> 'pinned') DESC NULLS LAST, r.updated_at DESC LIMIT 100`,
    config.app, schoolId
  );
  const filtered = q
    ? rows.filter((row) => [row.title, row.subtitle, row.body, row.owner_name, row.status].some((value) => String(value || "").toLowerCase().includes(q)))
    : rows;

  const ids = filtered.map((row) => row.id);
  const history = ids.length
    ? await all<HistoryRow>(
      `SELECT a.id, a.action, a.target, a.meta, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.target IN (${ids.map(() => "?").join(",")})
       ORDER BY a.created_at DESC LIMIT 200`,
      schoolId, ...ids
    )
    : [];

  const staff = await all<Staff>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
     AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
    schoolId
  );
  const audits = kind === "audit_review"
    ? await all<AuditRow>(
      `SELECT a.id, a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action NOT LIKE 'admin.audit_review.%'
       ORDER BY a.created_at DESC LIMIT 40`,
      schoolId
    )
    : [];

  const pinned = rows.filter((row) => parseObject(row.meta).pinned === true).length;
  const approved = rows.filter((row) => row.status === "approved").length;
  const shared = rows.filter((row) => row.visibility === "school").length;

  return (
    <div className="stack">
      {params.saved ? <Alert tone="success">Saved: {String(params.saved).replace(/_/g, " ")}.</Alert> : null}
      {params.error ? <Alert tone="danger">{params.error}</Alert> : null}

      <div className="grid grid-4">
        <Stat label="Records" value={rows.length} hint={config.label} icon="shield" tone="blue" />
        <Stat label="Pinned" value={pinned} hint="Organized for quick access" icon="star" />
        <Stat label="Approved" value={approved} hint="Completed reviews" icon="check" tone="green" />
        <Stat label="Shared" value={shared} hint="Visible to selected staff" icon="connect" tone="purple" />
      </div>

      <Card>
        <CardHeader title="Administration library" subtitle={config.description} action={
          config.reportable ? <a className="btn btn-sm" href={`/api/admin/governance/export?kind=${kind}`}><Icon name="download" /> CSV</a> : undefined
        } />
        <div className="card-body">
          <div className="row wrap" style={{ gap: 6 }}>
            {GOVERNANCE_ORDER.map((key) => (
              <Link key={key} className={`btn btn-sm${key === kind ? " btn-primary" : ""}`} href={`/admin?tab=governance&kind=${key}`}>
                {GOVERNANCE_KINDS[key].label}
              </Link>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title={`Create ${config.singular}`} subtitle="Every record is school-scoped and audited. Server checks run on every save." />
        <form action={createGovernanceAction}>
          <div className="card-body stack-sm">
            <input type="hidden" name="kind" value={kind} />
            <div className="form-grid">
              {config.fields.slice(0, 3).map((field, index) => renderField(field, `new-${index}`, { staff, audits }))}
            </div>
            {config.fields.slice(3).map((field, index) => renderField(field, `new-${index + 3}`, { staff, audits }))}
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create {config.singular}</button>
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader title={`${config.label} (${filtered.length})`} subtitle={q ? `Search: ${q}` : "Search, organize, share, notify and review."} />
        <form method="get" action="/admin" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
          <input type="hidden" name="tab" value="governance" />
          <input type="hidden" name="kind" value={kind} />
          <div style={{ flex: "1 1 260px" }}><Field label="Search" htmlFor="gov-q"><input id="gov-q" name="q" defaultValue={q} placeholder="Title, owner, status or details" /></Field></div>
          <button className="btn" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
          {q ? <Link className="btn" href={`/admin?tab=governance&kind=${kind}`} style={{ marginBottom: 13 }}>Clear</Link> : null}
        </form>
      </Card>

      {filtered.length ? filtered.map((row) => {
        const meta = parseObject(row.meta);
        const sharedWith = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
        const review = meta.review && typeof meta.review === "object" ? meta.review as Record<string, unknown> : null;
        const rowHistory = history.filter((entry) => entry.target === row.id);
        return (
          <Card key={row.id}>
            <CardHeader
              title={<span className="row wrap" style={{ gap: 8 }}>{row.title}<Badge tone={statusTone(row.status)}>{row.status.replace(/_/g, " ")}</Badge>{meta.pinned === true ? <Badge tone="purple">Pinned</Badge> : null}{row.visibility === "school" ? <Badge tone="blue">Shared</Badge> : null}</span>}
              subtitle={`${row.subtitle || config.singular} · ${row.owner_name} · updated ${timeAgo(row.updated_at)}`}
            />
            <div className="card-body stack-sm">
              {row.body ? <p className="small" style={{ whiteSpace: "pre-line" }}>{row.body}</p> : null}
              <div className="tiny muted">
                Shared with {Number(row.shared_count || 0)} active staff.
                {review ? <> Review: <strong>{String(review.status || "").replace(/_/g, " ")}</strong>{review.note ? ` — ${String(review.note)}` : ""}</> : " Not reviewed yet."}
              </div>

              <details>
                <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit {config.singular}</summary>
                <form action={updateGovernanceAction} className="stack-sm" style={{ marginTop: 10 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={row.id} />
                  {config.fields.map((field, index) => renderField(field, `${row.id}-${index}`, { staff, audits }))}
                  <button className="btn btn-sm btn-primary" type="submit">Save changes</button>
                </form>
              </details>

              <div className="row wrap" style={{ gap: 8 }}>
                <form action={organizeGovernanceAction} className="row" style={{ gap: 6 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={row.id} />
                  <select name="mode" aria-label="Organization action" defaultValue="pin">
                    <option value="pin">Pin</option>
                    <option value="unpin">Unpin</option>
                    <option value="archive">Archive</option>
                    <option value="restore">Restore</option>
                  </select>
                  <button className="btn btn-sm" type="submit">Organize</button>
                </form>
                <form action={notifyGovernanceAction} className="row" style={{ gap: 6 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={row.id} />
                  <input name="message" placeholder="Notification note" maxLength={500} aria-label="Notification note" />
                  <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button>
                </form>
              </div>

              <details>
                <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share with staff</summary>
                <form action={shareGovernanceAction} className="stack-sm" style={{ marginTop: 10 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={row.id} />
                  <Field label="Audience" htmlFor={`share-audience-${row.id}`}>
                    <select id={`share-audience-${row.id}`} name="audience" defaultValue="staff">
                      <option value="staff">Selected staff</option>
                      <option value="school_staff">All school staff</option>
                    </select>
                  </Field>
                  <Field label="Staff" htmlFor={`share-staff-${row.id}`}>
                    <select id={`share-staff-${row.id}`} name="staff_ids" defaultValue="">
                      <option value="">Choose staff (optional for all staff)</option>
                      {staff.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}
                    </select>
                  </Field>
                  <Field label="Message" htmlFor={`share-message-${row.id}`}><input id={`share-message-${row.id}`} name="message" maxLength={500} placeholder="Why are you sharing this?" /></Field>
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="send" /> Share</button>
                  {sharedWith.length ? <span className="tiny muted">{sharedWith.length} named staff already have access.</span> : null}
                </form>
              </details>

              <details>
                <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Review</summary>
                <form action={reviewGovernanceAction} className="stack-sm" style={{ marginTop: 10 }}>
                  <input type="hidden" name="kind" value={kind} />
                  <input type="hidden" name="id" value={row.id} />
                  <Field label="Decision" htmlFor={`review-decision-${row.id}`}>
                    <select id={`review-decision-${row.id}`} name="decision" defaultValue="approved">
                      <option value="approved">Approve</option>
                      <option value="changes_requested">Request changes</option>
                    </select>
                  </Field>
                  <Field label="Review note" htmlFor={`review-note-${row.id}`}><textarea id={`review-note-${row.id}`} name="note" rows={3} required maxLength={2000} /></Field>
                  <button className="btn btn-sm btn-primary" type="submit">Save review</button>
                </form>
              </details>

              <details>
                <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>History ({rowHistory.length})</summary>
                <div className="stack-sm" style={{ marginTop: 8 }}>
                  {rowHistory.length ? rowHistory.slice(0, 12).map((entry) => (
                    <div key={entry.id} className="tiny muted">
                      <Badge tone="blue">{entry.action}</Badge> {entry.actor_name || "System"} · {formatDateTime(entry.created_at)}
                    </div>
                  )) : <span className="tiny muted">No history yet.</span>}
                </div>
              </details>
            </div>
          </Card>
        );
      }) : (
        <Card><Empty icon="shield" title={`No ${config.label.toLowerCase()} yet`} message={`Create the first ${config.singular} with the form above.`} /></Card>
      )}

      <Card>
        <CardHeader title="Coverage" subtitle="Stored policy and reviewed records. Nothing here changes runtime permissions by itself." />
        <div className="card-body">
          <Progress value={rows.length ? Math.round((approved / rows.length) * 100) : 0} label={`${approved} of ${rows.length} approved`} />
        </div>
      </Card>
    </div>
  );
}
