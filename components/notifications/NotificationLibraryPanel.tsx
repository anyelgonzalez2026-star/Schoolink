import type { ReactNode } from "react";
import { Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseJson } from "@/lib/notifications";
import {
  notifyNotificationItemAction,
  organizeNotificationItemAction,
  reviewNotificationItemAction,
  saveNotificationItemAction,
  shareNotificationItemAction,
} from "@/app/actions/notifications-wave11";

export type LibraryKind = "category" | "channel" | "push" | "email" | "action" | "prefs" | "monitor";

export type LibraryRow = {
  id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  owner_id: string;
  owner_name: string | null;
  updated_at: string;
};

export type StaffOption = { id: string; name: string; role: string };
export type AuditRow = {
  id: string;
  action: string;
  target: string | null;
  meta: string | null;
  created_at: string;
  actor_name: string | null;
};

type Props = {
  kind: LibraryKind;
  title: string;
  subtitle: string;
  rows: LibraryRow[];
  staff: StaffOption[];
  admin: boolean;
  tab: string;
  history: AuditRow[];
  exportHref: string;
  classes?: Array<{ id: string; name: string }>;
  note?: string;
  children?: ReactNode;
};

function metaOf(row: LibraryRow): Record<string, unknown> {
  return parseJson<Record<string, unknown>>(row.meta, {});
}

function staffLabel(row: StaffOption) {
  return `${row.name} (${row.role.replace("_", " ")})`;
}

