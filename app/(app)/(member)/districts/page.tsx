import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { districtBroadcastAction, createSchoolAction } from "@/app/actions/districts";
import { Badge, Card, CardHeader, Field, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Districts" };

export default async function DistrictsPage({ searchParams }: { searchParams: Promise<{ error?: string; sent?: string; created?: string; q?: string }> }) {
  const user = await requireUser();
  if (user.role !== "district_admin" || !user.district_id) redirect("/dashboard");
  const sp = await searchParams;
  const district = await one<{ id: string; name: string; country: string }>("SELECT id, name, country FROM districts WHERE id = ?", user.district_id);
  const schools = await all<{ id: string; name: string; city: string; timezone: string; verified: number; invite_code: string; created_at: string; students: number; staff: number; classes: number; graded: number; attendance: number; attendance_total: number }>(
    `SELECT s.*,
       (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'student' AND u.status = 'active') AS students,
       (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role NOT IN ('student','parent') AND u.status = 'active') AS staff,
       (SELECT COUNT(*) FROM classes c WHERE c.school_id = s.id AND c.archived = 0) AS classes,
       (SELECT COUNT(*) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id WHERE a.school_id = s.id AND sub.status = 'graded') AS graded,
       (SELECT COUNT(*) FROM attendance at JOIN classes c2 ON c2.id = at.class_id WHERE c2.school_id = s.id AND at.status IN ('present','late')) AS attendance,
       (SELECT COUNT(*) FROM attendance at2 JOIN classes c3 ON c3.id = at2.class_id WHERE c3.school_id = s.id) AS attendance_total
     FROM schools s WHERE s.district_id = ? ORDER BY s.name`, user.district_id
  );
  const schoolSearch = (sp.q || "").trim().slice(0, 120);
  const visibleSchools = schoolSearch
    ? schools.filter((s) => `${s.name} ${s.city || ""}`.toLowerCase().includes(schoolSearch.toLowerCase()))
    : schools;
  const totalStudents = schools.reduce((n, s) => n + s.students, 0);
  const totalStaff = schools.reduce((n, s) => n + s.staff, 0);
  const totalClasses = schools.reduce((n, s) => n + s.classes, 0);
  const attendanceTotal = schools.reduce((n, s) => n + s.attendance_total, 0);
  const attendancePresent = schools.reduce((n, s) => n + s.attendance, 0);
  const upcoming = await all<Record<string, string>>(
    `SELECT e.*, s.name AS school_name FROM events e JOIN schools s ON s.id = e.school_id
     WHERE s.district_id = ? AND e.starts_at > ? AND e.audience = 'school' ORDER BY e.starts_at LIMIT 6`,
    user.district_id, new Date().toISOString()
  );
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Schoolink Districts"
        title={district?.name || "District"}
        subtitle="Aggregate district oversight. Private messages, individual grades, and classroom records stay inside each school."
        actions={<Link href="/reports" className="btn"><Icon name="reports" /> District reports</Link>}
      />
      {sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div> : null}
      {sp.sent ? <div className="alert alert-success mb-2">District announcement sent to every school in the district.</div> : null}
      {sp.created ? <div className="alert alert-success mb-2">School created. Share its invite code with the school's first administrator.</div> : null}
      <div className="grid grid-4 mb-3">
        <Stat label="Schools" value={schools.length} hint="In this district" icon="school" />
        <Stat label="Students" value={totalStudents} hint="Active accounts" icon="users" tone="green" />
        <Stat label="Staff" value={totalStaff} hint="Active staff" icon="directory" tone="purple" />
        <Stat label="Attendance" value={attendanceTotal ? `${Math.round((attendancePresent / attendanceTotal) * 100)}%` : "—"} hint={`${totalClasses} classes`} icon="attendance" tone="amber" />
      </div>
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Schools"
              subtitle="Scoped to your district"
              action={<div className="row wrap" style={{ gap: 6 }}>
                <form method="get" className="row" style={{ gap: 5 }}>
                  <input name="q" defaultValue={schoolSearch} placeholder="Search schools" aria-label="Search district schools" style={{ width: 170 }} />
                  <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                </form>
                <a className="btn btn-sm" href="/api/districts/export"><Icon name="download" /> School CSV</a>
              </div>}
            />
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>School</th><th>Students</th><th>Staff</th><th>Classes</th><th>Attendance</th><th>Verified</th></tr></thead>
                <tbody>
                  {visibleSchools.map((s) => (
                    <tr key={s.id}>
                      <td><strong>{s.name}</strong><div className="tiny muted">{s.city || "—"} · {s.timezone}</div></td>
                      <td className="num">{s.students}</td>
                      <td className="num">{s.staff}</td>
                      <td className="num">{s.classes}</td>
                      <td>{s.attendance_total ? `${Math.round((s.attendance / s.attendance_total) * 100)}%` : "—"}</td>
                      <td><Badge tone={s.verified ? "green" : "amber"}>{s.verified ? "Verified" : "Pending"}</Badge></td>
                    </tr>
                  ))}
                  {!visibleSchools.length ? <tr><td colSpan={6} className="muted">No schools match this search.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </Card>
          <Card>
            <CardHeader title="Upcoming district events" />
            <div className="list">
              {upcoming.length ? upcoming.map((e) => (
                <div key={e.id} className="list-item">
                  <div className="list-icon"><Icon name="calendar" /></div>
                  <div style={{ flex: 1 }}><div className="title">{e.title}</div><div className="sub">{e.school_name} · {formatDateTime(e.starts_at)} · {e.location}</div></div>
                </div>
              )) : <p className="card-body small muted">No upcoming events across the district.</p>}
            </div>
          </Card>
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="Send a district announcement" subtitle="Delivered to every active account through each school's Connect inbox." />
            <form action={districtBroadcastAction}>
              <div className="card-body">
                <Field label="Title" htmlFor="title" required><input id="title" name="title" required maxLength={120} placeholder="e.g. District calendar update" /></Field>
                <Field label="Message" htmlFor="body" required><textarea id="body" name="body" required rows={4} maxLength={4000} /></Field>
                <button className="btn btn-primary" type="submit"><Icon name="send" /> Send to district</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Create a school" />
            <form action={createSchoolAction}>
              <div className="card-body">
                <Field label="School name" htmlFor="name" required><input id="name" name="name" required /></Field>
                <Field label="City" htmlFor="city"><input id="city" name="city" /></Field>
                <Field label="Time zone" htmlFor="timezone">
                  <select id="timezone" name="timezone" defaultValue="America/New_York">
                    <option value="America/New_York">America/New_York</option>
                    <option value="America/Chicago">America/Chicago</option>
                    <option value="America/Denver">America/Denver</option>
                    <option value="America/Los_Angeles">America/Los_Angeles</option>
                    <option value="Europe/London">Europe/London</option>
                    <option value="Europe/Paris">Europe/Paris</option>
                    <option value="Asia/Tokyo">Asia/Tokyo</option>
                    <option value="Australia/Sydney">Australia/Sydney</option>
                  </select>
                </Field>
                <button className="btn" type="submit">Create school</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="District access limits" />
            <div className="card-body small muted stack-sm">
              <p>District administrators see aggregated counts and school-level reporting, not individual student records or private messages.</p>
              <p>School administrators control their own staff, rosters, and settings.</p>
              <Progress value={100} tone="green" label="District isolation policy active" />
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
