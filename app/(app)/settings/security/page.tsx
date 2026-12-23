import Link from "next/link";
import { requireUser, isSchoolAdmin, sessionReference, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  savePrivacyConsentAction, sharePrivacyControlAction, createPrivacyRequestAction, cancelPrivacyRequestAction,
  notifyPrivacyRequestAction, reviewPrivacyRequestAction, labelSessionAction, revokeSecuritySessionAction,
  reviewSecuritySessionAction, createPermissionRuleAction, editPermissionRuleAction, archivePermissionRuleAction,
  sharePermissionRuleAction, notifyPermissionRuleAction, reviewPermissionRuleAction,
  createGovernancePolicyAction, editGovernancePolicyAction, archiveGovernancePolicyAction,
  shareGovernancePolicyAction, notifyGovernancePolicyAction, reviewGovernancePolicyAction,
} from "@/app/actions/security-privacy";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Security and privacy" };

type RecordRow = {
  id: string; app: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; updated_at: string;
};
type SessionRow = { token: string; created_at: string; expires_at: string; user_agent: string | null; user_id?: string; user_name?: string; user_role?: string };
type AuditRow = { id: string; action: string; actor_id: string | null; target: string | null; meta: string | null; created_at: string; actor_name?: string | null };

function metaOf(value: string | null | undefined): Record<string, unknown> {
  try { return JSON.parse(value || "{}") as Record<string, unknown>; } catch { return {}; }
}
function matches(q: string, ...values: unknown[]): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return values.some((value) => String(value ?? "").toLowerCase().includes(needle));
}
function sharedNames(ids: unknown, users: Array<{ id: string; name: string }>): string {
  if (!Array.isArray(ids) || !ids.length) return "Only you";
  return ids.map((id) => users.find((user) => user.id === id)?.name || String(id)).join(", ");
}