export function NotificationLibraryPanel({
  kind,
  title,
  subtitle,
  rows,
  staff,
  admin,
  tab: _tab,
  history,
  exportHref,
  classes = [],
  note,
  children,
}: Props) {
  const reviewTone = (value: unknown) => (value === "approved" ? "green" : value === "changes_requested" ? "amber" : "default");
  return (
    <div className="stack">
      {note ? <div className="alert alert-info"><Icon name="info" /><div>{note}</div></div> : null}
      <Card>
        <CardHeader
          title={title}
          subtitle={subtitle}
          action={<a className="btn btn-sm" href={exportHref}><Icon name="download" /> CSV</a>}
        />
        {children ? <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>{children}</div> : null}
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
              const pinned = meta.pinned === true;
              const archived = meta.archived === true;
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="bell" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <strong className="small">{row.title}</strong>
                      <Badge tone={row.status === "active" || row.status === "complete" ? "green" : row.status === "not_configured" ? "amber" : "default"}>{row.status === "not_configured" ? "provider not configured" : row.status}</Badge>
                      {row.subtitle ? <Badge>{String(row.subtitle)}</Badge> : null}
                      {pinned ? <Badge tone="blue">Pinned</Badge> : null}
                      {archived ? <Badge>Archived</Badge> : null}
                      {meta.review_status ? <Badge tone={reviewTone(meta.review_status)}>{String(meta.review_status).replace("_", " ")}</Badge> : null}
                      {shared.length ? <Badge tone="purple">Shared {shared.length}</Badge> : null}
                    </div>
                    {row.body ? <div className="sub">{row.body}</div> : null}
                    <div className="tiny muted" style={{ marginTop: 3 }}>
                      {row.owner_name || "School staff"} · updated {formatDateTime(row.updated_at)}
                      {meta.default_priority ? ` · default priority ${String(meta.default_priority)}` : ""}
                      {meta.provider ? ` · provider ${String(meta.provider)}` : ""}
                      {meta.provider_status ? ` · ${String(meta.provider_status).replace("_", " ")}` : ""}
                      {meta.quiet_start ? ` · quiet ${String(meta.quiet_start)}–${String(meta.quiet_end)}` : ""}
                      {meta.review_note ? ` · review note: ${String(meta.review_note)}` : ""}
                    </div>

                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>Edit and manage</summary>
                      <div className="stack-sm" style={{ marginTop: 10 }}>
                        <form action={saveNotificationItemAction} className="stack-sm">
                          <input type="hidden" name="kind" value={kind} />
                          <input type="hidden" name="item_id" value={row.id} />
                          <div className="form-grid">
                            <Field label="Name" htmlFor={`${row.id}-title`} required>
                              <input id={`${row.id}-title`} name="title" defaultValue={row.title} required maxLength={160} />
                            </Field>
                            <Field label={kind === "category" ? "Category key" : kind === "channel" ? "Channel" : kind === "action" ? "Action type" : kind === "prefs" ? "Digest" : "Short label"} htmlFor={`${row.id}-subtitle`}>
                              {kind === "channel" ? (
                                <select id={`${row.id}-subtitle`} name="subtitle" defaultValue={row.subtitle || "in_app"}>
                                  {["in_app", "browser", "email", "push", "sms"].map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              ) : kind === "action" ? (
                                <select id={`${row.id}-subtitle`} name="subtitle" defaultValue={row.subtitle || "done"}>
                                  {["done", "open", "snooze", "link"].map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              ) : kind === "prefs" ? (
                                <select id={`${row.id}-subtitle`} name="subtitle" defaultValue={row.subtitle || "daily"}>
                                  {["off", "daily", "weekly"].map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              ) : (
                                <input id={`${row.id}-subtitle`} name="subtitle" defaultValue={row.subtitle || ""} maxLength={120} />
                              )}
                            </Field>
                          </div>
                          <Field label="Description or notes" htmlFor={`${row.id}-body`}>
                            <textarea id={`${row.id}-body`} name="body" rows={2} defaultValue={row.body || ""} maxLength={4000} />
                          </Field>
                          {kind === "category" ? (
                            <div className="form-grid">
                              <Field label="Accent" htmlFor={`${row.id}-color`}>
                                <select id={`${row.id}-color`} name="color" defaultValue={String(meta.color || "blue")}>
                                  {["blue", "green", "amber", "red", "purple", "default"].map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              </Field>
                              <Field label="Default priority" htmlFor={`${row.id}-priority`}>
                                <select id={`${row.id}-priority`} name="default_priority" defaultValue={String(meta.default_priority || "normal")}>
                                  {["normal", "high", "urgent"].map((key) => <option key={key} value={key}>{key}</option>)}
                                </select>
                              </Field>
                            </div>
                          ) : null}
                          {kind === "push" || kind === "email" ? (
                            <Field label="Environment" htmlFor={`${row.id}-environment`}>
                              <input id={`${row.id}-environment`} name="environment" defaultValue={String(meta.environment || "preview")} maxLength={30} />
                            </Field>
                          ) : null}
                          {kind === "action" ? (
                            <Field label="Target path or label" htmlFor={`${row.id}-target`}>
                              <input id={`${row.id}-target`} name="target" defaultValue={String(meta.target || "")} maxLength={300} />
                            </Field>
                          ) : null}
                          {kind === "prefs" ? (
                            <div className="form-grid">
                              <Field label="Quiet start" htmlFor={`${row.id}-qs`}><input id={`${row.id}-qs`} name="quiet_start" type="time" defaultValue={String(meta.quiet_start || "21:00")} /></Field>
                              <Field label="Quiet end" htmlFor={`${row.id}-qe`}><input id={`${row.id}-qe`} name="quiet_end" type="time" defaultValue={String(meta.quiet_end || "07:00")} /></Field>
                            </div>
                          ) : null}
                          {kind === "category" ? <label className="check"><input type="checkbox" name="active" defaultChecked={row.status === "active"} /> Active category</label> : null}
                          <button className="btn btn-sm btn-primary" type="submit">Save changes</button>
                        </form>

                        <div className="row wrap" style={{ gap: 8 }}>
                          <form action={organizeNotificationItemAction}>
                            <input type="hidden" name="kind" value={kind} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <select name="op" defaultValue="pin" aria-label="Organize action" style={{ minHeight: 32, padding: "4px 8px" }}>
                              <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                            </select>
                            <button className="btn btn-sm" type="submit">Organize</button>
                          </form>
                          <form action={shareNotificationItemAction} className="row wrap" style={{ gap: 4 }}>
                            <input type="hidden" name="kind" value={kind} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <select name="recipient_id" aria-label="Share recipient" defaultValue="" style={{ minHeight: 32, padding: "4px 8px" }}>
                              <option value="">Choose staff</option>
                              {staff.filter((person) => person.id !== row.owner_id).map((person) => <option key={person.id} value={person.id}>{staffLabel(person)}</option>)}
                            </select>
                            <input name="note" placeholder="Note" aria-label="Share note" maxLength={1000} style={{ maxWidth: 150 }} />
                            <button className="btn btn-sm" type="submit">Share</button>
                          </form>
                          <form action={notifyNotificationItemAction} className="row wrap" style={{ gap: 4 }}>
                            <input type="hidden" name="kind" value={kind} />
                            <input type="hidden" name="item_id" value={row.id} />
                            <select name="audience" defaultValue="self" aria-label="Notify audience" style={{ minHeight: 32, padding: "4px 8px" }}>
                              <option value="self">Only me</option><option value="staff">All staff</option>
                              {classes.length ? <option value="class">One class</option> : null}
                              {admin ? <option value="school">Whole school</option> : null}
                            </select>
                            {classes.length ? <select name="class_id" aria-label="Notify class" defaultValue="" style={{ minHeight: 32, padding: "4px 8px" }}><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : null}
                            <input name="message" placeholder="Message" aria-label="Notify message" maxLength={4000} style={{ maxWidth: 160 }} />
                            <button className="btn btn-sm" type="submit">Notify</button>
                          </form>
                          {admin ? (
                            <form action={reviewNotificationItemAction} className="row wrap" style={{ gap: 4 }}>
                              <input type="hidden" name="kind" value={kind} />
                              <input type="hidden" name="item_id" value={row.id} />
                              <select name="decision" defaultValue="approved" aria-label="Review decision" style={{ minHeight: 32, padding: "4px 8px" }}>
                                <option value="approved">Approve</option><option value="changes_requested">Request changes</option>
                              </select>
                              <input name="note" placeholder="Review note" aria-label="Review note" maxLength={2000} style={{ maxWidth: 150 }} />
                              <button className="btn btn-sm" type="submit">Review</button>
                            </form>
                          ) : null}
                        </div>
                      </div>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="bell" title="Nothing here yet" message="Create the first record with the form above." />}
      </Card>

      <Card>
        <CardHeader title="History" subtitle={`Recent ${kind} audit entries for your school`} />
        {history.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Action</th><th>Actor</th><th>Record</th><th>When</th></tr></thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.id}>
                    <td className="small">{row.action}</td>
                    <td className="small">{row.actor_name || "System"}</td>
                    <td className="tiny muted">{row.target || ""}</td>
                    <td className="small">{formatDateTime(row.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No history yet.</p></div>}
      </Card>
    </div>
  );
}
