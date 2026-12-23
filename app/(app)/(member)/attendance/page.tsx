import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { saveAttendanceGrid, saveAttendanceReport, updateAttendanceReport, notifyAttendanceAbsences } from "@/app/actions/operations";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, PageHeader, Progress, Stat, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Attendance" };

function localDate(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export default async function AttendancePage({ searchParams }: { searchParams: Promise<{ classId?: string; date?: string; saved?: string; q?: string; sort?: string; savedReport?: string; notified?: string; guardians?: string }> }) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const classes = await classesFor(user);
  const today = localDate(user.school_timezone || "America/New_York");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.date || "") ? String(params.date) : today;
  const q = String(params.q || "").trim().slice(0, 80);
  const sort = ["name", "rate_desc", "rate_asc"].includes(String(params.sort)) ? String(params.sort) : "name";
  const selected = classes.find((c) => c.id === params.classId) || classes[0];
  if (!selected) {
    return (
      <div className="fade-in">
        <PageHeader eyebrow="Attendance" title="Attendance" subtitle="Daily attendance for your classes." />
        <Card><Empty icon="attendance" title="No classes to track" message="Attendance becomes available when you teach or co-teach a class." action={<Link className="btn btn-primary" href="/classroom">Go to Classroom</Link>} /></Card>
      </div>
    );
  }
  const canEdit = isSchoolAdmin(user) || selected.my_role === "teacher";
  const roster = await all<{ id: string; name: string; avatar_color: string; grade_level: string | null; status: string | null }>(
    `SELECT u.id, u.name, u.avatar_color, u.grade_level, a.status
     FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN attendance a ON a.class_id = e.class_id AND a.student_id = u.id AND a.date = ?
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     ORDER BY u.name`, date, selected.id
  );
  const rates = await all<{ student_id: string; p: number; total: number }>(
    `SELECT u.id AS student_id, SUM(CASE WHEN a.status IN ('present','late') THEN 1 ELSE 0 END) AS p, COUNT(a.id) AS total
     FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN attendance a ON a.class_id = e.class_id AND a.student_id = u.id
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     GROUP BY u.id`, selected.id
  );
  const history = await all<{ date: string; p: number; t: number }>(
    `SELECT date, SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t
     FROM attendance WHERE class_id = ? GROUP BY date ORDER BY date DESC LIMIT 14`, selected.id
  );
  const overall = await one<{ p: number; t: number }>(
    `SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as p, COUNT(*) as t
     FROM attendance WHERE class_id = ?`, selected.id
  );
  const present = roster.filter((r) => r.status === "present").length;
  const late = roster.filter((r) => r.status === "late").length;
  const absent = roster.filter((r) => r.status === "absent").length;
  const unmarked = roster.filter((r) => !r.status).length;
  const rate = overall && overall.t ? Math.round((overall.p / overall.t) * 100) : null;
  const review = await all<{ id: string; created_at: string; actor_name: string | null; meta: string | null }>(
    `SELECT a.id, a.created_at, a.meta, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.action = 'attendance.mark' AND a.target = ? ORDER BY a.created_at DESC LIMIT 6`, selected.id
  );
  const reportRows = roster
    .map((r) => {
      const rr = rates.find((x) => x.student_id === r.id);
      return { ...r, pct: rr && rr.total ? Math.round((rr.p / rr.total) * 100) : null, days: rr?.total ?? 0 };
    })
    .filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase()) || (r.grade_level || "").toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => {
      if (sort === "rate_desc") return (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name);
      if (sort === "rate_asc") return (a.pct ?? 101) - (b.pct ?? 101) || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name);
    });
  const exportHref = `/api/attendance/export?${new URLSearchParams({ classId: selected.id, q, sort }).toString()}`;
  const savedReports = await all<{ id: string; title: string; owner_id: string; owner_name: string | null; visibility: string; meta: string; created_at: string }>(
    `SELECT r.id, r.title, r.owner_id, r.visibility, r.meta, r.created_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app = 'attendance_report' AND (r.owner_id = ? OR r.visibility = 'school')
     ORDER BY r.created_at DESC LIMIT 8`, user.school_id, user.id
  );

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School operations"
        title="Attendance"
        subtitle="Mark daily attendance, review class rates, and keep an auditable record. Only the teacher of record or a school administrator can change a class."
        actions={<Link className="btn btn-sm" href={`/classroom/${selected.id}`}><Icon name="classroom" /> Class workspace</Link>}
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved} attendance record{Number(params.saved) === 1 ? "" : "s"} saved for {formatDate(date)}.</Alert></div> : null}
      {params.savedReport ? <div className="mb-2"><Alert tone="success">Report view saved.</Alert></div> : null}
      {params.notified != null ? <div className="mb-2"><Alert tone="success">Sent {params.guardians || 0} guardian notice{Number(params.guardians) === 1 ? "" : "s"} for {params.notified} absent student{Number(params.notified) === 1 ? "" : "s"}.</Alert></div> : null}
      {!canEdit ? <div className="mb-2"><Alert tone="info">You can review this class but only its teacher or a school administrator can mark attendance.</Alert></div> : null}

      <Card className="mb-3">
        <div className="card-body">
          <form action="/attendance" method="get" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 230px" }}>
              <label htmlFor="att-class">Class</label>
              <select id="att-class" name="classId" defaultValue={selected.id}>
                {classes.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.period || c.section || c.subject}</option>)}
              </select>
            </div>
            <div style={{ flex: "0 1 190px" }}>
              <label htmlFor="att-date">Date</label>
              <input id="att-date" name="date" type="date" defaultValue={date} max={today} />
            </div>
            <div style={{ flex: "1 1 180px" }}>
              <label htmlFor="att-q">Find student</label>
              <input id="att-q" name="q" defaultValue={q} placeholder="Name or grade" />
            </div>
            <div style={{ flex: "0 1 170px" }}>
              <label htmlFor="att-sort">Sort report by</label>
              <select id="att-sort" name="sort" defaultValue={sort}>
                <option value="name">Name</option>
                <option value="rate_desc">Rate, high to low</option>
                <option value="rate_asc">Rate, low to high</option>
              </select>
            </div>
            <button className="btn" type="submit"><Icon name="calendar" /> View</button>
            <Link className="btn btn-sm" href={exportHref}><Icon name="download" /> Export CSV</Link>
            <span className="spacer" />
            <div className="row" style={{ gap: 4 }}>
              <Link className="btn btn-sm" href={`/attendance?classId=${selected.id}&date=${shiftDate(date, -1)}`} aria-label="Previous day"><Icon name="chevron-left" /></Link>
              <Link className="btn btn-sm" href={`/attendance?classId=${selected.id}&date=${today}`}>Today</Link>
              <Link className="btn btn-sm" href={`/attendance?classId=${selected.id}&date=${shiftDate(date, 1)}`} aria-label="Next day"><Icon name="chevron-right" /></Link>
            </div>
          </form>
        </div>
      </Card>

      <div className="grid grid-4 mb-3">
        <Stat label="Present" value={present} hint={`${roster.length} enrolled`} icon="attendance" tone="green" />
        <Stat label="Absent" value={absent} hint="Marked absent" icon="warning" tone={absent ? "red" : "blue"} />
        <Stat label="Late" value={late} hint="Arrived late" icon="clock" tone="amber" />
        <Stat label="Class rate" value={rate != null ? `${rate}%` : "—"} hint="All recorded days" icon="progress" tone="purple" />
      </div>

      <div className="grid grid-wide">
        <Card>
          <CardHeader
            title={`${selected.name} · ${formatDate(date)}`}
            subtitle={`${selected.teacher_name} · ${selected.room || "No room"} · ${present + late} present or late${unmarked ? ` · ${unmarked} not marked` : ""}${q ? ` · filter “${q}”` : ""}`}
            action={<Badge tone={date === today ? "green" : "default"}>{date === today ? "Today" : "Past date"}</Badge>}
          />
          <form action={saveAttendanceGrid}>
            <input type="hidden" name="class_id" value={selected.id} />
            <input type="hidden" name="date" value={date} />
            <TableWrap>
              <table className="data">
                <thead><tr><th>Student</th><th>Overall rate</th><th style={{ width: 180 }}>Status for {formatDate(date)}</th></tr></thead>
                <tbody>
                  {reportRows.map((r) => {
                    const pct = r.pct;
                    return (
                      <tr key={r.id}>
                        <td><div className="avatar-name"><Avatar name={r.name} color={r.avatar_color} size="sm" /><div><strong>{r.name}</strong><span>{r.grade_level || "Student"}</span></div></div></td>
                        <td style={{ minWidth: 130 }}>
                          {pct != null ? <><div className="row-between tiny"><span>{pct}%</span><span className="muted">{r.days} days</span></div><Progress value={pct} tone={pct >= 90 ? "green" : pct >= 75 ? "blue" : "amber"} /></> : <span className="tiny muted">No history</span>}
                        </td>
                        <td>
                          <select name={`status_${r.id}`} defaultValue={r.status || "present"} disabled={!canEdit} aria-label={`Attendance for ${r.name}`} style={{ padding: "6px 8px", fontSize: 12 }}>
                            <option value="present">Present</option>
                            <option value="absent">Absent</option>
                            <option value="late">Late</option>
                            <option value="excused">Excused</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                  {!reportRows.length ? <tr><td colSpan={3}><Empty icon="users" title={roster.length ? "No matching students" : "No students enrolled"} message={roster.length ? `No student matches “${q}”. Clear the filter to see the class.` : "Students join this class with its join code."} /></td></tr> : null}
                </tbody>
              </table>
            </TableWrap>
            {canEdit && roster.length ? (
              <div className="card-foot row-between wrap">
                <span className="small muted">Showing {reportRows.length} of {roster.length} students. Saving writes an audit entry with your name and the date.</span>
                <button className="btn btn-primary" type="submit"><Icon name="save" /> Save attendance</button>
              </div>
            ) : null}
          </form>
          {canEdit && absent ? (
            <div className="card-foot row-between wrap">
              <span className="small muted">Notify verified guardians of the {absent} absent student{absent === 1 ? "" : "s"}.</span>
              <form action={notifyAttendanceAbsences}>
                <input type="hidden" name="notify_class" value={selected.id} />
                <input type="hidden" name="notify_date" value={date} />
                <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify guardians</button>
              </form>
            </div>
          ) : null}
        </Card>

        <div className="stack">
          <Card>
            <CardHeader title="Saved report views" subtitle="Reusable filters, private or shared with your school" />
            <div className="card-body">
              <form action={saveAttendanceReport} className="stack">
                <input type="hidden" name="class_id" value={selected.id} />
                <input type="hidden" name="report_date" value={date} />
                <input type="hidden" name="q" value={q} />
                <input type="hidden" name="sort" value={sort} />
                <label htmlFor="report-title">Save the current view</label>
                <div className="row wrap">
                  <input id="report-title" name="report_title" placeholder="e.g. Grade 10 attendance review" maxLength={80} required style={{ flex: "1 1 180px" }} />
                  <button className="btn btn-sm" type="submit"><Icon name="save" /> Save view</button>
                </div>
              </form>
            </div>
            <div className="list">
              {savedReports.map((r) => {
                let m: { classId?: string; date?: string; q?: string; sort?: string } = {};
                try { m = JSON.parse(r.meta || "{}"); } catch {}
                const href = `/attendance?${new URLSearchParams({ classId: m.classId || selected.id, date: m.date || date, q: m.q || "", sort: m.sort || "name" }).toString()}`;
                return (
                  <div key={r.id} className="list-item" style={{ display: "block" }}>
                    <div className="row-between wrap">
                      <Link href={href} className="title" style={{ textDecoration: "none", color: "inherit" }}>{r.title}</Link>
                      <Badge tone={r.visibility === "school" ? "blue" : "default"}>{r.visibility === "school" ? "Shared" : "Private"}</Badge>
                    </div>
                    <div className="sub">{r.owner_name || "Staff"} · {m.q ? `search “${m.q}”` : "class report"}{m.date ? ` · ${formatDate(m.date)}` : ""}</div>
                    {r.owner_id === user.id ? (
                      <form action={updateAttendanceReport} className="row wrap" style={{ marginTop: 6, alignItems: "flex-end" }}>
                        <input type="hidden" name="report_id" value={r.id} />
                        <input name="report_title" defaultValue={r.title} aria-label="Report title" maxLength={80} style={{ flex: "1 1 160px", padding: "6px 8px", fontSize: 12 }} />
                        <select name="visibility" defaultValue={r.visibility} aria-label="Report sharing" style={{ padding: "6px 8px", fontSize: 12 }}>
                          <option value="private">Private</option>
                          <option value="school">Share with school</option>
                        </select>
                        <button className="btn btn-sm" type="submit">Update</button>
                      </form>
                    ) : null}
                  </div>
                );
              })}
              {!savedReports.length ? <Empty icon="reports" title="No saved views" message="Save the current class, date and search filters for later." /> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="Review log" subtitle="Recent attendance saves for this class" />
            <div className="list">
              {review.map((entry) => {
                let meta: { date?: string; marked?: number } = {};
                try { meta = JSON.parse(entry.meta || "{}"); } catch {}
                return (
                  <div key={entry.id} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1 }}>
                      <div className="title">{entry.actor_name || "Staff member"}</div>
                      <div className="sub">{meta.date ? `Marked ${meta.marked ?? 0} for ${formatDate(meta.date)}` : "Attendance saved"}</div>
                    </div>
                    <span className="tiny muted">{new Date(entry.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                  </div>
                );
              })}
              {!review.length ? <Empty icon="clock" title="No review entries" message="Saving attendance writes an auditable review entry." /> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="Recent days" subtitle="Class attendance rate" />
            <div className="list">
              {history.map((h) => {
                const pct = h.t ? Math.round((h.p / h.t) * 100) : 0;
                return (
                  <Link key={h.date} href={`/attendance?classId=${selected.id}&date=${h.date}`} className="list-item" style={{ alignItems: "center", textDecoration: "none", color: "inherit" }}>
                    <div className="list-icon"><Icon name="calendar" /></div>
                    <div style={{ flex: 1 }}>
                      <div className="title">{formatDate(h.date)}</div>
                      <div className="sub">{h.p}/{h.t} present or late</div>
                    </div>
                    <Badge tone={pct >= 90 ? "green" : pct >= 75 ? "amber" : "red"}>{pct}%</Badge>
                  </Link>
                );
              })}
              {!history.length ? <Empty icon="calendar" title="No attendance yet" message="Save today's attendance to start the history." /> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="Your role" />
            <div className="card-body small muted">
              <p><strong>{ROLE_LABELS[user.role]}</strong> · {canEdit ? "You can edit attendance for this class." : "Read-only access to this class."}</p>
              <p>Attendance changes are written to the administrative audit log. Parents see their own child&apos;s attendance only.</p>
              <Badge tone="blue">School-isolated</Badge>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
