import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  archiveCustomizeRecord, notifyCustomizeRecord, organizeCustomizeRecord,
  reviewCustomizeRecord, saveCustomizeRecord, shareCustomizeRecord,
} from "@/app/actions/customize-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/utils";
import {
  CUSTOMIZE_KINDS, CUSTOMIZE_KIND_KEYS, parseCustomizeMeta, type CustomizeKind, type CustomizeRecordView,
} from "@/lib/customize-wave13";

export const metadata = { title: "Customization record" };

type AuditRow = { id: string; action: string; actor_name: string | null; created_at: string; meta: string | null };

export default async function CustomizeRecordPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || user.role === "parent" || user.role === "student") redirect("/dashboard");
  const { id } = await params;
  const flags = await searchParams;
  const schoolId = user.school_id || "";
  const rec = await one<CustomizeRecordView & { school_id: string | null; app: string }>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.school_id = ?`,
    id, schoolId
  );
  if (!rec || !CUSTOMIZE_KIND_KEYS.includes(rec.app as CustomizeKind)) notFound();
  const kind = rec.app as CustomizeKind;
  const config = CUSTOMIZE_KINDS[kind];
  const meta = parseCustomizeMeta(rec.meta);
  const staff = await all<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    schoolId
  );
  const history = await all<AuditRow>(
    `SELECT a.id, a.action, a.created_at, a.meta, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? AND a.action LIKE 'customize.wave13.%' ORDER BY a.created_at DESC LIMIT 25`,
    rec.id
  );
  const admin = isSchoolAdmin(user);
  const canWrite = admin || rec.owner_id === user.id;

  return (
    <div className="fade-in">
      <PageHeader
        title={rec.title}
        subtitle={`${config.label} · owned by ${rec.owner_name || "a staff member"} · updated ${formatDate(rec.updated_at)}`}
        actions={<Link className="btn" href={`/customize/management?tab=${kind}`}>Back to {config.label}</Link>}
      />
      {flags.saved ? <Alert tone="success">Saved. The change is stored and audited.</Alert> : null}
      {flags.error ? <Alert tone="danger">{flags.error}</Alert> : null}

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <Card>
          <CardHeader
            title="Record"
            subtitle={rec.subtitle || "No summary"}
            action={<Badge tone={rec.status === "approved" ? "green" : rec.status === "changes_requested" ? "red" : "amber"}>{rec.status.replace("_", " ")}</Badge>}
          />
          <div className="card-body stack">
            <p>{rec.body || "No details yet."}</p>
            <dl className="stack" style={{ fontSize: 13 }}>
              <div><strong>Scope:</strong> {rec.visibility.replace("_", " ")}</div>
              <div><strong>Audience:</strong> {meta.audience || "school"}</div>
              <div><strong>Labels:</strong> {meta.labels?.length ? meta.labels.join(", ") : "none"}</div>
              <div><strong>Shares:</strong> {meta.shared_with?.length || 0}</div>
              <div><strong>Version:</strong> {meta.version || 1}</div>
              <div><strong>Review:</strong> {meta.review?.status || "not reviewed"}{meta.review?.note ? ` — ${meta.review.note}` : ""}</div>
            </dl>
          </div>
        </Card>

        <div className="stack">
          {canWrite ? (
            <Card>
              <CardHeader title="Edit record" subtitle="Every save writes a new version and an audit entry." />
              <form action={saveCustomizeRecord} className="card-body grid">
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="id" value={rec.id} />
                <Field label="Title" required><input className="input" name="title" defaultValue={rec.title} required maxLength={160} /></Field>
                <Field label="Summary"><input className="input" name="summary" defaultValue={rec.subtitle || ""} maxLength={300} /></Field>
                <Field label="Details"><textarea className="input" name="body" defaultValue={rec.body || ""} rows={4} maxLength={4000} /></Field>
                <Field label="Audience"><input className="input" name="audience" defaultValue={meta.audience || "school"} maxLength={80} /></Field>
                <Field label="Visibility">
                  <select className="input" name="visibility" defaultValue={rec.visibility}>
                    <option value="private">Only me</option>
                    <option value="school">My school</option>
                    <option value="inter_school">Partner schools</option>
                    <option value="public">Public catalogue</option>
                  </select>
                </Field>
                <button className="btn btn-primary" type="submit">Save changes</button>
              </form>
            </Card>
          ) : <Alert tone="info">Only the owner or a school administrator can edit this record.</Alert>}

          <Card>
            <CardHeader title="Organize" subtitle="Pin the record and add searchable labels." />
            <form action={organizeCustomizeRecord} className="card-body grid">
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="id" value={rec.id} />
              <Field label="Labels" hint="Comma separated, for example: template, science, new teachers.">
                <input className="input" name="labels" defaultValue={(meta.labels || []).join(", ")} maxLength={200} />
              </Field>
              <label className="row" style={{ gap: 8 }}>
                <input type="checkbox" name="pinned" defaultChecked={!!meta.pinned} /> Pin this record
              </label>
              <button className="btn" type="submit">Save organization</button>
            </form>
          </Card>

          <Card>
            <CardHeader title="Share and notify" subtitle="Sharing notifies the chosen staff member in the app." />
            <div className="card-body stack">
              <form action={shareCustomizeRecord} className="grid">
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="id" value={rec.id} />
                <Field label="Share with">
                  <select className="input" name="recipient_id" required>
                    <option value="">Choose a staff member</option>
                    {staff.filter((member) => member.id !== user.id).map((member) => (
                      <option key={member.id} value={member.id}>{member.name} ({member.role.replace("_", " ")})</option>
                    ))}
                  </select>
                </Field>
                <button className="btn" type="submit">Share record</button>
              </form>
              <form action={notifyCustomizeRecord} className="grid">
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="id" value={rec.id} />
                <Field label="Notify" hint="Leave the recipient empty to notify all teaching and administrative staff.">
                  <select className="input" name="recipient_id" defaultValue="">
                    <option value="">All staff</option>
                    {staff.filter((member) => member.id !== user.id).map((member) => (
                      <option key={member.id} value={member.id}>{member.name}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Message"><input className="input" name="note" maxLength={300} placeholder="Short update for the recipient" /></Field>
                <button className="btn" type="submit">Send notification</button>
              </form>
            </div>
          </Card>

          {admin ? (
            <Card>
              <CardHeader title="Review decision" subtitle="Approval or a change request is stored with the reviewer name." />
              <form action={reviewCustomizeRecord} className="card-body grid">
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="id" value={rec.id} />
                <Field label="Decision">
                  <select className="input" name="review_status" defaultValue="approved">
                    <option value="approved">Approve</option>
                    <option value="changes_requested">Request changes</option>
                  </select>
                </Field>
                <Field label="Note"><input className="input" name="review_note" maxLength={300} defaultValue={meta.review?.note || ""} /></Field>
                <button className="btn btn-primary" type="submit">Save review</button>
              </form>
            </Card>
          ) : null}

          {canWrite ? (
            <form action={archiveCustomizeRecord}>
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="id" value={rec.id} />
              <button className="btn btn-ghost" type="submit">Archive record</button>
            </form>
          ) : null}
        </div>
      </div>

      <Card>
        <CardHeader title="History" subtitle="Audit entries for this record, newest first." />
        <div className="card-body">
          {history.length === 0 ? <Empty title="No history yet" message="Actions on this record will appear here." /> : (
            <table className="table">
              <thead><tr><th>Action</th><th>Actor</th><th>When</th></tr></thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.id}>
                    <td>{row.action.replace("customize.wave13.", "")}</td>
                    <td>{row.actor_name || "System"}</td>
                    <td>{formatDate(row.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </div>
  );
}
