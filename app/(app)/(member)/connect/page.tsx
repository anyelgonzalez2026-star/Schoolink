import Link from "next/link";
import { requireUser, isSchoolAdmin, isStaff, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  contactOptions, createAnnouncement, createThread,
  createConferenceSlot, bookConferenceSlot, cancelConferenceBooking, closeConferenceSlot,
} from "@/app/actions/communication";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { FamilyUpdateBoard } from "@/components/communication/FamilyUpdateBoard";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Connect" };

type SlotMeta = { class_id?: string | null; teacher_id?: string; teacher_name?: string; starts_at?: string; duration_min?: number; location?: string | null };
type ConferenceSlot = { id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null; created_at: string };
type ConferenceBooking = { id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string };
type CommRecord = {
  id: string; subject: string; type: string; class_id: string | null; created_at: string; class_name: string | null;
  creator_name: string | null; message_count: number; flagged_count: number; last_at: string | null;
};

function parseSlot(value: string | null): SlotMeta {
  try { return JSON.parse(value || "{}") as SlotMeta; } catch { return {}; }
}
export default async function ConnectPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; q?: string; error?: string; created?: string; booked?: string; cancelled?: string; records_q?: string; records_type?: string; family_update?: string; family_q?: string; family_status?: string; family_category?: string; family_class?: string; family_saved?: string; family_error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const canConference = isStaff(user) || user.role === "parent";
  const familyAccess = isStaff(user) || user.role === "parent";
  const tab = params.tab === "family" && familyAccess ? "family" : params.tab === "conferences" && canConference ? "conferences" : params.tab === "records" && isStaff(user) ? "records" : "messages";
  const conversationQ = (params.q || "").trim().toLowerCase();
  const threadFilter = conversationQ
    ? "AND (lower(t.subject) LIKE ? OR EXISTS (SELECT 1 FROM messages sm WHERE sm.thread_id = t.id AND lower(sm.body) LIKE ?))"
    : "";
  const threads = await all<{ id: string; subject: string; type: string; class_id: string | null; last_message: string | null; last_at: string | null; unread: number; names: string | null }>(
    `SELECT t.id, t.subject, t.type, t.class_id,
       (SELECT body FROM messages m WHERE m.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_message,
       (SELECT created_at FROM messages m WHERE m.thread_id = t.id ORDER BY created_at DESC LIMIT 1) AS last_at,
       (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.sender_id != ? AND (tm.last_read_at IS NULL OR m.created_at > tm.last_read_at)) AS unread,
       (SELECT string_agg(u.name, ', ') FROM thread_members tm2 JOIN users u ON u.id = tm2.user_id WHERE tm2.thread_id = t.id AND u.id != ?) AS names
     FROM threads t JOIN thread_members tm ON tm.thread_id = t.id AND tm.user_id = ?
     ${threadFilter}
     ORDER BY COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id), t.created_at) DESC`,
    user.id, user.id, user.id, ...(conversationQ ? [`%${conversationQ}%`, `%${conversationQ}%`] : [])
  );
  const contacts = await contactOptions();
  const allClasses = await classesFor(user);
  const classes = allClasses.filter((c) => c.my_role === "teacher" || isSchoolAdmin(user));
  const classNames = new Map(allClasses.map((c) => [c.id, c.name]));
  const files = user.school_id
    ? await all<{ id: string; name: string }>(
      `SELECT id, name FROM files WHERE school_id = ? AND deleted_at IS NULL
       AND (owner_id = ? OR visibility = 'school' OR ? = 1) ORDER BY created_at DESC LIMIT 30`,
      user.school_id, user.id, ["admin", "principal", "it_admin"].includes(user.role) ? 1 : 0
    )
    : [];
  const canAnnounce = isStaff(user);
  const unreadTotal = threads.reduce((n, t) => n + Number(t.unread), 0);

  const children = user.role === "parent"
    ? await all<{ id: string; name: string; class_ids: string | null }>(
      `SELECT u.id, u.name, string_agg(e.class_id, ',') AS class_ids
       FROM parent_links pl JOIN users u ON u.id = pl.student_id
       LEFT JOIN enrollments e ON e.user_id = u.id
       WHERE pl.parent_id = ? AND pl.status = 'verified' GROUP BY u.id ORDER BY u.name`, user.id
    )
    : [];
  const childClassIds = new Set(children.flatMap((c) => (c.class_ids || "").split(",").filter(Boolean)));
  const rawSlots = user.school_id && (isStaff(user) || user.role === "parent")
    ? await all<ConferenceSlot>(
      `SELECT id, owner_id, title, subtitle, body, status, visibility, meta, created_at
       FROM records WHERE app = 'conference_slot' AND school_id = ? ORDER BY created_at DESC LIMIT 80`, user.school_id
    )
    : [];
  const visibleSlots = rawSlots
    .filter((slot) => {
      const meta = parseSlot(slot.meta);
      if (!meta.starts_at || new Date(meta.starts_at).getTime() < Date.now() - 3600000) return false;
      if (isSchoolAdmin(user) || ["counselor", "it_admin"].includes(user.role)) return true;
      if (user.role === "parent") {
        return (slot.status === "open" || slot.status === "booked") && (!meta.class_id || childClassIds.has(meta.class_id));
      }
      if (isStaff(user)) return meta.teacher_id === user.id || (!!meta.class_id && classes.some((c) => c.id === meta.class_id));
      return false;
    })
    .sort((a, b) => String(parseSlot(a.meta).starts_at || "").localeCompare(String(parseSlot(b.meta).starts_at || "")));
  const slotIds = new Set(visibleSlots.map((s) => s.id));
  const activeBookings = user.school_id
    ? (await all<ConferenceBooking>(
      "SELECT id, owner_id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'conference_booking' AND school_id = ? AND status = 'booked'",
      user.school_id
    )).filter((b) => slotIds.has(b.title))
    : [];
  const bookingForSlot = new Map(activeBookings.map((b) => [b.title, b]));

  const recordsQ = (params.records_q || "").trim().toLowerCase();
  const recordsType = ["announcement", "direct", "group", "class"].includes(String(params.records_type || "")) ? String(params.records_type) : "";
  let records: CommRecord[] = [];
  if (isStaff(user) && user.school_id && tab === "records") {
    const clauses = ["t.school_id = ?"];
    const args: unknown[] = [user.school_id];
    if (!isSchoolAdmin(user)) {
      clauses.push(`(t.created_by = ? OR EXISTS (SELECT 1 FROM thread_members tm WHERE tm.thread_id = t.id AND tm.user_id = ?)
        OR (t.class_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM classes c2 WHERE c2.id = t.class_id AND (c2.teacher_id = ?
            OR EXISTS (SELECT 1 FROM enrollments e2 WHERE e2.class_id = c2.id AND e2.user_id = ? AND e2.role = 'co_teacher')))))`);
      args.push(user.id, user.id, user.id, user.id);
    }
    if (recordsType) { clauses.push("t.type = ?"); args.push(recordsType); }
    if (recordsQ) {
      clauses.push("(lower(t.subject) LIKE ? OR lower(COALESCE(c.name,'')) LIKE ? OR lower(COALESCE(u.name,'')) LIKE ?)");
      const like = `%${recordsQ}%`;
      args.push(like, like, like);
    }
    records = await all<CommRecord>(
      `SELECT t.id, t.subject, t.type, t.class_id, t.created_at, c.name AS class_name, u.name AS creator_name,
        (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS message_count,
        (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id AND m.flagged = 1) AS flagged_count,
        (SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id) AS last_at
       FROM threads t LEFT JOIN users u ON u.id = t.created_by LEFT JOIN classes c ON c.id = t.class_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.thread_id = t.id), t.created_at) DESC
       LIMIT 40`, ...args
    );
  }

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School communication"
        title="Connect"
        subtitle="School-controlled messages, family conferences, and official announcements. Every record stays inside your verified school."
        actions={<span className="badge badge-blue"><Icon name="connect" size={12} /> {unreadTotal} unread</span>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.created && tab !== "conferences" ? <div className="mb-2"><Alert tone="success">Conversation created.</Alert></div> : null}
      {params.created && tab === "conferences" ? <div className="mb-2"><Alert tone="success">Conference slot created.</Alert></div> : null}
      {params.booked ? <div className="mb-2"><Alert tone="success">Conference booked. The teacher was notified.</Alert></div> : null}
      {params.cancelled ? <div className="mb-2"><Alert tone="success">Conference booking cancelled.</Alert></div> : null}

      <Tabs items={[
        { href: "/connect", label: "Conversations", active: tab === "messages", count: threads.length },
        ...(canConference ? [{ href: "/connect?tab=conferences", label: "Conferences", active: tab === "conferences", count: visibleSlots.length }] : []),
        ...(familyAccess ? [{ href: "/connect?tab=family", label: "Family updates", active: tab === "family" }] : []),
        ...(familyAccess ? [{ href: "/connect/families", label: "Family records", active: false }] : []),
        ...(isStaff(user) ? [{ href: "/connect?tab=records", label: "Communication records", active: tab === "records" }] : []),
      ]} />

      {tab === "messages" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Conversations" subtitle={conversationQ ? `${threads.length} result${threads.length === 1 ? "" : "s"} for “${params.q}”` : `${threads.length} active thread${threads.length === 1 ? "" : "s"}`} action={<div className="row" style={{ gap: 6 }}><span className="badge">{unreadTotal} unread</span>{isStaff(user) ? <a className="btn btn-sm" href="/api/connect/export">CSV</a> : null}</div>} />
              <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
                <form method="get" action="/connect" className="row wrap" style={{ gap: 6 }}>
                  <input name="q" defaultValue={params.q || ""} placeholder="Search conversations" aria-label="Search conversations" style={{ flex: "1 1 180px" }} />
                  <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                  {conversationQ ? <Link className="btn btn-sm btn-ghost" href="/connect">Clear</Link> : null}
                </form>
              </div>
              {threads.length ? (
                <div className="list">
                  {threads.map((t) => (
                    <Link key={t.id} href={`/connect/${t.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "center", background: Number(t.unread) > 0 ? "color-mix(in srgb, var(--blue-soft) 45%, transparent)" : undefined }}>
                      <div className="avatar" style={{ background: t.type === "announcement" ? "#b45309" : t.type === "class" ? "#0e7490" : "#2563eb" }}>
                        <Icon name={t.type === "announcement" ? "bell" : t.type === "class" ? "classroom" : "connect"} size={16} />
                      </div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="row" style={{ gap: 7 }}>
                          <span className="title truncate">{t.subject}</span>
                          {t.type === "announcement" ? <Badge tone="amber">Announcement</Badge> : null}
                          {t.type === "class" ? <Badge tone="blue">Class</Badge> : null}
                          {Number(t.unread) > 0 ? <span className="nav-badge" style={{ marginLeft: 0, background: "var(--blue)", color: "#fff" }}>{t.unread}</span> : null}
                        </div>
                        <div className="sub truncate">{t.last_message || "No messages yet"}</div>
                        <div className="tiny muted" style={{ marginTop: 2 }}>{t.names || "Only you"} · {timeAgo(t.last_at)}</div>
                      </div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  ))}
                </div>
              ) : (
                <Empty icon="connect" title={conversationQ ? "No conversations match" : "No conversations yet"} message={conversationQ ? "Try another subject or message word." : "Start a school-safe conversation with a teacher, classmate, or family member."} />
              )}
            </Card>

            <Card>
              <CardHeader title="New conversation" subtitle="Only authorized school contacts appear here." />
              <form action={createThread}>
                <div className="card-body">
                  {contacts.length ? (
                    <>
                      <Field label="To" htmlFor="recipients" hint="Select one or more people. Messaging rules are enforced again on the server." required>
                        <select id="recipients" name="recipients" multiple size={Math.min(9, Math.max(4, contacts.length))} required>
                          {contacts.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.roleLabel}</option>)}
                        </select>
                      </Field>
                      <Field label="Subject" htmlFor="subject" required><input id="subject" name="subject" placeholder="What is this about?" required maxLength={160} /></Field>
                      <Field label="Message" htmlFor="body" required><textarea id="body" name="body" rows={4} placeholder="Write your message…" required maxLength={5000} /></Field>
                      <Field label="Attach a school file (optional)" htmlFor="file_id">
                        <select id="file_id" name="file_id" defaultValue="">
                          <option value="">No attachment</option>
                          {files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                      </Field>
                      <button className="btn btn-primary" type="submit"><Icon name="send" /> Send conversation</button>
                    </>
                  ) : <Alert tone="info">No school contacts are available for your role yet. Your school administrator can check your membership and class links.</Alert>}
                </div>
              </form>
            </Card>
          </div>

          <div className="stack">
            {canAnnounce ? (
              <Card>
                <CardHeader title="Post an announcement" subtitle={isSchoolAdmin(user) ? "School-wide or to a class you lead." : "To a class you teach."} />
                <form action={createAnnouncement}>
                  <div className="card-body">
                    <Field label="Audience" htmlFor="audience" required>
                      <select id="audience" name="audience" defaultValue={isSchoolAdmin(user) ? "school" : "class"}>
                        {isSchoolAdmin(user) ? <option value="school">Whole school</option> : null}
                        <option value="class">One class</option>
                      </select>
                    </Field>
                    <Field label="Class" htmlFor="class_id" hint="Required when the audience is one class.">
                      <select id="class_id" name="class_id" defaultValue="">
                        <option value="">Select a class</option>
                        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Title" htmlFor="title" required><input id="title" name="title" required maxLength={160} /></Field>
                    <Field label="Message" htmlFor="announcement-body" required><textarea id="announcement-body" name="body" rows={4} required maxLength={5000} /></Field>
                    <Field label="Priority" htmlFor="priority">
                      <select id="priority" name="priority" defaultValue="normal">
                        <option value="normal">Normal</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent (emergency only)</option>
                      </select>
                    </Field>
                    <label className="check"><input type="checkbox" name="require_ack" /> Require recipients to acknowledge</label>
                    <button className="btn btn-primary" type="submit"><Icon name="bell" /> Publish announcement</button>
                    <p className="hint">Urgent announcements are high-priority. Acknowledgement counts are visible to the author and school administrators.</p>
                  </div>
                </form>
              </Card>
            ) : (
              <Card>
                <CardHeader title="School-controlled messaging" />
                <div className="card-body small stack-sm">
                  <p className="muted" style={{ margin: 0 }}>Students can message classmates and staff who teach them. Parents can message their child&apos;s teachers. Messages can be reviewed by school administrators.</p>
                  <div className="alert alert-info" style={{ fontSize: 12 }}>Report a concern from any message with the <strong>Report</strong> button. School administrators receive an alert.</div>
                </div>
              </Card>
            )}

            <Card>
              <CardHeader title="Your messaging scope" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Role</span><strong>{ROLE_LABELS[user.role]}</strong></div>
                <div className="row-between"><span>School</span><strong>{user.school_name || "—"}</strong></div>
                <div className="row-between"><span>Available contacts</span><strong>{contacts.length}</strong></div>
                <div className="row-between"><span>Newest activity</span><span>{threads[0]?.last_at ? timeAgo(threads[0].last_at) : "—"}</span></div>
                <p className="tiny muted" style={{ margin: "4px 0 0" }}>Entering a school name never grants access. Staff and family links are verified separately.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "conferences" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card id="conferences">
              <CardHeader title="Parent-teacher conferences" subtitle={`${visibleSlots.length} upcoming slot${visibleSlots.length === 1 ? "" : "s"} · times in ${user.school_timezone || "school time"}`} />
              {visibleSlots.length ? (
                <div className="list">
                  {visibleSlots.map((slot) => {
                    const meta = parseSlot(slot.meta);
                    const booking = bookingForSlot.get(slot.id);
                    const mine = booking?.owner_id === user.id;
                    const canManageSlot = slot.owner_id === user.id || isSchoolAdmin(user);
                    return (
                      <div key={slot.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="meetings" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <span className="title">{meta.starts_at ? formatDateTime(meta.starts_at) : slot.title}</span>
                            <Badge tone={slot.status === "closed" ? "default" : booking ? "green" : "amber"}>{slot.status === "closed" ? "Closed" : booking ? "Booked" : "Open"}</Badge>
                            {meta.duration_min ? <span className="tiny muted">{meta.duration_min} min</span> : null}
                          </div>
                          <div className="sub">
                            {meta.teacher_name || "Teacher"}
                            {meta.class_id ? ` · ${classNames.get(meta.class_id) || "Class"}` : " · Whole school"}
                            {meta.location ? ` · ${meta.location}` : ""}
                          </div>
                          {slot.body ? <div className="tiny muted" style={{ marginTop: 2 }}>{slot.body}</div> : null}
                          {booking ? (
                            <div className="small" style={{ marginTop: 5 }}>
                              <strong>{mine ? "Your booking" : "Booked"}:</strong> {booking.subtitle || "Family"}
                              {booking.body ? <span className="muted"> · {booking.body}</span> : null}
                            </div>
                          ) : null}
                          {user.role === "parent" && slot.status === "open" && !booking ? (
                            <form action={bookConferenceSlot} className="row wrap" style={{ gap: 6, marginTop: 8, alignItems: "flex-end" }}>
                              <input type="hidden" name="slot_id" value={slot.id} />
                              <div className="field" style={{ margin: 0, minWidth: 180 }}>
                                <label htmlFor={`child-${slot.id}`}>Child</label>
                                <select id={`child-${slot.id}`} name="student_id" required>
                                  {children.filter((c) => !meta.class_id || (c.class_ids || "").split(",").includes(meta.class_id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </select>
                              </div>
                              <input name="note" placeholder="Topic (optional)" maxLength={1000} aria-label="Conference topic" style={{ maxWidth: 200 }} />
                              <button className="btn btn-sm btn-primary" type="submit">Book</button>
                            </form>
                          ) : null}
                          {booking && (mine || canManageSlot) ? (
                            <form action={cancelConferenceBooking} style={{ marginTop: 6 }}>
                              <input type="hidden" name="booking_id" value={booking.id} />
                              <button className="btn btn-sm btn-ghost" type="submit">Cancel booking</button>
                            </form>
                          ) : null}
                          {canManageSlot ? (
                            <form action={closeConferenceSlot} style={{ marginTop: 4 }}>
                              <input type="hidden" name="slot_id" value={slot.id} />
                              <button className="btn-link tiny" type="submit">{slot.status === "closed" ? "Reopen slot" : "Close slot"}</button>
                            </form>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <Empty icon="meetings" title="No conference slots" message={isStaff(user) ? "Create a slot for families to book." : "Your teachers have not opened conference slots yet."} />}
            </Card>
          </div>

          <div className="stack">
            {isStaff(user) ? (
              <Card>
                <CardHeader title="Create a conference slot" subtitle="Each slot can be booked by one family." />
                <form action={createConferenceSlot}>
                  <div className="card-body">
                    <Field label="Class" htmlFor="conference-class">
                      <select id="conference-class" name="class_id" defaultValue="">
                        <option value="">{isSchoolAdmin(user) || user.role === "counselor" ? "Whole school (admin)" : "Select a class"}</option>
                        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Date and time" htmlFor="conference-starts" required><input id="conference-starts" name="starts_at" type="datetime-local" required /></Field>
                    <div className="form-grid">
                      <Field label="Minutes" htmlFor="conference-duration"><select id="conference-duration" name="duration" defaultValue="20"><option value="10">10</option><option value="15">15</option><option value="20">20</option><option value="30">30</option><option value="45">45</option></select></Field>
                      <Field label="Location" htmlFor="conference-location"><input id="conference-location" name="location" placeholder="Room 204 or online" /></Field>
                    </div>
                    <Field label="Notes for families" htmlFor="conference-notes"><textarea id="conference-notes" name="notes" rows={3} placeholder="What should families prepare?" /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create slot</button>
                    <p className="hint">Times are shown in {user.school_timezone || "the school time zone"}. Families only see slots for their verified child&apos;s class.</p>
                  </div>
                </form>
              </Card>
            ) : (
              <Card>
                <CardHeader title="How conferences work" />
                <div className="card-body small stack-sm">
                  <p className="muted" style={{ margin: 0 }}>Only verified guardians can book. One family books each slot. You can cancel and choose another open slot.</p>
                  <p className="tiny muted" style={{ margin: 0 }}>Your child&apos;s teacher receives the booking and your topic note. Other families cannot see your booking.</p>
                </div>
              </Card>
            )}
          </div>
        </div>
      ) : null}

      {tab === "family" && familyAccess ? (
        <FamilyUpdateBoard user={user} classes={classes.map((c) => ({ id: c.id, name: c.name }))} params={params} />
      ) : null}

      {tab === "records" && isStaff(user) ? (
        <Card>
          <CardHeader title="Communication records" subtitle="Threads you created, joined, or teach. Administrators see the whole school. Private threads are not shown to other staff." />
          <form action="/connect" className="card-body row wrap" style={{ gap: 8 }}>
            <input type="hidden" name="tab" value="records" />
            <input name="records_q" defaultValue={params.records_q || ""} placeholder="Search subject, class, or author" aria-label="Search communication records" style={{ flex: 1, minWidth: 200 }} />
            <select name="records_type" defaultValue={params.records_type || ""} aria-label="Filter by record type">
              <option value="">All types</option>
              <option value="announcement">Announcements</option>
              <option value="direct">Direct</option>
              <option value="group">Group</option>
              <option value="class">Class</option>
            </select>
            <button className="btn btn-sm" type="submit">Filter</button>
          </form>
          {records.length ? (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Record</th><th>Type</th><th>Class</th><th className="num">Messages</th><th>Last activity</th></tr></thead>
                <tbody>
                  {records.map((r) => (
                    <tr key={r.id}>
                      <td><Link href={`/connect/${r.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{r.subject}</Link><div className="tiny muted">By {r.creator_name || "School"}{Number(r.flagged_count) ? ` · ${r.flagged_count} flagged` : ""}</div></td>
                      <td><Badge tone={r.type === "announcement" ? "amber" : r.type === "class" ? "blue" : "default"}>{r.type}</Badge></td>
                      <td className="small">{r.class_name || "—"}</td>
                      <td className="num">{r.message_count}</td>
                      <td className="small">{timeAgo(r.last_at || r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No communication records match this filter.</p></div>}
        </Card>
      ) : null}
    </div>
  );
}
