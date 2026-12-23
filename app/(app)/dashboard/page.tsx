import Link from "next/link";
import { requireUser, ROLE_LABELS, isSchoolAdmin, isVerifiedMember } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  classesFor, assignmentsFor, upcomingEvents, recentNotifications, childSummary,
  studentSnapshot, unreadMessages, schoolCounts, storageUsed,
} from "@/lib/queries";
import { Icon } from "@/components/icons";
import { Avatar, Badge, Card, CardHeader, DueBadge, Empty, Progress, Stat } from "@/components/ui";
import { formatDate, formatDateTime, timeAgo } from "@/lib/utils";

export const metadata = { title: "Dashboard" };

function greeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 18) return "Good afternoon";
  return "Good evening";
}

export default async function DashboardPage() {
  const user = await requireUser();
  const verified = isVerifiedMember(user);
  const classes = verified ? await classesFor(user) : [];
  const assignments = verified ? await assignmentsFor(user, 8) : [];
  const events = verified ? await upcomingEvents(user, 5) : [];
  const notifs = await recentNotifications(user.id, 6);
  const kids = verified && user.role === "parent" ? await childSummary(user.id) : [];
  const snapshot = verified && user.role === "student" ? await studentSnapshot(user.id, user.school_id) : null;
  const showCounts = verified && ["admin", "principal", "counselor", "librarian", "it_admin"].includes(user.role);
  const counts = showCounts && user.school_id ? await schoolCounts(user.school_id) : null;
  const unreadMsg = await unreadMessages(user.id);
  const teacherClassIds = classes.filter((c) => c.my_role === "teacher").map((c) => c.id);

  let toGrade = 0;
  let studentHeadcount = 0;
  if (user.role === "teacher" || user.role === "assistant" || user.role === "substitute") {
    if (teacherClassIds.length) {
      toGrade = (await one<{ c: number }>(
        `SELECT COUNT(*) as c FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.class_id IN (${teacherClassIds.map(() => "?").join(",")}) AND s.status = 'submitted'`,
        ...teacherClassIds
      ))?.c ?? 0;
    }
    studentHeadcount = new Set(
      (await all<{ user_id: string }>(
        `SELECT DISTINCT e.user_id FROM enrollments e WHERE e.class_id IN (${classes.map(() => "?").join(",") || "''"}) AND e.role = 'student'`,
        ...classes.map((c) => c.id)
      )).map((r) => r.user_id)
    ).size;
  }
  const districtCounts = user.role === "district_admin" && user.district_id
    ? await one<{ schools: number; students: number; staff: number; classes: number }>(
      `SELECT (SELECT COUNT(*) FROM schools WHERE district_id = ?) as schools,
        (SELECT COUNT(*) FROM users WHERE district_id = ? AND role = 'student' AND status = 'active') as students,
        (SELECT COUNT(*) FROM users WHERE district_id = ? AND role NOT IN ('student','parent') AND status = 'active') as staff,
        (SELECT COUNT(*) FROM classes c JOIN schools s ON s.id = c.school_id WHERE s.district_id = ? AND c.archived = 0) as classes`,
      user.district_id, user.district_id, user.district_id, user.district_id
    )
    : null;
  const needsVerification = verified && ["admin", "principal"].includes(user.role);
  const verificationCount = needsVerification && user.school_id
    ? ((await one<{ c: number }>("SELECT COUNT(*) as c FROM verification_requests WHERE school_id = ? AND status = 'pending'", user.school_id))?.c ?? 0)
    : 0;
  const storageMb = counts && user.school_id ? Math.round((await storageUsed(user.school_id)) / 1024 / 1024) : 0;
  const membershipLabel = user.membership_status === "pending" ? "Membership pending" : user.membership_status === "rejected" ? "Membership not approved" : "No school yet";

  const submissionReady = assignments.filter((a) => !a.submission_status && a.due_at).length;

  return (
    <div className="fade-in">
      <div className="hero mb-3">
        <div className="row wrap" style={{ marginBottom: 12 }}>
          <span className="badge"><Icon name="school" size={12} /> {user.school_name || (user.role === "district_admin" && verified ? user.district_name : verified ? "Schoolink" : "Personal account")}</span>
          <span className="badge">{ROLE_LABELS[user.role]}</span>
          {!verified ? <span className="badge">{membershipLabel}</span> : null}
          {user.role === "student" ? <span className="badge">{user.grade_level || "Student"}</span> : null}
        </div>
        <div className="row-between wrap" style={{ gap: 16 }}>
          <div>
            <h1>{greeting()}, {user.name.split(" ")[0]}.</h1>
            <p>
              {!verified && "Your account is ready. Personal tools work now. Request school membership to open classes and school records."}
              {verified && user.role === "student" && `${submissionReady} assignment${submissionReady === 1 ? "" : "s"} still need your attention.`}
              {verified && user.role === "teacher" && `${toGrade} submission${toGrade === 1 ? "" : "s"} await grading. ${classes.length} active classes.`}
              {verified && user.role === "parent" && `${kids.length ? kids.map((k) => k.name.split(" ")[0]).join(" and ") : "Your children"} · ${unreadMsg} unread message${unreadMsg === 1 ? "" : "s"}.`}
              {verified && ["admin", "principal"].includes(user.role) && `${verificationCount} membership request${verificationCount === 1 ? "" : "s"} need review. School operations are up to date.`}
              {verified && user.role === "district_admin" && "District-level overview. Private classroom records stay with each school."}
              {verified && ["counselor", "librarian", "it_admin", "substitute", "assistant"].includes(user.role) && "Your school workspace is ready."}
            </p>
          </div>
          <div className="row wrap">
            {verified ? (
              <Link href="/classroom" className="btn" style={{ background: "rgba(255,255,255,.1)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}>
                <Icon name="classroom" /> {user.role === "student" ? "My classes" : "Classroom"}
              </Link>
            ) : (
              <Link href="/schools" className="btn" style={{ background: "rgba(255,255,255,.1)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}>
                <Icon name="globe" /> Explore schools
              </Link>
            )}
            <Link href="/agents" className="btn btn-primary" style={{ background: "#fff", borderColor: "#fff", color: "#0b1f3f" }}>
              <Icon name="sparkles" /> Ask an agent
            </Link>
          </div>
        </div>
      </div>

      {!verified ? (
        <Card className="mb-3">
          <div className="card-body row-between wrap" style={{ gap: 12 }}>
            <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
              <div className="stat-icon" style={{ background: "linear-gradient(140deg,#f59e0b,#d97706)", color: "#fff" }}><Icon name="school" /></div>
              <div>
                <strong>{user.membership_status === "pending" ? "School membership pending approval" : user.membership_status === "rejected" ? "School membership not approved" : "Connect your school"}</strong>
                <div className="small muted" style={{ marginTop: 3 }}>
                  {user.membership_status === "pending"
                    ? `${user.requested_school_name || "Your school"} is reviewing your request. Classes, assignments, and student records stay locked until approval.`
                    : "Find your school and request membership. Classes and private school records open after the school approves your request."}
                </div>
              </div>
            </div>
            <div className="row wrap" style={{ gap: 8 }}>
              <Link href="/onboarding" className="btn btn-primary">{user.membership_status === "pending" ? "View membership status" : "Find your school"}</Link>
              <Link href="/schools" className="btn">Browse directory</Link>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="grid grid-4 mb-3">
        {verified && user.role === "student" && snapshot ? (
          <>
            <Stat label="Average grade" value={snapshot.average != null ? `${snapshot.average}%` : "—"} hint={`${snapshot.graded} graded submissions`} icon="progress" tone="green" />
            <Stat label="Missing work" value={snapshot.missing} hint="Past due and not submitted" icon="warning" tone={snapshot.missing ? "red" : "blue"} />
            <Stat label="Attendance" value={snapshot.attendance != null ? `${snapshot.attendance}%` : "—"} hint="Present or late" icon="attendance" tone="blue" />
            <Stat label="Study cards due" value={snapshot.dueCards} hint="Ready for review" icon="study" tone="purple" />
          </>
        ) : null}
        {verified && (user.role === "teacher" || user.role === "assistant" || user.role === "substitute") ? (
          <>
            <Stat label="My classes" value={classes.length} hint={`${studentHeadcount} students`} icon="classroom" />
            <Stat label="To grade" value={toGrade} hint="Submitted work" icon="assignments" tone={toGrade ? "amber" : "green"} />
            <Stat label="Assignments" value={assignments.length} hint="In your classes" icon="docs" tone="purple" />
            <Stat label="Messages" value={unreadMsg} hint="Unread conversations" icon="connect" tone="green" />
          </>
        ) : null}
        {verified && user.role === "parent" ? (
          <>
            <Stat label="Children" value={kids.length} hint="Verified family links" icon="users" />
            <Stat label="Average grade" value={kids.find((k) => k.average != null)?.average != null ? `${kids.find((k) => k.average != null)?.average}%` : "—"} hint="Verified records only" icon="progress" tone="green" />
            <Stat label="Missing work" value={kids.reduce((n, k) => n + k.missing, 0)} hint="Across children" icon="warning" tone={kids.some((k) => k.missing) ? "amber" : "blue"} />
            <Stat label="Messages" value={unreadMsg} hint="Teacher conversations" icon="connect" tone="purple" />
          </>
        ) : null}
        {["admin", "principal"].includes(user.role) && counts ? (
          <>
            <Stat label="Students" value={counts.students} hint="Active accounts" icon="users" />
            <Stat label="Staff" value={counts.staff} hint="Active staff" icon="directory" tone="green" />
            <Stat label="Classes" value={counts.classes} hint="Active this term" icon="classroom" tone="purple" />
            <Stat label="To verify" value={counts.requests} hint="Membership requests" icon="shield" tone={counts.requests ? "amber" : "blue"} />
          </>
        ) : null}
        {["counselor", "librarian", "it_admin"].includes(user.role) && counts ? (
          <>
            <Stat label="Students" value={counts.students} hint="Active accounts" icon="users" />
            <Stat label="Classes" value={counts.classes} hint="Active this term" icon="classroom" />
            <Stat label="Staff" value={counts.staff} hint="Active staff" icon="directory" tone="green" />
            <Stat label="Storage" value={`${storageMb} MB`} hint="Files in this school" icon="drive" tone="purple" />
          </>
        ) : null}
        {user.role === "district_admin" && districtCounts ? (
          <>
            <Stat label="Schools" value={districtCounts.schools} hint="In the district" icon="school" />
            <Stat label="Students" value={districtCounts.students} hint="Active accounts" icon="users" tone="green" />
            <Stat label="Staff" value={districtCounts.staff} hint="Active staff" icon="directory" tone="purple" />
            <Stat label="Classes" value={districtCounts.classes} hint="Across schools" icon="classroom" tone="amber" />
          </>
        ) : null}
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          {verified && user.role === "parent" ? (
            <Card>
              <CardHeader title="Your children" subtitle="Only verified family links show protected information." action={<Link href="/progress" className="btn btn-sm">Full progress</Link>} />
              <div className="card-body stack">
                {kids.length ? kids.map((k) => (
                  <div key={k.id} className="row" style={{ gap: 13 }}>
                    <Avatar name={k.name} color={k.avatar_color} size="lg" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row-between"><strong>{k.name}</strong><span className="small muted">{k.grade_level}</span></div>
                      <div className="small muted">{k.school_name}</div>
                      <div className="row" style={{ gap: 14, marginTop: 6 }}>
                        <span className="tiny">Average <strong>{k.average != null ? `${k.average}%` : "—"}</strong></span>
                        <span className="tiny">Attendance <strong>{k.attendance != null ? `${k.attendance}%` : "—"}</strong></span>
                        <span className="tiny">Missing <strong>{k.missing}</strong></span>
                      </div>
                    </div>
                    <Link href="/progress" className="btn btn-sm">View</Link>
                  </div>
                )) : <Empty icon="lock" title="No verified children yet" message="Ask your school administrator to verify the link between your account and your child." />}
              </div>
            </Card>
          ) : null}

          {verified ? (
          <Card>
            <CardHeader
              title={user.role === "student" ? "Assignments for you" : user.role === "teacher" ? "Assignments and grading" : user.role === "parent" ? "Assignments" : "Recent assignments"}
              subtitle="Across authorized classes"
              action={<Link href="/assignments" className="btn btn-sm btn-ghost">Open all <Icon name="arrowRight" /></Link>}
            />
            {assignments.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Assignment</th><th>Class</th><th>Due</th><th>{user.role === "teacher" ? "Progress" : "Status"}</th></tr></thead>
                  <tbody>
                    {assignments.slice(0, 6).map((a) => {
                      const graded = Number(a.graded_count || 0);
                      const total = Number(a.student_count || 0);
                      return (
                        <tr key={a.id}>
                          <td><Link href={`/assignments/${a.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{a.title}</Link><div className="tiny muted">{a.points} points</div></td>
                          <td><span className="badge" style={{ borderColor: a.class_color, color: a.class_color }}>{a.class_name}</span></td>
                          <td><span className="small">{formatDate(a.due_at)}</span></td>
                          <td>
                            {user.role === "teacher" ? (
                              <span className="small">{graded}/{total} graded</span>
                            ) : a.submission_status === "graded" ? (
                              <Badge tone="green">{a.my_grade}/{a.points}</Badge>
                            ) : a.submission_status ? (
                              <Badge tone="amber">Submitted</Badge>
                            ) : <DueBadge due={a.due_at} />}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon="assignments" title="No assignments yet" message="Assignments for your classes will appear here." />}
          </Card>

          ) : null}

          {verified ? (
          <Card>
            <CardHeader title={isSchoolAdmin(user) ? "School workspace" : "Your classes"} subtitle={classes.length ? `${classes.length} active` : undefined} action={<Link href="/classroom" className="btn btn-sm">Open</Link>} />
            <div className="card-body">
              {classes.length ? (
                <div className="grid grid-auto">
                  {classes.slice(0, 4).map((c) => (
                    <Link key={c.id} href={`/classroom/${c.id}`} className="class-card" style={{ textDecoration: "none" }}>
                      <div className="class-banner" style={{ background: `linear-gradient(125deg, ${c.color}, ${c.color}cc)` }}>
                        <h3>{c.name}</h3>
                        <div className="sub">{c.subject} · {c.period || c.section}</div>
                      </div>
                      <div className="class-body">
                        <div className="row-between small"><span className="muted">{c.teacher_name}</span><span className="badge">{c.student_count} students</span></div>
                      </div>
                    </Link>
                  ))}
                </div>
              ) : <Empty icon="classroom" title="No classes yet" message={user.role === "student" ? "Join a class with the code from your teacher." : "Create your first class to get started."} action={<Link href="/classroom" className="btn btn-primary">Go to Classroom</Link>} />}
            </div>
          </Card>
          ) : (
            <Card>
              <Empty
                icon="lock"
                title="School workspace opens after verification"
                message="Classes, assignments, grades, attendance, and reports need a verified school membership. Your personal tools stay available."
                action={<Link href="/onboarding" className="btn btn-primary"><Icon name="school" /> Connect your school</Link>}
              />
            </Card>
          )}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Today and next" subtitle="Schedule and school events" action={<Link href="/calendar" className="btn btn-sm btn-ghost">Calendar</Link>} />
            <div className="card-body stack-sm">
              {events.length ? events.map((e) => {
                const d = new Date(String(e.starts_at));
                return (
                  <div key={String(e.id)} className="row" style={{ gap: 11, alignItems: "flex-start" }}>
                    <div style={{ width: 42, textAlign: "center", background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: "4px 0", flex: "none" }}>
                      <div className="tiny muted" style={{ textTransform: "uppercase" }}>{d.toLocaleDateString("en-US", { month: "short" })}</div>
                      <div style={{ fontWeight: 700, fontSize: 15 }}>{d.getDate()}</div>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="small strong truncate">{String(e.title)}</div>
                      <div className="tiny muted">{formatDateTime(String(e.starts_at))} · {String(e.location || "School")}</div>
                    </div>
                  </div>
                );
              }) : <p className="small muted">No upcoming events.</p>}
              {user.role === "student" || user.role === "teacher" ? (
                <div className="divider" />
              ) : null}
              {classes.slice(0, 3).map((c) => (
                <div key={c.id} className="row small" style={{ gap: 8 }}>
                  <span className="dot" style={{ background: c.color }} />
                  <span className="truncate">{c.name}</span>
                  <span className="muted tiny" style={{ marginLeft: "auto" }}>{c.room || c.period || ""}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader title="Notifications" action={<Link href="/notifications" className="btn btn-sm btn-ghost">All</Link>} />
            <div className="list">
              {notifs.length ? notifs.slice(0, 5).map((n) => (
                <Link key={String(n.id)} href={String(n.link || "/notifications")} className="list-item" style={{ textDecoration: "none", color: "inherit" }}>
                  <div className="list-icon"><Icon name={n.category === "grades" ? "progress" : n.category === "messages" ? "connect" : n.category === "security" ? "shield" : "bell"} /></div>
                  <div style={{ minWidth: 0 }}>
                    <div className="title truncate">{String(n.title)}</div>
                    <div className="sub truncate">{String(n.body || "")}</div>
                    <div className="tiny muted" style={{ marginTop: 2 }}>{timeAgo(String(n.created_at))}{!n.read_at ? " · Unread" : ""}</div>
                  </div>
                </Link>
              )) : <Empty title="All caught up" message="No notifications yet." icon="bell" />}
            </div>
          </Card>

          <Card>
            <div className="card-body">
              <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
                <div className="stat-icon" style={{ background: "linear-gradient(140deg,#1d4ed8,#7c3aed)", color: "#fff" }}><Icon name="sparkles" /></div>
                <div>
                  <h3 style={{ fontSize: 14 }}>Schoolink Agents</h3>
                  <p className="small muted" style={{ margin: "3px 0 10px" }}>Agents plan and do real work in your apps. You approve actions first.</p>
                </div>
              </div>
              <div className="stack-sm">
                <Link href="/agents" className="btn btn-sm btn-block" style={{ justifyContent: "flex-start" }}><Icon name="docs" /> Build a lesson package</Link>
                <Link href="/agents" className="btn btn-sm btn-block" style={{ justifyContent: "flex-start" }}><Icon name="study" /> Make a study plan</Link>
                <Link href="/agents" className="btn btn-sm btn-block" style={{ justifyContent: "flex-start" }}><Icon name="connect" /> Summarize family updates</Link>
              </div>
              <div className="tiny muted" style={{ marginTop: 10 }}>Guided mode · every grade or message needs your approval.</div>
            </div>
          </Card>

          {verified && ["admin", "principal"].includes(user.role) ? (
            <Card>
              <CardHeader title="Administration" action={<Link href="/admin" className="btn btn-sm btn-ghost">Open</Link>} />
              <div className="card-body stack-sm">
                <div className="row-between small"><span>Pending verifications</span><strong>{verificationCount}</strong></div>
                <div className="row-between small"><span>Storage used</span><strong>{storageMb} MB</strong></div>
                <Progress value={Math.min(100, (storageMb / 10240) * 100)} label="School storage allocation" />
                <div className="tiny muted">Creates, role changes, grades, and membership decisions are written to the audit log.</div>
              </div>
            </Card>
          ) : null}
          {user.role === "student" ? (
            <Card>
              <CardHeader title="Quick actions" />
              <div className="card-body grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <Link href="/study" className="btn btn-sm"><Icon name="study" /> Study cards</Link>
                {verified ? (
                  <>
                    <Link href="/assess" className="btn btn-sm"><Icon name="assess" /> Assessments</Link>
                    <Link href="/play" className="btn btn-sm"><Icon name="play" /> Play</Link>
                    <Link href="/library" className="btn btn-sm"><Icon name="library" /> Library</Link>
                  </>
                ) : (
                  <>
                    <Link href="/notes" className="btn btn-sm"><Icon name="notes" /> Notes</Link>
                    <Link href="/drive" className="btn btn-sm"><Icon name="drive" /> Drive</Link>
                    <Link href="/portfolio" className="btn btn-sm"><Icon name="portfolio" /> Portfolio</Link>
                  </>
                )}
              </div>
            </Card>
          ) : null}
          {verified && user.role === "teacher" ? (
            <Card>
              <CardHeader title="Grading queue" subtitle={`${toGrade} waiting`} action={<Link href="/assignments" className="btn btn-sm btn-ghost">Open</Link>} />
              <div className="card-body">
                {toGrade ? <p className="small">Submitted work is ready in <Link href="/assignments">Assignments</Link>. Every grade notifies the student and verified guardians.</p> : <p className="small muted">No submissions are waiting. You are up to date.</p>}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
      <p className="credit" style={{ marginTop: 28 }}><Icon name="sparkles" size={12} /> Made By Anyel Gonzalez · Schoolink V1</p>
    </div>
  );
}
