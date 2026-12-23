import Link from "next/link";
import { redirect } from "next/navigation";
import { all } from "@/lib/db";
import { requireUser, ROLE_LABELS } from "@/lib/auth";
import { PageHeader, Card, CardHeader, Empty, Badge, Alert, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import {
  saveCommRecord, shareCommRecord, notifyCommRecord, reviewCommRecord, organizeCommRecord, archiveCommRecord,
  saveFamilyEngagement, shareFamilyEngagement, notifyFamilyEngagement, reviewFamilyEngagement, organizeFamilyEngagement, archiveFamilyEngagement,
  saveMessagePreference, shareMessagePreference, notifyMessagePreference, reviewMessagePreference, organizeMessagePreference, archiveMessagePreference,
} from "@/app/actions/parent-admin";
import { canReadFamilyRow, familyAccessFor, metaOf, type FamilyApp, type FamilyRow } from "./family-data";

export const metadata = { title: "Family communication" };

type StudentOption = { id: string; name: string; grade_level: string | null };
type GuardianOption = { student_id: string; id: string; name: string; email: string };
type StaffOption = { id: string; name: string; role: string };

const TABS: Array<{ key: string; app: FamilyApp; label: string }> = [
  { key: "records", app: "comm_record", label: "Communication records" },
  { key: "engagement", app: "family_engagement", label: "Family engagement" },
  { key: "preferences", app: "message_preference", label: "Message preferences" },
];

function stringMeta(meta: Record<string, unknown>, key: string): string {
  const value = meta[key];
  return typeof value === "string" ? value : "";
}

function dateValue(value: string): string {
  if (!value) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
}

export default async function FamilyCommunicationPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; q?: string; record?: string; view?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  const access = await familyAccessFor(user);
  if (!access.staff && user.role !== "parent") redirect("/dashboard");
  const params = await searchParams;
  const tab = TABS.some((item) => item.key === params.tab) ? String(params.tab) : "records";
  const active = TABS.find((item) => item.key === tab)!;
  const app = active.app;
  const staff = access.staff;
  const admin = access.admin;
  const includeArchived = params.view === "archived";
  const q = (params.q || "").trim().toLowerCase();

  const rawRows = await all<FamilyRow>(
    `SELECT id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at
     FROM records WHERE school_id = ? AND app = ? ${includeArchived ? "" : "AND status <> 'archived'"}
     ORDER BY updated_at DESC LIMIT 250`,
    user.school_id, app
  );
  const visibleRows = rawRows.filter((row) => canReadFamilyRow(user, access, row));
  const studentIds = [...new Set(visibleRows.map((row) => stringMeta(metaOf(row), "student_id")).filter(Boolean))];
  const studentRows = studentIds.length
    ? await all<{ id: string; name: string; grade_level: string | null }>(
      `SELECT id, name, grade_level FROM users WHERE school_id = ? AND role = 'student' AND id IN (${studentIds.map(() => "?").join(",")})`,
      user.school_id, ...studentIds
    )
    : [];
  const studentById = new Map(studentRows.map((row) => [row.id, row]));
  const rows = (q
    ? visibleRows.filter((row) => {
      const meta = metaOf(row);
      const student = studentById.get(stringMeta(meta, "student_id"));
      return row.title.toLowerCase().includes(q) || (row.body || "").toLowerCase().includes(q) || (row.subtitle || "").toLowerCase().includes(q) || (student?.name || "").toLowerCase().includes(q);
    })
    : visibleRows
  ).sort((a, b) => Number(metaOf(b).pinned === true) - Number(metaOf(a).pinned === true));

  let detail: FamilyRow | undefined;
  if (params.record) {
    detail = rawRows.find((row) => row.id === params.record);
    if (detail && !canReadFamilyRow(user, access, detail)) detail = undefined;
  }
  const detailMeta = detail ? metaOf(detail) : {};
  const detailStudentId = stringMeta(detailMeta, "student_id");
  const detailHistory = detail && (staff || admin)
    ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
      `SELECT al.id, al.action, al.created_at, u.name AS actor_name FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND al.target = ? ORDER BY al.created_at DESC LIMIT 20`,
      user.school_id, detail.id
    )
    : [];

  const eligibleStudents: StudentOption[] = staff
    ? access.studentIds.length
      ? await all<StudentOption>(
        `SELECT id, name, grade_level FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'
         AND id IN (${access.studentIds.map(() => "?").join(",")}) ORDER BY name`,
        user.school_id, ...access.studentIds
      )
      : []
    : [];
  const guardians = staff && eligibleStudents.length
    ? await all<GuardianOption>(
      `SELECT pl.student_id, p.id, p.name, p.email FROM parent_links pl JOIN users p ON p.id = pl.parent_id
       WHERE pl.student_id IN (${eligibleStudents.map(() => "?").join(",")}) AND pl.status = 'verified' AND p.school_id = ? AND p.status = 'active'
       ORDER BY p.name`,
      ...eligibleStudents.map((student) => student.id), user.school_id
    )
    : [];
  const guardianById = new Map(guardians.map((guardian) => [guardian.id, guardian]));
  const shareStaff = staff
    ? await all<StaffOption>(
      "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent' AND id <> ? ORDER BY name",
      user.school_id, user.id
    )
    : [];

  const studentsForForm = eligibleStudents.length ? eligibleStudents : studentRows;
  const defaultStudent = studentsForForm[0]?.id || "";
  const values = {
    student_id: detailStudentId || stringMeta(detailMeta, "student_id") || defaultStudent,
    guardian_id: stringMeta(detailMeta, "guardian_id") || "",
    channel: stringMeta(detailMeta, "preferred_channel") || stringMeta(detailMeta, "channel") || "in_app",
    frequency: stringMeta(detailMeta, "frequency") || "immediate",
    language: stringMeta(detailMeta, "language") || "English",
    quiet_hours: stringMeta(detailMeta, "quiet_hours"),
    notes: stringMeta(detailMeta, "notes"),
    event_date: dateValue(stringMeta(detailMeta, "event_date")) || new Date().toISOString().slice(0, 10),
    hours: stringMeta(detailMeta, "hours") ? String(detailMeta.hours) : "0",
    outcome: stringMeta(detailMeta, "outcome"),
    occurred_at: dateValue(stringMeta(detailMeta, "occurred_at")) || new Date().toISOString().slice(0, 10),
    follow_up_at: dateValue(stringMeta(detailMeta, "follow_up_at")),
    shared_with_family: detailMeta.shared_with_family !== false,
  };

  const createAction = app === "comm_record" ? saveCommRecord : app === "family_engagement" ? saveFamilyEngagement : saveMessagePreference;
  const shareAction = app === "comm_record" ? shareCommRecord : app === "family_engagement" ? shareFamilyEngagement : shareMessagePreference;
  const notifyAction = app === "comm_record" ? notifyCommRecord : app === "family_engagement" ? notifyFamilyEngagement : notifyMessagePreference;
  const reviewAction = app === "comm_record" ? reviewCommRecord : app === "family_engagement" ? reviewFamilyEngagement : reviewMessagePreference;
  const organizeAction = app === "comm_record" ? organizeCommRecord : app === "family_engagement" ? organizeFamilyEngagement : organizeMessagePreference;
  const archiveAction = app === "comm_record" ? archiveCommRecord : app === "family_engagement" ? archiveFamilyEngagement : archiveMessagePreference;

  const titleForTab = tab === "records" ? "Communication records" : tab === "engagement" ? "Family engagement" : "Message preferences";
  const subtitleForTab = tab === "records"
    ? "A private, school-scoped log of family calls, emails, meetings and notes. Only staff who teach the student, the owner, explicit staff shares and school administrators can read it."
    : tab === "engagement"
      ? "Track workshops, volunteering, meetings and family support. Guardians see only records shared with their verified child."
      : "Record the family's preferred channel, frequency, language and quiet hours. These preferences are stored in-app; Schoolink does not send email or SMS without a provider.";

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Family communication"
        title={staff ? "Family communication hub" : "Your family record"}
        subtitle={staff ? `${subtitleForTab} Every read and write is checked again on the server.` : "Communication and engagement records your school chose to share with your verified family account."}
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/connect">Connect</Link>{staff ? <a className="btn btn-sm" href={`/api/connect/families/export?type=${tab}`}><Icon name="download" /> Scoped CSV</a> : null}</div>}
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "created" ? "Record created." : params.saved === "edited" ? "Record updated." : params.saved === "shared" ? "Shared with the selected staff member and notified in-app." : params.saved === "notified" ? "Verified guardians received an in-app notification." : params.saved === "reviewed" ? "Review saved." : params.saved === "organized" ? "Pin state changed." : params.saved === "archived" ? "Record archived." : "Record restored."}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <div style={{ maxWidth: "100%", overflowX: "auto" }}>
        <Tabs items={TABS.map((item) => ({ href: `/connect/families?tab=${item.key}`, label: item.label, active: tab === item.key }))} />
      </div>

      <div className="grid grid-3 mb-2">
        <Card className="card-pad"><div className="stat-label">Visible records</div><div className="stat-value">{rows.length}</div><div className="stat-hint">{includeArchived ? "Including archived" : "Active records"}</div></Card>
        <Card className="card-pad"><div className="stat-label">Linked students</div><div className="stat-value">{new Set(rows.map((row) => stringMeta(metaOf(row), "student_id"))).size}</div><div className="stat-hint">{staff ? `${eligibleStudents.length} students in scope` : "Verified family links only"}</div></Card>
        <Card className="card-pad"><div className="stat-label">Reviewed</div><div className="stat-value">{rows.filter((row) => row.status === "reviewed" || row.status === "confirmed").length}</div><div className="stat-hint">A review stores the reviewer and time</div></Card>
      </div>

      <Card className="mb-2">
        <CardHeader title={titleForTab} subtitle={`${rows.length} record${rows.length === 1 ? "" : "s"}${q ? ` for “${params.q}”` : ""}`} action={
          <form action="/connect/families" method="get" className="row wrap" style={{ gap: 6, flexBasis: "100%", minWidth: 0 }}>
            <input type="hidden" name="tab" value={tab} />
            <input name="q" defaultValue={params.q || ""} placeholder="Search family records" aria-label="Search family records" style={{ width: "100%", maxWidth: 180, minWidth: 0 }} />
            <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
            <Link className="btn btn-sm btn-ghost" href={`/connect/families?tab=${tab}${includeArchived ? "&view=archived" : ""}`}>{includeArchived ? "Active" : "Archived"}</Link>
          </form>
        } />
        {rows.length ? (
          <div className="list">
            {rows.map((row) => {
              const meta = metaOf(row);
              const student = studentById.get(stringMeta(meta, "student_id"));
              const guardian = guardianById.get(stringMeta(meta, "guardian_id"));
              return (
                <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name={tab === "preferences" ? "settings" : tab === "engagement" ? "users" : "connect"} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Link href={`/connect/families?tab=${tab}&record=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link>
                      <Badge tone={row.status === "reviewed" || row.status === "confirmed" ? "green" : row.status === "archived" ? "default" : "blue"}>{row.status}</Badge>
                      <Badge>{row.subtitle || "record"}</Badge>
                      {meta.pinned === true ? <Badge tone="amber">Pinned</Badge> : null}
                    </div>
                    <div className="sub">{student?.name || "Student"}{guardian ? ` · ${guardian.name}` : ""}{stringMeta(meta, "occurred_at") ? ` · ${dateValue(stringMeta(meta, "occurred_at"))}` : ""}{stringMeta(meta, "event_date") ? ` · ${dateValue(stringMeta(meta, "event_date"))}` : ""}</div>
                    <div className="tiny muted truncate" style={{ marginTop: 2 }}>{row.body}</div>
                  </div>
                  {staff ? <Link className="btn btn-sm" href={`/connect/families?tab=${tab}&record=${row.id}`}>Open</Link> : null}
                </div>
              );
            })}
          </div>
        ) : <Empty icon="connect" title="No family records yet" message={staff ? "Create the first record for a student you teach." : "Your school has not shared a family record with you yet."} />}
      </Card>

      {staff ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title={detail ? `Edit ${detail.title}` : `New ${tab === "records" ? "communication record" : tab === "engagement" ? "engagement record" : "message preference"}`} subtitle={detail ? `Status: ${detail.status}. Editing keeps the audit trail.` : "Saved to this school only. Required fields are checked on the server."} />
              <form action={createAction}>
                <div className="card-body">
                  {detail ? <input type="hidden" name="record_id" value={detail.id} /> : null}
                  <div className="form-grid">
                    <div>
                      <label htmlFor="family-student">Student</label>
                      <select id="family-student" name="student_id" defaultValue={values.student_id} required disabled={!studentsForForm.length}>
                        <option value="">Choose a student</option>
                        {studentsForForm.map((student) => <option key={student.id} value={student.id}>{student.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="family-guardian">Guardian</label>
                      <select id="family-guardian" name="guardian_id" defaultValue={values.guardian_id}>
                        <option value="">First verified guardian</option>
                        {guardians.map((guardian) => <option key={guardian.id} value={guardian.id}>{guardian.name} · {guardian.email}</option>)}
                      </select>
                    </div>
                  </div>

                  {tab === "records" ? (
                    <>
                      <div className="form-grid">
                        <div><label htmlFor="record-type">Contact type</label><select id="record-type" name="type" defaultValue={detail?.subtitle || "call"}><option value="call">Phone call</option><option value="email">Email</option><option value="meeting">Meeting</option><option value="note">Note</option></select></div>
                        <div><label htmlFor="record-channel">Channel</label><select id="record-channel" name="channel" defaultValue={values.channel}><option value="phone">Phone</option><option value="email">Email</option><option value="in_app">In-app</option><option value="in_person">In person</option></select></div>
                        <div><label htmlFor="record-direction">Direction</label><select id="record-direction" name="direction" defaultValue={stringMeta(detailMeta, "direction") || "outgoing"}><option value="outgoing">School to family</option><option value="incoming">Family to school</option><option value="internal">Internal note</option></select></div>
                        <div><label htmlFor="record-occurred">Date</label><input id="record-occurred" name="occurred_at" type="date" defaultValue={values.occurred_at} /></div>
                        <div><label htmlFor="record-follow">Follow-up</label><input id="record-follow" name="follow_up_at" type="date" defaultValue={values.follow_up_at} /></div>
                      </div>
                      <div><label htmlFor="record-title">Subject</label><input id="record-title" name="title" defaultValue={detail?.title || ""} maxLength={160} required placeholder="e.g. Science project support" /></div>
                      <div><label htmlFor="record-body">Summary</label><textarea id="record-body" name="body" rows={4} maxLength={6000} required defaultValue={detail?.body || ""} placeholder="What was discussed, agreed or needs follow-up?" /></div>
                    </>
                  ) : null}

                  {tab === "engagement" ? (
                    <>
                      <div className="form-grid">
                        <div><label htmlFor="engage-type">Activity type</label><select id="engage-type" name="type" defaultValue={detail?.subtitle || "workshop"}><option value="workshop">Workshop</option><option value="volunteer">Volunteer</option><option value="meeting">Meeting</option><option value="event">Event</option><option value="support">Family support</option></select></div>
                        <div><label htmlFor="engage-date">Activity date</label><input id="engage-date" name="event_date" type="date" defaultValue={values.event_date} /></div>
                        <div><label htmlFor="engage-hours">Hours</label><input id="engage-hours" name="hours" type="number" min={0} max={999} step={0.5} defaultValue={values.hours} /></div>
                      </div>
                      <div><label htmlFor="engage-title">Title</label><input id="engage-title" name="title" defaultValue={detail?.title || ""} maxLength={160} required placeholder="e.g. Family science evening" /></div>
                      <div><label htmlFor="engage-body">Description</label><textarea id="engage-body" name="body" rows={4} maxLength={6000} required defaultValue={detail?.body || ""} placeholder="What did the family take part in?" /></div>
                      <div><label htmlFor="engage-outcome">Outcome</label><input id="engage-outcome" name="outcome" maxLength={600} defaultValue={values.outcome} placeholder="Optional result or next step" /></div>
                    </>
                  ) : null}

                  {tab === "preferences" ? (
                    <>
                      <div className="form-grid">
                        <div><label htmlFor="pref-channel">Preferred channel</label><select id="pref-channel" name="channel" defaultValue={values.channel}><option value="in_app">In-app</option><option value="phone">Phone</option><option value="email">Email</option><option value="in_person">In person</option></select></div>
                        <div><label htmlFor="pref-frequency">Frequency</label><select id="pref-frequency" name="frequency" defaultValue={values.frequency}><option value="immediate">Immediate</option><option value="daily">Daily summary</option><option value="weekly">Weekly summary</option></select></div>
                        <div><label htmlFor="pref-language">Language</label><select id="pref-language" name="language" defaultValue={values.language}>{["English", "Spanish", "French", "Arabic", "Chinese", "Other"].map((language) => <option key={language} value={language}>{language}</option>)}</select></div>
                      </div>
                      <div><label htmlFor="pref-quiet">Quiet hours</label><input id="pref-quiet" name="quiet_hours" maxLength={60} defaultValue={values.quiet_hours} placeholder="e.g. 20:00–07:00" /></div>
                      <div><label htmlFor="pref-notes">Notes</label><textarea id="pref-notes" name="notes" rows={3} maxLength={1200} defaultValue={values.notes} placeholder="Accessibility, language or contact notes" /></div>
                    </>
                  ) : null}

                  <label className="check"><input type="checkbox" name="shared_with_family" defaultChecked={values.shared_with_family} /> Share this record with the verified guardian</label>
                  <button className="btn btn-primary" type="submit"><Icon name={detail ? "save" : "plus"} /> {detail ? "Save changes" : "Create record"}</button>
                  {!studentsForForm.length ? <p className="hint">No students are in your scope. A class teacher or administrator must enroll a student first.</p> : null}
                </div>
              </form>
            </Card>

            {detail ? (
              <Card>
                <CardHeader title="Record actions" subtitle="Every action writes an audit row and rechecks the school scope." />
                <div className="card-body stack-sm">
                  <form action={shareAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="record_id" value={detail.id} />
                    <div style={{ flex: "1 1 200px" }}><label htmlFor="share-staff">Share with staff</label><select id="share-staff" name="target_user_id" required defaultValue=""><option value="">Choose a staff member</option>{shareStaff.map((member) => <option key={member.id} value={member.id}>{member.name} · {ROLE_LABELS[member.role] || member.role}</option>)}</select></div>
                    <button className="btn btn-sm" type="submit" style={{ marginBottom: 13 }}><Icon name="share" /> Share</button>
                  </form>
                  <div className="row wrap">
                    <form action={notifyAction}><input type="hidden" name="record_id" value={detail.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify guardians</button></form>
                    <form action={organizeAction}><input type="hidden" name="record_id" value={detail.id} /><button className="btn btn-sm" type="submit"><Icon name="star" /> {detailMeta.pinned === true ? "Unpin" : "Pin"}</button></form>
                    <form action={archiveAction}><input type="hidden" name="record_id" value={detail.id} /><input type="hidden" name="restore" value={detail.status === "archived" ? "1" : "0"} /><button className="btn btn-sm btn-ghost" type="submit">{detail.status === "archived" ? "Restore" : "Archive"}</button></form>
                  </div>
                  <form action={reviewAction} className="stack-sm">
                    <input type="hidden" name="record_id" value={detail.id} />
                    <label htmlFor="review-note">Review note</label>
                    <textarea id="review-note" name="review_note" rows={2} maxLength={1200} placeholder="Confirm the record is complete and accurate" />
                    <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                  </form>
                </div>
              </Card>
            ) : null}
          </div>

          <div className="stack">
            <Card>
              <CardHeader title="Family safety rules" />
              <div className="card-body small stack-sm">
                <p style={{ margin: 0 }}>Only the owner, an administrator, an explicit staff share, or a teacher of the student can read a record.</p>
                <p style={{ margin: 0 }}>A guardian sees only a shared record for a verified child. Another family and another school never see it.</p>
                <p style={{ margin: 0 }}>Email, SMS and push are not configured. Notifications are in-app only and stay inside Schoolink.</p>
              </div>
            </Card>
            {detail ? (
              <Card>
                <CardHeader title="History" subtitle="Audit entries for this record." />
                <div className="card-body">
                  {detailHistory.length ? detailHistory.map((entry) => (
                    <div key={entry.id} className="row-between small" style={{ padding: "4px 0", gap: 8 }}>
                      <span className="mono tiny">{entry.action}</span>
                      <span className="muted tiny">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span>
                    </div>
                  )) : <p className="small muted" style={{ margin: 0 }}>No audit entries yet. Create, share, notify or review the record to add one.</p>}
                </div>
              </Card>
            ) : null}
            {detail ? (
              <Card>
                <CardHeader title="Record snapshot" />
                <div className="card-body stack-sm small">
                  <div className="row-between"><span>Owner</span><strong>{staff ? "School staff" : "School"}</strong></div>
                  <div className="row-between"><span>Student</span><strong>{studentById.get(detailStudentId)?.name || "—"}</strong></div>
                  <div className="row-between"><span>Guardian notified</span><strong>{stringMeta(detailMeta, "notified_at") ? formatDateTime(stringMeta(detailMeta, "notified_at")) : "Not yet"}</strong></div>
                  <div className="row-between"><span>Staff shares</span><strong>{(Array.isArray(detailMeta.shared_with) ? detailMeta.shared_with : []).length}</strong></div>
                  <div className="row-between"><span>Created</span><strong>{formatDateTime(detail.created_at)}</strong></div>
                </div>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}

      {!staff ? (
        <Card className="mt-2">
          <CardHeader title="Your family records" subtitle="Only communication your school shared with your verified account appears here." />
          <div className="card-body">
            {rows.length ? (
              <div className="stack-sm">
                {rows.map((row) => {
                  const meta = metaOf(row);
                  return (
                    <div key={row.id} className="card card-pad" style={{ background: "var(--surface-2)" }}>
                      <div className="row wrap" style={{ gap: 6 }}><strong>{row.title}</strong><Badge tone={row.status === "reviewed" || row.status === "confirmed" ? "green" : "blue"}>{row.status}</Badge><Badge>{row.subtitle || "record"}</Badge></div>
                      <p className="small" style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{row.body}</p>
                      <div className="tiny muted" style={{ marginTop: 4 }}>{stringMeta(meta, "occurred_at") ? formatDateTime(stringMeta(meta, "occurred_at")) : stringMeta(meta, "event_date") ? formatDateTime(stringMeta(meta, "event_date")) : formatDateTime(row.updated_at)}</div>
                    </div>
                  );
                })}
              </div>
            ) : <p className="small muted" style={{ margin: 0 }}>No shared family records yet. Contact your school office if you expect to see one.</p>}
          </div>
        </Card>
      ) : null}

      {staff ? (
        <p className="tiny muted mt-2" style={{ marginBottom: 0 }}>
          {admin ? "Administrator view: every record in this school." : "Teacher view: only students you teach, plus records you own or that another staff member shared with you."} Credit: Made By Anyel Gonzalez.
        </p>
      ) : null}
    </div>
  );
}
