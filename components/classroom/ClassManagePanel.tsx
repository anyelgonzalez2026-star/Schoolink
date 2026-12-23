import Link from "next/link";
import { Avatar, Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";
import {
  saveClassSetupAction,
  saveRosterNoteAction,
  saveInvitationAction,
  editClassResourceAction,
  editClassGroupAction,
  editParticipationAction,
  organizeClassRecordAction,
  shareClassRecordAction,
  notifyClassRecordAction,
  reviewClassRecordAction,
  reviewClassSettingsAction,
} from "@/app/actions/classroom-wave12";
import {
  INVITE_ROLES,
  ROSTER_CATEGORIES,
  SETUP_LAYOUTS,
  parseClassMeta,
  reviewTone,
  type ClassMeta,
} from "@/lib/classroom-tools";

export type ManageRow = {
  id: string;
  app: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  owner_name: string | null;
  meta: string | null;
  created_at: string;
  updated_at: string;
};
export type StudentOption = { id: string; name: string };
export type StaffOption = { id: string; name: string; role: string };
export type HistoryRow = { id: string; action: string; target: string | null; actor_name: string | null; created_at: string };

type Props = {
  classId: string;
  className: string;
  students: StudentOption[];
  staff: StaffOption[];
  setup: ManageRow[];
  roster: ManageRow[];
  invites: ManageRow[];
  resources: ManageRow[];
  groups: ManageRow[];
  participation: ManageRow[];
  settings: ManageRow[];
  history: HistoryRow[];
};

function metaOf(row: ManageRow): ClassMeta {
  return parseClassMeta(row.meta);
}

function AuditHistory({ rows }: { rows: HistoryRow[] }) {
  if (!rows.length) return <p className="small muted" style={{ margin: 0 }}>No classroom management changes yet.</p>;
  return (
    <div className="list">
      {rows.map((row) => (
        <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
          <div className="list-icon"><Icon name="activity" /></div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="title" style={{ fontSize: 14 }}>{row.action}</div>
            <div className="tiny muted">{row.actor_name || "System"} · {formatDateTime(row.created_at)} · {row.target || "class"}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ManageActions({ classId, app, label }: { classId: string; app: string; label: string }) {
  return (
    <Card>
      <CardHeader title={`Organise, share, notify and review ${label}`} subtitle="Every action is checked against this class and written to the school audit log." />
      <div className="card-body stack-sm">
        <form action={organizeClassRecordAction}>
          <input type="hidden" name="class_id" value={classId} />
          <input type="hidden" name="app" value={app} />
          <div className="form-grid">
            <Field label="Record" htmlFor={`${app}-organize-record`}>
              <input id={`${app}-organize-record`} name="record_id" placeholder="Record ID" required />
            </Field>
            <Field label="Action" htmlFor={`${app}-organize-mode`}>
              <select id={`${app}-organize-mode`} name="mode" defaultValue="pin">
                <option value="pin">Pin</option><option value="unpin">Unpin</option>
                <option value="archive">Archive</option><option value="restore">Restore</option>
                <option value="label">Add label</option><option value="clear_label">Clear labels</option>
              </select>
            </Field>
          </div>
          <Field label="Label (optional)" htmlFor={`${app}-organize-label`}>
            <input id={`${app}-organize-label`} name="label" placeholder="e.g. observation" />
          </Field>
          <button className="btn btn-sm" type="submit">Organise record</button>
        </form>
        <form action={shareClassRecordAction}>
          <input type="hidden" name="class_id" value={classId} />
          <input type="hidden" name="app" value={app} />
          <div className="form-grid">
            <Field label="Record" htmlFor={`${app}-share-record`}>
              <input id={`${app}-share-record`} name="record_id" placeholder="Record ID" required />
            </Field>
            <Field label="Audience" htmlFor={`${app}-share-audience`}>
              <select id={`${app}-share-audience`} name="audience" defaultValue="staff">
                <option value="staff">Selected staff</option><option value="class">Whole class</option>
                <option value="families">Verified families</option>
              </select>
            </Field>
          </div>
          <Field label="Staff IDs (comma separated, optional)" htmlFor={`${app}-share-staff`}>
            <input id={`${app}-share-staff`} name="staff_ids" placeholder="u-teacher3" />
          </Field>
          <Field label="Message" htmlFor={`${app}-share-message`}>
            <input id={`${app}-share-message`} name="message" placeholder="Shared with you for review" />
          </Field>
          <button className="btn btn-sm" type="submit">Share record</button>
        </form>
        <form action={notifyClassRecordAction}>
          <input type="hidden" name="class_id" value={classId} />
          <input type="hidden" name="app" value={app} />
          <div className="form-grid">
            <Field label="Record" htmlFor={`${app}-notify-record`}>
              <input id={`${app}-notify-record`} name="record_id" placeholder="Record ID" required />
            </Field>
            <Field label="Audience" htmlFor={`${app}-notify-audience`}>
              <select id={`${app}-notify-audience`} name="audience" defaultValue="class">
                <option value="class">Whole class</option><option value="staff">Teaching team</option>
                <option value="families">Verified families</option>
              </select>
            </Field>
          </div>
          <Field label="Staff IDs (comma separated, optional)" htmlFor={`${app}-notify-staff`}>
            <input id={`${app}-notify-staff`} name="staff_ids" placeholder="u-teacher3" />
          </Field>
          <Field label="Message" htmlFor={`${app}-notify-message`} required>
            <input id={`${app}-notify-message`} name="message" placeholder="Please read the updated class plan." required />
          </Field>
          <button className="btn btn-sm" type="submit">Notify record</button>
        </form>
        <form action={reviewClassRecordAction}>
          <input type="hidden" name="class_id" value={classId} />
          <input type="hidden" name="app" value={app} />
          <div className="form-grid">
            <Field label="Record" htmlFor={`${app}-review-record`}>
              <input id={`${app}-review-record`} name="record_id" placeholder="Record ID" required />
            </Field>
            <Field label="Decision" htmlFor={`${app}-review-decision`}>
              <select id={`${app}-review-decision`} name="decision" defaultValue="approved">
                <option value="approved">Approve</option><option value="changes_requested">Request changes</option>
                <option value="rejected">Reject</option>
              </select>
            </Field>
          </div>
          <Field label="Review note" htmlFor={`${app}-review-note`}>
            <input id={`${app}-review-note`} name="note" placeholder="What did you check?" />
          </Field>
          <button className="btn btn-sm" type="submit">Review record</button>
        </form>
      </div>
    </Card>
  );
}

function SetupSection({ classId, rows }: { classId: string; rows: ManageRow[] }) {
  return (
    <section id="setup" className="stack">
      <Card>
        <CardHeader
          title="Classroom setup plans"
          subtitle="Room layout, routines and expectations. Create one plan per teaching setup."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=setup`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="classroom" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null} {meta.review?.status ? <Badge tone={reviewTone(meta.review.status)}>{meta.review.status.replace("_", " ")}</Badge> : null}</div>
                    <div className="sub">{row.subtitle || "Classroom setup"} · {String(meta.layout || "rows")} layout · {((meta.labels as string[]) || []).join(", ") || "No labels"}</div>
                    {row.body ? <div className="small" style={{ whiteSpace: "pre-line", marginTop: 4 }}>{row.body}</div> : null}
                    <div className="tiny muted" style={{ marginTop: 4 }}>{row.owner_name || "Staff"} · updated {formatDate(row.updated_at)}</div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>Edit setup plan</summary>
                      <form action={saveClassSetupAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={classId} />
                        <input type="hidden" name="record_id" value={row.id} />
                        <Field label="Title" htmlFor={`setup-title-${row.id}`}><input id={`setup-title-${row.id}`} name="setup_title" defaultValue={row.title} required /></Field>
                        <div className="form-grid">
                          <Field label="Theme" htmlFor={`setup-theme-${row.id}`}><input id={`setup-theme-${row.id}`} name="setup_theme" defaultValue={row.subtitle || ""} /></Field>
                          <Field label="Layout" htmlFor={`setup-layout-${row.id}`}>
                            <select id={`setup-layout-${row.id}`} name="setup_layout" defaultValue={String(meta.layout || "rows")}>
                              {SETUP_LAYOUTS.map((layout) => <option key={layout} value={layout}>{layout}</option>)}
                            </select>
                          </Field>
                        </div>
                        <Field label="Rules and expectations" htmlFor={`setup-rules-${row.id}`}><textarea id={`setup-rules-${row.id}`} name="setup_rules" rows={3} defaultValue={row.body || ""} /></Field>
                        <Field label="Routines" htmlFor={`setup-routines-${row.id}`}><input id={`setup-routines-${row.id}`} name="setup_routines" defaultValue={String(meta.routines || "")} /></Field>
                        <Field label="Notes" htmlFor={`setup-notes-${row.id}`}><input id={`setup-notes-${row.id}`} name="setup_notes" defaultValue={String(meta.notes || "")} /></Field>
                        <button className="btn btn-sm" type="submit">Save setup plan</button>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="classroom" title="No setup plan yet" message="Create the first plan for this class." />}
      </Card>
      <Card>
        <CardHeader title="Create a setup plan" />
        <form action={saveClassSetupAction}>
          <input type="hidden" name="class_id" value={classId} />
          <div className="card-body stack-sm">
            <Field label="Title" htmlFor="setup-new-title" required><input id="setup-new-title" name="setup_title" placeholder="Lab safety routine" required /></Field>
            <div className="form-grid">
              <Field label="Theme" htmlFor="setup-new-theme"><input id="setup-new-theme" name="setup_theme" placeholder="Group work" /></Field>
              <Field label="Layout" htmlFor="setup-new-layout">
                <select id="setup-new-layout" name="setup_layout" defaultValue="rows">
                  {SETUP_LAYOUTS.map((layout) => <option key={layout} value={layout}>{layout}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Rules and expectations" htmlFor="setup-new-rules" required><textarea id="setup-new-rules" name="setup_rules" rows={3} placeholder="Enter quietly. Put goggles on before any lab bench work." required /></Field>
            <Field label="Routines" htmlFor="setup-new-routines"><input id="setup-new-routines" name="setup_routines" placeholder="Bell ringer, lab groups, clean-up" /></Field>
            <Field label="Notes" htmlFor="setup-new-notes"><input id="setup-new-notes" name="setup_notes" placeholder="Room 12 has two sinks." /></Field>
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create setup plan</button>
          </div>
        </form>
      </Card>
      <ManageActions classId={classId} app="class_setup_plan" label="setup plans" />
    </section>
  );
}

function RosterSection({ classId, rows, students }: { classId: string; rows: ManageRow[]; students: StudentOption[] }) {
  return (
    <section id="roster" className="stack">
      <Card>
        <CardHeader
          title="Roster notes"
          subtitle="Support notes attached to an enrolled student. Only the teaching team can read them."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=roster`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <Avatar name={row.title} color="#2563eb" size="sm" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} <Badge tone="purple">{row.subtitle || "support"}</Badge> {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                    <div className="small" style={{ whiteSpace: "pre-line" }}>{row.body || "No note"}</div>
                    <div className="tiny muted">{meta.follow_up ? `Follow up ${meta.follow_up}` : "No follow-up date"} · updated {formatDate(row.updated_at)}</div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>Edit roster note</summary>
                      <form action={saveRosterNoteAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={classId} />
                        <input type="hidden" name="record_id" value={row.id} />
                        <div className="form-grid">
                          <Field label="Student" htmlFor={`roster-student-${row.id}`}>
                            <select id={`roster-student-${row.id}`} name="roster_student_id" defaultValue={String(meta.student_id || "")}>
                              {students.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}
                            </select>
                          </Field>
                          <Field label="Category" htmlFor={`roster-category-${row.id}`}>
                            <select id={`roster-category-${row.id}`} name="roster_category" defaultValue={row.subtitle || "support"}>
                              {ROSTER_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                            </select>
                          </Field>
                        </div>
                        <Field label="Note" htmlFor={`roster-note-${row.id}`}><textarea id={`roster-note-${row.id}`} name="roster_note" rows={3} defaultValue={row.body || ""} /></Field>
                        <Field label="Follow up" htmlFor={`roster-follow-${row.id}`}><input id={`roster-follow-${row.id}`} name="roster_follow_up" type="date" defaultValue={String(meta.follow_up || "")} /></Field>
                        <button className="btn btn-sm" type="submit">Save roster note</button>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="users" title="No roster notes" message="Add a support note for an enrolled student." />}
      </Card>
      <Card>
        <CardHeader title="Add a roster note" />
        <form action={saveRosterNoteAction}>
          <input type="hidden" name="class_id" value={classId} />
          <div className="card-body stack-sm">
            <div className="form-grid">
              <Field label="Student" htmlFor="roster-new-student" required>
                <select id="roster-new-student" name="roster_student_id" required>
                  {students.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}
                </select>
              </Field>
              <Field label="Category" htmlFor="roster-new-category">
                <select id="roster-new-category" name="roster_category" defaultValue="support">
                  {ROSTER_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Note" htmlFor="roster-new-note" required><textarea id="roster-new-note" name="roster_note" rows={3} placeholder="Seated near the front; reads with a ruler." required /></Field>
            <Field label="Follow up" htmlFor="roster-new-follow"><input id="roster-new-follow" name="roster_follow_up" type="date" /></Field>
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add roster note</button>
          </div>
        </form>
      </Card>
      <ManageActions classId={classId} app="class_roster_note" label="roster notes" />
    </section>
  );
}

function InviteSection({ classId, rows }: { classId: string; rows: ManageRow[] }) {
  return (
    <section id="invites" className="stack">
      <Card>
        <CardHeader
          title="Invitations"
          subtitle="Named invitation codes with a role, use limit and expiry. Revoked codes stop working."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=invites`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              const status = String(meta.status || row.status);
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="lock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} <Badge tone={status === "revoked" ? "red" : status === "approved" ? "green" : "amber"}>{status}</Badge> {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                    <div className="sub">Code <strong>{row.subtitle}</strong> · {String(meta.role || "student")} · max {String(meta.max_uses || 0)} uses · {meta.expires_on ? `expires ${meta.expires_on}` : "no expiry"}</div>
                    {row.body ? <div className="small">{row.body}</div> : null}
                    <div className="tiny muted">updated {formatDate(row.updated_at)}</div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>Edit invitation</summary>
                      <form action={saveInvitationAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={classId} />
                        <input type="hidden" name="record_id" value={row.id} />
                        <Field label="Label" htmlFor={`invite-label-${row.id}`}><input id={`invite-label-${row.id}`} name="invite_label" defaultValue={row.title} required /></Field>
                        <div className="form-grid">
                          <Field label="Code" htmlFor={`invite-code-${row.id}`}><input id={`invite-code-${row.id}`} name="invite_code" defaultValue={row.subtitle || ""} required /></Field>
                          <Field label="Role" htmlFor={`invite-role-${row.id}`}>
                            <select id={`invite-role-${row.id}`} name="invite_role" defaultValue={String(meta.role || "student")}>
                              {INVITE_ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                            </select>
                          </Field>
                        </div>
                        <div className="form-grid">
                          <Field label="Max uses" htmlFor={`invite-max-${row.id}`}><input id={`invite-max-${row.id}`} name="invite_max_uses" type="number" min={1} max={200} defaultValue={Number(meta.max_uses || 30)} /></Field>
                          <Field label="Expires" htmlFor={`invite-exp-${row.id}`}><input id={`invite-exp-${row.id}`} name="invite_expires" type="date" defaultValue={String(meta.expires_on || "")} /></Field>
                        </div>
                        <Field label="Note" htmlFor={`invite-note-${row.id}`}><input id={`invite-note-${row.id}`} name="invite_note" defaultValue={row.body || ""} /></Field>
                        <button className="btn btn-sm" type="submit">Save invitation</button>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="lock" title="No invitations" message="Create a named invitation for a co-teacher, observer or student." />}
      </Card>
      <Card>
        <CardHeader title="Create an invitation" />
        <form action={saveInvitationAction}>
          <input type="hidden" name="class_id" value={classId} />
          <div className="card-body stack-sm">
            <Field label="Label" htmlFor="invite-new-label" required><input id="invite-new-label" name="invite_label" placeholder="Spring co-teacher" required /></Field>
            <div className="form-grid">
              <Field label="Code" htmlFor="invite-new-code" required><input id="invite-new-code" name="invite_code" placeholder="LAB-SPRING" required /></Field>
              <Field label="Role" htmlFor="invite-new-role">
                <select id="invite-new-role" name="invite_role" defaultValue="student">
                  {INVITE_ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Max uses" htmlFor="invite-new-max"><input id="invite-new-max" name="invite_max_uses" type="number" min={1} max={200} defaultValue={30} /></Field>
              <Field label="Expires" htmlFor="invite-new-exp"><input id="invite-new-exp" name="invite_expires" type="date" /></Field>
            </div>
            <Field label="Note" htmlFor="invite-new-note"><input id="invite-new-note" name="invite_note" placeholder="For the spring lab section." /></Field>
            <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create invitation</button>
          </div>
        </form>
      </Card>
      <ManageActions classId={classId} app="class_invitation" label="invitations" />
    </section>
  );
}

function ResourceSection({ classId, rows }: { classId: string; rows: ManageRow[] }) {
  return (
    <section id="resources" className="stack">
      <Card>
        <CardHeader
          title="Class resources"
          subtitle="Edit a shared link or note and keep its change history."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=resources`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => (
              <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="list-icon"><Icon name="library" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title">{row.title} {metaOf(row).pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                  <div className="tiny muted">{row.owner_name || "Staff"} · {formatDate(row.updated_at)}</div>
                  <details style={{ marginTop: 8 }}>
                    <summary className="small" style={{ cursor: "pointer" }}>Edit resource</summary>
                    <form action={editClassResourceAction} style={{ marginTop: 8 }}>
                      <input type="hidden" name="class_id" value={classId} />
                      <input type="hidden" name="record_id" value={row.id} />
                      <Field label="Title" htmlFor={`res-title-${row.id}`}><input id={`res-title-${row.id}`} name="resource_title" defaultValue={row.title} required /></Field>
                      <Field label="Link" htmlFor={`res-url-${row.id}`}><input id={`res-url-${row.id}`} name="resource_url" defaultValue={String(metaOf(row).url || "")} placeholder="https://…" /></Field>
                      <Field label="Description" htmlFor={`res-body-${row.id}`}><textarea id={`res-body-${row.id}`} name="resource_body" rows={3} defaultValue={row.body || ""} /></Field>
                      <button className="btn btn-sm" type="submit">Save resource</button>
                    </form>
                  </details>
                </div>
              </div>
            ))}
          </div>
        ) : <Empty icon="library" title="No class resources" message="Publish a resource from the Resources tab first." />}
      </Card>
      <ManageActions classId={classId} app="class_resource" label="class resources" />
    </section>
  );
}

function GroupSection({ classId, rows, students }: { classId: string; rows: ManageRow[]; students: StudentOption[] }) {
  return (
    <section id="groups" className="stack">
      <Card>
        <CardHeader
          title="Class groups"
          subtitle="Edit a group name and its enrolled members."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=groups`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              const members = (meta.members as string[]) || [];
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="users" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                    <div className="sub">{members.length} member{members.length === 1 ? "" : "s"} · {members.map((id) => students.find((s) => s.id === id)?.name || id).join(", ")}</div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer" }}>Edit group</summary>
                      <form action={editClassGroupAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={classId} />
                        <input type="hidden" name="record_id" value={row.id} />
                        <Field label="Group name" htmlFor={`group-title-${row.id}`}><input id={`group-title-${row.id}`} name="group_title" defaultValue={row.title} required /></Field>
                        <Field label="Member IDs (comma separated)" htmlFor={`group-members-${row.id}`}><input id={`group-members-${row.id}`} name="group_members" defaultValue={members.join(", ")} /></Field>
                        <button className="btn btn-sm" type="submit">Save group</button>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="users" title="No groups" message="Create a group from the Groups tab first." />}
      </Card>
      <ManageActions classId={classId} app="class_group" label="class groups" />
    </section>
  );
}

function ParticipationSection({ classId, rows }: { classId: string; rows: ManageRow[] }) {
  return (
    <section id="participation" className="stack">
      <Card>
        <CardHeader
          title="Participation records"
          subtitle="Correct points and notes. Every edit is kept in the audit log."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=participation`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => (
              <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="list-icon"><Icon name="star" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title">{row.title} · {row.subtitle} pts {metaOf(row).pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                  <div className="tiny muted">{formatDate(row.updated_at)}</div>
                  <details style={{ marginTop: 8 }}>
                    <summary className="small" style={{ cursor: "pointer" }}>Edit participation</summary>
                    <form action={editParticipationAction} style={{ marginTop: 8 }}>
                      <input type="hidden" name="class_id" value={classId} />
                      <input type="hidden" name="record_id" value={row.id} />
                      <Field label="Points" htmlFor={`part-points-${row.id}`}><input id={`part-points-${row.id}`} name="participation_points" type="number" min={-100} max={100} defaultValue={Number(row.subtitle || 0)} /></Field>
                      <Field label="Note" htmlFor={`part-note-${row.id}`}><input id={`part-note-${row.id}`} name="participation_note" defaultValue={row.body || ""} /></Field>
                      <button className="btn btn-sm" type="submit">Save participation</button>
                    </form>
                  </details>
                </div>
              </div>
            ))}
          </div>
        ) : <Empty icon="star" title="No participation records" message="Record participation from the Participation tab first." />}
      </Card>
      <ManageActions classId={classId} app="class_participation" label="participation records" />
    </section>
  );
}

