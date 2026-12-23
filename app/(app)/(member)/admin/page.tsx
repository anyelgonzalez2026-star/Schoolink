import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { storageUsed } from "@/lib/queries";
import {
  changeUserRole, createInvite, decideVerificationRequest, resetUserPassword,
  revokeInvite, revokeParentLink, setUserStatus, updateSchoolSettings, verifyParentLink,
} from "@/app/actions/admin";
import { resetStore } from "./reset-store";
import { reviewSchoolRequestAction } from "@/app/actions/onboarding";
import { addSupportReply, approveParentLink, rejectParentLink, setSupportTicketStatus, updateSchoolLocation } from "@/app/actions/admin-extra";
import { PolicyBoard } from "@/components/admin/PolicyBoard";
import { RequestBoard } from "@/components/admin/RequestBoard";
import { SchoolResourceBoard } from "@/components/admin/SchoolResourceBoard";
import { GovernanceBoard } from "@/components/admin/GovernanceBoard";
import { Icon } from "@/components/icons";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat, TableWrap, Tabs } from "@/components/ui";
import { formatDate, formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Administration" };

const ASSIGNABLE = ["student", "teacher", "parent", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"];

type AdminUser = {
  id: string; name: string; email: string; role: string; status: string; avatar_color: string;
  grade_level: string | null; subjects: string | null; created_at: string; verified_at: string | null;
};

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; role?: string; reset?: string; invited?: string; saved?: string; error?: string; acked?: string; rstatus?: string; decided?: string; a_action?: string; a_actor?: string; a_target?: string; a_from?: string; a_to?: string; resource?: string; rq?: string; rcategory?: string; created?: string; updated?: string; organized?: string; shared?: string; reviewed?: string; notified?: string; replied?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = params.tab || "overview";
  const adminView = isSchoolAdmin(user);
  if (!user.school_id || (!adminView && (!["policies", "operations", "resources"].includes(tab) || (tab === "operations" && !isStaff(user))))) redirect("/dashboard");

  if (!adminView && tab === "resources") {
    return (
      <div className="fade-in">
        <PageHeader
          eyebrow="School resources"
          title="Resources"
          subtitle={`${user.school_name || "Your school"} · Published resources shared with your role.`}
          actions={<Link href="/dashboard" className="btn btn-sm">Dashboard</Link>}
        />
        <SchoolResourceBoard user={user} params={params} />
      </div>
    );
  }

  if (!adminView) {
    return (
      <div className="fade-in">
        <PageHeader
          eyebrow="School operations"
          title="Policies and requests"
          subtitle={`${user.school_name || "Your school"} · Read published policies and follow your operations requests.`}
          actions={<Link href="/dashboard" className="btn btn-sm">Dashboard</Link>}
        />
        {params.acked ? <div className="mb-2"><Alert tone="success">Policy acknowledged for the current version.</Alert></div> : null}
        {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "created" ? "Request submitted." : params.saved === "decided" ? "Request decision saved." : "Saved."}</Alert></div> : null}
        {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
        <Tabs wrap items={[
          { href: "/admin?tab=policies", label: "Policies", active: tab === "policies" },
          { href: "/admin?tab=operations", label: "My requests", active: tab === "operations" },
        ]} />
        {tab === "policies" ? <PolicyBoard user={user} admin={false} /> : <RequestBoard user={user} admin={false} />}
      </div>
    );
  }
  const school = await one<{ id: string; name: string; city: string | null; country: string | null; timezone: string; grade_scale: string; storage_limit_mb: number; primary_color: string; invite_code: string; created_at: string }>(
    "SELECT * FROM schools WHERE id = ?", user.school_id
  );
  if (!school) redirect("/dashboard");

  const counts = (await one<{ students: number; staff: number; parents: number; classes: number; requests: number; pending_links: number }>(
    `SELECT
       (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'student' AND status = 'active') AS students,
       (SELECT COUNT(*) FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active') AS staff,
       (SELECT COUNT(*) FROM users WHERE school_id = ? AND role = 'parent' AND status = 'active') AS parents,
       (SELECT COUNT(*) FROM classes WHERE school_id = ? AND archived = 0) AS classes,
       (SELECT COUNT(*) FROM verification_requests WHERE school_id = ? AND status = 'pending') AS requests,
       (SELECT COUNT(*) FROM parent_links pl JOIN users p ON p.id = pl.parent_id WHERE p.school_id = ? AND pl.status = 'pending') AS pending_links`,
    user.school_id, user.school_id, user.school_id, user.school_id, user.school_id, user.school_id
  )) ?? { students: 0, staff: 0, parents: 0, classes: 0, requests: 0, pending_links: 0 };
  // Only the overview and settings tabs show storage; skip the extra queries on other tabs.
  const usedMb = tab === "overview" || tab === "settings" ? Math.round((await storageUsed(user.school_id)) / 1024 / 1024) : 0;
  const ops = (await one<{ policies: number; open_requests: number }>(
    `SELECT
       (SELECT COUNT(*) FROM records WHERE school_id = ? AND app = 'policy' AND status = 'published') AS policies,
       (SELECT COUNT(*) FROM records WHERE school_id = ? AND app = 'school_request' AND status = 'open') AS open_requests`,
    user.school_id, user.school_id
  )) ?? { policies: 0, open_requests: 0 };

  const requests = await all<{ id: string; type: string; payload: string | null; created_at: string; user_id: string; name: string; email: string; role: string; avatar_color: string; school_id: string | null; school_name: string | null }>(
    `SELECT vr.id, vr.type, vr.payload, vr.created_at, vr.school_id, u.id AS user_id, u.name, u.email, u.role, u.avatar_color, s.name AS school_name
     FROM verification_requests vr JOIN users u ON u.id = vr.user_id LEFT JOIN schools s ON s.id = vr.school_id
     WHERE vr.status = 'pending' AND (
       vr.school_id = ?
       OR (vr.type = 'school_membership'
         AND EXISTS (
           SELECT 1 FROM school_requests sr
           WHERE sr.reviewed_by = ? AND sr.created_school_id = vr.school_id AND sr.status = 'approved' AND sr.type = 'add'
         )
         AND NOT EXISTS (
           SELECT 1 FROM users ux
           WHERE ux.school_id = vr.school_id AND ux.membership_status = 'verified' AND ux.status = 'active' AND ux.role IN ('admin','principal')
         ))
     ) ORDER BY vr.created_at`, user.school_id, user.id, user.id
  );
  // Reviewable directory requests: never the reviewer's own request, and a correction for a
  // directory entry linked to a school with verified administrators is shown only to those administrators.
  const schoolRequestFilter = `r.status = 'pending' AND r.user_id <> ? AND (r.type = 'add' OR NOT EXISTS (
    SELECT 1 FROM schools sx WHERE sx.directory_id = r.directory_id AND sx.id <> ?
      AND EXISTS (SELECT 1 FROM users ux WHERE ux.school_id = sx.id AND ux.membership_status = 'verified' AND ux.status = 'active' AND ux.role IN ('admin','principal'))
  ))`;
  const schoolRequestCount = (await one<{ c: number }>(
    `SELECT COUNT(*)::int AS c FROM school_requests r WHERE ${schoolRequestFilter}`, user.id, user.school_id
  ))?.c ?? 0;
  const schoolRequests = tab === "school-requests"
    ? await all<{ id: string; type: string; directory_id: string | null; school_name: string; country: string | null; region: string | null; city: string | null; school_type: string | null; levels: string | null; website: string | null; note: string | null; created_at: string; user_id: string; requester_name: string; requester_email: string }>(
      `SELECT r.id, r.type, r.directory_id, r.school_name, r.country, r.region, r.city, r.school_type, r.levels,
              r.website, r.note, r.created_at, r.user_id, u.name AS requester_name, u.email AS requester_email
       FROM school_requests r JOIN users u ON u.id = r.user_id
       WHERE ${schoolRequestFilter} ORDER BY r.created_at LIMIT 100`, user.id, user.school_id
    )
    : [];
  const showsVerifications = tab === "overview" || tab === "requests";
  const pendingLinks = showsVerifications
    ? await all<{ id: string; status: string; created_at: string; parent_id: string; parent_name: string; parent_email: string; student_id: string; student_name: string }>(
      `SELECT pl.id, pl.status, pl.created_at, p.id AS parent_id, p.name AS parent_name, p.email AS parent_email,
              s.id AS student_id, s.name AS student_name
       FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
       WHERE p.school_id = ? AND pl.status = 'pending' ORDER BY pl.created_at`, user.school_id
    )
    : [];
  const verifiedLinks = tab === "requests"
    ? await all<{ id: string; created_at: string; parent_id: string; parent_name: string; student_name: string }>(
      `SELECT pl.id, pl.created_at, p.id AS parent_id, p.name AS parent_name, s.name AS student_name
       FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
       WHERE p.school_id = ? AND pl.status = 'verified' ORDER BY p.name LIMIT 25`, user.school_id
    )
    : [];

  const q = (params.q || "").trim().toLowerCase();
  const roleFilter = params.role || "";
  // Load tab-specific lists only for the tab that renders them. Each database query is one
  // outbound subrequest on Cloudflare Workers, where a single invocation has a fixed limit.
  const members = tab === "members"
    ? await all<AdminUser>(
      `SELECT id, name, email, role, status, avatar_color, grade_level, subjects, created_at, verified_at
       FROM users WHERE school_id = ?
         AND (? = '' OR role = ?)
         AND (? = '' OR lower(name) LIKE ? OR lower(email) LIKE ?)
       ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, role, name LIMIT 150`,
      user.school_id, roleFilter, roleFilter, q, `%${q}%`, `%${q}%`
    )
    : [];
  const parents = tab === "requests"
    ? await all<{ id: string; name: string; email: string; status: string }>(
      "SELECT id, name, email, status FROM users WHERE school_id = ? AND role = 'parent' ORDER BY name", user.school_id
    )
    : [];
  const invites = tab === "invites"
    ? await all<{ id: string; email: string | null; role: string; code: string; used_at: string | null; created_at: string }>(
      "SELECT id, email, role, code, used_at, created_at FROM invites WHERE school_id = ? ORDER BY created_at DESC", user.school_id
    )
    : [];
  const auditAction = (params.a_action || "").trim();
  const auditActor = (params.a_actor || "").trim();
  const auditTarget = (params.a_target || "").trim();
  const auditFrom = (params.a_from || "").trim();
  const auditTo = (params.a_to || "").trim();
  const auditWhere = ["al.school_id = ?"];
  const auditArgs: unknown[] = [user.school_id];
  if (auditAction) { auditWhere.push("lower(al.action) LIKE ?"); auditArgs.push(`%${auditAction.toLowerCase()}%`); }
  if (auditActor) { auditWhere.push("(lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ?)"); auditArgs.push(`%${auditActor.toLowerCase()}%`, `%${auditActor.toLowerCase()}%`); }
  if (auditTarget) { auditWhere.push("lower(coalesce(al.target, '')) LIKE ?"); auditArgs.push(`%${auditTarget.toLowerCase()}%`); }
  if (auditFrom) { auditWhere.push("al.created_at >= ?"); auditArgs.push(`${auditFrom}T00:00:00.000Z`); }
  if (auditTo) { auditWhere.push("al.created_at <= ?"); auditArgs.push(`${auditTo}T23:59:59.999Z`); }
  const auditRows = tab === "audit" || tab === "overview"
    ? await all<{ id: string; action: string; target: string; meta: string | null; created_at: string; actor_name: string | null; actor_role: string | null }>(
      `SELECT al.id, al.action, al.target, al.meta, al.created_at, u.name AS actor_name, u.role AS actor_role
       FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE ${auditWhere.join(" AND ")} ORDER BY al.created_at DESC LIMIT 250`, ...auditArgs
    )
    : [];
  const profileHistory = tab === "settings"
    ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
      `SELECT al.id, al.action, al.created_at, u.name AS actor_name FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND (al.action LIKE 'school.%' OR al.action LIKE 'parent_link.%' OR al.action LIKE 'admin.family_report')
       ORDER BY al.created_at DESC LIMIT 12`,
      user.school_id
    )
    : [];
  const auditQuery = new URLSearchParams();
  if (auditAction) auditQuery.set("action", auditAction);
  if (auditActor) auditQuery.set("actor", auditActor);
  if (auditTarget) auditQuery.set("target", auditTarget);
  if (auditFrom) auditQuery.set("from", auditFrom);
  if (auditTo) auditQuery.set("to", auditTo);

  type SupportTicket = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string; owner_id: string; requester_name: string; requester_email: string; reply_count: number };
  type SupportReply = { id: string; title: string; body: string | null; subtitle: string | null; created_at: string; owner_name: string | null };
  const supportTickets = tab === "support"
    ? await all<SupportTicket>(
      `SELECT t.id, t.title, t.subtitle, t.body, t.status, t.meta, t.created_at, t.owner_id,
         u.name AS requester_name, u.email AS requester_email,
         (SELECT COUNT(*) FROM records r WHERE r.app = 'support_reply' AND r.title = t.id) AS reply_count
       FROM records t JOIN users u ON u.id = t.owner_id
       WHERE t.app = 'support_ticket' AND t.school_id = ?
       ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, t.created_at DESC
       LIMIT 80`,
      user.school_id
    )
    : [];
  const supportReplies = supportTickets.length
    ? await all<SupportReply>(
      `SELECT r.id, r.title, r.body, r.subtitle, r.created_at, u.name AS owner_name
       FROM records r LEFT JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'support_reply' AND r.school_id = ? AND r.title IN (${supportTickets.map(() => "?").join(",")})
       ORDER BY r.created_at`,
      user.school_id, ...supportTickets.map((ticket) => ticket.id)
    )
    : [];
  const supportRepliesByTicket = new Map<string, SupportReply[]>();
  for (const reply of supportReplies) {
    const list = supportRepliesByTicket.get(reply.title) || [];
    list.push(reply);
    supportRepliesByTicket.set(reply.title, list);
  }

  const resetKey = params.reset || "";
  const resetEntry = resetKey ? resetStore.get(resetKey) : undefined;
  const resetValid = resetEntry && Date.now() - resetEntry.createdAt < 10 * 60 * 1000;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School operations"
        title="Administration"
        subtitle={`${school.name} · ${school.city || "School"} · ${counts.students} students, ${counts.staff} staff.`}
        actions={<Link href="/reports" className="btn btn-sm"><Icon name="reports" /> School reports</Link>}
      />
      {params.invited ? <div className="mb-2"><Alert tone="success">Invite created. Copy the code and send it through your approved school channel.</Alert></div> : null}
      {params.decided && tab === "school-requests" ? <div className="mb-2"><Alert tone="success">School request {params.decided}.</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "link" ? "Family link decision saved." : params.saved === "location" ? "School location saved." : params.saved === "status" ? "Support ticket status saved." : tab === "policies" ? "Policy saved." : tab === "operations" ? "Operations request saved." : "School settings saved."}</Alert></div> : null}
      {params.replied ? <div className="mb-2"><Alert tone="success">Support reply sent to the requester.</Alert></div> : null}
      {params.acked ? <div className="mb-2"><Alert tone="success">Policy acknowledged for the current version.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {resetValid && resetEntry ? (
        <div className="mb-2">
          <Alert tone="warn" title="One-time temporary password">
            <div className="small">Give this password to <strong>{resetEntry.name}</strong> through your approved secure channel. It is shown once and never stored in clear text.</div>
            <div className="row" style={{ marginTop: 8 }}>
              <code className="mono" style={{ fontSize: 17, background: "var(--surface)", border: "1px solid var(--line)", padding: "5px 10px", borderRadius: 7 }}>{resetEntry.password}</code>
              <span className="tiny muted">Expires in 10 minutes · all existing sessions ended</span>
            </div>
          </Alert>
        </div>
      ) : null}

      <Tabs wrap items={[
        { href: "/admin", label: "Overview", active: tab === "overview" },
        { href: "/admin?tab=requests", label: "Verifications", active: tab === "requests", count: requests.length + counts.pending_links },
        { href: "/admin?tab=members", label: "People", active: tab === "members" },
        { href: "/admin?tab=school-requests", label: "School requests", active: tab === "school-requests", count: schoolRequestCount },
        { href: "/admin?tab=invites", label: "Invites", active: tab === "invites" },
        { href: "/admin?tab=policies", label: "Policies", active: tab === "policies", count: ops.policies },
        { href: "/admin?tab=operations", label: "Operations", active: tab === "operations", count: ops.open_requests },
        { href: "/admin?tab=resources", label: "Resources", active: tab === "resources" },
        { href: "/admin?tab=support", label: "Help desk", active: tab === "support" },
        { href: "/admin?tab=settings", label: "School settings", active: tab === "settings" },
        { href: "/admin?tab=audit", label: "Audit log", active: tab === "audit" },
        { href: "/admin?tab=governance", label: "Governance", active: tab === "governance" },
      ]} />

      {tab === "overview" ? (
        <div className="stack">
          <div className="grid grid-4">
            <Stat label="Students" value={counts.students} hint="Active accounts" icon="users" />
            <Stat label="Staff" value={counts.staff} hint="Active staff" icon="directory" tone="green" />
            <Stat label="Families" value={counts.parents} hint="Verified parent accounts" icon="users" tone="purple" />
            <Stat label="Needs review" value={counts.requests + pendingLinks.length} hint="Membership and family links" icon="shield" tone={counts.requests + pendingLinks.length ? "amber" : "blue"} />
          </div>
          <div className="grid grid-4">
            <Stat label="Published policies" value={ops.policies} hint="Visible to their audience" icon="shield" tone="blue" />
            <Stat label="Open requests" value={ops.open_requests} hint="Awaiting an administrative decision" icon="planner" tone={ops.open_requests ? "amber" : "green"} />
            <Stat label="Pending verifications" value={counts.requests + pendingLinks.length} hint="Identity and family links" icon="checkCircle" tone={counts.requests + pendingLinks.length ? "amber" : "green"} />
            <Stat label="Storage used" value={`${usedMb} MB`} hint={`of ${school.storage_limit_mb} MB`} icon="drive" tone="purple" />
          </div>
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Pending verifications" subtitle="Entering a school name never grants access. Each request is checked here." action={<Link href="/admin?tab=requests" className="btn btn-sm">Review all</Link>} />
              <div className="list">
                {requests.slice(0, 4).map((r) => (
                  <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                    <Avatar name={r.name} color={r.avatar_color} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{r.name} <span className="muted tiny">· {r.email}</span></div>
                      <div className="sub">{r.type === "school_membership" ? `${ROLE_LABELS[r.role] || r.role} membership` : "Family link"} · requested {timeAgo(r.created_at)}</div>
                    </div>
                    <form action={decideVerificationRequest} className="row" style={{ gap: 5 }}>
                      <input type="hidden" name="request_id" value={r.id} />
                      <button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button>
                      <button className="btn btn-sm" name="decision" value="rejected" type="submit">Reject</button>
                    </form>
                  </div>
                ))}
                {pendingLinks.slice(0, 2).map((l) => (
                  <div key={l.id} className="list-item" style={{ alignItems: "center" }}>
                    <Avatar name={l.parent_name} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{l.parent_name} → {l.student_name}</div>
                      <div className="sub">Pending family link · requested {timeAgo(l.created_at)}</div>
                    </div>
                    <Link href="/admin?tab=requests" className="btn btn-sm">Review</Link>
                  </div>
                ))}
                {!requests.length && !pendingLinks.length ? <Empty icon="checkCircle" title="No pending verifications" message="New membership and family-link requests appear here." /> : null}
              </div>
            </Card>
            <div className="stack">
              <Card>
                <CardHeader title="School storage" subtitle="School-managed allocation" />
                <div className="card-body">
                  <div className="row-between mb-1"><strong>{usedMb} MB used</strong><span className="small muted">of {school.storage_limit_mb} MB</span></div>
                  <Progress value={(usedMb / school.storage_limit_mb) * 100} />
                  <div className="row-between small muted mt-1"><span>{counts.classes} active classes</span><Link href="/admin?tab=settings">Manage</Link></div>
                </div>
              </Card>
              <Card>
                <CardHeader title="School profile" />
                <div className="card-body stack-sm small">
                  <div className="row-between"><span>School</span><strong>{school.name}</strong></div>
                  <div className="row-between"><span>Time zone</span><span>{school.timezone}</span></div>
                  <div className="row-between"><span>Grading scale</span><span>{school.grade_scale}</span></div>
                  <div className="row-between"><span>School created</span><span>{formatDate(school.created_at)}</span></div>
                </div>
              </Card>
              <Card>
                <div className="card-body">
                  <div className="row" style={{ gap: 10 }}>
                    <div className="stat-icon green"><Icon name="shield" /></div>
                    <div>
                      <strong className="small">School-isolated data</strong>
                      <p className="tiny muted" style={{ margin: "2px 0 0" }}>Every action on this page checks your school and role before it changes a record.</p>
                    </div>
                  </div>
                </div>
              </Card>
            </div>
          </div>
          <Card>
            <CardHeader title="Recent administrative activity" action={<Link href="/admin?tab=audit" className="btn btn-sm btn-ghost">Full log</Link>} />
            <TableWrap>
              <table className="data">
                <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th></tr></thead>
                <tbody>
                  {auditRows.slice(0, 6).map((a) => (
                    <tr key={a.id}><td className="small">{formatDateTime(a.created_at)}</td><td>{a.actor_name || "System"} <span className="tiny muted">{a.actor_role ? `· ${ROLE_LABELS[a.actor_role] || a.actor_role}` : ""}</span></td><td><Badge tone="blue">{a.action}</Badge></td><td className="tiny mono">{a.target}</td></tr>
                  ))}
                  {!auditRows.length ? <tr><td colSpan={4}><span className="small muted">No audit entries yet.</span></td></tr> : null}
                </tbody>
              </table>
            </TableWrap>
          </Card>
        </div>
      ) : null}

      {tab === "requests" ? (
        <div className="stack">
          <Card>
            <CardHeader title="Membership requests" subtitle="Approve only after you have confirmed the person's identity and school role." />
            <div className="list">
              {requests.map((r) => {
                let payload: Record<string, unknown> = {};
                try { payload = r.payload ? JSON.parse(r.payload) : {}; } catch {}
                return (
                  <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                    <Avatar name={r.name} color={r.avatar_color} size="lg" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{r.name}</div>
                      <div className="sub">{r.email} · requested {ROLE_LABELS[r.role] || r.role}</div>
                      <div className="tiny muted">Requested {timeAgo(r.created_at)}{payload.invite_attempted ? " · used an invite code that did not match" : ""}</div>
                      {r.school_id && r.school_id !== user.school_id ? <div className="tiny"><Badge tone="amber">Newly added school</Badge> {r.school_name || r.school_id}</div> : null}
                    </div>
                    <form action={decideVerificationRequest} className="row" style={{ gap: 6 }}>
                      <input type="hidden" name="request_id" value={r.id} />
                      <button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button>
                      <button className="btn btn-sm" name="decision" value="rejected" type="submit">Reject</button>
                    </form>
                  </div>
                );
              })}
              {!requests.length ? <Empty icon="checkCircle" title="No membership requests" message="All school membership requests are decided." /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Family link verification" subtitle="A parent may only see protected student information after this link is verified." />
            <div className="list">
              {pendingLinks.map((l) => (
                <div key={l.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="users" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{l.parent_name} → {l.student_name}</div>
                    <div className="sub">{l.parent_email} · requested {timeAgo(l.created_at)}</div>
                  </div>
                  <div className="row wrap" style={{ gap: 5 }}>
                    <form action={approveParentLink}>
                      <input type="hidden" name="link_id" value={l.id} />
                      <button className="btn btn-sm btn-primary" type="submit">Approve</button>
                    </form>
                    <form action={rejectParentLink}>
                      <input type="hidden" name="link_id" value={l.id} />
                      <button className="btn btn-sm" type="submit">Reject</button>
                    </form>
                  </div>
                </div>
              ))}
              {!pendingLinks.length ? <Empty icon="checkCircle" title="No pending family links" message="New parent-child link requests appear here." /> : null}
            </div>
            <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
              <h3 style={{ fontSize: 13, marginBottom: 8 }}>Verify a family link manually</h3>
              <form action={verifyParentLink} className="row wrap" style={{ alignItems: "flex-end" }}>
                <div style={{ flex: "1 1 220px" }}><Field label="Parent or guardian" htmlFor="parent_id"><select id="parent_id" name="parent_id" required defaultValue=""><option value="" disabled>Choose parent</option>{parents.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.email}</option>)}</select></Field></div>
                <div style={{ flex: "1 1 220px" }}><Field label="Student's school email" htmlFor="student_email"><input id="student_email" name="student_email" type="email" placeholder="student@school.edu" required /></Field></div>
                <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}>Verify link</button>
              </form>
              <p className="tiny muted">Ask the parent and student to confirm the relationship through a school-approved channel before you verify.</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Verified family links" subtitle={`${verifiedLinks.length} shown`} />
            <div className="list">
              {verifiedLinks.map((l) => (
                <div key={l.id} className="list-item" style={{ alignItems: "center" }}>
                  <Avatar name={l.parent_name} size="sm" />
                  <div style={{ flex: 1 }}><div className="title">{l.parent_name} → {l.student_name}</div><div className="sub">Verified {formatDate(l.created_at)}</div></div>
                  <form action={revokeParentLink}><input type="hidden" name="link_id" value={l.id} /><button className="btn btn-sm" type="submit">Revoke</button></form>
                </div>
              ))}
              {!verifiedLinks.length ? <p className="small muted" style={{ padding: 16 }}>No verified family links yet.</p> : null}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "school-requests" ? (
        <div className="stack">
          <Card>
            <CardHeader title="School registration and correction requests" subtitle="Review new schools and listing corrections submitted by the Schoolink community. Approval adds the school to the directory; membership still follows the school's own approval." />
            <div className="list">
              {schoolRequests.map((r) => (
                <div key={r.id} className="list-item" style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                  <div className="list-icon"><Icon name="school" /></div>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <strong>{r.school_name}</strong>
                      <Badge tone={r.type === "correction" ? "amber" : "blue"}>{r.type === "correction" ? "Correction" : "New school"}</Badge>
                    </div>
                    <div className="sub">{[r.city, r.region, r.country, r.school_type].filter(Boolean).join(" · ") || "Location not given"}</div>
                    {r.levels ? <div className="tiny muted">Levels: {r.levels}{r.website ? ` · ${r.website}` : ""}</div> : null}
                    {r.note ? <div className="small" style={{ marginTop: 4 }}>{r.note}</div> : null}
                    <div className="tiny muted">Submitted by {r.requester_name} ({r.requester_email}) · {timeAgo(r.created_at)}</div>
                  </div>
                  <form action={reviewSchoolRequestAction} className="stack-sm" style={{ minWidth: 190, flex: "0 1 230px" }}>
                    <input type="hidden" name="request_id" value={r.id} />
                    <label htmlFor={`review-note-${r.id}`} className="sr-only">Review note</label>
                    <input id={`review-note-${r.id}`} name="review_note" placeholder="Review note (optional)" />
                    <div className="row" style={{ gap: 5 }}>
                      <button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button>
                      <button className="btn btn-sm" name="decision" value="rejected" type="submit">Reject</button>
                    </div>
                  </form>
                </div>
              ))}
              {!schoolRequests.length ? <Empty icon="school" title="No school requests" message="New school and correction requests will appear here for review." /> : null}
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "members" ? (
        <Card>
          <CardHeader title="People" subtitle={`${members.length} accounts shown`} action={<div className="row wrap" style={{ gap: 6 }}><a className="btn btn-sm" href="/api/admin/parent/export?type=parents"><Icon name="download" /> Parent accounts CSV</a><a className="btn btn-sm" href="/api/admin/parent/export?type=links"><Icon name="download" /> Family links CSV</a></div>} />
          <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
            <form action="/admin" method="get" className="row wrap">
              <input type="hidden" name="tab" value="members" />
              <input name="q" defaultValue={params.q || ""} placeholder="Search name or email" aria-label="Search people" style={{ maxWidth: 300 }} />
              <select name="role" defaultValue={roleFilter} aria-label="Filter by role" style={{ maxWidth: 190 }}>
                <option value="">All roles</option>
                {ASSIGNABLE.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
              <button className="btn" type="submit"><Icon name="search" /> Search</button>
              <span className="spacer" />
              <Link href="/admin?tab=invites" className="btn btn-sm"><Icon name="plus" /> Invite staff</Link>
            </form>
          </div>
          <TableWrap>
            <table className="data">
              <thead><tr><th>Person</th><th>Role</th><th>Status</th><th>Joined</th><th>Reset password</th><th>Account</th></tr></thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <div className="avatar-name">
                        <Avatar name={m.name} color={m.avatar_color} size="sm" />
                        <div><strong>{m.name}</strong><span>{m.email}</span></div>
                      </div>
                    </td>
                    <td>
                      {m.id === user.id ? <Badge tone="blue">{ROLE_LABELS[m.role]} (you)</Badge> : (
                        <form action={changeUserRole} className="row" style={{ gap: 4 }}>
                          <input type="hidden" name="user_id" value={m.id} />
                          <select name="role" defaultValue={m.role} aria-label={`Role for ${m.name}`} style={{ width: 150, padding: "5px 7px", fontSize: 11.5 }}>
                            {ASSIGNABLE.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                          </select>
                          <button className="btn btn-sm" type="submit" title="Save role">Save</button>
                        </form>
                      )}
                    </td>
                    <td><Badge tone={m.status === "active" ? "green" : m.status === "pending" ? "amber" : "red"}>{m.status}</Badge></td>
                    <td className="small">{formatDate(m.created_at)}</td>
                    <td>
                      {m.id !== user.id ? (
                        <form action={resetUserPassword}><input type="hidden" name="user_id" value={m.id} /><button className="btn btn-sm" type="submit">Reset</button></form>
                      ) : <span className="tiny muted">Use Settings</span>}
                    </td>
                    <td>
                      {m.id !== user.id ? (
                        <form action={setUserStatus}>
                          <input type="hidden" name="user_id" value={m.id} />
                          <input type="hidden" name="status" value={m.status === "suspended" ? "active" : "suspended"} />
                          <button className={`btn btn-sm ${m.status === "suspended" ? "" : ""}`} type="submit">{m.status === "suspended" ? "Reactivate" : "Suspend"}</button>
                        </form>
                      ) : <span className="tiny muted">—</span>}
                    </td>
                  </tr>
                ))}
                {!members.length ? <tr><td colSpan={6}><Empty icon="search" title="No people match" message="Try a different search or role filter." /></td></tr> : null}
              </tbody>
            </table>
          </TableWrap>
          <div className="card-foot">Role changes, suspensions, and password resets are recorded in the audit log and notify the affected person.</div>
        </Card>
      ) : null}

      {tab === "invites" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="School invitation codes" subtitle="Codes let verified staff activate immediately. Share them only through an approved school channel." />
            <form action={createInvite}>
              <div className="card-body">
                <div className="form-grid">
                  <Field label="Role" htmlFor="invite-role" required>
                    <select id="invite-role" name="role" defaultValue="teacher">
                      {ASSIGNABLE.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                    </select>
                  </Field>
                  <Field label="Email (optional)" htmlFor="invite-email" hint="Restrict the code to one person if you know their email.">
                    <input id="invite-email" name="email" type="email" placeholder="name@school.edu" />
                  </Field>
                </div>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create invite</button>
              </div>
            </form>
            <div className="list">
              {invites.map((i) => (
                <div key={i.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="link" /></div>
                  <div style={{ flex: 1 }}>
                    <div className="title mono">{i.code}</div>
                    <div className="sub">{ROLE_LABELS[i.role] || i.role}{i.email ? ` · ${i.email}` : ""} · {i.used_at ? `used ${formatDate(i.used_at)}` : "unused"}</div>
                  </div>
                  {!i.used_at ? <form action={revokeInvite}><input type="hidden" name="invite_id" value={i.id} /><button className="btn btn-sm" type="submit">Revoke</button></form> : <Badge tone="green">Used</Badge>}
                </div>
              ))}
              {!invites.length ? <Empty icon="link" title="No invites yet" message="Create a code when you add staff to your school." /> : null}
            </div>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="How verification works" />
              <div className="card-body stack-sm small">
                <p><strong>1. Identity.</strong> The account holder signs in. An OAuth provider or email alone does not prove a school role.</p>
                <p><strong>2. School.</strong> The administrator confirms the person belongs to this school before setting the account active.</p>
                <p><strong>3. Family.</strong> A parent-child relationship is checked separately before protected student records are shown.</p>
                <p className="tiny muted">Every decision is audited with the administrator, time, and target.</p>
              </div>
            </Card>
            <Card>
              <div className="card-body"><div className="credit"><Icon name="shield" size={12} /> School-scoped administration · Made By Anyel Gonzalez</div></div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "policies" ? <PolicyBoard user={user} admin q={params.q || ""} /> : null}

      {tab === "operations" ? <RequestBoard user={user} admin status={params.rstatus || ""} q={params.q || ""} /> : null}

      {tab === "resources" ? <SchoolResourceBoard user={user} params={params} /> : null}

      {tab === "support" ? (
        <div className="stack">
          <Card>
            <CardHeader
              title="School help desk"
              subtitle="Tickets are visible only to school administrators and the person who opened them."
              action={<Link className="btn btn-sm" href="/help"><Icon name="comment" /> Open help center</Link>}
            />
            {supportTickets.length ? (
              <div className="list">
                {supportTickets.map((ticket) => {
                  let meta: { urgency?: string; category?: string; requester_name?: string } = {};
                  try { meta = JSON.parse(ticket.meta || "{}"); } catch {}
                  const ticketReplies = supportRepliesByTicket.get(ticket.id) || [];
                  return (
                    <div key={ticket.id} className="list-item" style={{ alignItems: "flex-start", flexDirection: "column" }}>
                      <div className="row-between wrap" style={{ width: "100%", gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="title">{ticket.title}</div>
                          <div className="sub">{ticket.requester_name} · {ticket.requester_email} · {meta.category || ticket.subtitle || "other"} · {timeAgo(ticket.created_at)}</div>
                        </div>
                        <div className="row wrap" style={{ gap: 5 }}>
                          {meta.urgency && meta.urgency !== "normal" ? <Badge tone={meta.urgency === "urgent" ? "red" : "amber"}>{meta.urgency}</Badge> : null}
                          <Badge tone={ticket.status === "resolved" ? "green" : ticket.status === "open" ? "amber" : "blue"}>{ticket.status.replace("_", " ")}</Badge>
                        </div>
                      </div>
                      <p className="small" style={{ whiteSpace: "pre-wrap", margin: "10px 0 0" }}>{ticket.body}</p>
                      {ticketReplies.length ? (
                        <div className="stack-sm" style={{ width: "100%", marginTop: 10 }}>
                          {ticketReplies.map((reply) => (
                            <div key={reply.id} className="comment" style={{ margin: 0 }}>
                              <div className="list-icon"><Icon name={reply.subtitle === "admin" || reply.subtitle === "principal" ? "shield" : "comment"} /></div>
                              <div style={{ minWidth: 0 }}>
                                <div className="small"><strong>{reply.owner_name || (reply.subtitle === "admin" || reply.subtitle === "principal" ? "School support" : "Requester")}</strong> <span className="tiny muted">· {formatDateTime(reply.created_at)}</span></div>
                                <div className="small" style={{ whiteSpace: "pre-wrap" }}>{reply.body}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      <div className="row wrap" style={{ width: "100%", marginTop: 10, alignItems: "flex-end", gap: 12 }}>
                        <form action={setSupportTicketStatus} className="row wrap" style={{ alignItems: "flex-end", gap: 5 }}>
                          <input type="hidden" name="ticket_id" value={ticket.id} />
                          <div>
                            <label className="tiny muted" htmlFor={`status-${ticket.id}`}>Status</label>
                            <select id={`status-${ticket.id}`} name="status" defaultValue={ticket.status} style={{ minWidth: 130 }}>
                              <option value="open">Open</option><option value="in_progress">In progress</option><option value="resolved">Resolved</option><option value="closed">Closed</option>
                            </select>
                          </div>
                          <button className="btn btn-sm" type="submit">Save status</button>
                        </form>
                        {ticket.status !== "closed" ? (
                          <form action={addSupportReply} className="row wrap" style={{ flex: "1 1 360px", alignItems: "flex-end", gap: 5 }}>
                            <input type="hidden" name="ticket_id" value={ticket.id} />
                            <input type="hidden" name="from_admin" value="1" />
                            <div style={{ flex: "1 1 220px" }}>
                              <label className="tiny muted" htmlFor={`admin-reply-${ticket.id}`}>Reply to requester</label>
                              <input id={`admin-reply-${ticket.id}`} name="body" required maxLength={6000} placeholder="Write a clear response or next step" />
                            </div>
                            <button className="btn btn-sm btn-primary" type="submit"><Icon name="send" /> Reply</button>
                          </form>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="card-body"><Empty icon="comment" title="No support tickets" message="School support tickets opened from the Help center appear here." /></div>
            )}
          </Card>
          <Card>
            <CardHeader title="Help desk boundaries" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Only the requester and a school administrator or principal can read a ticket. Another school cannot see this queue.</p>
              <p style={{ margin: 0 }}>Replies, status changes and ticket creation are audited. A support ticket is not an emergency channel.</p>
              <p style={{ margin: 0 }}>The school data inventory is available from School settings for administrator review.</p>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "settings" ? (
        <div className="grid grid-wide">
          <div className="stack">
          <Card>
            <CardHeader title="School profile and policy" subtitle="These settings apply to every Schoolink app for this school." />
            <form action={updateSchoolSettings}>
              <div className="card-body">
                <Field label="School name" htmlFor="school-name" required><input id="school-name" name="name" defaultValue={school.name} required /></Field>
                <div className="form-grid">
                  <Field label="Time zone" htmlFor="timezone">
                    <select id="timezone" name="timezone" defaultValue={school.timezone}>
                      {["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Tokyo", "Asia/Shanghai", "Australia/Sydney", "UTC"].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                    </select>
                  </Field>
                  <Field label="Grading scale" htmlFor="grade_scale">
                    <select id="grade_scale" name="grade_scale" defaultValue={school.grade_scale}>
                      <option value="A-F">A–F letter grades</option>
                      <option value="1-7">1–7 scale</option>
                      <option value="0-100">0–100 percentage</option>
                      <option value="IB">IB 1–7</option>
                    </select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Storage allocation (MB)" htmlFor="storage_limit_mb" hint="School-managed storage for files and Drive.">
                    <input id="storage_limit_mb" name="storage_limit_mb" type="number" min={1024} max={102400} step={1024} defaultValue={school.storage_limit_mb} />
                  </Field>
                  <Field label="School accent color" htmlFor="primary_color">
                    <input id="primary_color" name="primary_color" type="color" defaultValue={school.primary_color} style={{ height: 40, padding: 4 }} />
                  </Field>
                </div>
                <button className="btn btn-primary" type="submit">Save school settings</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="School location" subtitle="Used on school records and exported school data." />
            <form action={updateSchoolLocation}>
              <div className="card-body">
                <div className="form-grid">
                  <Field label="City" htmlFor="school-city"><input id="school-city" name="city" defaultValue={school.city || ""} maxLength={80} placeholder="e.g. Lakeview" /></Field>
                  <Field label="Country" htmlFor="school-country"><input id="school-country" name="country" defaultValue={school.country || ""} maxLength={80} placeholder="e.g. United States" /></Field>
                </div>
                <button className="btn btn-primary" type="submit">Save school location</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="School profile report" subtitle="A scoped profile and count snapshot for administrative review. Private and no-store." action={<a className="btn btn-sm" href="/api/admin/parent/export?type=profile"><Icon name="download" /> Profile CSV</a>} />
            <div className="card-body">
              {profileHistory.length ? profileHistory.map((entry) => (
                <div key={entry.id} className="row-between small" style={{ padding: "4px 0", gap: 8 }}>
                  <span className="mono tiny">{entry.action}</span>
                  <span className="muted tiny">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span>
                </div>
              )) : <p className="small muted" style={{ margin: 0 }}>School profile changes appear here after the first save.</p>}
            </div>
          </Card>
          <Card>
            <CardHeader title="Data inventory and privacy" subtitle="A school-scoped record without passwords, sessions, messages, grades or file contents." />
            <div className="card-body stack-sm">
              <p className="small muted" style={{ margin: 0 }}>Administrators can download a JSON inventory of members, classes, enrollments and verified family links. The export is audited and marked private/no-store.</p>
              <a className="btn" href="/api/admin/privacy/export"><Icon name="download" /> Download school inventory</a>
            </div>
          </Card>
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Current configuration" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Students</span><strong>{counts.students}</strong></div>
                <div className="row-between"><span>Staff</span><strong>{counts.staff}</strong></div>
                <div className="row-between"><span>Active classes</span><strong>{counts.classes}</strong></div>
                <div className="row-between"><span>Storage used</span><strong>{usedMb} MB / {school.storage_limit_mb} MB</strong></div>
              </div>
            </Card>
            <Card>
              <CardHeader title="Retention and privacy" />
              <div className="card-body small muted">
                <p>Data stays inside this school. District administrators receive aggregate reports only and cannot read private messages or individual grades.</p>
                <p>Student records are retained according to school policy. Export and deletion requests flow through the administrator.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "governance" ? (
        <GovernanceBoard user={user} params={params} />
      ) : null}

      {tab === "audit" ? (
        <Card>
          <CardHeader title="Audit log" subtitle={`${auditRows.length} matching administrative and protected actions for this school.`} action={<a className="btn btn-sm" href={`/api/admin/audit?${auditQuery.toString()}`}><Icon name="download" /> Export CSV</a>} />
          <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
            <form method="get" action="/admin" className="row wrap" style={{ alignItems: "flex-end" }}>
              <input type="hidden" name="tab" value="audit" />
              <div style={{ flex: "1 1 150px" }}><Field label="Action" htmlFor="audit-action"><input id="audit-action" name="a_action" defaultValue={auditAction} placeholder="e.g. policy" /></Field></div>
              <div style={{ flex: "1 1 150px" }}><Field label="Actor" htmlFor="audit-actor"><input id="audit-actor" name="a_actor" defaultValue={auditActor} placeholder="Name or email" /></Field></div>
              <div style={{ flex: "1 1 150px" }}><Field label="Target" htmlFor="audit-target"><input id="audit-target" name="a_target" defaultValue={auditTarget} placeholder="Record or user id" /></Field></div>
              <div style={{ flex: "1 1 130px" }}><Field label="From" htmlFor="audit-from"><input id="audit-from" name="a_from" type="date" defaultValue={auditFrom} /></Field></div>
              <div style={{ flex: "1 1 130px" }}><Field label="To" htmlFor="audit-to"><input id="audit-to" name="a_to" type="date" defaultValue={auditTo} /></Field></div>
              <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Filter</button>
              <Link href="/admin?tab=audit" className="btn" style={{ marginBottom: 13 }}>Clear</Link>
            </form>
          </div>
          <TableWrap>
            <table className="data">
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
              <tbody>
                {auditRows.map((a) => (
                  <tr key={a.id}>
                    <td className="small" style={{ whiteSpace: "nowrap" }}>{formatDateTime(a.created_at)}</td>
                    <td>{a.actor_name || "System"}<div className="tiny muted">{a.actor_role ? ROLE_LABELS[a.actor_role] || a.actor_role : ""}</div></td>
                    <td><Badge tone="blue">{a.action}</Badge></td>
                    <td className="mono tiny">{a.target}</td>
                    <td className="tiny muted" style={{ maxWidth: 320 }}>{a.meta || "—"}</td>
                  </tr>
                ))}
                {!auditRows.length ? <tr><td colSpan={5}><span className="small muted">No audit entries yet.</span></td></tr> : null}
              </tbody>
            </table>
          </TableWrap>
          <div className="card-foot">Audit entries cannot be edited from the interface. The CSV export uses the same school scope and filters.</div>
        </Card>
      ) : null}
    </div>
  );
}
