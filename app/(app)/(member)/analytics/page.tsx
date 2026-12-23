import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { PageHeader, Card, CardHeader, Stat, Badge, Empty, Field, Alert, Progress, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";
import {
  assessmentAnalysis, attendanceBreakdown, classMetrics, districtMetrics, engagementSummary,
  gradeDistribution, mean, parentChildren, parseFilters, parseScheduleMeta, pct, rangeInfo,
  recentAttempts, recentGrades, savedAnalytics, schoolMetrics, studentClasses, studentMetrics,
  trendSeries, type AnalyticsFilters, type ClassMetric,
} from "@/components/analytics/data";
import { BarChart, Ring, TrendChart } from "@/components/analytics/charts";
import {
  createAnalyticsSchedule, deleteAnalyticsNote, deleteAnalyticsSchedule, deleteAnalyticsSnapshot,
  runAnalyticsSchedule, saveAnalyticsNote, saveAnalyticsSnapshot,
} from "@/app/actions/analytics";
import { createAnalyticsView, deleteAnalyticsView } from "@/app/actions/analytics-extra";

export const metadata = { title: "Analytics" };

type SavedRow = { id: string; title: string; body: string | null; meta: string | null; owner_name: string; created_at: string };

function Notice({ sp }: { sp: Record<string, string | undefined> }) {
  if (sp.error) return <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div>;
  if (sp.scheduled) return <div className="mb-2"><Alert tone="success">Analytics schedule saved. It runs in-app and creates a saved snapshot.</Alert></div>;
  if (sp.ran) return <div className="mb-2"><Alert tone="success">Schedule ran. A new analytics snapshot was saved.</Alert></div>;
  if (sp.saved) return <div className="mb-2"><Alert tone="success">Analytics snapshot saved.</Alert></div>;
  if (sp.noted) return <div className="mb-2"><Alert tone="success">Analytics note saved.</Alert></div>;
  if (sp.deleted) return <div className="mb-2"><Alert tone="success">Saved analytics item removed.</Alert></div>;
  if (sp.saved_view === "deleted") return <div className="mb-2"><Alert tone="success">Saved view removed.</Alert></div>;
  if (sp.saved_view) return <div className="mb-2"><Alert tone="success">Saved view created. Apply it from the list below.</Alert></div>;
  return null;
}

function FilterBar({ filters, classes, childOptions, showClass = true }: {
  filters: AnalyticsFilters;
  classes: Array<{ id: string; name: string; term?: string | null }>;
  childOptions?: Array<{ id: string; name: string }>;
  showClass?: boolean;
}) {
  const terms = [...new Set(classes.map((c) => c.term).filter((t): t is string => !!t))].sort().reverse();
  return (
    <Card className="mb-3">
      <form method="get" className="card-body">
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, alignItems: "end" }}>
          <Field label="Date range" htmlFor="range">
            <select id="range" name="range" defaultValue={filters.range}>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
              <option value="term">Term records</option>
            </select>
          </Field>
          {showClass ? (
            <Field label="Class" htmlFor="class">
              <select id="class" name="class" defaultValue={filters.classId}>
                <option value="">All authorized classes</option>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          ) : null}
          {terms.length ? (
            <Field label="Term" htmlFor="term">
              <select id="term" name="term" defaultValue={filters.term}>
                <option value="">All terms</option>
                {terms.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
          ) : null}
          {childOptions ? (
            <Field label="Child" htmlFor="child">
              <select id="child" name="child" defaultValue={filters.childId}>
                <option value="">All verified children</option>
                {childOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          ) : null}
          <div className="row">
            <button className="btn btn-primary btn-sm" type="submit"><Icon name="filter" /> Apply filters</button>
            <Link href="/analytics" className="btn btn-sm">Reset</Link>
          </div>
        </div>
      </form>
    </Card>
  );
}

function ExportLinks({ filters, type, childId }: { filters: AnalyticsFilters; type: "student" | "family" | "class" | "school" | "district"; childId?: string }) {
  const base = (kind: string) => {
    const p = new URLSearchParams({ type: kind, range: filters.range });
    if (filters.classId) p.set("class", filters.classId);
    if (filters.term) p.set("term", filters.term);
    if (childId) p.set("child", childId);
    return `/api/analytics/export?${p.toString()}`;
  };
  const links = type === "student" ? [["student", "My CSV"]]
    : type === "family" ? [["family", "Family CSV"]]
      : type === "district" ? [["district", "District CSV"]]
        : [["class", "Class CSV"], ["attendance", "Attendance CSV"], ["assessments", "Assessments CSV"], ["engagement", "Engagement CSV"], ["trend", "Trend CSV"], ...(type === "school" ? [["school", "School CSV"]] : [])];
  return (
    <div className="row wrap">
      {links.map(([kind, label]) => <a key={kind} className="btn btn-sm" href={base(kind)}><Icon name="download" /> {label}</a>)}
    </div>
  );
}

function ClassTable({ rows }: { rows: ClassMetric[] }) {
  return (
    <TableWrap>
      <table className="data">
        <thead><tr><th>Class</th><th>Teacher</th><th className="num">Students</th><th>Attendance</th><th className="num">Average</th><th className="num">Missing</th><th className="num">Submission</th><th className="num">Engagement</th></tr></thead>
        <tbody>
          {rows.map((c) => {
            const att = pct(c.att_present, c.att_total);
            const sub = pct(c.submitted, c.expected);
            return (
              <tr key={c.id}>
                <td><strong>{c.name}</strong><div className="tiny muted">{c.subject || "Class"}{c.term ? ` · ${c.term}` : ""}</div></td>
                <td className="small">{c.teacher_name}</td>
                <td className="num">{c.students}</td>
                <td style={{ minWidth: 120 }}>{att != null ? <><div className="row-between tiny"><span>{att}%</span></div><Progress value={att} tone={att >= 90 ? "green" : att >= 75 ? "blue" : "amber"} /></> : <span className="tiny muted">No data</span>}</td>
                <td className="num">{c.avg_grade != null ? `${Math.round(c.avg_grade)}%` : "—"}</td>
                <td className="num">{c.missing}</td>
                <td className="num">{sub != null ? `${sub}%` : "—"}</td>
                <td className="num">{c.messages + c.reviews}</td>
              </tr>
            );
          })}
          {!rows.length ? <tr><td colSpan={8}><Empty icon="reports" title="No classes match these filters" message="Change the date range, term or class filter." /></td></tr> : null}
        </tbody>
      </table>
    </TableWrap>
  );
}

function SnapshotSummary({ meta }: { meta: string | null }) {
  try {
    const parsed = JSON.parse(meta || "{}") as { snapshot?: { scope?: string; classes?: ClassMetric[]; school?: { students?: number; average?: number | null; missing?: number } | null; metrics?: { average?: number | null; missing?: number }; children?: unknown[]; schools?: unknown[] } };
    const s = parsed.snapshot;
    if (!s) return <span className="tiny muted">Snapshot data unavailable</span>;
    if (s.scope === "student") return <span className="tiny muted">Student average {s.metrics?.average != null ? `${Math.round(s.metrics.average)}%` : "—"} · {s.metrics?.missing ?? 0} missing</span>;
    if (s.scope === "family") return <span className="tiny muted">{s.children?.length ?? 0} verified child record{(s.children?.length ?? 0) === 1 ? "" : "s"}</span>;
    if (s.scope === "district") return <span className="tiny muted">{s.schools?.length ?? 0} schools in the district snapshot</span>;
    if (s.scope === "school") return <span className="tiny muted">{s.school?.students ?? 0} students · average {s.school?.average != null ? `${Math.round(s.school.average)}%` : "—"} · {s.school?.missing ?? 0} missing</span>;
    return <span className="tiny muted">{s.classes?.length ?? 0} classes · average {mean((s.classes || []).map((c) => c.avg_grade)) != null ? `${Math.round(mean((s.classes || []).map((c) => c.avg_grade)) || 0)}%` : "—"}</span>;
  } catch {
    return <span className="tiny muted">Snapshot data unavailable</span>;
  }
}

function SavedAnalytics({ saved, filters, canSchedule }: {
  saved: { schedules: SavedRow[]; snapshots: SavedRow[]; notes: SavedRow[] };
  filters: AnalyticsFilters;
  canSchedule: boolean;
}) {
  return (
    <div className="grid grid-wide">
      <div className="stack">
        {canSchedule ? (
          <Card>
            <CardHeader title="Saved report schedules" subtitle="In-app schedules create a saved snapshot when run. No email delivery is claimed." />
            <div className="card-body">
              <form action={createAnalyticsSchedule} className="form-grid" style={{ marginBottom: 14 }}>
                <input type="hidden" name="range" value={filters.range} />
                <input type="hidden" name="class_id" value={filters.classId} />
                <input type="hidden" name="term" value={filters.term} />
                <Field label="Report" htmlFor="schedule-type">
                  <select id="schedule-type" name="report_type" defaultValue="overview">
                    <option value="overview">Overview</option><option value="attendance">Attendance</option><option value="grades">Grades</option>
                    <option value="assessments">Assessments</option><option value="engagement">Engagement</option><option value="trend">Trend</option>
                  </select>
                </Field>
                <Field label="Frequency" htmlFor="schedule-frequency">
                  <select id="schedule-frequency" name="frequency" defaultValue="weekly"><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
                </Field>
                <Field label="Note" htmlFor="schedule-note"><input id="schedule-note" name="note" maxLength={500} placeholder="Who is this for?" /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save schedule</button>
              </form>
              {saved.schedules.length ? saved.schedules.map((s) => {
                const meta = parseScheduleMeta(s.meta);
                return (
                  <div key={s.id} className="row-between" style={{ padding: "9px 0", borderTop: "1px solid var(--line)", gap: 10, alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0 }}>
                      <strong className="small">{s.title}</strong>
                      <div className="tiny muted">{meta.frequency || "weekly"} · {meta.filters?.range || "90"} day range · last run {meta.last_generated ? formatDateTime(meta.last_generated) : "never"}</div>
                      <div className="tiny muted">{meta.runs?.length ?? 0} run{(meta.runs?.length ?? 0) === 1 ? "" : "s"} · {s.owner_name}</div>
                    </div>
                    <div className="row" style={{ gap: 4 }}>
                      <form action={runAnalyticsSchedule}><input type="hidden" name="schedule_id" value={s.id} /><button className="btn btn-sm" type="submit">Run now</button></form>
                      <form action={deleteAnalyticsSchedule}><input type="hidden" name="schedule_id" value={s.id} /><button className="btn btn-sm btn-ghost" type="submit">Remove</button></form>
                    </div>
                  </div>
                );
              }) : <p className="small muted">No schedules yet.</p>}
            </div>
          </Card>
        ) : null}

        <Card>
          <CardHeader title="Saved snapshots" subtitle="A fixed copy of the metrics at the time it was saved." />
          <div className="card-body">
            {canSchedule ? (
              <form action={saveAnalyticsSnapshot} className="form-grid" style={{ marginBottom: 14 }}>
                <input type="hidden" name="range" value={filters.range} />
                <input type="hidden" name="class_id" value={filters.classId} />
                <input type="hidden" name="term" value={filters.term} />
                <Field label="Snapshot title" htmlFor="snapshot-title"><input id="snapshot-title" name="title" maxLength={140} placeholder="e.g. October board review" /></Field>
                <Field label="Note" htmlFor="snapshot-note"><input id="snapshot-note" name="note" maxLength={1000} placeholder="Optional context" /></Field>
                <Field label="Visibility" htmlFor="snapshot-visibility"><select id="snapshot-visibility" name="visibility" defaultValue="private"><option value="private">Only me</option><option value="school">School staff</option></select></Field>
                <button className="btn btn-sm" type="submit"><Icon name="save" /> Save snapshot</button>
              </form>
            ) : null}
            {saved.snapshots.length ? saved.snapshots.map((s) => (
              <div key={s.id} className="row-between" style={{ padding: "8px 0", borderTop: "1px solid var(--line)", gap: 10 }}>
                <div style={{ minWidth: 0 }}><strong className="small">{s.title}</strong><div className="tiny muted"><SnapshotSummary meta={s.meta} /> · {formatDateTime(s.created_at)} · {s.owner_name}</div></div>
                <form action={deleteAnalyticsSnapshot}><input type="hidden" name="snapshot_id" value={s.id} /><button className="btn btn-sm btn-ghost" type="submit">Remove</button></form>
              </div>
            )) : <p className="small muted">No saved snapshots yet.</p>}
          </div>
        </Card>
      </div>

      <div className="stack">
        <Card>
          <CardHeader title="Analytics notes" subtitle="Private by default. Staff can share a note with the school." />
          <div className="card-body">
            <form action={saveAnalyticsNote} className="stack-sm" style={{ marginBottom: 14 }}>
              <Field label="Title" htmlFor="note-title" required><input id="note-title" name="title" required maxLength={140} placeholder="What did you notice?" /></Field>
              <Field label="Note" htmlFor="note-body" required><textarea id="note-body" name="body" required rows={3} maxLength={4000} placeholder="Write the observation or next step." /></Field>
              <Field label="Tags" htmlFor="note-tags"><input id="note-tags" name="tags" maxLength={240} placeholder="attendance, grade 10, intervention" /></Field>
              <Field label="Visibility" htmlFor="note-visibility"><select id="note-visibility" name="visibility" defaultValue="private"><option value="private">Only me</option>{canSchedule ? <option value="school">School staff</option> : null}</select></Field>
              <button className="btn btn-sm" type="submit"><Icon name="notes" /> Save note</button>
            </form>
            {saved.notes.length ? saved.notes.map((n) => (
              <div key={n.id} style={{ padding: "8px 0", borderTop: "1px solid var(--line)" }}>
                <div className="row-between"><strong className="small">{n.title}</strong><form action={deleteAnalyticsNote}><input type="hidden" name="note_id" value={n.id} /><button className="btn btn-sm btn-ghost" type="submit">Remove</button></form></div>
                <p className="small muted" style={{ margin: "4px 0" }}>{n.body}</p>
                <div className="tiny muted">{n.owner_name} · {formatDateTime(n.created_at)}</div>
              </div>
            )) : <p className="small muted">No notes yet.</p>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Privacy boundary" />
          <div className="card-body small muted stack-sm">
            <p style={{ margin: 0 }}>Teachers see only classes they teach or co-teach. Administrators see school aggregates. District accounts see school-level aggregates only.</p>
            <p style={{ margin: 0 }}>Students see their own records. Parents see only children with a verified family link.</p>
            <div className="row-between"><span>School isolation</span><Badge tone="green">On</Badge></div>
            <div className="row-between"><span>Role scope</span><Badge tone="green">Server-side</Badge></div>
          </div>
        </Card>
      </div>
    </div>
  );
}

type AnalyticsViewRow = { id: string; title: string; body: string | null; meta: string | null; created_at: string };

function SavedViews({ views, filters }: { views: AnalyticsViewRow[]; filters: AnalyticsFilters }) {
  const hrefFor = (view: AnalyticsViewRow) => {
    let meta: { filters?: { range?: string; class_id?: string; term?: string } } = {};
    try { meta = JSON.parse(view.meta || "{}") as typeof meta; } catch {}
    const p = new URLSearchParams();
    if (meta.filters?.range) p.set("range", meta.filters.range);
    if (meta.filters?.class_id) p.set("class", meta.filters.class_id);
    if (meta.filters?.term) p.set("term", meta.filters.term);
    return `/analytics?${p.toString()}`;
  };
  return (
    <Card>
      <CardHeader title="Saved views" subtitle="Private filter sets for the reports you check often." />
      <div className="card-body">
        <form action={createAnalyticsView} className="form-grid" style={{ marginBottom: 14 }}>
          <input type="hidden" name="range" value={filters.range} />
          <input type="hidden" name="class_id" value={filters.classId} />
          <input type="hidden" name="term" value={filters.term} />
          <Field label="View name" htmlFor="view-title"><input id="view-title" name="title" maxLength={120} required placeholder="e.g. Grade 10 attendance review" /></Field>
          <button className="btn btn-sm" type="submit"><Icon name="save" /> Save current filters</button>
        </form>
        {views.length ? views.map((view) => (
          <div key={view.id} className="row-between" style={{ padding: "8px 0", borderTop: "1px solid var(--line)", gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <strong className="small">{view.title}</strong>
              <div className="tiny muted">{formatDate(view.created_at)}</div>
            </div>
            <div className="row" style={{ gap: 4 }}>
              <Link className="btn btn-sm" href={hrefFor(view)}>Apply</Link>
              <form action={deleteAnalyticsView}><input type="hidden" name="view_id" value={view.id} /><button className="btn btn-sm btn-ghost" type="submit">Remove</button></form>
            </div>
          </div>
        )) : <p className="small muted">No saved views yet.</p>}
      </div>
    </Card>
  );
}

async function StudentView({ user, filters, sp }: { user: Awaited<ReturnType<typeof requireUser>>; filters: AnalyticsFilters; sp: Record<string, string | undefined> }) {
  const [metrics, grades, attempts, classes, saved] = await Promise.all([
    studentMetrics(user.id, filters), recentGrades(user.id, filters), recentAttempts(user.id, filters),
    studentClasses(user.id), savedAnalytics(user),
  ]);
  const attendance = pct(metrics.att_present, metrics.att_total);
  return (
    <div className="fade-in">
      <PageHeader eyebrow="My analytics" title="My progress" subtitle={`${rangeInfo(filters.range).label} · only your own records.`} actions={<ExportLinks filters={filters} type="student" />} />
      <Notice sp={sp} />
      <FilterBar filters={filters} classes={classes} showClass={false} />
      <div className="grid grid-4 mb-3">
        <Stat label="Average grade" value={metrics.average != null ? `${Math.round(metrics.average)}%` : "—"} hint={`${metrics.graded} graded`} icon="progress" tone="green" />
        <Stat label="Attendance" value={attendance != null ? `${attendance}%` : "—"} hint={`${metrics.att_present}/${metrics.att_total} present or late`} icon="attendance" />
        <Stat label="Missing work" value={metrics.missing} hint="Past due and not submitted" icon="warning" tone={metrics.missing ? "red" : "blue"} />
        <Stat label="Assessment average" value={metrics.assessment_avg != null ? `${Math.round(metrics.assessment_avg)}%` : "—"} hint={`${metrics.attempts} submitted`} icon="assess" tone="purple" />
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          <Card><CardHeader title="Recent grades" subtitle="Teacher feedback is included." /><TableWrap><table className="data"><thead><tr><th>Assignment</th><th>Class</th><th>Score</th><th>Feedback</th></tr></thead><tbody>
            {grades.map((g) => <tr key={g.id}><td><strong>{g.title}</strong><div className="tiny muted">{formatDate(g.graded_at)}</div></td><td>{g.class_name}</td><td><Badge tone={g.points && g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge></td><td className="small muted">{g.feedback || "—"}</td></tr>)}
            {!grades.length ? <tr><td colSpan={4}><Empty icon="progress" title="No graded work in this range" /></td></tr> : null}
          </tbody></table></TableWrap></Card>
          <Card><CardHeader title="Assessment results" /><div className="card-body stack">{attempts.map((a) => <div key={a.id}><div className="row-between small"><span className="truncate">{a.title}</span><Badge tone={a.max_score && a.score / a.max_score >= 0.7 ? "green" : "amber"}>{a.score}/{a.max_score}</Badge></div><Progress value={a.max_score ? (a.score / a.max_score) * 100 : 0} tone={a.max_score && a.score / a.max_score >= 0.7 ? "green" : "amber"} /><div className="tiny muted">{formatDate(a.submitted_at)}</div></div>)}{!attempts.length ? <p className="small muted">No assessments submitted in this range.</p> : null}</div></Card>
        </div>
        <div className="stack">
          <Card><CardHeader title="Study and reading" /><div className="card-body"><div className="grid grid-2"><Stat label="Study reviews" value={metrics.reviews} icon="study" /><Stat label="Lessons done" value={metrics.lessons} icon="academy" tone="green" /><Stat label="Reading updates" value={metrics.reading} icon="read" tone="purple" /><Stat label="Classes" value={classes.length} icon="classroom" /></div></div></Card>
          <Card><CardHeader title="My classes" /><div className="card-body stack-sm">{classes.map((c) => <div key={c.id} className="row-between small"><span><strong>{c.name}</strong><span className="tiny muted" style={{ display: "block" }}>{c.teacher_name}</span></span><Badge>{c.subject || "Class"}</Badge></div>)}{!classes.length ? <p className="small muted">No active classes.</p> : null}</div></Card>
        </div>
      </div>
      <div className="mt-3"><SavedAnalytics saved={saved} filters={filters} canSchedule={false} /></div>
    </div>
  );
}

async function ParentView({ user, filters, sp }: { user: Awaited<ReturnType<typeof requireUser>>; filters: AnalyticsFilters; sp: Record<string, string | undefined> }) {
  const children = await parentChildren(user);
  const visible = children.filter((c) => !filters.childId || c.id === filters.childId);
  const rows = await Promise.all(visible.map(async (child) => ({
    child,
    metrics: await studentMetrics(child.id, filters),
    grades: await recentGrades(child.id, filters),
  })));
  const saved = await savedAnalytics(user);
  return (
    <div className="fade-in">
      <PageHeader eyebrow="Family analytics" title="Family progress" subtitle={`${rangeInfo(filters.range).label} · only children with a verified family link.`} actions={<ExportLinks filters={filters} type="family" childId={filters.childId} />} />
      <Notice sp={sp} />
      <FilterBar filters={filters} classes={[]} childOptions={children.map((c) => ({ id: c.id, name: c.name }))} showClass={false} />
      {!rows.length ? <Card><Empty icon="lock" title="No verified children" message="Your school must verify the family link before analytics appear." /></Card> : null}
      <div className="grid grid-2">
        {rows.map(({ child, metrics, grades }) => {
          const attendance = pct(metrics.att_present, metrics.att_total);
          return (
            <Card key={child.id}>
              <CardHeader title={child.name} subtitle={`${child.grade_level || "Student"} · ${child.school_name || "School"}`} action={<Badge tone={metrics.missing ? "amber" : "green"}>{metrics.missing ? `${metrics.missing} missing` : "Up to date"}</Badge>} />
              <div className="card-body">
                <div className="grid grid-3 mb-2">
                  <Stat label="Average" value={metrics.average != null ? `${Math.round(metrics.average)}%` : "—"} icon="progress" tone="green" />
                  <Stat label="Attendance" value={attendance != null ? `${attendance}%` : "—"} icon="attendance" />
                  <Stat label="Missing" value={metrics.missing} icon="warning" tone={metrics.missing ? "amber" : "blue"} />
                </div>
                <div className="row-between small"><span>Assessment average</span><strong>{metrics.assessment_avg != null ? `${Math.round(metrics.assessment_avg)}%` : "—"}</strong></div>
                <div className="row-between small"><span>Study reviews</span><strong>{metrics.reviews}</strong></div>
                <h3 style={{ fontSize: 13, margin: "12px 0 7px" }}>Recent grades</h3>
                {grades.length ? grades.slice(0, 5).map((g) => <div key={g.id} className="row-between small" style={{ padding: "5px 0", borderBottom: "1px solid var(--line)" }}><span className="truncate">{g.title}<span className="tiny muted" style={{ display: "block" }}>{g.class_name} · {formatDate(g.graded_at)}</span></span><Badge tone={g.points && g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge></div>) : <p className="small muted">No grades in this range.</p>}
                <div className="form-actions"><Link className="btn btn-sm" href="/progress">Full progress</Link><Link className="btn btn-sm" href="/connect">Message teacher</Link></div>
              </div>
            </Card>
          );
        })}
      </div>
      <div className="mt-3"><SavedAnalytics saved={saved} filters={filters} canSchedule={false} /></div>
    </div>
  );
}

async function DistrictView({ user, filters, sp }: { user: Awaited<ReturnType<typeof requireUser>>; filters: AnalyticsFilters; sp: Record<string, string | undefined> }) {
  const rows = await districtMetrics(user, filters);
  const totals = rows.reduce((a, r) => ({ students: a.students + r.students, staff: a.staff + r.staff, classes: a.classes + r.classes, missing: a.missing + r.missing, messages: a.messages + r.messages }), { students: 0, staff: 0, classes: 0, missing: 0, messages: 0 });
  const attTotal = rows.reduce((a, r) => a + r.att_total, 0);
  const attPresent = rows.reduce((a, r) => a + r.att_present, 0);
  const average = mean(rows.map((r) => r.average));
  return (
    <div className="fade-in">
      <PageHeader eyebrow="District analytics" title="District overview" subtitle={`${rangeInfo(filters.range).label} · school-level aggregates only. No student-level rows.`} actions={<ExportLinks filters={filters} type="district" />} />
      <Notice sp={sp} />
      <FilterBar filters={filters} classes={[]} showClass={false} />
      <div className="grid grid-4 mb-3">
        <Stat label="Schools" value={rows.length} hint="In this district" icon="school" />
        <Stat label="Students" value={totals.students} hint="Active records" icon="users" tone="green" />
        <Stat label="Attendance" value={attTotal ? `${Math.round((attPresent / attTotal) * 100)}%` : "—"} hint="Present or late" icon="attendance" tone="amber" />
        <Stat label="Average grade" value={average != null ? `${Math.round(average)}%` : "—"} hint="School aggregates" icon="progress" tone="purple" />
      </div>
      <Card className="mb-3"><CardHeader title="School comparison" subtitle="Aggregated school-level performance. No student names are exposed." /><TableWrap><table className="data"><thead><tr><th>School</th><th className="num">Students</th><th className="num">Staff</th><th className="num">Classes</th><th className="num">Attendance</th><th className="num">Average</th><th className="num">Missing</th><th className="num">Messages</th></tr></thead><tbody>
        {rows.map((r) => <tr key={r.id}><td><strong>{r.name}</strong><div className="tiny muted">{r.city}</div></td><td className="num">{r.students}</td><td className="num">{r.staff}</td><td className="num">{r.classes}</td><td className="num">{pct(r.att_present, r.att_total) != null ? `${pct(r.att_present, r.att_total)}%` : "—"}</td><td className="num">{r.average != null ? `${Math.round(r.average)}%` : "—"}</td><td className="num">{r.missing}</td><td className="num">{r.messages}</td></tr>)}
        {!rows.length ? <tr><td colSpan={8}><Empty icon="school" title="No schools in this district" /></td></tr> : null}
      </tbody></table></TableWrap></Card>
      <div className="grid grid-2">
        <Card><CardHeader title="Enrollment by school" /><div className="card-body"><BarChart data={rows.map((r) => ({ label: r.name, value: r.students }))} /></div></Card>
        <Card><CardHeader title="Average grade by school" /><div className="card-body"><BarChart data={rows.map((r) => ({ label: r.name, value: r.average ?? 0 }))} suffix="%" /></div></Card>
      </div>
    </div>
  );
}

async function StaffView({ user, filters, sp }: { user: Awaited<ReturnType<typeof requireUser>>; filters: AnalyticsFilters; sp: Record<string, string | undefined> }) {
  const classes = await classMetrics(user, filters);
  const classIds = classes.map((c) => c.id);
  const [school, trend, breakdown, assessments, engagement, distribution, saved] = await Promise.all([
    isSchoolAdmin(user) ? schoolMetrics(user, filters) : Promise.resolve(null),
    trendSeries(classIds, filters),
    attendanceBreakdown(classIds, filters),
    assessmentAnalysis(classIds, filters),
    engagementSummary(classIds, filters),
    gradeDistribution(classIds, filters),
    savedAnalytics(user),
  ]);
  const views = await all<AnalyticsViewRow>(
    "SELECT id, title, body, meta, created_at FROM records WHERE app = 'analytics_view' AND school_id = ? AND owner_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 40",
    user.school_id, user.id
  );
  const totalStudents = school?.students ?? classes.reduce((a, c) => a + c.students, 0);
  const totalAtt = school?.att_total ?? classes.reduce((a, c) => a + c.att_total, 0);
  const totalPresent = school?.att_present ?? classes.reduce((a, c) => a + c.att_present, 0);
  const average = school?.average ?? mean(classes.map((c) => c.avg_grade));
  const missing = school?.missing ?? classes.reduce((a, c) => a + c.missing, 0);
  const expected = school?.expected ?? classes.reduce((a, c) => a + c.expected, 0);
  const submitted = school?.submissions ?? classes.reduce((a, c) => a + c.submitted, 0);
  const attendance = pct(totalPresent, totalAtt);
  const submissionRate = pct(submitted, expected);
  const messages = school?.messages ?? engagement.messages;
  const reviews = school?.reviews ?? engagement.reviews;
  const distributionOrder = ["A · 90–100%", "B · 80–89%", "C · 70–79%", "D · 60–69%", "F · below 60%"];
  const distributionData = distributionOrder.map((label) => ({ label, value: distribution.find((d) => d.bucket === label)?.count ?? 0 }));
  return (
    <div className="fade-in">
      <PageHeader eyebrow="Analytics and reporting" title={isSchoolAdmin(user) ? "School analytics" : "Class analytics"} subtitle={`${rangeInfo(filters.range).label} · ${isSchoolAdmin(user) ? "whole-school aggregates" : "your authorized classes"}. Every query is school-scoped.`} actions={<ExportLinks filters={filters} type={isSchoolAdmin(user) ? "school" : "class"} />} />
      <Notice sp={sp} />
      <FilterBar filters={filters} classes={classes} />
      <div className="grid grid-4 mb-3">
        <Stat label="Students" value={totalStudents} hint={isSchoolAdmin(user) ? "Active school students" : "In your classes"} icon="users" />
        <Stat label="Attendance" value={attendance != null ? `${attendance}%` : "—"} hint={`${totalPresent}/${totalAtt} present or late`} icon="attendance" tone="green" />
        <Stat label="Average grade" value={average != null ? `${Math.round(average)}%` : "—"} hint={`${classes.length} classes`} icon="progress" tone="purple" />
        <Stat label="Missing work" value={missing} hint="Past due and not submitted" icon="warning" tone={missing ? "red" : "blue"} />
      </div>
      <div className="grid grid-4 mb-3">
        <Stat label="Submission rate" value={submissionRate != null ? `${submissionRate}%` : "—"} hint={`${submitted}/${expected} expected`} icon="assignments" />
        <Stat label="Messages" value={messages} hint="In this range" icon="connect" tone="green" />
        <Stat label="Study reviews" value={reviews} hint="Student practice" icon="study" tone="purple" />
        <Stat label="Assessments" value={school?.assessments ?? classes.reduce((a, c) => a + c.assessments, 0)} hint="Published in scope" icon="assess" tone="amber" />
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          <Card><CardHeader title="Class performance" subtitle="Aggregated class measures. No individual students are listed." /><ClassTable rows={classes} /></Card>
          <div className="grid grid-2">
            <Card><CardHeader title="Grade distribution" subtitle={`${distribution.reduce((a, d) => a + d.count, 0)} graded submissions`} /><div className="card-body"><BarChart data={distributionData} /></div></Card>
            <Card><CardHeader title="Attendance breakdown" subtitle="Every marked record in scope" /><div className="card-body">{breakdown.length ? <BarChart data={breakdown.map((b) => ({ label: b.status, value: b.count }))} /> : <Empty icon="attendance" title="No attendance records" />}</div></Card>
          </div>
          <Card><CardHeader title="Trend analysis" subtitle="Weekly grade and attendance trend. Dashed line is attendance." /><div className="card-body"><TrendChart points={trend} /></div></Card>
          <Card><CardHeader title="Assessment analysis" subtitle="Submitted attempts only." /><TableWrap><table className="data"><thead><tr><th>Assessment</th><th className="num">Attempts</th><th className="num">Average</th><th className="num">Best</th><th className="num">Lowest</th></tr></thead><tbody>
            {assessments.map((a) => <tr key={a.id}><td><strong>{a.title}</strong></td><td className="num">{a.attempts}</td><td className="num">{a.average != null ? `${Math.round(a.average)}%` : "—"}</td><td className="num">{a.best != null ? `${Math.round(a.best)}%` : "—"}</td><td className="num">{a.lowest != null ? `${Math.round(a.lowest)}%` : "—"}</td></tr>)}
            {!assessments.length ? <tr><td colSpan={5}><Empty icon="assess" title="No assessment attempts" message="Results appear after students submit an assessment in this range." /></td></tr> : null}
          </tbody></table></TableWrap></Card>
        </div>
        <div className="stack">
          <Card><CardHeader title="Engagement" subtitle="Messages, study reviews, files and events in scope." /><div className="card-body stack-sm"><Ring value={attendance} label="Attendance" detail={`${totalPresent}/${totalAtt} present or late`} /><div className="divider" /><div className="row-between small"><span>Messages</span><strong>{engagement.messages}</strong></div><div className="row-between small"><span>Study reviews</span><strong>{engagement.reviews}</strong></div><div className="row-between small"><span>Class files</span><strong>{engagement.files}</strong></div><div className="row-between small"><span>Class events</span><strong>{engagement.events}</strong></div></div></Card>
          <Card><CardHeader title="What this view protects" /><div className="card-body small muted stack-sm"><p style={{ margin: 0 }}>Teachers see only classes they teach or co-teach. Administrators see school aggregates. District accounts see school-level aggregates only.</p><div className="row-between"><span>School isolation</span><Badge tone="green">On</Badge></div><div className="row-between"><span>Role scope</span><Badge tone="green">Server-side</Badge></div><div className="row-between"><span>Student rows</span><Badge tone={isSchoolAdmin(user) ? "amber" : "green"}>{isSchoolAdmin(user) ? "Aggregated only" : "Not listed"}</Badge></div></div></Card>
        </div>
      </div>
      <div className="mt-3"><SavedAnalytics saved={saved} filters={filters} canSchedule={true} /></div>
      <div className="mt-3"><SavedViews views={views} filters={filters} /></div>
    </div>
  );
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const filters = parseFilters(sp);
  if (user.role === "district_admin") return <DistrictView user={user} filters={filters} sp={sp} />;
  if (user.role === "student") return <StudentView user={user} filters={filters} sp={sp} />;
  if (user.role === "parent") return <ParentView user={user} filters={filters} sp={sp} />;
  if (!isStaff(user)) return <Card><Empty icon="lock" title="Analytics are not available for this role" message="Ask a school administrator for access." /></Card>;
  return <StaffView user={user} filters={filters} sp={sp} />;
}
