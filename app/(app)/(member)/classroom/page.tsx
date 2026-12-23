import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isTeacher, isSchoolAdmin } from "@/lib/auth";
import { classesFor } from "@/lib/queries";
import { createClass, joinClass } from "@/app/actions/core";
import { Alert, Badge, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Classroom" };

export default async function ClassroomPage({ searchParams }: { searchParams: Promise<{ error?: string; joined?: string }> }) {
  const user = await requireUser();
  if (user.role === "district_admin") redirect("/dashboard");
  const params = await searchParams;
  const classes = await classesFor(user);
  const canCreate = isTeacher(user) || isSchoolAdmin(user);
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Schoolink Classroom"
        title="Classroom"
        subtitle={user.role === "student" ? "Your classes, teachers, and class spaces." : user.role === "parent" ? "Classes your verified children attend." : "Class spaces, rosters, assignments, and attendance."}
        actions={<Link href="/assignments" className="btn"><Icon name="assignments" /> All assignments</Link>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="grid grid-2 mb-3">
        {canCreate ? (
          <form action={createClass} className="card card-pad">
            <div className="row" style={{ marginBottom: 10 }}><div className="stat-icon"><Icon name="plus" /></div><div><h2 style={{ fontSize: 14 }}>Create a class</h2><div className="tiny muted">A join code is created automatically.</div></div></div>
            <div className="form-grid">
              <Field label="Class name" htmlFor="name" required><input id="name" name="name" placeholder="e.g. Biology 10A" required /></Field>
              <Field label="Subject" htmlFor="subject"><input id="subject" name="subject" placeholder="e.g. Biology" /></Field>
            </div>
            <div className="form-grid">
              <Field label="Section" htmlFor="section"><input id="section" name="section" placeholder="10A" /></Field>
              <Field label="Room" htmlFor="room"><input id="room" name="room" placeholder="Lab 204" /></Field>
            </div>
            <div className="form-grid">
              <Field label="Period" htmlFor="period"><input id="period" name="period" placeholder="Period 2" /></Field>
              <Field label="Term" htmlFor="term"><input id="term" name="term" defaultValue="Spring 2026" /></Field>
            </div>
            <div className="form-actions">
              <label className="row small" style={{ gap: 6 }}>Colour <input type="color" name="color" defaultValue="#2563eb" style={{ width: 34, height: 26, padding: 0, border: "none", background: "none" }} /></label>
              <button className="btn btn-primary" type="submit">Create class</button>
            </div>
          </form>
        ) : (
          <form action={joinClass} className="card card-pad">
            <div className="row" style={{ marginBottom: 10 }}><div className="stat-icon green"><Icon name="link" /></div><div><h2 style={{ fontSize: 14 }}>Join a class</h2><div className="tiny muted">Use the code your teacher shared.</div></div></div>
            <Field label="Class join code" htmlFor="code" required><input id="code" name="code" placeholder="BIO-10A" required style={{ textTransform: "uppercase" }} /></Field>
            <button className="btn btn-primary" type="submit">Join class</button>
            <p className="hint" style={{ marginTop: 10 }}>Only students and staff in your own school can join.</p>
          </form>
        )}
        {canCreate ? (
          <form action={joinClass} className="card card-pad">
            <div className="row" style={{ marginBottom: 10 }}><div className="stat-icon green"><Icon name="link" /></div><div><h2 style={{ fontSize: 14 }}>Join a class as staff</h2><div className="tiny muted">Co-teachers use the class join code.</div></div></div>
            <Field label="Class join code" htmlFor="staff-code"><input id="staff-code" name="code" placeholder="CHEM11" required /></Field>
            <button className="btn" type="submit">Join as staff</button>
            <p className="hint" style={{ marginTop: 10 }}>Co-teachers can see the roster, assignments, and attendance, but only the owning teacher and administrators can change class settings.</p>
          </form>
        ) : null}
      </div>

      {classes.length ? (
        <div className="grid grid-auto">
          {classes.map((c) => (
            <Link key={c.id} href={`/classroom/${c.id}`} className="class-card" style={{ textDecoration: "none", color: "inherit" }}>
              <div className="class-banner" style={{ background: `linear-gradient(120deg, ${c.color}, ${c.color}bb)` }}>
                <div className="row" style={{ position: "relative", zIndex: 1, justifyContent: "space-between" }}>
                  <h3>{c.name}</h3>
                  {c.my_role === "teacher" ? <Badge tone="blue">Teaching</Badge> : c.my_role === "student" ? <Badge tone="green">Enrolled</Badge> : null}
                </div>
                <div className="sub">{c.subject || "Class"} · {c.period || c.section || ""} {c.room ? `· ${c.room}` : ""}</div>
              </div>
              <div className="class-body">
                <div className="row-between small"><span className="muted">{c.teacher_name}</span><span>{c.student_count} students</span></div>
              </div>
              <div className="class-foot"><span>{c.term || "Current term"}</span><span className="row" style={{ gap: 3 }}>Open <Icon name="arrowRight" size={13} /></span></div>
            </Link>
          ))}
        </div>
      ) : (
        <div className="card"><Empty icon="classroom" title="No classes yet" message={user.role === "parent" ? "Your school must verify your child link before classes appear." : canCreate ? "Create a class above to get started." : "Join a class with the code from your teacher."} /></div>
      )}
      <p className="tiny muted" style={{ marginTop: 22 }}>School isolation: classes and rosters are only visible to members of the same school and authorized class.</p>
    </div>
  );
}
