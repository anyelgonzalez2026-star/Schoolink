import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { addLessonAction, completeLessonAction, issueCourseCertificateAction } from "@/app/actions/learning";
import { updateCourseAction, updateLessonAction, moveLessonAction, deleteLessonAction } from "@/app/actions/academy-extra";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Course" };

export default async function CoursePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ lesson?: string; error?: string; done?: string; saved?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  const course = await one<{ id: string; school_id: string; owner_id: string; title: string; description: string | null; subject: string | null; level: string | null; published: number; owner_name: string }>(
    `SELECT c.*, u.name AS owner_name FROM courses c JOIN users u ON u.id = c.owner_id WHERE c.id = ?`, id
  );
  if (!course || course.school_id !== user.school_id) notFound();
  const isOwner = course.owner_id === user.id || isSchoolAdmin(user);
  if (!course.published && !isOwner) notFound();
  const lessons = await all<{ id: string; title: string; content: string; position: number; points: number; completed: boolean; score: number | null }>(
    `SELECT l.*, CASE WHEN lp.status = 'completed' THEN 1 ELSE 0 END AS completed, lp.score
     FROM lessons l LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = ?
     WHERE l.course_id = ? ORDER BY l.position`, user.id, id
  );
  const completed = lessons.filter((l) => l.completed).length;
  const current = lessons.find((l) => l.id === qp.lesson) || lessons.find((l) => !l.completed) || lessons[0];
  const currentIndex = current ? lessons.findIndex((l) => l.id === current.id) : -1;
  const prev = currentIndex > 0 ? lessons[currentIndex - 1] : null;
  const next = currentIndex >= 0 && currentIndex < lessons.length - 1 ? lessons[currentIndex + 1] : null;
  const pct = lessons.length ? Math.round((completed / lessons.length) * 100) : 0;
  const certificate = user.role === "student" && lessons.length > 0 && completed === lessons.length
    ? await one<{ id: string }>(
      `SELECT id FROM records WHERE app = 'certificates' AND school_id = ?
         AND (meta::jsonb ->> 'course_id') = ? AND (meta::jsonb ->> 'student_id') = ? LIMIT 1`,
      user.school_id, course.id, user.id
    )
    : undefined;
  const history = isOwner ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
    `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.target = ? AND (a.action LIKE 'course.%' OR a.action LIKE 'lesson.%')
     ORDER BY a.created_at DESC LIMIT 10`,
    course.school_id, course.id
  ) : [];

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/academy">Academy</Link><Icon name="chevron-right" size={12} /><span>{course.title}</span></div>
      <PageHeader
        eyebrow={`${course.subject || "Course"} · ${course.level}`}
        title={course.title}
        subtitle={course.description || `Created by ${course.owner_name}.`}
        actions={<div className="row wrap"><Badge tone="blue">{lessons.length} lessons</Badge><Badge tone={completed === lessons.length && lessons.length ? "green" : "amber"}>{completed} complete</Badge>{!course.published ? <Badge tone="amber">Draft</Badge> : null}{isOwner ? <a className="btn btn-sm" href="/api/academy/export"><Icon name="download" /> Course report</a> : null}</div>}
      />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {qp.done ? <div className="alert alert-success mb-2"><Icon name="checkCircle" /> Lesson marked complete. Your progress is saved.</div> : null}
      {qp.saved ? <div className="alert alert-success mb-2">{qp.saved === "course" ? "Course settings saved." : qp.saved === "lesson" ? "Lesson changes saved." : qp.saved === "reordered" ? "Lesson order saved." : qp.saved === "lesson-deleted" ? "Lesson removed." : "Changes saved."}</div> : null}
      <div className="grid grid-wide">
        <div className="stack">
          {current ? (
            <Card>
              <CardHeader title={`Lesson ${currentIndex + 1}: ${current.title}`} subtitle={`${current.points} points`} action={current.completed ? <Badge tone="green">Completed</Badge> : <Badge tone="blue">In progress</Badge>} />
              <div className="card-body">
                <article style={{ fontSize: 15.5, lineHeight: 1.75, maxWidth: 760 }}>
                  {current.content.split(/\n\n+/).map((p, i) => <p key={i}>{p}</p>)}
                </article>
                <div className="form-actions mt-2">
                  {!current.completed ? (
                    <form action={completeLessonAction}>
                      <input type="hidden" name="lesson_id" value={current.id} />
                      <input type="hidden" name="course_id" value={course.id} />
                      <button className="btn btn-primary" type="submit"><Icon name="checkCircle" /> Mark lesson complete</button>
                    </form>
                  ) : <span className="badge badge-green"><Icon name="check" size={12} /> Completed with {current.score ?? current.points} points</span>}
                  {prev ? <Link className="btn" href={`/academy/${course.id}?lesson=${prev.id}`}><Icon name="chevron-left" /> Previous</Link> : null}
                  {next ? <Link className="btn" href={`/academy/${course.id}?lesson=${next.id}`}>Next lesson <Icon name="chevron-right" /></Link> : null}
                </div>
              </div>
            </Card>
          ) : <Card><Empty icon="academy" title="No lessons yet" message={isOwner ? "Add the first lesson below." : "Your teacher is still preparing this course."} /></Card>}
          {isOwner ? (
            <Card>
              <CardHeader title="Add a lesson" subtitle="Only you and school administrators can see this form." />
              <form action={addLessonAction}>
                <input type="hidden" name="course_id" value={course.id} />
                <div className="card-body">
                  <div className="field"><label htmlFor="title">Lesson title</label><input id="title" name="title" required /></div>
                  <div className="field"><label htmlFor="content">Lesson content</label><textarea id="content" name="content" rows={6} required placeholder="Write the lesson. Separate paragraphs with a blank line." /></div>
                  <div className="form-grid"><div className="field"><label htmlFor="points">Points</label><input id="points" name="points" type="number" min="1" defaultValue={10} /></div></div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Add lesson</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
        <div className="stack">
          {isOwner ? (
            <Card>
              <CardHeader title="Course settings" subtitle="Only the owner or a school administrator can change these details." />
              <form action={updateCourseAction}>
                <input type="hidden" name="course_id" value={course.id} />
                <div className="card-body stack-sm">
                  <div className="field"><label htmlFor="course-title">Course title</label><input id="course-title" name="title" defaultValue={course.title} required /></div>
                  <div className="field"><label htmlFor="course-description">Description</label><textarea id="course-description" name="description" rows={3} defaultValue={course.description || ""} /></div>
                  <div className="form-grid">
                    <div className="field"><label htmlFor="course-subject">Subject</label><input id="course-subject" name="subject" defaultValue={course.subject || ""} /></div>
                    <div className="field"><label htmlFor="course-level">Level</label><select id="course-level" name="level" defaultValue={course.level || "High school"}><option>High school</option><option>Middle school</option><option>Elementary</option><option>College</option><option>Adult education</option></select></div>
                  </div>
                  <div className="field"><label htmlFor="course-published">Availability</label><select id="course-published" name="published" defaultValue={course.published ? "1" : "0"}><option value="1">Published to the school</option><option value="0">Draft — owner and administrators only</option></select></div>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save course</button>
                </div>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Your progress" />
            <div className="card-body">
              <Progress value={pct} label={`${completed}/${lessons.length} lessons`} tone={pct === 100 ? "green" : "blue"} />
              <div className="stack-sm mt-2">
                {lessons.map((l, i) => (
                  <Link key={l.id} href={`/academy/${course.id}?lesson=${l.id}`} className="row" style={{ gap: 8, textDecoration: "none", color: l.id === current?.id ? "var(--blue)" : "inherit", fontWeight: l.id === current?.id ? 650 : 500 }}>
                    <span className="badge" style={{ background: l.completed ? "var(--green-soft)" : undefined, color: l.completed ? "var(--green)" : undefined }}>{l.completed ? <Icon name="check" size={11} /> : i + 1}</span>
                    <span className="small truncate" style={{ flex: 1 }}>{l.title}</span>
                    <span className="tiny muted">{l.points} pt</span>
                  </Link>
                ))}
              </div>
            </div>
          </Card>
          {isOwner ? (
            <Card>
              <CardHeader title="Manage lessons" subtitle="Edit, reorder or remove lessons. Completion records are kept only for existing lessons." />
              <div className="card-body stack-sm">
                {lessons.length ? lessons.map((lesson, index) => (
                  <details key={lesson.id} className="card card-pad" style={{ boxShadow: "none" }}>
                    <summary style={{ cursor: "pointer", fontWeight: 600 }}>{index + 1}. {lesson.title}</summary>
                    <form action={updateLessonAction} className="stack-sm" style={{ marginTop: 10 }}>
                      <input type="hidden" name="lesson_id" value={lesson.id} />
                      <div className="field"><label htmlFor={`lesson-title-${lesson.id}`}>Title</label><input id={`lesson-title-${lesson.id}`} name="title" defaultValue={lesson.title} required /></div>
                      <div className="field"><label htmlFor={`lesson-content-${lesson.id}`}>Content</label><textarea id={`lesson-content-${lesson.id}`} name="content" rows={5} defaultValue={lesson.content} required /></div>
                      <div className="field"><label htmlFor={`lesson-points-${lesson.id}`}>Points</label><input id={`lesson-points-${lesson.id}`} name="points" type="number" min="1" max="1000" defaultValue={lesson.points} /></div>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save lesson</button>
                    </form>
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      {index > 0 ? <form action={moveLessonAction}><input type="hidden" name="lesson_id" value={lesson.id} /><input type="hidden" name="direction" value="up" /><button className="btn btn-sm" type="submit"><Icon name="chevron-down" style={{ transform: "rotate(180deg)" }} /> Move up</button></form> : null}
                      {index < lessons.length - 1 ? <form action={moveLessonAction}><input type="hidden" name="lesson_id" value={lesson.id} /><input type="hidden" name="direction" value="down" /><button className="btn btn-sm" type="submit"><Icon name="chevron-down" /> Move down</button></form> : null}
                      <form action={deleteLessonAction}><input type="hidden" name="lesson_id" value={lesson.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete lesson</button></form>
                    </div>
                  </details>
                )) : <p className="small muted" style={{ margin: 0 }}>Add a lesson before editing the course sequence.</p>}
              </div>
            </Card>
          ) : null}
          {isOwner && history.length ? (
            <Card>
              <CardHeader title="Course history" subtitle="Recent course and lesson changes." />
              <div className="list">
                {history.map((entry) => (
                  <div key={entry.id} className="list-item"><div className="list-icon"><Icon name="activity" /></div><div style={{ flex: 1, minWidth: 0 }}><div className="title tiny">{entry.action.replaceAll(".", " · ")}</div><div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div></div></div>
                ))}
              </div>
            </Card>
          ) : null}
          {completed === lessons.length && lessons.length ? (
            <Card>
              <div className="card-body center">
                <div className="stat-icon green" style={{ margin: "0 auto 8px" }}><Icon name="trophy" /></div>
                <h3 style={{ fontSize: 15 }}>Course complete</h3>
                <p className="small muted">Review any lesson, keep the certificate, or apply this learning in Study.</p>
                <div className="row center wrap" style={{ justifyContent: "center" }}>
                  {user.role === "student" ? (
                    certificate ? (
                      <Link href={`/certificates/${certificate.id}`} className="btn btn-sm btn-primary"><Icon name="certificates" /> View certificate</Link>
                    ) : (
                      <form action={issueCourseCertificateAction}>
                        <input type="hidden" name="course_id" value={course.id} />
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="certificates" /> Get certificate</button>
                      </form>
                    )
                  ) : null}
                  <Link href="/study" className="btn btn-sm">Practice with flashcards</Link>
                </div>
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
