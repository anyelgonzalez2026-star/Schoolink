import Link from "next/link";
import { redirect } from "next/navigation";
import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { familyAccessFor, verifiedFamilyLinks } from "@/app/(app)/(member)/connect/families/family-data";
import {
  createParentAccountAction, editParentAccountAction, manageParentAccountAction, reissueParentActivationAction,
  organizeFamilyLinkAction, shareFamilyLinkAction,
  createTeacherMessageAction, manageTeacherMessageAction,
  editAnnouncementAction, manageAnnouncementAction,
  createTranslationReviewAction, reviewTranslationReviewAction,
  editConferenceAction, manageConferenceAction,
} from "@/app/actions/parent-comm-wave13";
import { TOPICS, parseFamilyMeta } from "@/lib/parent-comm-tools";

export const metadata = { title: "Family communication workspace" };

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; meta: string | null;
  created_at: string; updated_at: string;
};
type StaffOption = { id: string; name: string; role: string };
type StudentOption = { id: string; name: string };

const TABS = TOPICS.map((topic) => ({ href: `/connect/families/communication?tab=${topic.key}`, label: topic.label, key: topic.key }));

function action(handler: (formData: FormData) => Promise<void>) {
  return handler;
}

export default async function FamilyCommunicationWorkspacePage({ searchParams }: {
  searchParams: Promise<{ tab?: string; q?: string; record?: string; saved?: string; error?: string; activation?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id) redirect("/dashboard");
  if (!isStaff(user)) redirect("/connect/families");
  const access = await familyAccessFor(user);
  if (!access.staff) redirect("/connect/families");
  const admin = access.admin || isSchoolAdmin(user);
  const params = await searchParams;
  const requested = TABS.some((tab) => tab.key === params.tab) ? String(params.tab) : "parent_account";
  const tab = !admin && requested === "announcement" ? "parent_account" : requested;
  const topic = TOPICS.find((row) => row.key === tab)!;
  const q = (params.q || "").trim().toLowerCase();

  const staff = await all<StaffOption>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name",
    user.school_id, user.id
  );
  const studentIds = access.studentIds.slice(0, 200);
  const students = studentIds.length
    ? await all<StudentOption>(
      `SELECT id, name FROM users WHERE school_id = ? AND role = 'student' AND id IN (${studentIds.map(() => "?").join(",")}) ORDER BY name`,
      user.school_id, ...studentIds
    )
    : [];

  let rows: RecordRow[] = [];
  let links: Array<{ id: string; parent_name: string; parent_email: string; student_name: string; status: string; created_at: string }> = [];
  let announcements: Array<{ id: string; subject: string; class_id: string | null; created_by: string; created_at: string; body: string | null; author_name: string | null }> = [];

  if (tab === "family_link") {
    links = (await verifiedFamilyLinks(user.school_id)).filter((link) => link.status === "verified");
    if (q) links = links.filter((link) => `${link.parent_name} ${link.parent_email} ${link.student_name}`.toLowerCase().includes(q));
  } else if (tab === "announcement") {
    announcements = await all(
      `SELECT t.id, t.subject, t.class_id, t.created_by, t.created_at,
         (SELECT m.body FROM messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS body,
         u.name AS author_name
       FROM threads t LEFT JOIN users u ON u.id = t.created_by
       WHERE t.school_id = ? AND t.type = 'announcement' ${admin ? "" : "AND (t.class_id IS NULL OR t.created_by = ?)"}
       ORDER BY t.created_at DESC LIMIT 100`,
      ...(admin ? [user.school_id] : [user.school_id, user.id])
    ) as typeof announcements;
    if (q) announcements = announcements.filter((row) => `${row.subject} ${row.body || ""} ${row.author_name || ""}`.toLowerCase().includes(q));
  } else {
    rows = await all<RecordRow>(
      `SELECT id, school_id, app, owner_id, title, subtitle, body, status, meta, created_at, updated_at
       FROM records WHERE school_id = ? AND app = ? ORDER BY updated_at DESC LIMIT 200`,
      user.school_id, topic.app
    );
    if (q) rows = rows.filter((row) => `${row.title} ${row.subtitle || ""} ${row.body || ""} ${row.status}`.toLowerCase().includes(q));
  }

  // Detail view.
  let detail: RecordRow | undefined;
  let detailLink: typeof links[number] | undefined;
  let detailAnnouncement: typeof announcements[number] | undefined;
  if (params.record) {
    if (tab === "family_link") detailLink = links.find((link) => link.id === params.record);
    else if (tab === "announcement") {
      detailAnnouncement = announcements.find((row) => row.id === params.record)
        || (await all<typeof announcements[number]>(
          `SELECT t.id, t.subject, t.class_id, t.created_by, t.created_at,
             (SELECT m.body FROM messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS body,
             u.name AS author_name
           FROM threads t LEFT JOIN users u ON u.id = t.created_by
           WHERE t.id = ? AND t.school_id = ? AND t.type = 'announcement'`, params.record, user.school_id
        ))[0];
    } else {
      detail = rows.find((row) => row.id === params.record)
        || await one<RecordRow>(
          "SELECT id, school_id, app, owner_id, title, subtitle, body, status, meta, created_at, updated_at FROM records WHERE id = ? AND app = ? AND school_id = ?",
          params.record, topic.app, user.school_id
        );
    }
  }
  const detailMeta = detail ? parseFamilyMeta(detail.meta) : {};
  const targetId = detail?.id || detailLink?.id || detailAnnouncement?.id || "";
  const history = targetId
    ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
      `SELECT al.id, al.action, al.created_at, u.name AS actor_name FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND al.target = ? ORDER BY al.created_at DESC LIMIT 20`,
      user.school_id, targetId
    )
    : [];
  const canManageDetail = detail ? admin || detail.owner_id === user.id : admin;

  const feedback = params.error
    ? <Alert tone="danger">{params.error}</Alert>
    : params.saved
      ? <Alert tone="success">Saved: {params.saved}.</Alert>
      : null;

  return (
    <div className="fade-in">
      <PageHeader
        title="Family communication workspace"
        subtitle="Parent accounts, verified links, teacher messages, announcements, accessibility reviews and conferences. In-app notifications only; email and SMS need an owner provider."
        actions={<Link className="btn" href="/connect/families"><Icon name="arrowLeft" /> Family hub</Link>}
      />
      <Tabs items={TABS.filter((row) => admin || row.key !== "announcement").map((row) => ({ href: row.href, label: row.label, active: row.key === tab }))} />
      {feedback}
      {params.activation ? (
        <Alert tone="success" title="Send this one-time activation link to the guardian">
          The account stays pending until the guardian sets a password here:{" "}
          <Link href={`/activate-parent?token=${encodeURIComponent(params.activation)}`} style={{ fontWeight: 650 }}>
            /activate-parent?token={params.activation.slice(0, 8)}…
          </Link>{" "}
          The link expires in seven days and stops working after one use. Only share it with the verified guardian.
        </Alert>
      ) : null}
      <Card>
        <CardHeader title={topic.label} subtitle="Search and open a record to edit, organise, share or review it." />
        <div className="card-body">
          <form method="get" className="row wrap" style={{ gap: 8 }}>
            <input type="hidden" name="tab" value={tab} />
            <input name="q" defaultValue={params.q || ""} placeholder="Search this topic" aria-label="Search" />
            <button className="btn" type="submit">Search</button>
            <Link prefetch={false} className="btn ghost" href={`/api/connect/families/communication/export?tab=${tab}`}>Export CSV</Link>
          </form>
          {tab === "family_link" ? (
            links.length ? (
              <div className="list">
                {links.map((link) => (
                  <div key={link.id} className="list-item">
                    <div className="list-icon"><Icon name="link" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{link.parent_name} → {link.student_name}</div>
                      <div className="tiny muted">{link.parent_email} · verified · {formatDateTime(link.created_at)}</div>
                    </div>
                    <Link className="btn small" href={`/connect/families/communication?tab=family_link&record=${link.id}`}>Open</Link>
                  </div>
                ))}
              </div>
            ) : <Empty icon="link" title="No verified family links" message="Verified links appear here after an administrator approves them." />
          ) : tab === "announcement" ? (
            announcements.length ? (
              <div className="list">
                {announcements.map((row) => (
                  <div key={row.id} className="list-item">
                    <div className="list-icon"><Icon name="bell" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{row.subject}</div>
                      <div className="tiny muted">{row.class_id ? "Class announcement" : "School-wide"} · {row.author_name || "Staff"} · {formatDateTime(row.created_at)}</div>
                    </div>
                    <Link className="btn small" href={`/connect/families/communication?tab=announcement&record=${row.id}`}>Open</Link>
                  </div>
                ))}
              </div>
            ) : <Empty icon="bell" title="No announcements" message="Create one from Connect, then return here to edit, organise or share it." />
          ) : rows.length ? (
            <div className="list">
              {rows.map((row) => (
                <div key={row.id} className="list-item">
                  <div className="list-icon"><Icon name="comment" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{row.title} {parseFamilyMeta(row.meta).pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                    <div className="tiny muted">{row.subtitle || topic.label} · {row.status} · {formatDateTime(row.updated_at)}</div>
                  </div>
                  <Link className="btn small" href={`/connect/families/communication?tab=${tab}&record=${row.id}`}>Open</Link>
                </div>
              ))}
            </div>
          ) : <Empty icon="users" title={`No ${topic.label.toLowerCase()} records`} message="Use the form below to add the first record." />
          }
        </div>
      </Card>

      {detail || detailLink || detailAnnouncement ? (
        <Card>
          <CardHeader
            title={detail?.title || (detailAnnouncement ? detailAnnouncement.subject : `${detailLink?.parent_name} → ${detailLink?.student_name}`)}
            subtitle={`${topic.label} · ${detail?.status || (detailAnnouncement ? "published" : "verified")}`}
          />
          <div className="card-body stack">
            {detail?.body ? <p style={{ whiteSpace: "pre-wrap" }}>{detail.body}</p> : null}
            {detailAnnouncement?.body ? <p style={{ whiteSpace: "pre-wrap" }}>{detailAnnouncement.body}</p> : null}
            {detailLink ? <p className="small muted">{detailLink.parent_email} is a verified guardian of {detailLink.student_name}.</p> : null}
            {detail?.subtitle && tab !== "family_link" ? <p className="small muted">Channel / type: {detail.subtitle}</p> : null}
            {detail && detailMeta.labels?.length ? <p className="small muted">Labels: {detailMeta.labels.join(", ")}</p> : null}
            {detailMeta.shared_with?.length ? <p className="small muted">Shared with {detailMeta.shared_with.length} staff member(s).</p> : null}
            {detailMeta.review?.status ? <p className="small muted">Review: {detailMeta.review.status}{detailMeta.review.note ? ` — ${detailMeta.review.note}` : ""}</p> : null}

            {tab === "announcement" && detailAnnouncement && admin ? (
              <form action={action(editAnnouncementAction)} className="stack-sm">
                <input type="hidden" name="record_id" value={detailAnnouncement.id} />
                <Field label="Subject" htmlFor="ann-title"><input id="ann-title" name="title" defaultValue={detailAnnouncement.subject} required maxLength={160} /></Field>
                <Field label="Message" htmlFor="ann-body"><textarea id="ann-body" name="body" defaultValue={detailAnnouncement.body || ""} required rows={4} /></Field>
                <button className="btn" type="submit">Save announcement</button>
              </form>
            ) : null}

            {tab === "conference" && detail ? (
              <form action={action(editConferenceAction)} className="stack-sm">
                <input type="hidden" name="record_id" value={detail.id} />
                <Field label="Title" htmlFor="conf-title"><input id="conf-title" name="title" defaultValue={detail.title} required maxLength={160} /></Field>
                <Field label="Location" htmlFor="conf-loc"><input id="conf-loc" name="location" defaultValue={String(detailMeta.location || "")} maxLength={160} /></Field>
                <Field label="Notes" htmlFor="conf-body"><textarea id="conf-body" name="body" defaultValue={detail.body || ""} rows={3} /></Field>
                <Field label="Status" htmlFor="conf-status">
                  <select id="conf-status" name="status" defaultValue={detail.status}>
                    {["open", "closed", "cancelled"].map((status) => <option key={status} value={status}>{status}</option>)}
                  </select>
                </Field>
                <Field label="Date" htmlFor="conf-date"><input id="conf-date" name="starts_at" type="date" defaultValue={String(detailMeta.starts_at || "").slice(0, 10)} /></Field>
                <button className="btn" type="submit">Save conference slot</button>
              </form>
            ) : null}

            {canManageDetail && tab !== "announcement" && tab !== "family_link" && detail ? (
              <form action={action(editParentAccountAction)} className="stack-sm">
                <input type="hidden" name="record_id" value={detail.id} />
                <input type="hidden" name="op" value="edit_parent" />
                <Field label="Name" htmlFor="pa-name"><input id="pa-name" name="name" defaultValue={detail.title} maxLength={120} /></Field>
                <Field label="Email" htmlFor="pa-email"><input id="pa-email" name="email" type="email" defaultValue={detail.subtitle || ""} /></Field>
                <Field label="Notes" htmlFor="pa-notes"><textarea id="pa-notes" name="notes" defaultValue={detail.body || ""} rows={3} /></Field>
                <button className="btn" type="submit">Save parent account</button>
              </form>
            ) : null}

            {tab === "parent_account" && detail && admin ? (
              <div className="row wrap" style={{ gap: 12 }}>
                {detail.status === "pending" ? (
                  <form action={action(reissueParentActivationAction)}>
                    <input type="hidden" name="record_id" value={detail.id} />
                    <button className="btn small" type="submit">Reissue activation link</button>
                  </form>
                ) : null}
                <form action={action(manageParentAccountAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="organize" />
                  <Field label="Labels" htmlFor="pa-labels"><input id="pa-labels" name="labels" defaultValue={(detailMeta.labels || []).join(", ")} placeholder="priority, new" /></Field>
                  <button className="btn small" type="submit">Organise</button>
                </form>
                <form action={action(manageParentAccountAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="share" />
                  <Field label="Share with" htmlFor="pa-share"><select id="pa-share" name="target_user_id">{staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <button className="btn small" type="submit">Share</button>
                </form>
                <form action={action(manageParentAccountAction)}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="notify" />
                  <button className="btn small" type="submit">Notify parent</button>
                </form>
                <form action={action(manageParentAccountAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="review" />
                  <Field label="Decision" htmlFor="pa-decision"><select id="pa-decision" name="decision"><option value="approved">Approve</option><option value="changes_requested">Changes requested</option><option value="rejected">Reject</option></select></Field>
                  <Field label="Note" htmlFor="pa-note"><input id="pa-note" name="review_note" maxLength={200} /></Field>
                  <button className="btn small" type="submit">Review</button>
                </form>
              </div>
            ) : null}

            {tab === "teacher_message" && detail ? (
              <div className="row wrap" style={{ gap: 12 }}>
                <form action={action(manageTeacherMessageAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="organize" />
                  <Field label="Labels" htmlFor="tm-labels"><input id="tm-labels" name="labels" defaultValue={(detailMeta.labels || []).join(", ")} /></Field>
                  <button className="btn small" type="submit">Organise</button>
                </form>
                <form action={action(manageTeacherMessageAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="share" />
                  <Field label="Share with" htmlFor="tm-share"><select id="tm-share" name="target_user_id">{staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <button className="btn small" type="submit">Share</button>
                </form>
                <form action={action(manageTeacherMessageAction)}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="notify" />
                  <button className="btn small" type="submit">Notify guardian</button>
                </form>
                {admin ? (
                  <form action={action(manageTeacherMessageAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="record_id" value={detail.id} />
                    <input type="hidden" name="op" value="review" />
                    <Field label="Decision" htmlFor="tm-decision"><select id="tm-decision" name="decision"><option value="approved">Approve</option><option value="changes_requested">Changes requested</option><option value="rejected">Reject</option></select></Field>
                    <button className="btn small" type="submit">Review</button>
                  </form>
                ) : null}
              </div>
            ) : null}

            {tab === "conference" && detail ? (
              <div className="row wrap" style={{ gap: 12 }}>
                <form action={action(manageConferenceAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="organize" />
                  <Field label="Labels" htmlFor="cf-labels"><input id="cf-labels" name="labels" defaultValue={(detailMeta.labels || []).join(", ")} /></Field>
                  <button className="btn small" type="submit">Organise</button>
                </form>
                <form action={action(manageConferenceAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detail.id} />
                  <input type="hidden" name="op" value="share" />
                  <Field label="Share with" htmlFor="cf-share"><select id="cf-share" name="target_user_id">{staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <button className="btn small" type="submit">Share</button>
                </form>
                {admin ? (
                  <form action={action(manageConferenceAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="record_id" value={detail.id} />
                    <input type="hidden" name="op" value="review" />
                    <Field label="Decision" htmlFor="cf-decision"><select id="cf-decision" name="decision"><option value="approved">Approve</option><option value="changes_requested">Changes requested</option><option value="rejected">Reject</option></select></Field>
                    <button className="btn small" type="submit">Review</button>
                  </form>
                ) : null}
              </div>
            ) : null}

            {tab === "announcement" && detailAnnouncement && admin ? (
              <div className="row wrap" style={{ gap: 12 }}>
                <form action={action(manageAnnouncementAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detailAnnouncement.id} />
                  <input type="hidden" name="op" value="organize" />
                  <Field label="Labels" htmlFor="an-labels"><input id="an-labels" name="labels" /></Field>
                  <button className="btn small" type="submit">Organise</button>
                </form>
                <form action={action(manageAnnouncementAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_id" value={detailAnnouncement.id} />
                  <input type="hidden" name="op" value="share" />
                  <Field label="Share with" htmlFor="an-share"><select id="an-share" name="target_user_id">{staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <button className="btn small" type="submit">Share</button>
                </form>
              </div>
            ) : null}

            {tab === "family_link" && detailLink && admin ? (
              <div className="row wrap" style={{ gap: 12 }}>
                <form action={action(organizeFamilyLinkAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="link_id" value={detailLink.id} />
                  <Field label="Labels" htmlFor="fl-labels"><input id="fl-labels" name="labels" /></Field>
                  <button className="btn small" type="submit">Organise</button>
                </form>
                <form action={action(shareFamilyLinkAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="link_id" value={detailLink.id} />
                  <Field label="Share with" htmlFor="fl-share"><select id="fl-share" name="target_user_id">{staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <button className="btn small" type="submit">Share</button>
                </form>
              </div>
            ) : null}

            {tab === "translation_review" && detail ? (
              <form action={action(reviewTranslationReviewAction)} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                <input type="hidden" name="record_id" value={detail.id} />
                <Field label="Decision" htmlFor="tr-decision"><select id="tr-decision" name="decision"><option value="approved">Approve</option><option value="changes_requested">Changes requested</option><option value="rejected">Reject</option></select></Field>
                <Field label="Note" htmlFor="tr-note"><input id="tr-note" name="review_note" maxLength={200} /></Field>
                <button className="btn small" type="submit">Review translation</button>
              </form>
            ) : null}

            <div>
              <h3 className="h4">History</h3>
              {history.length ? (
                <div className="list">
                  {history.map((row) => (
                    <div key={row.id} className="list-item">
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div style={{ flex: 1 }}>
                        <div className="title" style={{ fontSize: 14 }}>{row.action}</div>
                        <div className="tiny muted">{row.actor_name || "System"} · {formatDateTime(row.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <p className="small muted">No changes recorded yet.</p>}
            </div>
          </div>
        </Card>
      ) : null}

      {admin ? (
        <Card>
          <CardHeader title="New parent account" subtitle="Creates a pending parent login in your school. A student link stays pending until an administrator verifies it." />
          <div className="card-body">
            <form action={action(createParentAccountAction)} className="form-grid">
              <Field label="Parent name" htmlFor="new-parent-name"><input id="new-parent-name" name="name" required maxLength={120} /></Field>
              <Field label="Email" htmlFor="new-parent-email"><input id="new-parent-email" name="email" type="email" required /></Field>
              <Field label="Student (optional)" htmlFor="new-parent-student">
                <select id="new-parent-student" name="student_id"><option value="">No link yet</option>{students.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
              </Field>
              <Field label="Notes" htmlFor="new-parent-notes"><input id="new-parent-notes" name="notes" maxLength={400} /></Field>
              <button className="btn" type="submit">Create parent account</button>
            </form>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="New teacher message" subtitle="Messages reach verified guardians in the app only. Email and SMS stay off until a provider is configured." />
        <div className="card-body">
          <form action={action(createTeacherMessageAction)} className="form-grid">
            <Field label="Student" htmlFor="tm-student"><select id="tm-student" name="student_id" required>{students.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
            <Field label="Subject" htmlFor="tm-title"><input id="tm-title" name="title" required maxLength={160} /></Field>
            <Field label="Message" htmlFor="tm-body"><textarea id="tm-body" name="body" rows={3} required /></Field>
            <Field label="Send now" htmlFor="tm-send"><input id="tm-send" name="send_now" type="checkbox" /> <span className="small">Notify verified guardians now</span></Field>
            <button className="btn" type="submit">Save teacher message</button>
          </form>
        </div>
      </Card>

      <Card>
        <CardHeader title="New accessibility review" subtitle="Record a manual translation or accessibility check. No machine translation is performed." />
        <div className="card-body">
          <form action={action(createTranslationReviewAction)} className="form-grid">
            <Field label="Title" htmlFor="tr-title"><input id="tr-title" name="title" required maxLength={160} /></Field>
            <Field label="Language" htmlFor="tr-lang"><input id="tr-lang" name="language" defaultValue="Spanish" maxLength={40} /></Field>
            <Field label="Source text" htmlFor="tr-source"><textarea id="tr-source" name="source_text" rows={3} required /></Field>
            <Field label="Manual translation" htmlFor="tr-translated"><textarea id="tr-translated" name="translated_text" rows={3} /></Field>
            <button className="btn" type="submit">Save review record</button>
          </form>
        </div>
      </Card>
    </div>
  );
}