function SettingsSection({ classId, rows }: { classId: string; rows: ManageRow[] }) {
  return (
    <section id="settings" className="stack">
      <Card>
        <CardHeader
          title="Class settings review"
          subtitle="Organise and review the published class guide."
          action={<Link prefetch={false} className="btn btn-sm" href={`/api/classroom/toolkit/export?class_id=${classId}&topic=settings`}><Icon name="download" size={14} /> CSV</Link>}
        />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="settings" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null} {meta.review?.status ? <Badge tone={reviewTone(meta.review.status)}>{meta.review.status.replace("_", " ")}</Badge> : null}</div>
                    <div className="sub">{row.subtitle || "Class guide"} · updated {formatDate(row.updated_at)}</div>
                    {row.body ? <div className="small" style={{ whiteSpace: "pre-line" }}>{row.body}</div> : null}
                    {meta.review?.note ? <div className="small">Review: {String(meta.review.note)}</div> : null}
                    <form action={reviewClassSettingsAction} style={{ marginTop: 8 }}>
                      <input type="hidden" name="class_id" value={classId} />
                      <input type="hidden" name="record_id" value={row.id} />
                      <div className="form-grid">
                        <Field label="Decision" htmlFor={`settings-decision-${row.id}`}>
                          <select id={`settings-decision-${row.id}`} name="decision" defaultValue="approved">
                            <option value="approved">Approve</option><option value="changes_requested">Request changes</option>
                            <option value="rejected">Reject</option>
                          </select>
                        </Field>
                        <Field label="Review note" htmlFor={`settings-note-${row.id}`}><input id={`settings-note-${row.id}`} name="note" placeholder="Checked for accuracy" /></Field>
                      </div>
                      <button className="btn btn-sm" type="submit">Review settings</button>
                    </form>
                  </div>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="settings" title="No class guide yet" message="Save the class guide from the Settings tab first." />}
      </Card>
      <ManageActions classId={classId} app="class_settings" label="class settings" />
    </section>
  );
}

