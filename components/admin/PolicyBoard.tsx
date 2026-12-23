import type { SessionUser } from "@/lib/auth";
import { isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { acknowledgePolicy, createPolicy, setPolicyStatus, updatePolicy } from "@/app/actions/admin";
import { notifyPolicyAction, organizePolicyAction, sharePolicyAction } from "@/app/actions/admin-wave12";
import { Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";

type PolicyRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
};
type AckRow = { record_id: string; user_id: string; data: string | null };
type VersionRow = { id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; created_at: string };
type StaffRow = { id: string; name: string; role: string };

const AUDIENCE_LABEL: Record<string, string> = {
  all: "Everyone in the school",
  staff: "Staff",
  students: "Students",
  parents: "Parents and guardians",
};

function metaOf(value: string | null): { version: number; effective_date: string } {
  try {
    const parsed = JSON.parse(value || "{}");
    return {
      version: Math.max(1, Number(parsed.version) || 1),
      effective_date: typeof parsed.effective_date === "string" ? parsed.effective_date : "",
    };
  } catch {
    return { version: 1, effective_date: "" };
  }
}

function ackVersion(value: string | null): string {
  try {
    const parsed = JSON.parse(value || "{}");
    return String(parsed.version || "");
  } catch {
    return "";
  }
}

function statusTone(status: string): "green" | "amber" | "default" {
  return status === "published" ? "green" : status === "draft" ? "amber" : "default";
}

export async function PolicyBoard({ user, admin, q = "" }: { user: SessionUser; admin: boolean; q?: string }) {
  const schoolId = user.school_id || "";
  const audience = user.role === "student" ? "students" : user.role === "parent" ? "parents" : "staff";
  const policies = admin
    ? await all<PolicyRow>(
      `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app = 'policy'
       ORDER BY CASE r.status WHEN 'published' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, r.updated_at DESC`,
      schoolId
    )
    : await all<PolicyRow>(
      `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app = 'policy' AND r.status = 'published' AND r.visibility IN (?, 'all')
       ORDER BY r.updated_at DESC`,
      schoolId, audience
    );

  const search = q.trim().toLowerCase();
  const visible = search
    ? policies.filter((policy) => [policy.title, policy.subtitle, policy.body, policy.status, policy.owner_name].some((value) => String(value || "").toLowerCase().includes(search)))
    : policies;
  const ids = visible.map((p) => p.id);
  const history = ids.length
    ? await all<{ id: string; action: string; target: string | null; created_at: string }>(
      `SELECT id, action, target, created_at FROM audit_logs WHERE school_id = ? AND target IN (${ids.map(() => "?").join(",")}) ORDER BY created_at DESC LIMIT 120`,
      schoolId, ...ids
    )
    : [];
  const acks = ids.length
    ? await all<AckRow>(
      `SELECT record_id, user_id, data FROM record_responses WHERE record_id IN (${ids.map(() => "?").join(",")})`,
      ...ids
    )
    : [];
  const staff = admin && user.school_id
    ? await all<StaffRow>(
      `SELECT id, name, role FROM users
       WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent')
       ORDER BY name`,
      user.school_id
    )
    : [];
  const staffIds = new Set(staff.map((s) => s.id));
  const versions = admin && ids.length
    ? await all<VersionRow>(
      `SELECT id, title, subtitle, body, meta, created_at FROM records
       WHERE school_id = ? AND app = 'policy_version' AND (meta::jsonb ->> 'policy_id') IN (${ids.map(() => "?").join(",")})
       ORDER BY created_at DESC`,
      schoolId, ...ids
    )
    : [];

  const currentAcks = (policy: PolicyRow) => {
    const version = String(metaOf(policy.meta).version);
    const people = acks.filter((a) => a.record_id === policy.id && ackVersion(a.data) === version);
    return admin ? people.filter((a) => staffIds.has(a.user_id)) : people;
  };
  const myAck = (policy: PolicyRow) => acks.find((a) => a.record_id === policy.id && a.user_id === user.id && ackVersion(a.data) === String(metaOf(policy.meta).version));
  const policyVersions = (policy: PolicyRow) => versions.filter((v) => {
    try { return JSON.parse(v.meta || "{}").policy_id === policy.id; } catch { return false; }
  });

  return (
    <div className="stack">
      {admin ? (
        <Card>
          <CardHeader title="Publish a school policy" subtitle="Publish to a selected audience. Staff acknowledgements are tracked by version." />
          <form action={createPolicy}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Policy title" htmlFor="policy-title" required><input id="policy-title" name="title" required placeholder="e.g. Acceptable use of technology" /></Field>
                <Field label="Audience" htmlFor="policy-audience"><select id="policy-audience" name="audience" defaultValue="staff" aria-label="Policy audience"><option value="all">Everyone</option><option value="staff">Staff</option><option value="students">Students</option><option value="parents">Parents and guardians</option></select></Field>
              </div>
              <Field label="Short summary" htmlFor="policy-summary"><input id="policy-summary" name="summary" maxLength={500} placeholder="One sentence shown in notifications" /></Field>
              <Field label="Policy text" htmlFor="policy-body" required><textarea id="policy-body" name="body" rows={7} required placeholder="Write the policy in clear language." /></Field>
              <div className="form-grid">
                <Field label="Effective date" htmlFor="policy-effective"><input id="policy-effective" name="effective_date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} /></Field>
                <Field label="Initial status" htmlFor="policy-status"><select id="policy-status" name="status" defaultValue="draft"><option value="draft">Draft — administrators only</option><option value="published">Published to audience</option></select></Field>
              </div>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save policy</button>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Find a policy" subtitle="Search the title, summary, text, status or owner. Results keep the same audience rules." action={admin ? <a className="btn btn-sm" href="/api/admin/governance/export?kind=policy"><Icon name="download" /> CSV</a> : undefined} />
        <form method="get" action="/admin" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
          <input type="hidden" name="tab" value="policies" />
          <div style={{ flex: "1 1 260px" }}><Field label="Search policies" htmlFor="policy-q"><input id="policy-q" name="q" defaultValue={q} placeholder="Title, text or status" /></Field></div>
          <button className="btn" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
          {q ? <a className="btn" href="/admin?tab=policies" style={{ marginBottom: 13 }}>Clear</a> : null}
        </form>
      </Card>

      {visible.length ? visible.map((policy) => {
        const meta = metaOf(policy.meta);
        const acked = currentAcks(policy);
        const acknowledged = myAck(policy);
        const outstanding = admin ? staff.filter((s) => !acked.some((a) => a.user_id === s.id)) : [];
        const versionRows = policyVersions(policy);
        const needsStaffAck = ["staff", "all"].includes(policy.visibility);
        return (
          <Card key={policy.id}>
            <CardHeader
              title={<span className="row wrap" style={{ gap: 8 }}>{policy.title}<Badge tone={statusTone(policy.status)}>{policy.status}</Badge><Badge tone="blue">v{meta.version}</Badge></span>}
              subtitle={`${AUDIENCE_LABEL[policy.visibility] || policy.visibility} · effective ${formatDate(meta.effective_date || policy.created_at)} · updated ${formatDateTime(policy.updated_at)}`}
              action={admin ? (
                <div className="row wrap" style={{ gap: 6 }}>
                  {policy.status === "published"
                    ? <form action={setPolicyStatus}><input type="hidden" name="policy_id" value={policy.id} /><input type="hidden" name="status" value="archived" /><button className="btn btn-sm" type="submit">Archive</button></form>
                    : <form action={setPolicyStatus}><input type="hidden" name="policy_id" value={policy.id} /><input type="hidden" name="status" value="published" /><button className="btn btn-sm btn-primary" type="submit">Publish</button></form>}
                </div>
              ) : needsStaffAck && isStaff(user) ? (
                acknowledged ? <Badge tone="green"><Icon name="check" size={11} /> Acknowledged</Badge> : <Badge tone="amber">Acknowledgement needed</Badge>
              ) : undefined}
            />
            <div className="card-body stack-sm">
              {policy.subtitle ? <p className="small" style={{ margin: 0, fontWeight: 600 }}>{policy.subtitle}</p> : null}
              <div className="small" style={{ whiteSpace: "pre-line", lineHeight: 1.7 }}>{policy.body || "No policy text."}</div>

              {needsStaffAck ? (
                <div className="row-between wrap" style={{ borderTop: "1px solid var(--line)", paddingTop: 10, gap: 8 }}>
                  {admin ? (
                    <div className="small">
                      <strong>{acked.length} of {staff.length} staff acknowledged v{meta.version}.</strong>
                      {outstanding.length ? <div className="tiny muted">Not yet: {outstanding.slice(0, 8).map((s) => s.name).join(", ")}{outstanding.length > 8 ? ` +${outstanding.length - 8} more` : ""}</div> : <div className="tiny muted">All active staff acknowledged this version.</div>}
                    </div>
                  ) : <span className="tiny muted">Acknowledged by {acked.length} staff member{acked.length === 1 ? "" : "s"}.</span>}
                  {isStaff(user) && !acknowledged ? (
                    <form action={acknowledgePolicy}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Acknowledge v{meta.version}</button>
                    </form>
                  ) : null}
                </div>
              ) : <p className="tiny muted" style={{ margin: 0 }}>Staff acknowledgement is not required for this audience.</p>}

              {admin ? (
                <>
                  <details>
                    <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit policy</summary>
                    <form action={updatePolicy} className="stack-sm" style={{ marginTop: 10 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <div className="form-grid">
                        <Field label="Title" htmlFor={`policy-title-${policy.id}`} required><input id={`policy-title-${policy.id}`} name="title" defaultValue={policy.title} required /></Field>
                        <Field label="Audience" htmlFor={`policy-audience-${policy.id}`}><select id={`policy-audience-${policy.id}`} name="audience" defaultValue={policy.visibility}><option value="all">Everyone</option><option value="staff">Staff</option><option value="students">Students</option><option value="parents">Parents and guardians</option></select></Field>
                      </div>
                      <Field label="Summary" htmlFor={`policy-summary-${policy.id}`}><input id={`policy-summary-${policy.id}`} name="summary" defaultValue={policy.subtitle || ""} maxLength={500} /></Field>
                      <Field label="Policy text" htmlFor={`policy-body-${policy.id}`}><textarea id={`policy-body-${policy.id}`} name="body" rows={8} defaultValue={policy.body || ""} /></Field>
                      <Field label="Effective date" htmlFor={`policy-effective-${policy.id}`}><input id={`policy-effective-${policy.id}`} name="effective_date" type="date" defaultValue={meta.effective_date} /></Field>
                      <button className="btn btn-sm btn-primary" type="submit">Save new version</button>
                    </form>
                  </details>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <form action={organizePolicyAction} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <select name="mode" aria-label="Organize policy" defaultValue="pin"><option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option></select>
                      <button className="btn btn-sm" type="submit">Organize</button>
                    </form>
                    <form action={notifyPolicyAction} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <input name="message" placeholder="Notification note" maxLength={500} aria-label="Policy notification note" />
                      <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify audience</button>
                    </form>
                  </div>
                  <details>
                    <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share / change audience</summary>
                    <form action={sharePolicyAction} className="stack-sm" style={{ marginTop: 10 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <Field label="Audience" htmlFor={`policy-share-${policy.id}`}>
                        <select id={`policy-share-${policy.id}`} name="audience" defaultValue={policy.visibility}><option value="all">Everyone</option><option value="staff">Staff</option><option value="students">Students</option><option value="parents">Parents and guardians</option></select>
                      </Field>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="share" /> Save audience</button>
                    </form>
                  </details>
                  <details>
                    <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Activity history ({history.filter((entry) => entry.target === policy.id).length})</summary>
                    <div className="stack-sm" style={{ marginTop: 8 }}>
                      {history.filter((entry) => entry.target === policy.id).slice(0, 10).map((entry) => (
                        <div key={entry.id} className="tiny muted"><Badge tone="blue">{entry.action}</Badge> · {formatDateTime(entry.created_at)}</div>
                      ))}
                    </div>
                  </details>
                  {versionRows.length ? (
                    <details>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Version history ({versionRows.length})</summary>
                      <div className="stack-sm" style={{ marginTop: 8 }}>
                        {versionRows.map((v) => {
                          const vm = metaOf(v.meta);
                          return (
                            <div key={v.id} className="small" style={{ borderLeft: "2px solid var(--line)", paddingLeft: 10 }}>
                              <strong>v{vm.version}</strong> · {formatDateTime(v.created_at)} · {v.title}
                              <div className="tiny muted" style={{ whiteSpace: "pre-line", maxHeight: 120, overflow: "auto" }}>{v.body}</div>
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  ) : null}
                </>
              ) : null}
            </div>
          </Card>
        );
      }) : (
        <Card><Empty icon="shield" title="No published policies for your audience" message={admin ? "Create the first school policy above." : "Your school has not published a policy for you yet."} /></Card>
      )}
    </div>
  );
}

