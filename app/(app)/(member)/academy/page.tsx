import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { createCourseAction } from "@/app/actions/learning";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Academy" };

export default async function AcademyPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string; saved?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const query = (params.q || "").trim().toLowerCase();
  let courses = user.school_id ? await all<{ id: string; title: string; description: string | null; subject: string | null; level: string | null; owner_id: string; owner_name: string; published: number; lesson_count: number; completed: number }>(
    `SELECT c.*, u.name AS owner_name,
      (SELECT COUNT(*) FROM lessons l WHERE l.course_id = c.id) AS lesson_count,
      (SELECT COUNT(*) FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id WHERE l.course_id = c.id AND lp.user_id = ? AND lp.status = 'completed') AS completed
     FROM courses c JOIN users u ON u.id = c.owner_id
     WHERE c.school_id = ? AND (c.published = 1 OR c.owner_id = ? OR ? = 1)
     ORDER BY c.created_at DESC`,
    user.id, user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0
  ) : [];
  if (query) {
    courses = courses.filter((course) =>
      [course.title, course.description || "", course.subject || "", course.level || ""].some((value) => value.toLowerCase().includes(query))
    );
  }
  const completedLessons = courses.reduce((n, c) => n + c.completed, 0);
  const totalLessons = courses.reduce((n, c) => n + c.lesson_count, 0);
  const active = courses.filter((c) => c.completed > 0 && c.completed < c.lesson_count).length;

  return (
    <div className="fade-in">
      <PageHeader eyebrow="Academy" title="Courses and learning paths" subtitle="Structured lessons with progress that follows you across devices." />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Course changes saved.</div> : null}
      <Card className="mb-3">
        <form action="/academy" className="card-body row wrap" style={{ gap: 8 }}>
          <input name="q" defaultValue={params.q || ""} placeholder="Search courses, subjects or levels" aria-label="Search courses" style={{ flex: 1, minWidth: 220 }} />
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
          {params.q ? <Link className="btn btn-sm" href="/academy">Clear</Link> : null}
        </form>
      </Card>
      <div className="grid grid-4 mb-3">
        <Stat label="Courses" value={courses.length} icon="academy" />
        <Stat label="Lessons complete" value={completedLessons} hint={`of ${totalLessons}`} icon="checkCircle" tone="green" />
        <Stat label="In progress" value={active} icon="activity" tone="amber" />
        <Stat label="Subjects" value={new Set(courses.map((c) => c.subject).filter(Boolean)).size} icon="library" tone="purple" />
      </div>
      <div className="grid grid-auto">
        {courses.map((c) => {
          const pct = c.lesson_count ? Math.round((c.completed / c.lesson_count) * 100) : 0;
          return (
            <Card key={c.id}>
              <div className="card-body">
                <div className="row-between"><Badge tone="blue">{c.subject || "General"}</Badge><span className="row" style={{ gap: 5 }}>{!c.published ? <Badge tone="amber">Draft</Badge> : null}<span className="tiny muted">{c.level}</span></span></div>
                <h3 style={{ fontSize: 16, marginTop: 8 }}><Link href={`/academy/${c.id}`} style={{ color: "var(--text)" }}>{c.title}</Link></h3>
                <p className="small muted" style={{ minHeight: 34 }}>{c.description || "A short course."}</p>
                <Progress value={pct} label={`${c.completed} of ${c.lesson_count} lessons`} tone={pct === 100 ? "green" : "blue"} />
                <div className="row-between mt-2"><span className="tiny muted">By {c.owner_name}</span><Link href={`/academy/${c.id}`} className="btn btn-sm">{c.completed ? "Continue" : "Start"} <Icon name="arrowRight" /></Link></div>
                {c.owner_id === user.id || isSchoolAdmin(user) ? <div className="tiny muted" style={{ marginTop: 6 }}><Link href={`/academy/${c.id}`} style={{ color: "var(--blue)" }}>Manage course</Link></div> : null}
              </div>
            </Card>
          );
        })}
      </div>
      {!courses.length ? <Card><Empty icon="academy" title={query ? "No matching courses" : "No courses yet"} message={query ? "Try a different course, subject or level." : "Teachers can publish the first course for this school."} /></Card> : null}

      {isStaff(user) ? (
        <Card className="mt-3">
          <CardHeader title="Create a course" subtitle="You can add lessons after creating the course." action={<Link className="btn btn-sm" href="/api/academy/export"><Icon name="download" /> Course report</Link>} />
          <form action={createCourseAction}>
            <div className="card-body">
              <div className="form-grid">
                <div className="field"><label htmlFor="title">Course title</label><input id="title" name="title" required placeholder="e.g. Cell Biology Essentials" /></div>
                <div className="field"><label htmlFor="subject">Subject</label><input id="subject" name="subject" placeholder="Biology" /></div>
              </div>
              <div className="form-grid">
                <div className="field"><label htmlFor="level">Level</label><select id="level" name="level"><option>High school</option><option>Middle school</option><option>Elementary</option><option>College</option><option>Adult education</option></select></div>
                <div className="field"><label htmlFor="description">Description</label><input id="description" name="description" placeholder="What learners will gain" /></div>
              </div>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create course</button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
