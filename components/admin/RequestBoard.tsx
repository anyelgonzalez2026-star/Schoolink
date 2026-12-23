import type { SessionUser } from "@/lib/auth";
import { isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { createSchoolRequest, decideSchoolRequest } from "@/app/actions/admin";
import { editSchoolRequestAction, notifySchoolRequestAction, organizeSchoolRequestAction, shareSchoolRequestAction } from "@/app/actions/admin-wave12";
import { Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

type RequestRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; updated_at: string;
  requester_name: string; requester_role: string;
};

const CATEGORY_LABEL: Record<string, string> = {
  facilities: "Facilities", technology: "Technology", scheduling: "Scheduling",
  supplies: "Supplies", safety: "Safety", other: "Other",
};

function metaOf(value: string | null): Record<string, unknown> {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

function statusTone(status: string): "green" | "amber" | "red" | "default" {
  return status === "approved" ? "green" : status === "open" ? "amber" : status === "denied" ? "red" : "default";
}

export async function RequestBoard({ user, admin, status = "", q = "" }: { user: SessionUser; admin: boolean; status?: string; q?: string }) {
  const schoolId = user.school_id || "";
  const rows = admin
    ? await all<RequestRow>(
      `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at, r.updated_at,
              u.name AS requester_name, u.role AS requester_role
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app = 'school_request' AND (? = '' OR r.status = ?)
       ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.created_at DESC`,
      schoolId, status, status
    )
    : await all<RequestRow>(
      `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at, r.updated_at,
              u.name AS requester_name, u.role AS requester_role
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app = 'school_request' AND r.owner_id = ?
       ORDER BY r.created_at DESC`,
      schoolId, user.id
    );

  const search = q.trim().toLowerCase();
  const visible = search
    ? rows.filter((row) => [row.title, row.body, row.subtitle, row.requester_name, row.status].some((value) => String(value || "").toLowerCase().includes(search)))
    : rows;
  const ids = visible.map((row) => row.id);
  const history = admin && ids.length
    ? await all<{ id: string; action: string; target: string | null; created_at: string }>(
      `SELECT id, action, target, created_at FROM audit_logs WHERE school_id = ? AND target IN (${ids.map(() => "?").join(",")}) ORDER BY created_at DESC LIMIT 120`,
      schoolId, ...ids
    )
    : [];
  const staff = admin
    ? await all<{ id: string; name: string; role: string }>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
      schoolId
    )
    : [];
  const openCount = rows.filter((r) => r.status === "open").length;

  return (
    <div className="stack">
      {isStaff(user) ? (
        <Card>
          <CardHeader title="Submit an operations request" subtitle="Facilities, technology, scheduling, supplies, or safety. Administrators review and respond here." />
          <form action={createSchoolRequest}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Category" htmlFor="request-category"><select id="request-category" name="category" defaultValue="facilities"><option value="facilities">Facilities</option><option value="technology">Technology</option><option value="scheduling">Scheduling</option><option value="supplies">Supplies</option><option value="safety">Safety</option><option value="other">Other</option></select></Field>
                <Field label="Priority" htmlFor="request-priority"><select id="request-priority" name="priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field>
              </div>
              <Field label="Request title" htmlFor="request-title" required><input id="request-title" name="title" required maxLength={180} placeholder="e.g. Projector in Lab 204 is not working" /></Field>
              <Field label="Details" htmlFor="request-details" required><textarea id="request-details" name="details" rows={5} required maxLength={5000} placeholder="What is needed, where, and when?" /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="send" /> Submit request</button>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <CardHeader
          title={admin ? "Staff requests" : "My requests"}
          subtitle={`${visible.length} request${visible.length === 1 ? "" : "s"} · ${openCount} open`}
          action={admin ? (
            <div className="row wrap" style={{ gap: 4 }}>
              <a className="btn btn-sm" href="/api/admin/governance/export?kind=request"><Icon name="download" /> CSV</a>
              {[["", "All"], ["open", "Open"], ["approved", "Approved"], ["denied", "Denied"]].map(([value, label]) => (
                <a key={label} className={`btn btn-sm${status === value ? " btn-primary" : ""}`} href={`/admin?tab=operations${value ? `&rstatus=${value}` : ""}`}>{label}</a>
              ))}
            </div>
          ) : undefined}
        />
        {admin ? (
          <form method="get" action="/admin" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
            <input type="hidden" name="tab" value="operations" />
            <input type="hidden" name="rstatus" value={status} />
            <div style={{ flex: "1 1 240px" }}><Field label="Search requests" htmlFor="request-q"><input id="request-q" name="q" defaultValue={q} placeholder="Title, details or requester" /></Field></div>
            <button className="btn" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
            {q ? <a className="btn" href={`/admin?tab=operations${status ? `&rstatus=${status}` : ""}`} style={{ marginBottom: 13 }}>Clear</a> : null}
          </form>
        ) : null}
        <div className="list">
          {visible.length ? visible.map((request) => {
            const meta = metaOf(request.meta);
            return (
              <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="list-icon"><Icon name={request.subtitle === "technology" ? "database" : request.subtitle === "safety" ? "shield" : "planner"} /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row-between wrap" style={{ gap: 6 }}>
                    <div className="title">{request.title}</div>
                    <div className="row" style={{ gap: 5 }}>
                      <Badge tone={String(meta.priority) === "urgent" || String(meta.priority) === "high" ? "red" : "default"}>{String(meta.priority || "normal")}</Badge>
                      <Badge tone={statusTone(request.status)}>{request.status}</Badge>
                    </div>
                  </div>
                  <div className="sub">{CATEGORY_LABEL[String(request.subtitle)] || request.subtitle || "Other"} · {request.requester_name}{request.owner_id === user.id ? " (you)" : ""} · {formatDateTime(request.created_at)}</div>
                  {request.body ? <p className="small" style={{ margin: "4px 0 0", whiteSpace: "pre-line" }}>{request.body}</p> : null}
                  {meta.decision_note ? <div className="tiny muted" style={{ marginTop: 4 }}><strong>Decision note:</strong> {String(meta.decision_note)}</div> : null}
                  {meta.decided_at ? <div className="tiny muted">Decided {formatDateTime(String(meta.decided_at))}</div> : null}
                  {admin && request.status === "open" ? (
                    <form action={decideSchoolRequest} className="stack-sm" style={{ marginTop: 8 }}>
                      <input type="hidden" name="request_id" value={request.id} />
                      <input name="note" placeholder="Decision note (optional)" aria-label={`Decision note for ${request.title}`} maxLength={1000} />
                      <div className="row wrap">
                        <button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button>
                        <button className="btn btn-sm btn-danger" name="decision" value="denied" type="submit">Deny</button>
                      </div>
                    </form>
                  ) : null}
                  {admin ? (
                    <>
                      <details>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit request</summary>
                        <form action={editSchoolRequestAction} className="stack-sm" style={{ marginTop: 8 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <Field label="Title" htmlFor={`req-title-${request.id}`} required><input id={`req-title-${request.id}`} name="title" defaultValue={request.title} required maxLength={180} /></Field>
                          <div className="form-grid">
                            <Field label="Category" htmlFor={`req-category-${request.id}`}>
                              <select id={`req-category-${request.id}`} name="category" defaultValue={String(request.subtitle || "other")}><option value="facilities">Facilities</option><option value="technology">Technology</option><option value="scheduling">Scheduling</option><option value="supplies">Supplies</option><option value="safety">Safety</option><option value="other">Other</option></select>
                            </Field>
                            <Field label="Priority" htmlFor={`req-priority-${request.id}`}>
                              <select id={`req-priority-${request.id}`} name="priority" defaultValue={String(meta.priority || "normal")}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option></select>
                            </Field>
                          </div>
                          <Field label="Details" htmlFor={`req-details-${request.id}`}><textarea id={`req-details-${request.id}`} name="details" rows={4} defaultValue={request.body || ""} /></Field>
                          <button className="btn btn-sm btn-primary" type="submit">Save request</button>
                        </form>
                      </details>
                      <div className="row wrap" style={{ gap: 8, marginTop: 6 }}>
                        <form action={organizeSchoolRequestAction} className="row" style={{ gap: 6 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <select name="mode" aria-label="Organize request" defaultValue="pin"><option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option></select>
                          <button className="btn btn-sm" type="submit">Organize</button>
                        </form>
                        <form action={notifySchoolRequestAction} className="row" style={{ gap: 6 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <input name="message" placeholder="Notification note" maxLength={500} aria-label="Request notification note" />
                          <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify</button>
                        </form>
                      </div>
                      <details>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Share with staff</summary>
                        <form action={shareSchoolRequestAction} className="stack-sm" style={{ marginTop: 8 }}>
                          <input type="hidden" name="request_id" value={request.id} />
                          <Field label="Staff member" htmlFor={`req-staff-${request.id}`}>
                            <select id={`req-staff-${request.id}`} name="staff_ids" defaultValue=""><option value="">Choose staff</option>{staff.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.role}</option>)}</select>
                          </Field>
                          <Field label="Message" htmlFor={`req-share-message-${request.id}`}><input id={`req-share-message-${request.id}`} name="message" maxLength={500} /></Field>
                          <button className="btn btn-sm btn-primary" type="submit"><Icon name="share" /> Share</button>
                        </form>
                      </details>
                      <details>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>History ({history.filter((entry) => entry.target === request.id).length})</summary>
                        <div className="stack-sm" style={{ marginTop: 6 }}>
                          {history.filter((entry) => entry.target === request.id).slice(0, 10).map((entry) => (
                            <div key={entry.id} className="tiny muted"><Badge tone="blue">{entry.action}</Badge> · {formatDateTime(entry.created_at)}</div>
                          ))}
                        </div>
                      </details>
                    </>
                  ) : null}
                </div>
              </div>
            );
          }) : <Empty icon="planner" title={admin ? "No requests" : "No requests yet"} message={admin ? "Staff requests appear here for review." : "Submit a request when you need help from school operations."} />}
        </div>
      </Card>
    </div>
  );
}