export function ClassManagePanel(props: Props) {
  const { classId, className, students, history } = props;
  return (
    <div className="stack">
      <Card>
        <CardHeader
          title={`Manage ${className}`}
          subtitle="Classroom setup, roster notes, invitations and the management actions for resources, groups, participation and settings. Use search above to filter these records."
        />
        <div className="card-body row wrap">
          <a className="btn btn-sm" href="#setup">Setup</a>
          <a className="btn btn-sm" href="#roster">Roster notes</a>
          <a className="btn btn-sm" href="#invites">Invitations</a>
          <a className="btn btn-sm" href="#resources">Resources</a>
          <a className="btn btn-sm" href="#groups">Groups</a>
          <a className="btn btn-sm" href="#participation">Participation</a>
          <a className="btn btn-sm" href="#settings">Settings</a>
          <span className="badge">{students.length} enrolled students</span>
        </div>
      </Card>
      <SetupSection classId={classId} rows={props.setup} />
      <RosterSection classId={classId} rows={props.roster} students={students} />
      <InviteSection classId={classId} rows={props.invites} />
      <ResourceSection classId={classId} rows={props.resources} />
      <GroupSection classId={classId} rows={props.groups} students={students} />
      <ParticipationSection classId={classId} rows={props.participation} />
      <SettingsSection classId={classId} rows={props.settings} />
      <Card>
        <CardHeader title="Classroom management history" subtitle="Creates, edits, shares, notifications and reviews for this class." />
        <div className="card-body">
          <AuditHistory rows={history} />
        </div>
      </Card>
    </div>
  );
}