export default async function SecurityPrivacyPage({ searchParams }: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const requestedTab = params.tab || "overview";
  const admin = isSchoolAdmin(user);
  const allowedTabs = new Set(["overview", "privacy", "sessions", "audit", ...(admin ? ["permissions", "governance"] : [])]);
  const tab = allowedTabs.has(requestedTab) ? requestedTab : "overview";
  const q = String(params.q || "").trim().slice(0, 100);

  const schoolUsers = user.school_id
    ? await all<{ id: string; name: string; role: string }>(
      "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' ORDER BY name LIMIT 200",
      user.school_id
    )
    : [];
  const sessions = (await all<SessionRow>(
    "SELECT token, created_at, expires_at, user_agent FROM sessions WHERE user_id = ? ORDER BY created_at DESC",
    user.id
  )).map((session) => ({ ...session, ref: sessionReference(session.token) }));
  const notes = await all<RecordRow>("SELECT * FROM records WHERE app = 'session_note' AND owner_id = ? ORDER BY updated_at DESC", user.id);
  const noteByRef = new Map(notes.map((note) => [note.title, note]));
  const filteredSessions = sessions.filter((session) => {
    const note = noteByRef.get(session.ref);
    const label = String(metaOf(note?.meta).label || "");
    return matches(q, label, session.user_agent, formatDate(session.created_at));
  });

  const consents = await all<RecordRow>("SELECT * FROM records WHERE app = 'privacy_consent' AND owner_id = ? ORDER BY updated_at DESC", user.id);
  const children = user.role === "parent"
    ? await all<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id
       WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name`, user.id
    )
    : [];
  const requests = await all<RecordRow>("SELECT * FROM records WHERE app = 'privacy_request' AND owner_id = ? ORDER BY created_at DESC LIMIT 50", user.id);
  const pendingSchoolRequests = admin && user.school_id
    ? await all<RecordRow>("SELECT * FROM records WHERE app = 'privacy_request' AND school_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 50", user.school_id)
    : [];
  const filteredRequests = requests.filter((request) => matches(q, request.title, request.body, request.status, metaOf(request.meta).request_type));
  const filteredConsents = consents.filter((consent) => matches(q, consent.title, metaOf(consent.meta).child_id));

  const policies = admin && user.school_id
    ? await all<RecordRow>("SELECT * FROM records WHERE app = 'governance_policy' AND school_id = ? ORDER BY updated_at DESC LIMIT 50", user.school_id)
    : [];
  const rules = admin && user.school_id
    ? await all<RecordRow>("SELECT * FROM records WHERE app = 'permission_rule' AND school_id = ? ORDER BY updated_at DESC LIMIT 100", user.school_id)
    : [];
  const filteredRules = rules.filter((rule) => matches(q, rule.title, rule.subtitle, rule.body, rule.status));
  const filteredPolicies = policies.filter((policy) => matches(q, policy.title, policy.subtitle, policy.body, policy.status));
  const schoolSessions = admin && user.school_id
    ? (await all<SessionRow>(
      `SELECT se.token, se.created_at, se.expires_at, se.user_agent, u.id AS user_id, u.name AS user_name, u.role AS user_role
       FROM sessions se JOIN users u ON u.id = se.user_id
       WHERE u.school_id = ? AND se.expires_at > ? ORDER BY se.created_at DESC LIMIT 50`,
      user.school_id, new Date().toISOString()
    )).map((session) => ({ ...session, ref: sessionReference(session.token) }))
    : [];
  const filteredSchoolSessions = schoolSessions.filter((session) =>
    matches(q, session.user_name, session.user_role, session.user_agent, formatDate(session.created_at))
  );
  const audit = admin && user.school_id
    ? await all<AuditRow>(
      `SELECT al.id, al.action, al.actor_id, al.target, al.meta, al.created_at, u.name AS actor_name
       FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND (al.action LIKE 'privacy.%' OR al.action LIKE 'session.%' OR al.action LIKE 'permission.%' OR al.action LIKE 'governance.%')
       ORDER BY al.created_at DESC LIMIT 40`, user.school_id
    )
    : [];
  const pendingOwn = requests.filter((request) => request.status === "pending").length;
  const activePolicies = policies.filter((policy) => policy.status === "active").length;
  const activeRules = rules.filter((rule) => rule.status === "active").length;

  const tabs = [
    { href: "/settings/security", label: "Overview", active: tab === "overview" },
    { href: "/settings/security?tab=privacy", label: "Privacy center", active: tab === "privacy" },
    { href: "/settings/security?tab=sessions", label: "Sessions", active: tab === "sessions" },
    ...(admin ? [
      { href: "/settings/security?tab=permissions", label: "Permission reviews", active: tab === "permissions" },
      { href: "/settings/security?tab=governance", label: "Data governance", active: tab === "governance" },
    ] : []),
    { href: "/settings/security?tab=audit", label: "Security history", active: tab === "audit" },
  ];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Trust center"
        title="Security and privacy"
        subtitle="Manage your privacy choices, account sessions, school permissions and data governance."
        actions={<Link href="/settings" className="btn btn-sm">Account settings</Link>}
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">Security change saved.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <Tabs wrap items={tabs} />

      {tab === "overview" ? (
        <div className="stack">
          <div className="grid grid-3">
            <Stat label="Active sessions" value={sessions.length} hint="This account" icon="shield" tone="blue" />
            <Stat label="Open privacy requests" value={pendingOwn} hint="Waiting for school review" icon="lock" tone={pendingOwn ? "amber" : "green"} />
            <Stat label="Privacy choices" value={consents.length} hint={children.length ? `${children.length} linked students` : "Account holder"} icon="user" />
          </div>
          {admin ? (
            <div className="grid grid-3">
              <Stat label="Active policies" value={activePolicies} hint="School data governance" icon="shield" tone="green" />
              <Stat label="Permission rules" value={activeRules} hint="Active review matrix" icon="lock" tone="blue" />
              <Stat label="Pending requests" value={pendingSchoolRequests.length} hint="School-wide" icon="clock" tone={pendingSchoolRequests.length ? "amber" : "green"} />
            </div>
          ) : null}
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Your privacy and account controls" subtitle="These choices are stored in your school's Supabase database." />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Account</span><strong>{user.name} · {ROLE_LABELS[user.role]}</strong></div>
                <div className="row-between"><span>School</span><span>{user.school_name || "No school"}</span></div>
                <div className="row-between"><span>Consent controls</span><Badge tone={consents.length ? "green" : "amber"}>{consents.length ? "Saved" : "Review needed"}</Badge></div>
                <div className="row-between"><span>Open requests</span><span>{pendingOwn}</span></div>
                <div className="divider" />
                <div className="row wrap" style={{ gap: 6 }}>
                  <Link className="btn btn-sm btn-primary" href="/settings/security?tab=privacy"><Icon name="lock" /> Privacy center</Link>
                  <Link className="btn btn-sm" href="/settings/security?tab=sessions"><Icon name="shield" /> Sessions</Link>
                  <a className="btn btn-sm" href="/api/security/export?type=privacy"><Icon name="download" /> Export my privacy data</a>
                </div>
              </div>
            </Card>
            <Card>
              <CardHeader title="How Schoolink protects records" subtitle="School-scoped access, audited changes and private exports." />
              <div className="card-body stack-sm small">
                <p>Staff see only the school records their role allows. A student record needs a verified guardian link or a legitimate staff role.</p>
                <p>Security changes write an audit entry. Audit entries cannot be edited from the interface.</p>
                <p>Privacy exports are private and use no-store responses. School-wide governance exports need an administrator.</p>
                <div className="credit"><Icon name="sparkles" size={12} /> Schoolink V1 · Made By Anyel Gonzalez</div>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "privacy" ? (
        <div className="stack">
          <Card>
            <CardHeader title="Search privacy records" subtitle="Find a consent record or request by title, type, status or detail." />
            <form method="get" action="/settings/security" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
              <input type="hidden" name="tab" value="privacy" />
              <div style={{ flex: "1 1 240px", minWidth: 0 }}><Field label="Search" htmlFor="privacy-q"><input id="privacy-q" name="q" defaultValue={q} placeholder="Consent, request type or status" style={{ width: "100%" }} /></Field></div>
              <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
              {q ? <Link className="btn" href="/settings/security?tab=privacy" style={{ marginBottom: 13 }}>Clear</Link> : null}
            </form>
          </Card>

          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Privacy choices" subtitle="Choose what your school may use beyond core learning records. Guardian choices apply to a verified linked student." />
              <div className="card-body stack">
                {filteredConsents.map((consent) => {
                  const meta = metaOf(consent.meta);
                  return (
                    <div key={consent.id} className="stack-sm">
                      <div className="row-between wrap"><strong className="small">{consent.title}</strong><Badge tone={consent.status === "active" ? "green" : "default"}>{consent.status}</Badge></div>
                      <form action={savePrivacyConsentAction} className="stack-sm">
                        <input type="hidden" name="consent_id" value={consent.id} />
                        <label className="check"><input type="checkbox" name="analytics" defaultChecked={!!meta.analytics} /> Anonymous learning analytics</label>
                        <label className="check"><input type="checkbox" name="directory" defaultChecked={!!meta.directory} /> School directory listing</label>
                        <label className="check"><input type="checkbox" name="research" defaultChecked={!!meta.research} /> Approved education research</label>
                        <label className="check"><input type="checkbox" name="communications" defaultChecked={!!meta.communications} /> School communications</label>
                        <button className="btn btn-sm btn-primary" type="submit">Save privacy choices</button>
                      </form>
                      <form action={sharePrivacyControlAction} className="row wrap" style={{ alignItems: "flex-end", gap: 6 }}>
                        <input type="hidden" name="consent_id" value={consent.id} />
                        <div style={{ flex: "1 1 180px" }}><Field label="Share with" htmlFor={`share-consent-${consent.id}`}><select id={`share-consent-${consent.id}`} name="target_user_id" defaultValue=""><option value="">Choose staff</option>{schoolUsers.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field></div>
                        <button className="btn btn-sm" type="submit">Share choices</button>
                      </form>
                      <div className="tiny muted">Shared with: {sharedNames(meta.shared_with, schoolUsers)}</div>
                      <div className="divider" />
                    </div>
                  );
                })}
                {children.map((child) => {
                  const existing = consents.find((consent) => metaOf(consent.meta).child_id === child.id);
                  if (existing) return null;
                  return (
                    <form key={child.id} action={savePrivacyConsentAction} className="stack-sm">
                      <input type="hidden" name="child_id" value={child.id} />
                      <strong className="small">Guardian choices for {child.name}</strong>
                      <label className="check"><input type="checkbox" name="analytics" /> Anonymous learning analytics</label>
                      <label className="check"><input type="checkbox" name="directory" /> School directory listing</label>
                      <label className="check"><input type="checkbox" name="research" /> Approved education research</label>
                      <label className="check"><input type="checkbox" name="communications" defaultChecked /> School communications</label>
                      <button className="btn btn-sm btn-primary" type="submit">Save guardian choices</button>
                      <div className="divider" />
                    </form>
                  );
                })}
                {!consents.length && !children.length ? (
                  <form action={savePrivacyConsentAction} className="stack-sm">
                    <strong className="small">Set your privacy choices</strong>
                    <label className="check"><input type="checkbox" name="analytics" /> Anonymous learning analytics</label>
                    <label className="check"><input type="checkbox" name="directory" /> School directory listing</label>
                    <label className="check"><input type="checkbox" name="research" /> Approved education research</label>
                    <label className="check"><input type="checkbox" name="communications" defaultChecked /> School communications</label>
                    <button className="btn btn-sm btn-primary" type="submit">Create privacy choices</button>
                  </form>
                ) : null}
                {q && !filteredConsents.length ? <Empty icon="search" title="No privacy choice matches" message="Try another search." /> : null}
              </div>
            </Card>

            <Card>
              <CardHeader title="Your data rights" subtitle="Ask the school to export, correct, delete or explain your records." />
              <div className="card-body stack-sm">
                <form action={createPrivacyRequestAction} className="stack-sm">
                  <Field label="Request type" htmlFor="request-type" required>
                    <select id="request-type" name="request_type" defaultValue="export">
                      <option value="export">Export a copy</option>
                      <option value="correction">Correct a record</option>
                      <option value="deletion">Delete a record</option>
                      <option value="access">Explain who has access</option>
                    </select>
                  </Field>
                  <Field label="What do you need?" htmlFor="request-details" required><textarea id="request-details" name="details" rows={3} maxLength={4000} required placeholder="Describe the record and the action you request." /></Field>
                  <button className="btn btn-primary" type="submit">Send privacy request</button>
                </form>
                <a className="btn btn-sm" href="/api/security/export?type=privacy"><Icon name="download" /> Download my privacy data</a>
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title="Your privacy requests" subtitle={`${requests.length} requests from this account`} />
            <div className="list">
              {filteredRequests.map((request) => {
                const meta = metaOf(request.meta);
                return (
                  <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="lock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row-between wrap"><span className="title">{request.title}</span><Badge tone={request.status === "approved" ? "green" : request.status === "denied" || request.status === "cancelled" ? "default" : "amber"}>{request.status}</Badge></div>
                      <div className="sub">{request.body}</div>
                      <div className="tiny muted">Created {formatDateTime(request.created_at)} · reviewed by {String(meta.reviewer_name || "school office")} · shared with {sharedNames(meta.shared_with, schoolUsers)}</div>
                      {meta.review_note ? <div className="tiny">Review note: {String(meta.review_note)}</div> : null}
                      {request.status === "pending" ? (
                        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                          <form action={cancelPrivacyRequestAction}><input type="hidden" name="request_id" value={request.id} /><button className="btn btn-sm" type="submit">Cancel request</button></form>
                          <form action={notifyPrivacyRequestAction}><input type="hidden" name="request_id" value={request.id} /><button className="btn btn-sm" type="submit">Notify administrators</button></form>
                          <form action={sharePrivacyControlAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="consent_id" value={request.id} />
                            <select name="target_user_id" defaultValue="" aria-label="Share request with staff"><option value="">Share with staff</option>{schoolUsers.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                            <button className="btn btn-sm" type="submit">Share</button>
                          </form>
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              {!filteredRequests.length ? <div className="card-body small muted">No privacy requests match. Export is still available from this page.</div> : null}
            </div>
          </Card>

          {admin ? (
            <Card>
              <CardHeader title="School privacy request review" subtitle="Decide requests after checking the record and school policy." />
              <div className="list">
                {pendingSchoolRequests.map((request) => {
                  const meta = metaOf(request.meta);
                  return (
                    <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="clock" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{request.title}</div>
                        <div className="sub">{request.body}</div>
                        <div className="tiny muted">Requester {String(meta.requester_name || request.owner_id)} · {String(meta.request_type || request.subtitle || "")} · {formatDateTime(request.created_at)}</div>
                        <form action={reviewPrivacyRequestAction} className="row wrap" style={{ alignItems: "flex-end", gap: 6, marginTop: 6 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <input type="hidden" name="request_type" value={String(meta.request_type || "")} />
                          <div style={{ flex: "1 1 160px" }}><Field label="Decision" htmlFor={`decision-${request.id}`}><select id={`decision-${request.id}`} name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="denied">Deny</option></select></Field></div>
                          <div style={{ flex: "2 1 220px" }}><Field label="Review note" htmlFor={`note-${request.id}`}><input id={`note-${request.id}`} name="review_note" maxLength={1000} /></Field></div>
                          <button className="btn btn-sm btn-primary" type="submit" style={{ marginBottom: 13 }}>Record decision</button>
                        </form>
                      </div>
                    </div>
                  );
                })}
                {!pendingSchoolRequests.length ? <div className="card-body small muted">No pending school privacy requests.</div> : null}
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "sessions" ? (
        <div className="stack">
          <Card>
            <CardHeader title="Search sessions" subtitle="Search by device label, browser string or start date." />
            <form method="get" action="/settings/security" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
              <input type="hidden" name="tab" value="sessions" />
              <div style={{ flex: "1 1 240px", minWidth: 0 }}><Field label="Search" htmlFor="session-q"><input id="session-q" name="q" defaultValue={q} placeholder="Device or browser" style={{ width: "100%" }} /></Field></div>
              <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
              {q ? <Link className="btn" href="/settings/security?tab=sessions" style={{ marginBottom: 13 }}>Clear</Link> : null}
            </form>
          </Card>
          <Card>
            <CardHeader title="Your active sessions" subtitle="Revoke a session you do not recognize. A revoked session cannot be restored." action={<a className="btn btn-sm" href="/api/security/export?type=sessions"><Icon name="download" /> Session CSV</a>} />
            <div className="list">
              {filteredSessions.map((session) => {
                const note = noteByRef.get(session.ref);
                const meta = metaOf(note?.meta);
                return (
                  <div key={session.ref} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="shield" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{String(meta.label || session.user_agent?.slice(0, 56) || "This device")}</div>
                      <div className="sub">Started {formatDate(session.created_at)} · expires {formatDate(session.expires_at)}</div>
                      <div className="tiny muted">Reference {session.ref.slice(0, 12)}… · {meta.review_note ? `School review: ${String(meta.review_note)}` : "No school review note"}</div>
                      <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                        <form action={labelSessionAction} className="row" style={{ gap: 4, alignItems: "flex-end" }}>
                          <input type="hidden" name="session_ref" value={session.ref} />
                          <div><Field label="Device label" htmlFor={`label-${session.ref}`}><input id={`label-${session.ref}`} name="label" defaultValue={String(meta.label || "")} maxLength={80} placeholder="e.g. School laptop" /></Field></div>
                          <button className="btn btn-sm" type="submit" style={{ marginBottom: 13 }}>Save label</button>
                        </form>
                        <form action={revokeSecuritySessionAction}><input type="hidden" name="session_ref" value={session.ref} /><button className="btn btn-sm" type="submit">Revoke session</button></form>
                      </div>
                    </div>
                  </div>
                );
              })}
              {!filteredSessions.length ? <div className="card-body small muted">No sessions match. Sign in again on a device to create a session.</div> : null}
            </div>
          </Card>
          {admin ? (
            <Card>
              <CardHeader title="School session oversight" subtitle="Review active sessions for people in your school. Raw session tokens are never shown." />
              <div className="list">
                {filteredSchoolSessions.map((session) => (
                  <div key={session.ref} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{session.user_name} <span className="tiny muted">· {session.user_role}</span></div>
                      <div className="sub">{session.user_agent?.slice(0, 70) || "Unknown device"} · started {formatDate(session.created_at)}</div>
                      <form action={reviewSecuritySessionAction} className="row wrap" style={{ alignItems: "flex-end", gap: 6, marginTop: 4 }}>
                        <input type="hidden" name="user_id" value={session.user_id} />
                        <input type="hidden" name="session_ref" value={session.ref} />
                        <div style={{ flex: "1 1 240px" }}><Field label="Review note" htmlFor={`review-${session.ref}`}><input id={`review-${session.ref}`} name="review_note" maxLength={1000} placeholder="Reason for the review" /></Field></div>
                        <button className="btn btn-sm" type="submit" style={{ marginBottom: 13 }}>Review session</button>
                      </form>
                    </div>
                  </div>
                ))}
                {!filteredSchoolSessions.length ? <div className="card-body small muted">No active sessions match.</div> : null}
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "permissions" && admin ? (
        <div className="stack">
          <div className="grid grid-2">
            <Card>
              <CardHeader title="Create permission rule" subtitle="Record the intended role boundary. Changes are reviewed and audited; the rule does not grant access by itself." />
              <form action={createPermissionRuleAction} className="card-body">
                <div className="form-grid">
                  <Field label="Role" htmlFor="perm-role" required><select id="perm-role" name="role" defaultValue="teacher">{Object.entries(ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
                  <Field label="Area" htmlFor="perm-area" required><input id="perm-area" name="area" maxLength={80} required placeholder="e.g. Student records" /></Field>
                </div>
                <label className="check"><input type="checkbox" name="can_view" defaultChecked /> Can view</label>
                <label className="check"><input type="checkbox" name="can_edit" /> Can edit</label>
                <label className="check"><input type="checkbox" name="can_manage" /> Can manage settings</label>
                <Field label="Note" htmlFor="perm-note"><textarea id="perm-note" name="note" rows={2} maxLength={1000} /></Field>
                <button className="btn btn-primary" type="submit">Create permission rule</button>
              </form>
            </Card>
            <Card>
              <CardHeader title="Search and export" subtitle="Search the school permission review matrix or download a scoped CSV." />
              <form method="get" action="/settings/security" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
                <input type="hidden" name="tab" value="permissions" />
                <div style={{ flex: "1 1 200px", minWidth: 0 }}><Field label="Search" htmlFor="perm-q"><input id="perm-q" name="q" defaultValue={q} placeholder="Role, area or note" style={{ width: "100%" }} /></Field></div>
                <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
                {q ? <Link className="btn" href="/settings/security?tab=permissions" style={{ marginBottom: 13 }}>Clear</Link> : null}
              </form>
              <div className="card-body"><a className="btn btn-sm" href="/api/security/export?type=permissions"><Icon name="download" /> Permission CSV</a></div>
            </Card>
          </div>
          {filteredRules.map((rule) => {
            const meta = metaOf(rule.meta);
            return (
              <Card key={rule.id}>
                <CardHeader title={`${rule.subtitle || String(meta.role || "")}: ${String(meta.area || "")}`} subtitle={`Status ${rule.status} · updated ${formatDateTime(rule.updated_at)}`} action={<Badge tone={rule.status === "active" ? "green" : "default"}>{rule.status}</Badge>} />
                <div className="card-body stack-sm">
                  <form action={editPermissionRuleAction} className="stack-sm">
                    <input type="hidden" name="rule_id" value={rule.id} />
                    <div className="form-grid">
                      <Field label="Role" htmlFor={`role-${rule.id}`}><select id={`role-${rule.id}`} name="role" defaultValue={String(meta.role || "teacher")}>{Object.entries(ROLE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
                      <Field label="Area" htmlFor={`area-${rule.id}`}><input id={`area-${rule.id}`} name="area" defaultValue={String(meta.area || "")} maxLength={80} /></Field>
                    </div>
                    <label className="check"><input type="checkbox" name="can_view" defaultChecked={!!meta.can_view} /> Can view</label>
                    <label className="check"><input type="checkbox" name="can_edit" defaultChecked={!!meta.can_edit} /> Can edit</label>
                    <label className="check"><input type="checkbox" name="can_manage" defaultChecked={!!meta.can_manage} /> Can manage settings</label>
                    <Field label="Note" htmlFor={`note-${rule.id}`}><textarea id={`note-${rule.id}`} name="note" rows={2} defaultValue={rule.body || ""} /></Field>
                    <button className="btn btn-sm btn-primary" type="submit">Save rule</button>
                  </form>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <form action={archivePermissionRuleAction}><input type="hidden" name="rule_id" value={rule.id} /><button className="btn btn-sm" type="submit">{rule.status === "archived" ? "Restore rule" : "Archive rule"}</button></form>
                    <form action={sharePermissionRuleAction} className="row" style={{ gap: 4 }}>
                      <input type="hidden" name="rule_id" value={rule.id} />
                      <select name="target_user_id" defaultValue="" aria-label="Share rule with staff"><option value="">Choose staff</option>{schoolUsers.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                      <button className="btn btn-sm" type="submit">Share rule</button>
                    </form>
                    <form action={notifyPermissionRuleAction}><input type="hidden" name="rule_id" value={rule.id} /><button className="btn btn-sm" type="submit">Notify staff</button></form>
                    <form action={reviewPermissionRuleAction} className="row" style={{ gap: 4 }}>
                      <input type="hidden" name="rule_id" value={rule.id} />
                      <input name="review_note" placeholder="Review note" maxLength={1000} aria-label="Permission review note" />
                      <button className="btn btn-sm" type="submit">Review rule</button>
                    </form>
                  </div>
                  <div className="tiny muted">Shared with: {sharedNames(meta.shared_with, schoolUsers)}</div>
                  {Array.isArray(meta.reviews) && meta.reviews.length ? <div className="tiny">Latest review: {String((meta.reviews[0] as Record<string, unknown>).note || "")}</div> : null}
                </div>
              </Card>
            );
          })}
          {!filteredRules.length ? <Card><div className="card-body"><Empty icon="lock" title="No permission rules match" message="Create a rule or change the search." /></div></Card> : null}
        </div>
      ) : null}

      {tab === "governance" && admin ? (
        <div className="stack">
          <div className="grid grid-2">
            <Card>
              <CardHeader title="Create data governance policy" subtitle="Set retention, session lifetime, guardian visibility and export approval for your school." />
              <form action={createGovernancePolicyAction} className="card-body">
                <Field label="Policy name" htmlFor="gov-title" required><input id="gov-title" name="title" maxLength={160} required placeholder="e.g. Student records retention" /></Field>
                <div className="form-grid">
                  <Field label="Retention days" htmlFor="gov-retention" hint="0 means keep until a manual review."><input id="gov-retention" name="retention_days" type="number" min={0} max={3650} defaultValue={365} /></Field>
                  <Field label="Session days" htmlFor="gov-session"><input id="gov-session" name="session_days" type="number" min={1} max={365} defaultValue={30} /></Field>
                </div>
                <div className="form-grid">
                  <Field label="Guardian visibility" htmlFor="gov-guardian"><select id="gov-guardian" name="guardian_visibility" defaultValue="grades"><option value="grades">Grades and progress</option><option value="attendance">Attendance and grades</option><option value="full">Full learning record</option><option value="minimal">Minimal summary</option></select></Field>
                  <Field label="Review cadence" htmlFor="gov-cadence"><select id="gov-cadence" name="review_cadence" defaultValue="annual"><option value="quarterly">Quarterly</option><option value="semiannual">Every six months</option><option value="annual">Annual</option></select></Field>
                </div>
                <label className="check"><input type="checkbox" name="export_approval" /> Administrator approval required for school exports</label>
                <Field label="Notes" htmlFor="gov-notes"><textarea id="gov-notes" name="notes" rows={2} maxLength={2000} /></Field>
                <button className="btn btn-primary" type="submit">Create policy</button>
              </form>
            </Card>
            <Card>
              <CardHeader title="Search and export" subtitle="Only administrators can read school-wide governance records." />
              <form method="get" action="/settings/security" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
                <input type="hidden" name="tab" value="governance" />
                <div style={{ flex: "1 1 200px", minWidth: 0 }}><Field label="Search" htmlFor="gov-q"><input id="gov-q" name="q" defaultValue={q} placeholder="Policy name or status" style={{ width: "100%" }} /></Field></div>
                <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
                {q ? <Link className="btn" href="/settings/security?tab=governance" style={{ marginBottom: 13 }}>Clear</Link> : null}
              </form>
              <div className="card-body"><a className="btn btn-sm" href="/api/security/export?type=governance"><Icon name="download" /> Governance CSV</a></div>
            </Card>
          </div>
          {filteredPolicies.map((policy) => {
            const meta = metaOf(policy.meta);
            return (
              <Card key={policy.id}>
                <CardHeader title={policy.title} subtitle={`Retention ${String(meta.retention_days || 0)} days · sessions ${String(meta.session_days || 0)} days · guardians ${String(meta.guardian_visibility || "grades")}`} action={<Badge tone={policy.status === "active" ? "green" : policy.status === "reviewed" ? "blue" : "default"}>{policy.status}</Badge>} />
                <div className="card-body stack-sm">
                  <form action={editGovernancePolicyAction} className="stack-sm">
                    <input type="hidden" name="policy_id" value={policy.id} />
                    <div className="form-grid">
                      <Field label="Policy name" htmlFor={`title-${policy.id}`}><input id={`title-${policy.id}`} name="title" defaultValue={policy.title} maxLength={160} /></Field>
                      <Field label="Status" htmlFor={`status-${policy.id}`}><select id={`status-${policy.id}`} name="status" defaultValue={policy.status === "reviewed" ? "active" : policy.status}><option value="active">Active</option><option value="paused">Paused</option><option value="archived">Archived</option></select></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Retention days" htmlFor={`retention-${policy.id}`}><input id={`retention-${policy.id}`} name="retention_days" type="number" min={0} max={3650} defaultValue={Number(meta.retention_days || 365)} /></Field>
                      <Field label="Session days" htmlFor={`session-${policy.id}`}><input id={`session-${policy.id}`} name="session_days" type="number" min={1} max={365} defaultValue={Number(meta.session_days || 30)} /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Guardian visibility" htmlFor={`guardian-${policy.id}`}><select id={`guardian-${policy.id}`} name="guardian_visibility" defaultValue={String(meta.guardian_visibility || "grades")}><option value="grades">Grades and progress</option><option value="attendance">Attendance and grades</option><option value="full">Full learning record</option><option value="minimal">Minimal summary</option></select></Field>
                      <Field label="Review cadence" htmlFor={`cadence-${policy.id}`}><select id={`cadence-${policy.id}`} name="review_cadence" defaultValue={String(meta.review_cadence || "annual")}><option value="quarterly">Quarterly</option><option value="semiannual">Every six months</option><option value="annual">Annual</option></select></Field>
                    </div>
                    <label className="check"><input type="checkbox" name="export_approval" defaultChecked={!!meta.export_approval} /> Administrator approval required for school exports</label>
                    <Field label="Notes" htmlFor={`notes-${policy.id}`}><textarea id={`notes-${policy.id}`} name="notes" rows={2} defaultValue={policy.body || ""} /></Field>
                    <button className="btn btn-sm btn-primary" type="submit">Save policy</button>
                  </form>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <form action={archiveGovernancePolicyAction}><input type="hidden" name="policy_id" value={policy.id} /><button className="btn btn-sm" type="submit">{policy.status === "archived" ? "Restore policy" : "Archive policy"}</button></form>
                    <form action={shareGovernancePolicyAction} className="row" style={{ gap: 4 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <select name="target_user_id" defaultValue="" aria-label="Share policy with staff"><option value="">Choose staff</option>{schoolUsers.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select>
                      <button className="btn btn-sm" type="submit">Share policy</button>
                    </form>
                    <form action={notifyGovernancePolicyAction}><input type="hidden" name="policy_id" value={policy.id} /><button className="btn btn-sm" type="submit">Notify staff</button></form>
                    <form action={reviewGovernancePolicyAction} className="row" style={{ gap: 4 }}>
                      <input type="hidden" name="policy_id" value={policy.id} />
                      <input name="review_note" placeholder="Review note" maxLength={1000} aria-label="Governance review note" />
                      <button className="btn btn-sm" type="submit">Review policy</button>
                    </form>
                  </div>
                  <div className="tiny muted">Shared with: {sharedNames(meta.shared_with, schoolUsers)} · export approval {meta.export_approval ? "required" : "not required"}</div>
                  {Array.isArray(meta.reviews) && meta.reviews.length ? <div className="tiny">Latest review: {String((meta.reviews[0] as Record<string, unknown>).note || "")}</div> : null}
                </div>
              </Card>
            );
          })}
          {!filteredPolicies.length ? <Card><div className="card-body"><Empty icon="shield" title="No governance policy matches" message="Create a policy or change the search." /></div></Card> : null}
        </div>
      ) : null}

      {tab === "audit" ? (
        <Card>
          <CardHeader title="Security history" subtitle={admin ? "Recently audited privacy, session, permission and governance changes in your school." : "Privacy and session actions for your account."} action={admin ? <Link className="btn btn-sm" href="/admin/audit">Full audit history</Link> : null} />
          {admin ? (
            <div className="list">
              {audit.map((event) => (
                <div key={event.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="clock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{event.action}</div>
                    <div className="sub">{event.actor_name || "System"} · {event.target || "—"} · {formatDateTime(event.created_at)}</div>
                  </div>
                  <Badge tone="blue">Audited</Badge>
                </div>
              ))}
              {!audit.length ? <div className="card-body small muted">No security audit entries yet.</div> : null}
            </div>
          ) : (
            <div className="list">
              {requests.map((request) => (
                <div key={request.id} className="list-item">
                  <div className="list-icon"><Icon name="lock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}><div className="title">{request.title}</div><div className="sub">{request.status} · {formatDateTime(request.updated_at)}</div></div>
                  <Badge tone={request.status === "approved" ? "green" : request.status === "pending" ? "amber" : "default"}>{request.status}</Badge>
                </div>
              ))}
              {consents.map((consent) => (
                <div key={consent.id} className="list-item">
                  <div className="list-icon"><Icon name="shield" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}><div className="title">{consent.title}</div><div className="sub">Consent saved {formatDateTime(consent.updated_at)}</div></div>
                  <Badge tone="green">Stored</Badge>
                </div>
              ))}
              {!requests.length && !consents.length ? <div className="card-body small muted">No privacy history yet.</div> : null}
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
