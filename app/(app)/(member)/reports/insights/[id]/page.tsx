import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { one } from "@/lib/db";
import { Badge, Card, CardHeader, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Progress report" };

type Row = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; meta: string | null; created_at: string;
};
function parse(value: string | null): { student_id?: string; class_id?: string; shared_with?: string[]; guardian_ids?: string[]; review_note?: string; metrics?: Record<string, number | null>; generated_at?: string } {
  try { const row = JSON.parse(value || "{}"); return row && typeof row === "object" ? row : {}; } catch { return {}; }
}

export default async function ProgressReportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const report = await one<Row>("SELECT * FROM records WHERE id = ? AND app = 'student_progress_report'", id);
  if (!report) notFound();
  const meta = parse(report.meta);
  let allowed = false;
  if (isStaff(user) && user.school_id === report.school_id) {
    allowed = report.owner_id === user.id || isSchoolAdmin(user) || (meta.shared_with || []).includes(user.id);
  } else if (user.role === "student") {
    allowed = meta.student_id === user.id;
  } else if (user.role === "parent") {
    if ((meta.guardian_ids || []).includes(user.id)) {
      const link = await one("SELECT 1 FROM parent_links WHERE parent_id = ? AND student_id = ? AND status = 'verified'", user.id, meta.student_id || "");
      allowed = !!link;
    }
  }
  if (!allowed) notFound();
  if (user.role === "student" && report.status === "archived") redirect("/reports");

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href={isStaff(user) ? "/reports/insights" : "/reports"}>{isStaff(user) ? "Progress insights" : "Reports"}</Link><Icon name="chevron-right" size={12} /><span>{report.title}</span></div>
      <PageHeader eyebrow="Progress report" title={report.title} subtitle={`${report.subtitle || "Class"} · snapshot ${meta.generated_at ? formatDateTime(meta.generated_at) : formatDateTime(report.created_at)}`} actions={<Badge tone={report.status === "reviewed" ? "green" : "blue"}>{report.status}</Badge>} />
      <div className="grid grid-4 mb-3">
        <Stat label="Grade average" value={meta.metrics?.grade_average != null ? `${meta.metrics.grade_average}%` : "—"} hint={`${meta.metrics?.graded_submissions ?? 0} graded submissions`} icon="progress" tone="green" />
        <Stat label="Attendance" value={meta.metrics?.attendance_rate != null ? `${meta.metrics.attendance_rate}%` : "—"} hint={`${meta.metrics?.attendance_days ?? 0} recorded days`} icon="attendance" />
        <Stat label="Missing work" value={String(meta.metrics?.missing_assignments ?? 0)} hint="Past due and not submitted" icon="warning" tone="amber" />
        <Stat label="Quiz average" value={meta.metrics?.quiz_average != null ? `${meta.metrics.quiz_average}%` : "—"} hint={`${meta.metrics?.quiz_attempts ?? 0} attempts`} icon="assess" tone="purple" />
      </div>
      <Card>
        <CardHeader title="Teacher note" subtitle="Written for this snapshot. Scores stay in the school gradebook." />
        <div className="card-body stack-sm">
          <p className="small" style={{ margin: 0 }}>{report.body || "No note was added to this report."}</p>
          <div className="tiny muted">Owner {report.owner_id === user.id ? "you" : "school staff"} · created {formatDateTime(report.created_at)}</div>
          {meta.review_note ? <div className="alert alert-success"><strong>Administrator review:</strong> {meta.review_note}</div> : null}
          <div className="row wrap"><Badge tone="green">School-scoped snapshot</Badge>{meta.review_note ? <Badge tone="purple">reviewed</Badge> : null}</div>
        </div>
      </Card>
    </div>
  );
}
