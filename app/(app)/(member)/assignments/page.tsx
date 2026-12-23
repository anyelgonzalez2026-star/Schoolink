import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { assignmentsFor, classesFor, studentSnapshot } from "@/lib/queries";
import { Badge, Card, DueBadge, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Assignments" };

export default async function AssignmentsPage({ searchParams }: { searchParams: Promise<{ q?: string; class?: string; filter?: string }> }) {
  const user = await requireUser();
  if (user.role === "district_admin") redirect("/dashboard");
  const sp = await searchParams;
  const q = (sp.q || "").toLowerCase();
  const classFilter = sp.class || "";
  const filter = sp.filter || "all";
  const classes = await classesFor(user);
  let rows = await assignmentsFor(user, 300);
  if (classFilter) rows = rows.filter((a) => a.class_id === classFilter);
  if (q) rows = rows.filter((a) => a.title.toLowerCase().includes(q) || a.class_name.toLowerCase().includes(q) || (a.instructions || "").toLowerCase().includes(q));
  if (filter === "ungraded" && ["teacher", "assistant", "substitute"].includes(user.role)) rows = rows.filter((a) => Number(a.submitted_count) > Number(a.graded_count));
  if (filter === "todo" && user.role === "student") rows = rows.filter((a) => !a.submission_status);
  if (filter === "graded" && user.role === "student") rows = rows.filter((a) => a.submission_status === "graded");
  const snapshot = user.role === "student" ? await studentSnapshot(user.id) : null;
  const teacherToGrade = rows.reduce((n, a) => n + Math.max(0, Number(a.submitted_count || 0) - Number(a.graded_count || 0)), 0);
  const upcoming = rows.filter((a) => a.due_at && new Date(a.due_at).getTime() > Date.now()).length;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Schoolink Classroom"
        title="Assignments"
        subtitle={user.role === "student" ? "Homework, labs, projects, and feedback for your classes." : user.role === "teacher" ? "Set work, collect submissions, and grade with feedback." : user.role === "parent" ? "Authorized work and results for your verified children." : "School-wide assignment activity."}
        actions={<div className="row wrap" style={{ gap: 8 }}><Link href="/assignments/templates" className="btn"><Icon name="assignments" /> Templates</Link><Link href="/classroom" className="btn"><Icon name="classroom" /> Classroom</Link></div>}
      />
      <div className="grid grid-4 mb-3">
        {user.role === "student" && snapshot ? (
          <>
            <Stat label="Average" value={snapshot.average != null ? `${snapshot.average}%` : "—"} hint="Graded work" icon="progress" tone="green" />
            <Stat label="Missing" value={snapshot.missing} hint="Past due, not submitted" icon="warning" tone={snapshot.missing ? "red" : "blue"} />
            <Stat label="Open" value={rows.filter((a) => !a.submission_status).length} hint="Still to do" icon="assignments" tone="amber" />
            <Stat label="Upcoming" value={upcoming} hint="With a due date" icon="clock" />
          </>
        ) : ["teacher", "assistant", "substitute"].includes(user.role) ? (
          <>
            <Stat label="To grade" value={teacherToGrade} hint="Submitted work" icon="assignments" tone={teacherToGrade ? "amber" : "green"} />
            <Stat label="Assignments" value={rows.length} hint="In your classes" icon="docs" />
            <Stat label="Upcoming" value={upcoming} hint="Due dates ahead" icon="clock" tone="purple" />
            <Stat label="Classes" value={classes.length} hint="Authorized" icon="classroom" tone="green" />
          </>
        ) : user.role === "parent" ? (
          <>
            <Stat label="Assignments" value={rows.length} hint="For verified children" icon="assignments" />
            <Stat label="Missing" value={rows.filter((a) => !a.submission_status && a.due_at && new Date(a.due_at) < new Date()).length} hint="Past due" icon="warning" tone="amber" />
            <Stat label="Graded" value={rows.filter((a) => a.submission_status === "graded").length} hint="Results visible" icon="progress" tone="green" />
            <Stat label="Upcoming" value={upcoming} hint="Due dates ahead" icon="clock" />
          </>
        ) : (
          <>
            <Stat label="Assignments" value={rows.length} hint="School-wide" icon="assignments" />
            <Stat label="To grade" value={teacherToGrade} hint="Across classes" icon="clock" tone="amber" />
            <Stat label="Upcoming" value={upcoming} hint="Due dates ahead" icon="calendar" />
            <Stat label="Classes" value={classes.length} hint="Active" icon="classroom" tone="green" />
          </>
        )}
      </div>
      <Card>
        <div className="card-body">
          <form method="get" className="row wrap">
            <input name="q" defaultValue={sp.q || ""} placeholder="Search assignments" aria-label="Search assignments" style={{ maxWidth: 280 }} />
            <select name="class" defaultValue={classFilter} style={{ maxWidth: 200 }} aria-label="Filter by class">
              <option value="">All classes</option>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select name="filter" defaultValue={filter} style={{ maxWidth: 180 }} aria-label="Filter by status">
              <option value="all">All work</option>
              {user.role === "student" ? <><option value="todo">To do</option><option value="graded">Graded</option></> : null}
              {["teacher", "assistant", "substitute"].includes(user.role) ? <option value="ungraded">Needs grading</option> : null}
            </select>
            <button className="btn" type="submit">Apply</button>
            {(q || classFilter || filter !== "all") ? <Link href="/assignments" className="btn btn-ghost">Clear</Link> : null}
          </form>
        </div>
        {rows.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr><th>Assignment</th><th>Class</th><th>Due</th><th>Points</th><th>{["teacher", "assistant", "substitute"].includes(user.role) ? "Submissions" : user.role === "parent" ? "Child status" : "Status"}</th><th></th></tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const total = Number(a.student_count || 0);
                  const submitted = Number(a.submitted_count || 0);
                  const graded = Number(a.graded_count || 0);
                  return (
                    <tr key={a.id}>
                      <td>
                        <Link href={`/assignments/${a.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{a.title}</Link>
                        <div className="tiny muted">{a.type}{a.teacher_name ? ` · ${a.teacher_name}` : ""}</div>
                      </td>
                      <td><span className="badge" style={{ borderColor: a.class_color, color: a.class_color }}>{a.class_name}</span></td>
                      <td><div className="small">{formatDate(a.due_at)}</div>{a.due_at && new Date(a.due_at) < new Date() ? <span className="tiny" style={{ color: "var(--red)" }}>Past due</span> : null}</td>
                      <td className="num">{a.points}</td>
                      <td>
                        {["teacher", "assistant", "substitute"].includes(user.role) ? (
                          <div className="small">{submitted}/{total} submitted<div className="tiny muted">{graded} graded</div></div>
                        ) : a.submission_status === "graded" ? (
                          <Badge tone="green">{a.my_grade}/{a.points}</Badge>
                        ) : a.submission_status ? (
                          <Badge tone="amber">Submitted</Badge>
                        ) : <DueBadge due={a.due_at} />}
                      </td>
                      <td><Link href={`/assignments/${a.id}`} className="btn btn-sm">{["teacher", "assistant", "substitute"].includes(user.role) && submitted > graded ? "Grade" : "Open"}</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty icon="assignments" title="No assignments match" message="Try clearing the filters or choosing another class." action={<Link href="/assignments" className="btn">Show all</Link>} />
        )}
      </Card>
      <p className="tiny muted" style={{ marginTop: 18 }}>Only teachers of the class and school administrators can grade. Grades notify the student and every verified guardian.</p>
    </div>
  );
}
