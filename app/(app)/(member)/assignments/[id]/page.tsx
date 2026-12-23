import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { duplicateAssignment, gradeSubmission, submitAssignmentWithFile, updateAssignment } from "@/app/actions/core";
import { Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import { asJson, formatDate, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Assignment" };

type A = {
  id: string; class_id: string; school_id: string; title: string; instructions: string; type: string; points: number;
  due_at: string | null; rubric: string | null; status: string; allow_late: number; created_at: string;
  class_name: string; class_color: string; teacher_id: string; teacher_name: string;
};
type Sub = { id: string; student_id: string; content: string; status: string; submitted_at: string | null; grade: number | null; feedback: string | null; graded_at: string | null; file_ids: string | null; name?: string; avatar_color?: string };

function dueLocal(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default async function AssignmentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ submitted?: string; error?: string; saved?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const a = await one<A>(
    `SELECT a.*, c.name AS class_name, c.color AS class_color, c.teacher_id, u.name AS teacher_name
     FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = c.teacher_id WHERE a.id = ?`, id
  );
  if (!a || !user.school_id || a.school_id !== user.school_id) notFound();
  const teacherAccess = a.teacher_id === user.id || isSchoolAdmin(user);
  const coTeacher = !!(await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", a.class_id, user.id));
  const enrolled = !!(await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'", a.class_id, user.id));
  const observer = ["counselor", "librarian", "it_admin"].includes(user.role);
  let childIds: string[] = [];
  if (user.role === "parent") {
    childIds = (await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id
       WHERE e.class_id = ? AND pl.parent_id = ? AND pl.status = 'verified'`, a.class_id, user.id
    )).map((r) => r.id);
  }
  const canSee = teacherAccess || coTeacher || enrolled || observer || (user.role === "parent" && childIds.length > 0) || ["principal", "assistant", "substitute"].includes(user.role);
  if (!canSee) notFound();
  const canGrade = teacherAccess;
  const roster = await all<{ id: string; name: string; avatar_color: string }>(
    `SELECT u.id, u.name, u.avatar_color FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.class_id = ? AND e.role = 'student' ORDER BY u.name`, a.class_id
  );
  let subs: Sub[] = [];
  if (canGrade) {
    subs = await all<Sub>(`SELECT s.*, u.name, u.avatar_color FROM submissions s JOIN users u ON u.id = s.student_id WHERE s.assignment_id = ? ORDER BY s.submitted_at`, id);
  } else if (enrolled) {
    subs = await all<Sub>("SELECT * FROM submissions WHERE assignment_id = ? AND student_id = ?", id, user.id);
  } else if (user.role === "parent") {
    subs = await all<Sub>(`SELECT s.*, u.name, u.avatar_color FROM submissions s JOIN users u ON u.id = s.student_id
      WHERE s.assignment_id = ? AND s.student_id IN (${childIds.map(() => "?").join(",")})`, id, ...childIds);
  }
  const mySub = subs[0];
  const graded = subs.filter((s) => s.status === "graded");
  const average = graded.length ? Math.round(graded.reduce((n, s) => n + (Number(s.grade) / a.points) * 100, 0) / graded.length) : null;
  const submittedIds = new Set(subs.map((s) => s.student_id));
  const missing = roster.filter((r) => !submittedIds.has(r.id));
  const rubric = asJson<Array<{ criterion: string; points: number }>>(a.rubric, []);
  const files = (s: Sub) => asJson<string[]>(s.file_ids, []);

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} /><Link href={`/classroom/${a.class_id}`}>{a.class_name}</Link><Icon name="chevron-right" size={12} /><span>{a.title}</span></div>
      {sp.submitted ? <div className="alert alert-success mb-2">Your submission was saved. Your teacher has been notified.</div> : null}
      {sp.saved === "assignment" ? <div className="alert alert-success mb-2">Assignment details saved.</div> : null}
      {sp.saved === "duplicate" ? <div className="alert alert-success mb-2">Assignment duplicated. The class was notified.</div> : null}
      {sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div> : null}
      <PageHeader
        eyebrow={`${a.type} · ${a.class_name}`}
        title={a.title}
        subtitle={`${a.points} points · ${a.teacher_name} · ${a.due_at ? `due ${formatDateTime(a.due_at)}` : "no due date"}`}
        actions={<Link href={`/classroom/${a.class_id}`} className="btn"><Icon name="arrowLeft" /> Class</Link>}
      />
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Instructions" subtitle={`Posted ${formatDate(a.created_at)}`} />
            <div className="card-body">
              {a.instructions ? <p className="small" style={{ whiteSpace: "pre-wrap" }}>{a.instructions}</p> : <p className="small muted">No additional instructions.</p>}
              {rubric.length ? (
                <div style={{ marginTop: 12 }}>
                  <h3 style={{ fontSize: 13, marginBottom: 6 }}>Rubric</h3>
                  <div className="table-wrap">
                    <table className="data">
                      <thead><tr><th>Criterion</th><th className="num">Points</th></tr></thead>
                      <tbody>{rubric.map((r, i) => <tr key={i}><td>{r.criterion}</td><td className="num">{r.points}</td></tr>)}</tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>
          </Card>

          {user.role === "student" ? (
            <Card>
              <CardHeader title="Your submission" subtitle={mySub ? `Status: ${mySub.status}` : "Not submitted"} action={mySub?.status === "graded" ? <Badge tone="green">{mySub.grade}/{a.points}</Badge> : undefined} />
              <div className="card-body">
                {mySub ? (
                  <div className="stack-sm">
                    <div className="small" style={{ whiteSpace: "pre-wrap" }}>{mySub.content || "(No written response)"}</div>
                    {files(mySub).length ? <div className="row wrap">{files(mySub).map((fid) => <a key={fid} className="btn btn-sm" href={`/api/files/${fid}`}><Icon name="download" /> Attachment</a>)}</div> : null}
                    <div className="tiny muted">Submitted {formatDateTime(mySub.submitted_at)}{a.due_at && mySub.submitted_at && new Date(mySub.submitted_at) > new Date(a.due_at) ? " · Late" : ""}</div>
                    {mySub.status === "graded" ? (
                      <div className="alert alert-success" style={{ marginTop: 8 }}>
                        <div><strong>Grade: {mySub.grade}/{a.points}</strong><div className="small" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>{mySub.feedback || "No written feedback."}</div><div className="tiny">Graded {formatDateTime(mySub.graded_at)}</div></div>
                      </div>
                    ) : (
                      <>
                        <div className="divider" />
                        <h3 style={{ fontSize: 13 }}>Update before grading</h3>
                        <form action={submitAssignmentWithFile} encType="multipart/form-data">
                          <input type="hidden" name="assignment_id" value={a.id} />
                          <Field label="Response" htmlFor="content"><textarea id="content" name="content" defaultValue={mySub.content} rows={5} /></Field>
                          <Field label="Replace attachment (optional)" htmlFor="file"><input id="file" name="file" type="file" /></Field>
                          <button className="btn btn-primary" type="submit">Save submission</button>
                        </form>
                      </>
                    )}
                  </div>
                ) : (
                  <form action={submitAssignmentWithFile} encType="multipart/form-data">
                    <input type="hidden" name="assignment_id" value={a.id} />
                    <Field label="Your response" htmlFor="content" hint="Write your answer, or attach a document. You can add both.">
                      <textarea id="content" name="content" rows={7} placeholder="Write your response here…" />
                    </Field>
                    <Field label="Attachment (optional)" htmlFor="file" hint="PDF, image, or document up to 12 MB. Stored privately and visible to your teacher.">
                      <input id="file" name="file" type="file" />
                    </Field>
                    <button className="btn btn-primary" type="submit">Turn in</button>
                    <p className="hint">Your teacher and verified guardians can see this submission. Other students cannot.</p>
                  </form>
                )}
              </div>
            </Card>
          ) : null}

          {user.role === "parent" ? (
            <Card>
              <CardHeader title="Your children" />
              <div className="list">
                {subs.length ? subs.map((s) => (
                  <div key={s.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <Avatar name={s.name || "Student"} color={s.avatar_color} />
                    <div style={{ flex: 1 }}>
                      <div className="row-between"><strong className="small">{s.name}</strong>{s.status === "graded" ? <Badge tone="green">{s.grade}/{a.points}</Badge> : <Badge tone="amber">Submitted</Badge>}</div>
                      <div className="small muted" style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{s.content}</div>
                      {s.status === "graded" ? <div className="alert alert-info" style={{ marginTop: 8 }}><div>{s.feedback || "No written feedback."}</div></div> : null}
                      <div className="tiny muted" style={{ marginTop: 4 }}>Submitted {formatDateTime(s.submitted_at)}</div>
                    </div>
                  </div>
                )) : <Empty icon="assignments" title="Not submitted yet" message="Your child has not turned in this assignment." />}
              </div>
            </Card>
          ) : null}

          {canGrade ? (
            <>
              <Card>
                <CardHeader title="Grading" subtitle={`${subs.length} submitted · ${graded.length} graded · class average ${average != null ? `${average}%` : "—"}`} />
                {subs.length ? (
                  <div className="list">
                    {subs.map((s) => (
                      <div key={s.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <Avatar name={s.name || "Student"} color={s.avatar_color} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row-between"><div><strong className="small">{s.name}</strong><div className="tiny muted">Submitted {formatDateTime(s.submitted_at)}{a.due_at && s.submitted_at && new Date(s.submitted_at) > new Date(a.due_at) ? " · Late" : ""}</div></div>{s.status === "graded" ? <Badge tone="green">{s.grade}/{a.points}</Badge> : <Badge tone="amber">Needs grading</Badge>}</div>
                          {s.content ? <div className="small" style={{ whiteSpace: "pre-wrap", marginTop: 6, background: "var(--surface-2)", padding: 10, borderRadius: 8 }}>{s.content}</div> : null}
                          {files(s).length ? <div className="row wrap" style={{ marginTop: 6 }}>{files(s).map((fid) => <a key={fid} className="btn btn-sm" href={`/api/files/${fid}`}><Icon name="download" /> Attachment</a>)}</div> : null}
                          <form action={gradeSubmission} className="mt-1" style={{ display: "grid", gridTemplateColumns: "110px 1fr auto", gap: 8, alignItems: "end" }}>
                            <input type="hidden" name="submission_id" value={s.id} />
                            <div><label className="tiny" htmlFor={`grade-${s.id}`}>Grade / {a.points}</label><input id={`grade-${s.id}`} name="grade" type="number" min="0" max={a.points} step="0.5" defaultValue={s.grade ?? ""} required /></div>
                            <div><label className="tiny" htmlFor={`feedback-${s.id}`}>Feedback</label><input id={`feedback-${s.id}`} name="feedback" defaultValue={s.feedback || ""} placeholder="Clear, specific feedback" /></div>
                            <button className="btn btn-primary btn-sm" type="submit">Save grade</button>
                          </form>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : <Empty icon="assignments" title="No submissions yet" message="Students will appear here after they turn in the work." />}
              </Card>
              <Card>
                <CardHeader title="Not submitted" subtitle={`${missing.length} students`} />
                <div className="card-body row wrap">
                  {missing.length ? missing.map((m) => <span key={m.id} className="badge" style={{ padding: "5px 9px" }}><Avatar name={m.name} color={m.avatar_color} size="sm" /> {m.name}</span>) : <p className="small muted">Everyone has submitted.</p>}
                </div>
              </Card>
            </>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Class</span><Link href={`/classroom/${a.class_id}`}>{a.class_name}</Link></div>
              <div className="row-between"><span>Teacher</span><strong>{a.teacher_name}</strong></div>
              <div className="row-between"><span>Type</span><span style={{ textTransform: "capitalize" }}>{a.type}</span></div>
              <div className="row-between"><span>Points</span><strong>{a.points}</strong></div>
              <div className="row-between"><span>Due</span><span>{formatDateTime(a.due_at)}</span></div>
              <div className="row-between"><span>Late work</span><span>{a.allow_late ? "Accepted" : "Not accepted"}</span></div>
              {canGrade ? <Progress value={roster.length ? (subs.length / roster.length) * 100 : 0} label="Turned in" /> : null}
            </div>
          </Card>
          {canGrade ? (
            <>
              <Card>
                <CardHeader title="Edit assignment" subtitle="Update the brief, rubric, points or late policy. Existing submissions are kept." />
                <form action={updateAssignment}>
                  <input type="hidden" name="assignment_id" value={a.id} />
                  <div className="card-body stack-sm">
                    <Field label="Title" htmlFor="edit_title" required><input id="edit_title" name="title" required maxLength={180} defaultValue={a.title} /></Field>
                    <Field label="Instructions" htmlFor="edit_instructions"><textarea id="edit_instructions" name="instructions" rows={4} defaultValue={a.instructions || ""} /></Field>
                    <div className="form-grid">
                      <Field label="Type" htmlFor="edit_type">
                        <select id="edit_type" name="type" defaultValue={a.type}>
                          <option value="homework">Homework</option><option value="lab">Lab</option><option value="worksheet">Worksheet</option><option value="project">Project</option><option value="reading">Reading</option><option value="quiz">Quiz prep</option>
                        </select>
                      </Field>
                      <Field label="Points" htmlFor="edit_points"><input id="edit_points" name="points" type="number" min="1" max="1000" defaultValue={a.points} /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Due date" htmlFor="edit_due"><input id="edit_due" name="due_at" type="datetime-local" defaultValue={dueLocal(a.due_at)} /></Field>
                      <label className="check" style={{ marginTop: 24 }}><input type="checkbox" name="allow_late" defaultChecked={!!a.allow_late} /> Accept late submissions</label>
                    </div>
                    <Field label="Rubric" htmlFor="edit_rubric" hint="One criterion per line: Criterion | Points.">
                      <textarea id="edit_rubric" name="rubric" rows={4} defaultValue={rubric.map((r) => `${r.criterion} | ${r.points}`).join("\n")} placeholder={`Argument | ${Math.round(a.points * 0.4)}\nEvidence | ${Math.round(a.points * 0.4)}\nWriting | ${Math.round(a.points * 0.2)}`} />
                    </Field>
                    <button className="btn btn-primary" type="submit"><Icon name="save" /> Save assignment</button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Reuse and report" subtitle="Duplicate this assignment with its rubric, or export the current grading sheet." />
                <div className="card-body stack-sm">
                  <form action={duplicateAssignment}>
                    <input type="hidden" name="assignment_id" value={a.id} />
                    <input type="hidden" name="class_id" value={a.class_id} />
                    <button className="btn btn-sm" type="submit"><Icon name="plus" /> Duplicate as a new assignment</button>
                  </form>
                  <a className="btn btn-sm" href={`/api/assignments/${a.id}/export`}><Icon name="download" /> Export grades CSV</a>
                  <p className="tiny muted" style={{ margin: 0 }}>The duplicate starts with no due date. Edit it before sharing if the class needs a deadline.</p>
                </div>
              </Card>
            </>
          ) : null}
          {canGrade ? (
            <Card>
              <CardHeader title="Class result" />
              <div className="card-body">
                {average != null ? (
                  <div className="row" style={{ gap: 14 }}><div className="ring green" style={{ "--p": average } as React.CSSProperties} data-label={`${average}%`} /><div><div className="small strong">Class average</div><div className="tiny muted">{graded.length} graded of {roster.length} students</div></div></div>
                ) : <p className="small muted">No graded submissions yet.</p>}
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Group assignment" subtitle={canGrade ? "Place students in groups, share them, review the plan and notify the class." : "Open your shared group when your teacher publishes it."} />
            <div className="card-body">
              <Link className="btn btn-sm" href={`/assignments/${a.id}/groups`}><Icon name="users" /> {canGrade ? "Manage groups" : "View your group"}</Link>
            </div>
          </Card>
          <Card>
            <CardHeader title="Submission privacy" />
            <div className="card-body tiny muted">Submissions are visible to the student who submitted, their verified guardians, the class teacher, co-teachers, and authorized school administrators. Classmates cannot see each other's work.</div>
          </Card>
        </div>
      </div>
    </div>
  );
}
