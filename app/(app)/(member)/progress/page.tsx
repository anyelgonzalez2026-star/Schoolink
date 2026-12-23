import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { childSummary, studentSnapshot, classesFor } from "@/lib/queries";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Progress" };

function pct(n: number | null | undefined) { return n == null ? "—" : `${Math.round(n)}%`; }

export default async function ProgressPage() {
  const user = await requireUser();
  const isStudent = user.role === "student";
  const isParent = user.role === "parent";
  const isTeacher = ["teacher", "assistant", "substitute"].includes(user.role);
  const isAdmin = ["admin", "principal"].includes(user.role);
  const isDistrict = user.role === "district_admin";
  const canSeeAssessments = isStudent || isParent || isTeacher || isAdmin || isDistrict;
  const kids = isParent ? await childSummary(user.id) : [];
  const snapshot = isStudent ? await studentSnapshot(user.id) : null;
  const classes = await classesFor(user);

  const classProgress = await Promise.all(classes.map(async (c) => {
    const grade = isStudent
      ? await one<{ avg: number | null; graded: number }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg, COUNT(s.id) AS graded
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.class_id = ? AND s.student_id = ? AND s.status = 'graded'`, c.id, user.id)
      : await one<{ avg: number | null; graded: number }>(
        `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg, COUNT(s.id) AS graded
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.class_id = ? AND s.status = 'graded'`, c.id);
    const completion = isStudent
      ? await one<{ submitted: number; total: number }>(
        `SELECT (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ? AND s.student_id = ?) AS submitted,
          (SELECT COUNT(*) FROM assignments WHERE class_id = ?) AS total`, c.id, user.id, c.id)
      : await one<{ submitted: number; total: number }>(
        `SELECT (SELECT COUNT(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id = ?) AS submitted,
          (SELECT COUNT(*) FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.role = 'student' WHERE a.class_id = ?) AS total`, c.id, c.id);
    const attendance = await one<{ present: number; total: number }>(
      isStudent
        ? "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE class_id = ? AND student_id = ?"
        : "SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE class_id = ?",
      ...(isStudent ? [c.id, user.id] : [c.id])
    );
    return {
      ...c,
      avg: grade?.avg != null ? Math.round(grade.avg) : null,
      graded: grade?.graded ?? 0,
      completion: completion && completion.total ? Math.round((completion.submitted / completion.total) * 100) : null,
      attendance: attendance && attendance.total ? Math.round((attendance.present / attendance.total) * 100) : null,
    };
  }));

  const myGrades = isStudent ? await all<{ id: string; title: string; class_name: string; grade: number; points: number; feedback: string | null; graded_at: string; color: string }>(
    `SELECT s.id, a.title, c.name AS class_name, s.grade, a.points, s.feedback, s.graded_at, c.color
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
     WHERE s.student_id = ? AND s.status = 'graded' ORDER BY s.graded_at DESC LIMIT 12`, user.id
  ) : [];
  const myAttempts = isStudent ? await all<{ id: string; title: string; score: number; max_score: number; status: string; submitted_at: string }>(
    "SELECT a.id, q.title, a.score, a.max_score, a.status, a.submitted_at FROM attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE a.user_id = ? ORDER BY a.submitted_at DESC LIMIT 10", user.id
  ) : [];

  const childGrades = isParent ? await Promise.all(kids.map(async (k) => ({
    child: k,
    grades: await all<{ title: string; class_name: string; grade: number; points: number; feedback: string | null; graded_at: string }>(
      `SELECT s.id, a.title, c.name AS class_name, s.grade, a.points, s.feedback, s.graded_at
       FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
       WHERE s.student_id = ? AND s.status = 'graded' ORDER BY s.graded_at DESC LIMIT 6`, k.id
    ),
    missing: await all<{ title: string; class_name: string; due_at: string }>(
      `SELECT a.title, c.name AS class_name, a.due_at FROM assignments a JOIN classes c ON c.id = a.class_id
       JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
       WHERE a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)
       ORDER BY a.due_at LIMIT 6`, k.id, new Date().toISOString(), k.id
    ),
  }))) : [];

  const ownClassIds = classProgress.map((c) => c.id);
  const ownClassList = ownClassIds.length ? `(${ownClassIds.map(() => "?").join(",")})` : "('__no_classes__')";
  const teacherStats = isTeacher || isAdmin ? {
    students: isAdmin
      ? (user.school_id ? (await one<{ c: number }>("SELECT COUNT(DISTINCT e.user_id) as c FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE c.school_id = ? AND e.role = 'student' AND c.archived = 0", user.school_id))?.c ?? 0 : 0)
      : ((await one<{ c: number }>(`SELECT COUNT(DISTINCT user_id) as c FROM enrollments WHERE class_id IN ${ownClassList} AND role = 'student'`, ...ownClassIds))?.c ?? 0),
    avgGrade: isAdmin
      ? (user.school_id ? (await one<{ a: number | null }>("SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) as a FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.school_id = ? AND s.status = 'graded'", user.school_id))?.a : null)
      : ((await one<{ a: number | null }>(`SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) as a FROM submissions s JOIN assignments a ON a.id = s.assignment_id WHERE a.class_id IN ${ownClassList} AND s.status = 'graded'`, ...ownClassIds))?.a ?? null),
    attendance: isAdmin
      ? (user.school_id ? await one<{ present: number; total: number }>("SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as present, COUNT(*) as total FROM attendance a JOIN classes c ON c.id = a.class_id WHERE c.school_id = ?", user.school_id) : null)
      : await one<{ present: number; total: number }>(`SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) as present, COUNT(*) as total FROM attendance WHERE class_id IN ${ownClassList}`, ...ownClassIds),
    attempts: isAdmin
      ? (user.school_id ? await one<{ c: number; avg: number | null }>("SELECT COUNT(*) as c, AVG(score * 100.0 / NULLIF(max_score,0)) as avg FROM attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.school_id = ?", user.school_id) : null)
      : await one<{ c: number; avg: number | null }>(`SELECT COUNT(*) as c, AVG(a.score * 100.0 / NULLIF(a.max_score,0)) as avg FROM attempts a JOIN quizzes q ON q.id = a.quiz_id WHERE q.owner_id = ? OR q.class_id IN ${ownClassList}`, user.id, ...ownClassIds),
  } : null;

  const districtRows = isDistrict && user.district_id ? await all<{ id: string; name: string; students: number; staff: number; classes: number; avg_grade: number | null; attendance: number | null }>(
    `SELECT s.id, s.name,
      (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role = 'student' AND u.status = 'active') as students,
      (SELECT COUNT(*) FROM users u WHERE u.school_id = s.id AND u.role NOT IN ('student','parent') AND u.status = 'active') as staff,
      (SELECT COUNT(*) FROM classes c WHERE c.school_id = s.id AND c.archived = 0) as classes,
      (SELECT AVG(sub.grade * 100.0 / NULLIF(a.points,0)) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id WHERE a.school_id = s.id AND sub.status = 'graded') as avg_grade,
      (SELECT SUM(CASE WHEN at.status IN ('present','late') THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*),0) FROM attendance at JOIN classes c2 ON c2.id = at.class_id WHERE c2.school_id = s.id) as attendance
     FROM schools s WHERE s.district_id = ? ORDER BY s.name`, user.district_id
  ) : [];
  const districtCounts = isDistrict && user.district_id ? await one<{ schools: number; students: number; staff: number }>(
    `SELECT (SELECT COUNT(*) FROM schools WHERE district_id = ?) as schools,
      (SELECT COUNT(*) FROM users WHERE district_id = ? AND role = 'student' AND status = 'active') as students,
      (SELECT COUNT(*) FROM users WHERE district_id = ? AND role NOT IN ('student','parent') AND status = 'active') as staff`, user.district_id, user.district_id, user.district_id
  ) : null;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Progress"
        title={isParent ? "Your children's progress" : isDistrict ? "District progress" : "Learning progress"}
        subtitle={isParent ? "Only verified family links show protected records." : isDistrict ? "Aggregated district data. Private classroom records stay with each school." : "Grades, attendance, mastery, and goals in one view."}
        actions={<div className="row wrap">{canSeeAssessments ? <Link href="/progress/assessments" className="btn"><Icon name="assess" /> Assessment results</Link> : null}<Link href="/reports" className="btn">Reports <Icon name="reports" /></Link></div>}
      />
      {isStudent && snapshot ? (
        <>
          <div className="grid grid-4 mb-3">
            <Stat label="Average grade" value={pct(snapshot.average)} hint={`${snapshot.graded} graded`} icon="progress" tone="green" />
            <Stat label="Attendance" value={pct(snapshot.attendance)} hint="Present or late" icon="attendance" />
            <Stat label="Missing work" value={snapshot.missing} hint="Past due" icon="warning" tone={snapshot.missing ? "red" : "green"} />
            <Stat label="Study cards due" value={snapshot.dueCards} hint="Review today" icon="study" tone="purple" />
          </div>
          <div className="grid grid-wide">
            <div className="stack">
              <Card>
                <CardHeader title="Class progress" subtitle="Grades and completion in your enrolled classes" />
                <div className="list">
                  {classProgress.map((c) => (
                    <div key={c.id} className="list-item" style={{ alignItems: "center" }}>
                      <span className="dot" style={{ background: c.color, width: 9, height: 9 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{c.name}</div>
                        <div className="sub">{c.teacher_name} · {c.period || c.section}</div>
                        <div className="row" style={{ gap: 14, marginTop: 4 }}>
                          <span className="tiny">Average <strong>{pct(c.avg)}</strong></span>
                          <span className="tiny">Completed <strong>{pct(c.completion)}</strong></span>
                          <span className="tiny">Attendance <strong>{pct(c.attendance)}</strong></span>
                        </div>
                      </div>
                      <Link href={`/classroom/${c.id}`} className="btn btn-sm">Open</Link>
                    </div>
                  ))}
                  {!classProgress.length ? <Empty icon="classroom" title="No classes yet" message="Join a class to see progress." /> : null}
                </div>
              </Card>
              <Card>
                <CardHeader title="Recent grades" subtitle="Teacher feedback is included" />
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Assignment</th><th>Class</th><th>Score</th><th>Feedback</th></tr></thead>
                    <tbody>
                      {myGrades.map((g) => (
                        <tr key={g.id}><td><strong>{g.title}</strong><div className="tiny muted">{formatDate(g.graded_at)}</div></td><td>{g.class_name}</td><td><Badge tone={g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge></td><td className="small muted">{g.feedback || "—"}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {!myGrades.length ? <p className="small muted" style={{ padding: 16 }}>No graded work yet.</p> : null}
              </Card>
            </div>
            <div className="stack">
              <Card>
                <CardHeader title="Assessment mastery" action={<Link href="/progress/assessments" className="btn btn-sm">All results</Link>} />
                <div className="card-body stack">
                  {myAttempts.map((a) => (
                    <div key={a.id}>
                      <div className="row-between small"><span className="truncate">{a.title}</span><Badge tone={a.status === "graded" ? "green" : "amber"}>{a.score}/{a.max_score}</Badge></div>
                      <Progress value={a.max_score ? (a.score / a.max_score) * 100 : 0} tone={a.status === "graded" ? "green" : "amber"} />
                    </div>
                  ))}
                  {!myAttempts.length ? <p className="small muted">No assessments attempted yet. Try a practice test in Assess.</p> : null}
                </div>
              </Card>
              <Card>
                <CardHeader title="Goals" />
                <div className="card-body small muted">
                  <p>Your next steps:</p>
                  <ul style={{ paddingLeft: 18, lineHeight: 1.9 }}>
                    <li>Finish {snapshot.missing} missing assignment{snapshot.missing === 1 ? "" : "s"}.</li>
                    <li>Review {snapshot.dueCards} due study cards.</li>
                    <li>Ask an agent for a study plan.</li>
                  </ul>
                  <Link href="/agents" className="btn btn-sm btn-primary"><Icon name="sparkles" /> Ask the Student Agent</Link>
                </div>
              </Card>
            </div>
          </div>
        </>
      ) : null}

      {isParent ? (
        <div className="stack">
          {childGrades.map(({ child, grades, missing }) => (
            <Card key={child.id}>
              <CardHeader title={child.name} subtitle={`${child.grade_level || "Student"} · ${child.school_name}`} action={<div className="row"><Badge tone="green">Average {pct(child.average)}</Badge><Badge tone="blue">Attendance {pct(child.attendance)}</Badge></div>} />
              <div className="card-body">
                <div className="grid grid-3 mb-2">
                  <Stat label="Missing work" value={child.missing} icon="warning" tone={child.missing ? "amber" : "green"} />
                  <Stat label="Average" value={pct(child.average)} icon="progress" tone="green" />
                  <Stat label="Attendance" value={pct(child.attendance)} icon="attendance" />
                </div>
                <div className="grid grid-2">
                  <div>
                    <h3 style={{ fontSize: 13, marginBottom: 7 }}>Recent grades</h3>
                    {grades.length ? grades.map((g) => <div key={g.title + g.graded_at} className="row-between small" style={{ padding: "5px 0", borderBottom: "1px solid var(--line)" }}><span className="truncate">{g.title}<span className="tiny muted" style={{ display: "block" }}>{g.class_name} · {formatDate(g.graded_at)}</span></span><Badge tone={g.grade / g.points >= 0.7 ? "green" : "amber"}>{g.grade}/{g.points}</Badge></div>) : <p className="small muted">No grades yet.</p>}
                  </div>
                  <div>
                    <h3 style={{ fontSize: 13, marginBottom: 7 }}>Missing work</h3>
                    {missing.length ? missing.map((m) => <div key={m.title} className="row-between small" style={{ padding: "5px 0", borderBottom: "1px solid var(--line)" }}><span className="truncate">{m.title}<span className="tiny muted" style={{ display: "block" }}>{m.class_name} · due {formatDate(m.due_at)}</span></span><Badge tone="red">Missing</Badge></div>) : <p className="small muted">No missing work.</p>}
                  </div>
                </div>
                <div className="form-actions"><Link className="btn btn-sm" href="/connect">Message the teacher</Link><Link className="btn btn-sm" href="/assignments">See assignments</Link><Link className="btn btn-sm" href="/progress/assessments">Assessment results</Link></div>
              </div>
            </Card>
          ))}
          {!kids.length ? <Card><Empty icon="lock" title="No verified children" message="Your school administrator verifies family links before protected records appear." /></Card> : null}
        </div>
      ) : null}

      {(isTeacher || isAdmin || isDistrict) ? (
        <>
          <div className="grid grid-4 mb-3">
            <Stat label={isDistrict ? "Schools" : "Students"} value={isDistrict ? districtCounts?.schools ?? 0 : teacherStats?.students ?? 0} hint={isDistrict ? "In the district" : "Enrolled across classes"} icon="users" />
            <Stat label={isDistrict ? "Students" : "Average grade"} value={isDistrict ? districtCounts?.students ?? 0 : pct(teacherStats?.avgGrade)} hint={isDistrict ? "Active accounts" : "Graded submissions"} icon={isDistrict ? "directory" : "progress"} tone="green" />
            <Stat label={isDistrict ? "Staff" : "Attendance"} value={isDistrict ? districtCounts?.staff ?? 0 : pct(teacherStats?.attendance && teacherStats.attendance.total ? (teacherStats.attendance.present / teacherStats.attendance.total) * 100 : null)} hint="Present or late" icon="attendance" tone="blue" />
            <Stat label="Assessment average" value={pct(teacherStats?.attempts?.avg ?? null)} hint={`${teacherStats?.attempts?.c ?? 0} attempts`} icon="assess" tone="purple" />
          </div>
          <div className="grid grid-wide">
            <Card>
              <CardHeader title={isDistrict ? "Schools in the district" : "Classes you can see"} subtitle={isDistrict ? "Aggregated only — no private communications or records" : "Completion and attendance by class"} />
              <div className="list">
                {isDistrict ? districtRows.map((s) => (
                  <div key={s.id} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="school" /></div>
                    <div style={{ flex: 1 }}><div className="title">{s.name}</div><div className="sub">{s.students} students · {s.staff} staff · {s.classes} classes</div></div>
                    <Badge tone="blue">Avg {pct(s.avg_grade)}</Badge>
                    <Badge tone="green">Att {pct(s.attendance)}</Badge>
                  </div>
                )) : classProgress.map((c) => (
                  <div key={c.id} className="list-item" style={{ alignItems: "center" }}>
                    <span className="dot" style={{ background: c.color, width: 9, height: 9 }} />
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{c.name}</div><div className="sub">{c.student_count} students · {c.teacher_name}</div></div>
                    <Badge tone="blue">Grade {pct(c.avg)}</Badge>
                    <Badge tone="green">Attendance {pct(c.attendance)}</Badge>
                  </div>
                ))}
              </div>
              {!isDistrict && classProgress.length ? <div className="card-foot"><Link href="/reports">Open full reports <Icon name="arrowRight" size={12} /></Link></div> : null}
            </Card>
            <Card>
              <CardHeader title="What this view protects" />
              <div className="card-body small muted">
                {isDistrict ? <p>District administrators see aggregated counts and performance. They do not see private messages, individual grades, or classroom content.</p> : <p>Grade and attendance summaries are limited to your school and the classes you have authority over. Parents see only verified children.</p>}
                <Link href="/progress/assessments" className="small">Open the scoped assessment results <Icon name="arrowRight" size={12} /></Link>
                <div className="divider" />
                <div className="row-between small"><span>School isolation</span><Badge tone="green">On</Badge></div>
                <div className="row-between small"><span>Parent verification</span><Badge tone="green">Required</Badge></div>
                <div className="row-between small"><span>Audit logging</span><Badge tone="green">On</Badge></div>
              </div>
            </Card>
          </div>
        </>
      ) : null}

      {!isStudent && !isParent && !isTeacher && !isAdmin && !isDistrict ? (
        <Card><Empty icon="progress" title="Progress is limited for this role" message="Your role can open assigned classes and school resources. Ask an administrator if you need more access." /></Card>
      ) : null}
    </div>
  );
}
