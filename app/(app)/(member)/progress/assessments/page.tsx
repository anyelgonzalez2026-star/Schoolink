import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Assessment results" };

type ResultRow = {
  id: string; quiz_id: string; quiz_title: string; quiz_status: string; mode: string; class_name: string | null;
  student_id: string; student_name: string; avatar_color: string; score: number; max_score: number;
  status: string; submitted_at: string | null; feedback: string | null;
};

export default async function AssessmentResultsPage() {
  const user = await requireUser();
  const isStudent = user.role === "student";
  const isParent = user.role === "parent";
  const isTeacher = ["teacher", "assistant", "substitute"].includes(user.role);
  const isAdmin = ["admin", "principal"].includes(user.role);
  const isDistrict = user.role === "district_admin";
  if (!isStudent && !isParent && !isTeacher && !isAdmin && !isDistrict) notFound();
  if (!user.school_id && !isDistrict) notFound();

  let rows: ResultRow[] = [];
  let emptyMessage = "No completed assessment attempts yet.";
  if (!isDistrict) {
    const base = `SELECT a.id, a.quiz_id, q.title AS quiz_title, q.status AS quiz_status, q.mode,
        c.name AS class_name, a.user_id AS student_id, u.name AS student_name, u.avatar_color,
        a.score, a.max_score, a.status, a.submitted_at,
        (SELECT r.body FROM records r WHERE r.app = 'assessment_feedback' AND r.title = a.id AND r.status = 'active' LIMIT 1) AS feedback
      FROM attempts a JOIN quizzes q ON q.id = a.quiz_id JOIN users u ON u.id = a.user_id
      LEFT JOIN classes c ON c.id = q.class_id
      WHERE q.school_id = ? AND a.status != 'in_progress'`;
    if (isStudent) {
      rows = await all<ResultRow>(`${base} AND a.user_id = ? ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 100`, user.school_id, user.id);
      emptyMessage = "You have not completed an assessment yet. Open Assess to try a practice test.";
    } else if (isParent) {
      const children = await all<{ student_id: string }>("SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id);
      if (children.length) {
        const ids = children.map((row) => row.student_id);
        rows = await all<ResultRow>(`${base} AND a.user_id IN (${ids.map(() => "?").join(",")}) ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 100`, user.school_id, ...ids);
      }
      emptyMessage = "No verified child has completed an assessment yet.";
    } else if (isTeacher) {
      rows = await all<ResultRow>(
        `${base} AND q.owner_id = ? ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 200`,
        user.school_id, user.id
      );
      emptyMessage = "No student has completed an assessment you own yet.";
    } else {
      rows = await all<ResultRow>(`${base} ORDER BY COALESCE(a.submitted_at, a.started_at) DESC LIMIT 200`, user.school_id);
      emptyMessage = "No student has completed an assessment in this school yet.";
    }
  }

  const average = rows.length ? Math.round(rows.reduce((sum, row) => sum + (row.max_score ? (row.score / row.max_score) * 100 : 0), 0) / rows.length) : null;
  const awaiting = rows.filter((row) => row.status === "submitted").length;
  const quizzes = new Set(rows.map((row) => row.quiz_id)).size;
  const title = isParent ? "Your children's assessment results" : isTeacher ? "Class assessment results" : isAdmin ? "School assessment results" : isDistrict ? "District assessment results" : "Your assessment results";
  const subtitle = isDistrict
    ? "District accounts receive aggregate reporting only. Individual student results stay with the school and authorized classroom staff."
    : isParent
      ? "Only results for verified children are shown. Feedback from the teacher appears with each attempt."
      : isTeacher
        ? "Only assessments you own are included; results remain scoped to their class and school."
        : isAdmin
          ? "School-scoped results for administrators. Student names stay inside this school."
          : "Every completed attempt, score and piece of teacher feedback stays private to you.";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/progress">Progress</Link><Icon name="chevron-right" size={12} /><span>Assessments</span></div>
      <PageHeader
        eyebrow="Assessment record"
        title={title}
        subtitle={subtitle}
        actions={<Link href="/progress" className="btn btn-sm"><Icon name="progress" /> Progress overview</Link>}
      />
      {isDistrict ? (
        <Card><CardHeader title="Individual results are not exposed" /><div className="card-body small muted"><p style={{ marginTop: 0 }}>Use the school-level assessment average on the district progress page. This route does not return student names, answers, feedback or individual scores to a district administrator.</p><Link href="/progress" className="btn btn-sm">Back to district progress</Link></div></Card>
      ) : (
        <>
          <div className="grid grid-4 mb-3">
            <Stat label="Completed attempts" value={rows.length} hint="Finished or reviewed" icon="assess" />
            <Stat label="Average score" value={average != null ? `${average}%` : "—"} hint="Across visible results" icon="progress" tone="green" />
            <Stat label="Awaiting review" value={awaiting} hint="Written answers" icon="clock" tone={awaiting ? "amber" : "green"} />
            <Stat label="Assessments" value={quizzes} hint="With completed work" icon="library" tone="purple" />
          </div>
          <Card>
            <CardHeader title="Completed results" subtitle={`${rows.length} record${rows.length === 1 ? "" : "s"} visible to your role`} />
            {rows.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr>{!isStudent ? <th>Student</th> : null}<th>Assessment</th><th>Score</th><th>Status</th><th>Submitted</th><th>Feedback</th><th></th></tr></thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        {!isStudent ? <td><span className="avatar-name"><span className="avatar sm" style={{ background: row.avatar_color }}>{row.student_name.split(" ").map((part) => part[0]).slice(0, 2).join("")}</span><strong className="small">{row.student_name}</strong></span></td> : null}
                        <td><strong className="small">{row.quiz_title}</strong><div className="tiny muted">{row.class_name || "All classes"} · {row.mode} · {row.quiz_status}</div></td>
                        <td><Badge tone={row.max_score && row.score / row.max_score >= 0.7 ? "green" : "amber"}>{row.score}/{row.max_score}</Badge></td>
                        <td><Badge tone={row.status === "graded" ? "green" : "amber"}>{row.status === "graded" ? "Graded" : "Awaiting review"}</Badge></td>
                        <td className="small">{row.submitted_at ? formatDateTime(row.submitted_at) : "—"}</td>
                        <td className="small muted" style={{ maxWidth: 280, whiteSpace: "pre-wrap" }}>{row.feedback || "—"}</td>
                        <td><Link className="btn btn-sm" href={`/assess/${row.quiz_id}?attempt=${row.id}`}>Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <div className="card-body"><Empty icon="assess" title="No results yet" message={emptyMessage} /></div>}
          </Card>
        </>
      )}
    </div>
  );
}
