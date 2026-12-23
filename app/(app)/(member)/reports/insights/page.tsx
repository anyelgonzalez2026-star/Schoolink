import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  notifyProgressGuardianAction,
  organizeAssessmentRecordAction,
  reviewAssessmentRecordAction,
  saveProgressReportAction,
  shareAssessmentRecordAction,
} from "@/app/actions/assess-analytics-advanced";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Progress reports" };

type Meta = {
  class_id?: string; student_id?: string; note?: string; shared_with?: string[];
  review_note?: string; pinned?: boolean; guardian_ids?: string[];
  metrics?: Record<string, number | null>; generated_at?: string;
};
type Row = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; updated_at: string; owner_name?: string;
};
function parse(value: string | null): Meta {
  try { const row = JSON.parse(value || "{}"); return row && typeof row === "object" ? row as Meta : {}; } catch { return {}; }
}

export default async function ProgressReportsPage({ searchParams }: {
  searchParams: Promise<{ q?: string; report?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) redirect("/reports");
  const sp = await searchParams;
  const admin = isSchoolAdmin(user);
  const q = (sp.q || "").trim().toLowerCase().slice(0, 120);
  const [rows, classes, targets] = await Promise.all([
    all<Row>(`SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
      WHERE r.app = 'student_progress_report' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 100`, user.school_id),
    classesFor(user),
    all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE school_id = ? AND status = 'active'
      AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name`, user.school_id, user.id),
  ]);
  const visible = rows.filter((row) => {
    const meta = parse(row.meta);
    const canSee = row.owner_id === user.id || admin || (meta.shared_with || []).includes(user.id);
    return canSee && (!q || `${row.title} ${row.subtitle || ""} ${row.body || ""}`.toLowerCase().includes(q));
  });
  const selected = sp.report ? visible.find((row) => row.id === sp.report) : undefined;
  const meta = parse(selected?.meta || null);
  const canManage = !!selected && (selected.owner_id === user.id || admin);
  const classIds = classes.map((c) => c.id);
  const students = classIds.length ? await all<{ id: string; name: string; class_id: string; class_name: string }>(
    `SELECT u.id, u.name, e.class_id, c.name AS class_name FROM enrollments e
     JOIN users u ON u.id = e.user_id JOIN classes c ON c.id = e.class_id
     WHERE e.class_id IN (${classIds.map(() => "?").join(",")}) AND e.status = 'enrolled'
       AND u.role = 'student' AND u.status = 'active' ORDER BY c.name, u.name`,
    ...classIds
  ) : [];
  const history = selected ? await all<{ action: string; created_at: string; actor_name: string | null }>(
    `SELECT l.action, l.created_at, u.name AS actor_name FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.target = ? ORDER BY l.created_at DESC LIMIT 15`, selected.id
  ) : [];
  const notice = sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div>
    : sp.saved ? <div className="alert alert-success mb-2">Progress report {sp.saved}.</div> : null;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/reports">Reports</Link><Icon name="chevron-right" size={12} /><span>Progress insights</span></div>
      <PageHeader
        eyebrow="Student progress"
        title="Progress reports and guardian sharing"
        subtitle="Build a dated snapshot from real grades, attendance, missing work and quiz attempts. Share it only with named staff or verified guardians."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/reports"><Icon name="reports" /> Reports</Link><a className="btn btn-sm" href="/api/assess-advanced/export?type=progress"><Icon name="download" /> Progress CSV</a></div>}
      />
      {notice}
      <div className="grid grid-4 mb-3">
        <Stat label="Reports" value={visible.length} hint="Visible to you" icon="reports" tone="green" />
        <Stat label="Reviewed" value={visible.filter((row) => row.status === "reviewed").length} hint="Administrator checked" icon="checkCircle" tone="purple" />
        <Stat label="Shared" value={visible.filter((row) => (parse(row.meta).shared_with || []).length).length} hint="Named staff" icon="share" />
        <Stat label="Guardian notices" value={visible.filter((row) => (parse(row.meta).guardian_ids || []).length).length} hint="Verified links only" icon="users" tone="amber" />
      </div>

      <Card className="mb-3">
        <CardHeader title="Find a progress report" action={
          <form method="get" action="/reports/insights" className="row wrap" style={{ gap: 6, flexBasis: "100%", minWidth: 0 }}>
            <input name="q" defaultValue={sp.q || ""} placeholder="Search student or class" aria-label="Search progress reports" style={{ width: "100%", maxWidth: 220, minWidth: 0 }} />
            <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
          </form>
        } />
        <div className="list">
          {visible.length ? visible.map((row) => {
            const rowMeta = parse(row.meta);
            return (
              <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="list-icon"><Icon name={rowMeta.pinned ? "star" : "progress"} /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 6 }}><Link href={`/reports/insights?report=${row.id}`} className="title" style={{ color: "inherit" }}>{row.title}</Link><Badge tone={row.status === "reviewed" ? "green" : row.status === "archived" ? "default" : "blue"}>{row.status}</Badge></div>
                  <div className="sub">{row.subtitle || "Class"} · grade {rowMeta.metrics?.grade_average != null ? `${rowMeta.metrics.grade_average}%` : "—"} · attendance {rowMeta.metrics?.attendance_rate != null ? `${rowMeta.metrics.attendance_rate}%` : "—"} · {row.owner_name || "Staff"}</div>
                </div>
                <Link className="btn btn-sm" href={`/reports/insights?report=${row.id}`}>Open</Link>
              </div>
            );
          }) : <div className="card-body"><Empty icon="reports" title="No progress reports" message="Create a report from a class and student below." /></div>}
        </div>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selected.subtitle || "Class"} · snapshot ${meta.generated_at ? formatDateTime(meta.generated_at) : formatDateTime(selected.created_at)}`} action={<div className="row" style={{ gap: 6 }}><Link className="btn btn-sm" href={`/reports/insights/${selected.id}`}>Open view</Link><Link className="btn btn-sm" href="/reports/insights">Close</Link></div>} />
              <div className="card-body stack-sm">
                <div className="grid grid-4">
                  <Stat label="Grade" value={meta.metrics?.grade_average != null ? `${meta.metrics.grade_average}%` : "—"} hint={`${meta.metrics?.graded_submissions ?? 0} graded`} icon="progress" tone="green" />
                  <Stat label="Attendance" value={meta.metrics?.attendance_rate != null ? `${meta.metrics.attendance_rate}%` : "—"} hint={`${meta.metrics?.attendance_days ?? 0} days`} icon="attendance" />
                  <Stat label="Missing" value={String(meta.metrics?.missing_assignments ?? 0)} hint="Past due" icon="warning" tone="amber" />
                  <Stat label="Quiz average" value={meta.metrics?.quiz_average != null ? `${meta.metrics.quiz_average}%` : "—"} hint={`${meta.metrics?.quiz_attempts ?? 0} attempts`} icon="assess" tone="purple" />
                </div>
                {selected.body ? <p className="small" style={{ margin: 0 }}>{selected.body}</p> : null}
                {canManage ? <div className="row wrap" style={{ gap: 6 }}>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="progress" /><input type="hidden" name="record_id" value={selected.id} /><input type="hidden" name="mode" value="pin" /><button className="btn btn-sm" type="submit"><Icon name="star" /> {meta.pinned ? "Unpin" : "Pin"}</button></form>
                  <form action={organizeAssessmentRecordAction}><input type="hidden" name="record_type" value="progress" /><input type="hidden" name="record_id" value={selected.id} /><input type="hidden" name="mode" value={selected.status === "archived" ? "restore" : "archive"} /><button className="btn btn-sm btn-ghost" type="submit">{selected.status === "archived" ? "Restore" : "Archive"}</button></form>
                </div> : null}
                {canManage ? <form action={shareAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="progress" /><input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Share with staff" htmlFor="progress-share"><select id="progress-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{targets.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form> : null}
                {canManage ? <form action={notifyProgressGuardianAction}><input type="hidden" name="report_id" value={selected.id} /><button className="btn btn-sm" type="submit"><Icon name="users" /> Notify verified guardian</button></form> : null}
                {admin ? <form action={reviewAssessmentRecordAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="record_type" value="progress" /><input type="hidden" name="record_id" value={selected.id} />
                  <Field label="Review note" htmlFor="progress-review"><input id="progress-review" name="review_note" required maxLength={1200} defaultValue={meta.review_note || ""} /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                </form> : null}
                {canManage ? <details><summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Update the report note</summary>
                  <form action={saveProgressReportAction} className="stack-sm mt-1">
                    <input type="hidden" name="report_id" value={selected.id} />
                    <input type="hidden" name="class_id" value={meta.class_id || ""} />
                    <input type="hidden" name="student_id" value={meta.student_id || ""} />
                    <Field label="Note" htmlFor="progress-edit-note"><textarea id="progress-edit-note" name="note" rows={3} defaultValue={selected.body || meta.note || ""} maxLength={3000} /></Field>
                    <button className="btn btn-sm" type="submit"><Icon name="save" /> Save note and refresh metrics</button>
                  </form>
                </details> : null}
                {history.length ? <div className="stack-sm"><h3 style={{ fontSize: 13 }}>History</h3>{history.map((entry) => <div key={`${entry.action}-${entry.created_at}`} className="row-between tiny muted"><span>{entry.action}</span><span>{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</span></div>)}</div> : null}
              </div>
            </Card>
          ) : (
            <Card><div className="card-body"><Empty icon="reports" title="Choose a progress report" message="Open a report to review, share, or send it to a verified guardian." /></div></Card>
          )}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="Create a progress report" subtitle="A snapshot of the student's current records in one class." />
            <form action={saveProgressReportAction}>
              <div className="card-body stack-sm">
                <Field label="Class" htmlFor="progress-class" required><select id="progress-class" name="class_id" required defaultValue=""><option value="" disabled>Choose a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                <Field label="Student" htmlFor="progress-student" required><select id="progress-student" name="student_id" required defaultValue=""><option value="" disabled>Choose an enrolled student</option>{students.map((student) => <option key={`${student.class_id}-${student.id}`} value={student.id}>{student.name} · {student.class_name}</option>)}</select></Field>
                <Field label="Note" htmlFor="progress-note"><textarea id="progress-note" name="note" rows={4} maxLength={3000} placeholder="What should the family and staff know?" /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create report</button>
              </div>
            </form>
          </Card>
          <Card><CardHeader title="Guardian visibility" /><div className="card-body small muted stack-sm"><p style={{ margin: 0 }}>A guardian gets a report only after a teacher sends it. The account must have a verified link to the student.</p><p style={{ margin: 0 }}>Other guardians, other students and other schools cannot open the report.</p><Badge tone="green">Verified links only</Badge></div></Card>
        </div>
      </div>
    </div>
  );
}
