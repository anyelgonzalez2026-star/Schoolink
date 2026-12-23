import Link from "next/link";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { createStudyGoalAction, deleteStudyGoalAction, updateStudyGoalAction } from "@/app/actions/flashcards";
import {
  notifyStudyGoalAction,
  organizeStudyGoalAction,
  reviewStudyGoalAction,
  shareStudyGoalAction,
} from "@/app/actions/flashcards-wave11";
import { parseJson, type StudyGoalMeta } from "@/lib/flashcards";
import { toolMeta } from "@/lib/study-tools";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Study goals" };

type GoalRow = {
  id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  review_count: number;
  mastered_count: number;
};

export default async function StudyGoalsPage({ searchParams }: {
  searchParams: Promise<{ error?: string; created?: string; saved?: string; deleted?: string; q?: string; shared?: string; notified?: string; show?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const showArchived = params.show === "archived";
  const canWrite = user.role === "student";
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);
  const children = user.role === "parent"
    ? (await all<{ id: string; name: string }>(
      "SELECT u.id, u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name",
      user.id
    ))
    : [];
  const owners = user.role === "student" ? [user.id] : user.role === "parent" ? children.map((child) => child.id) : [];
  const scope = owners.length
    ? `r.owner_id IN (${owners.map(() => "?").join(",")})`
    : staff && admin
      ? "1 = 1"
      : staff
        ? `EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb)) shared WHERE shared = ?)`
        : "1 = 0";
  const goals = user.school_id && scope !== "1 = 0"
    ? await all<GoalRow>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at, r.updated_at,
         (SELECT COUNT(*)::int FROM card_reviews cr WHERE cr.user_id = r.owner_id AND cr.created_at >= r.created_at) AS review_count,
         (SELECT COUNT(DISTINCT c.id)::int FROM cards c JOIN card_reviews cr ON cr.card_id = c.id
            WHERE c.set_id IN (SELECT ss.id FROM study_sets ss WHERE ss.owner_id = r.owner_id OR ss.visibility IN ('class','school'))
              AND cr.user_id = r.owner_id AND cr.created_at >= r.created_at AND c.interval_days >= 21) AS mastered_count
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_goal' AND r.school_id = ? AND (${scope})
         ${q ? "AND (lower(r.title) LIKE ? OR lower(COALESCE(r.body,'')) LIKE ? OR lower(r.meta::text) LIKE ?)" : ""}
       ORDER BY (r.status = 'active') DESC, r.updated_at DESC`,
      user.school_id, ...(owners.length ? owners : staff && !admin ? [user.id] : []), ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])
    )
    : [];
  const visibleGoals = goals.filter((goal) => (toolMeta(goal.meta).archived ? showArchived : !showArchived));
  const teachers = user.role === "student" && user.school_id
    ? await all<{ id: string; name: string }>(
      `SELECT DISTINCT t.id, t.name FROM enrollments e
       JOIN classes c ON c.id = e.class_id JOIN users t ON t.id = c.teacher_id
       WHERE e.user_id = ? AND e.status = 'enrolled' AND t.school_id = ? AND t.status = 'active'
       ORDER BY t.name`,
      user.id, user.school_id
    )
    : [];
  const goalAudits = user.school_id
    ? await all<{ id: string; action: string; target: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'study.goal.%' ORDER BY a.created_at DESC LIMIT 200`,
      user.school_id
    )
    : [];
  const auditsByGoal = new Map<string, typeof goalAudits>();
  for (const entry of goalAudits) {
    if (!entry.target) continue;
    const list = auditsByGoal.get(entry.target) || [];
    list.push(entry);
    auditsByGoal.set(entry.target, list);
  }
  const active = visibleGoals.filter((goal) => goal.status === "active").length;
  const complete = visibleGoals.filter((goal) => goal.status === "complete").length;
  const totalProgress = visibleGoals.length
    ? Math.round(visibleGoals.reduce((sum, goal) => {
      const meta = parseJson<StudyGoalMeta>(goal.meta, {});
      return sum + Math.min(100, Math.round((goal.review_count / Math.max(1, Number(meta.target_reviews) || 1)) * 100));
    }, 0) / goals.length)
    : 0;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Study goals"
        subtitle="Turn a study intention into a target you can measure. Progress comes from real card reviews, not a manual checkbox."
        actions={<div className="row wrap"><Badge tone={active ? "amber" : "green"}>{active} active</Badge><a className="btn btn-sm" href="/api/study/tools/export?type=goals"><Icon name="download" /> Goals CSV</a></div>}
      />
      <StudyTabs active="goals" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.created ? <div className="alert alert-success mb-2">Study goal created.</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Study goal updated.</div> : null}
      {params.deleted ? <div className="alert alert-success mb-2">Study goal removed.</div> : null}
      {params.shared ? <div className="alert alert-success mb-2">Study goal shared with {params.shared}.</div> : null}
      {params.notified ? <div className="alert alert-success mb-2">The teacher was notified in the app.</div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Goals" value={visibleGoals.length} hint={`${active} active`} icon="target" />
        <Stat label="Complete" value={complete} hint="Targets reached" icon="checkCircle" tone="green" />
        <Stat label="Average progress" value={`${totalProgress}%`} hint="Review target" icon="activity" tone="blue" />
        <Stat label="Learners" value={new Set(visibleGoals.map((goal) => goal.owner_id)).size} hint="Goals are private until shared" icon="lock" tone="purple" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Find a goal" subtitle="Search title, note and sharing details. Archived goals stay out of the active list." />
        <div className="card-body">
          <form method="get" action="/study/goals" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 240px" }}>
              <label htmlFor="goals-q">Search</label>
              <input id="goals-q" name="q" defaultValue={params.q || ""} placeholder="Cell terms, exam target, review goal" />
            </div>
            <input type="hidden" name="show" value={showArchived ? "archived" : ""} />
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search goals</button>
            {q ? <Link className="btn" href="/study/goals">Clear</Link> : null}
            <Link className={`btn btn-sm${showArchived ? " btn-primary" : ""}`} href="/study/goals?show=archived">Archived</Link>
          </form>
        </div>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          {visibleGoals.length ? visibleGoals.map((goal) => {
            const meta = parseJson<StudyGoalMeta>(goal.meta, {});
            const reviewTarget = Math.max(1, Number(meta.target_reviews) || 50);
            const cardTarget = Math.max(0, Number(meta.target_cards) || 0);
            const reviewPct = Math.min(100, Math.round((goal.review_count / reviewTarget) * 100));
            const cardPct = cardTarget ? Math.min(100, Math.round((goal.mastered_count / cardTarget) * 100)) : 0;
            const done = reviewPct >= 100 && (!cardTarget || cardPct >= 100);
            const overdue = meta.due_date && goal.status === "active" && meta.due_date < new Date().toISOString().slice(0, 10);
            const goalToolMeta = toolMeta(goal.meta);
            const goalHistory = auditsByGoal.get(goal.id) || [];
            return (
              <Card key={goal.id}>
                <CardHeader
                  title={<span className="row wrap" style={{ gap: 7 }}>{goal.title}<Badge tone={done ? "green" : goal.status === "paused" ? "default" : overdue ? "red" : "amber"}>{done ? "Complete" : goal.status}</Badge>{overdue ? <Badge tone="red">Past due</Badge> : null}{goalToolMeta.pinned ? <Badge tone="amber">Pinned</Badge> : null}{goalToolMeta.archived ? <Badge tone="default">Archived</Badge> : null}{goalToolMeta.review_status ? <Badge tone={goalToolMeta.review_status === "needs_work" ? "red" : "green"}>Review: {goalToolMeta.review_status}</Badge> : null}</span>}
                  subtitle={`${goal.owner_name} · created ${formatDate(goal.created_at)}${meta.due_date ? ` · target date ${formatDate(meta.due_date)}` : ""}`}
                  action={<Link className="btn btn-sm" href="/study/mistakes">Practise mistakes</Link>}
                />
                <div className="card-body stack-sm">
                  <div>
                    <div className="row-between small"><span>Reviews since this goal started</span><strong>{goal.review_count} / {reviewTarget}</strong></div>
                    <Progress value={reviewPct} tone={reviewPct >= 100 ? "green" : "blue"} />
                  </div>
                  {cardTarget ? (
                    <div>
                      <div className="row-between small"><span>Cards at 21-day mastery</span><strong>{goal.mastered_count} / {cardTarget}</strong></div>
                      <Progress value={cardPct} tone={cardPct >= 100 ? "green" : "amber"} />
                    </div>
                  ) : null}
                  {meta.note || goal.body ? <p className="small muted" style={{ margin: 0 }}>{meta.note || goal.body}</p> : null}
                  {goalToolMeta.feedback ? <p className="small muted" style={{ margin: 0 }}>Teacher feedback: {goalToolMeta.feedback}</p> : null}
                  <div className="pill-row">
                    <Badge tone="blue">{reviewTarget} review target</Badge>
                    {cardTarget ? <Badge tone="purple">{cardTarget} mastery target</Badge> : null}
                  </div>
                </div>
                {canWrite && goal.owner_id === user.id ? (
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <details>
                      <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}><Icon name="edit" /> Edit goal</summary>
                      <form action={updateStudyGoalAction} className="stack-sm" style={{ marginTop: 10 }}>
                        <input type="hidden" name="goal_id" value={goal.id} />
                        <div className="form-grid">
                          <Field label="Review target" htmlFor={`gr-${goal.id}`}><input id={`gr-${goal.id}`} name="target_reviews" type="number" min={1} max={1000} defaultValue={reviewTarget} /></Field>
                          <Field label="Mastery target" htmlFor={`gc-${goal.id}`}><input id={`gc-${goal.id}`} name="target_cards" type="number" min={0} max={500} defaultValue={cardTarget} /></Field>
                        </div>
                        <div className="form-grid">
                          <Field label="Target date" htmlFor={`gd-${goal.id}`}><input id={`gd-${goal.id}`} name="due_date" type="date" defaultValue={meta.due_date || ""} /></Field>
                          <Field label="Status" htmlFor={`gs-${goal.id}`}><select id={`gs-${goal.id}`} name="status" defaultValue={goal.status}><option value="active">Active</option><option value="paused">Paused</option><option value="complete">Complete</option></select></Field>
                        </div>
                        <Field label="Note" htmlFor={`gn-${goal.id}`}><input id={`gn-${goal.id}`} name="note" maxLength={1000} defaultValue={meta.note || ""} /></Field>
                        <button className="btn btn-sm btn-primary" type="submit">Save goal</button>
                      </form>
                      <form action={deleteStudyGoalAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="goal_id" value={goal.id} />
                        <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete goal</button>
                      </form>
                    </details>
                    <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                      <form action={organizeStudyGoalAction} className="row" style={{ gap: 4 }}>
                        <input type="hidden" name="goal_id" value={goal.id} />
                        <select name="goal_flag" aria-label={`Organize ${goal.title}`} defaultValue="pin">
                          <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                        </select>
                        <button className="btn btn-sm" type="submit">Organize goal</button>
                      </form>
                      {teachers.length ? (
                        <details>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share with teacher</summary>
                          <form action={shareStudyGoalAction} className="stack-sm mt-1">
                            <input type="hidden" name="goal_id" value={goal.id} />
                            <select name="share_teacher" aria-label={`Share ${goal.title} with a teacher`} defaultValue="" required>
                              <option value="">Choose a teacher</option>
                              {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
                            </select>
                            <button className="btn btn-sm" type="submit">Share goal</button>
                          </form>
                        </details>
                      ) : null}
                      {(goalToolMeta.shared_with || []).length ? (
                        <form action={notifyStudyGoalAction}>
                          <input type="hidden" name="goal_id" value={goal.id} />
                          <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify teacher</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                ) : null}
                {staff && goal.owner_id !== user.id ? (
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <details>
                      <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review goal</summary>
                      <form action={reviewStudyGoalAction} className="stack-sm" style={{ marginTop: 10 }}>
                        <input type="hidden" name="goal_id" value={goal.id} />
                        <select name="goal_review" aria-label={`Review ${goal.title}`} defaultValue="approved">
                          <option value="approved">Approved</option><option value="needs_work">Needs work</option>
                        </select>
                        <input name="goal_review_note" placeholder="Feedback for the learner" aria-label={`Feedback for ${goal.title}`} maxLength={1000} />
                        <button className="btn btn-sm btn-primary" type="submit">Save goal review</button>
                      </form>
                    </details>
                  </div>
                ) : null}
                {goalHistory.length ? (
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <div className="label">Goal history</div>
                    <div className="stack-sm" style={{ marginTop: 4 }}>
                      {goalHistory.slice(0, 8).map((entry) => (
                        <div key={entry.id} className="row-between tiny">
                          <span>{entry.action.replaceAll(".", " · ")}</span>
                          <span className="muted">{entry.actor_name || "System"} · {new Date(entry.created_at).toISOString().slice(0, 10)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </Card>
            );
          }) : (
            <Card>
              <Empty
                icon="target"
                title={user.role === "student" ? "No study goals yet" : user.role === "parent" ? "No shared goals" : "Goals are managed by students"}
                message={user.role === "student" ? "Set a review target and a mastery target. Progress updates from your real reviews." : user.role === "parent" ? "Your verified children have not created a study goal." : "Students own their study goals. Staff can support them through sets and mistake practice."}
              />
            </Card>
          )}
        </div>

        <div className="stack">
          {canWrite ? (
            <Card>
              <CardHeader title="Set a study goal" subtitle="Private to you. Review progress is counted from the moment you save it." />
              <form action={createStudyGoalAction}>
                <div className="card-body stack-sm">
                  <Field label="Goal" htmlFor="goal-title" required><input id="goal-title" name="title" required maxLength={160} placeholder="e.g. Know 80 cell biology terms" /></Field>
                  <div className="form-grid">
                    <Field label="Reviews" htmlFor="goal-reviews" hint="Cards rated in a session."><input id="goal-reviews" name="target_reviews" type="number" min={1} max={1000} defaultValue={100} /></Field>
                    <Field label="Mastered cards" htmlFor="goal-cards" hint="Optional 21-day target."><input id="goal-cards" name="target_cards" type="number" min={0} max={500} defaultValue={20} /></Field>
                  </div>
                  <Field label="Target date" htmlFor="goal-date"><input id="goal-date" name="due_date" type="date" /></Field>
                  <Field label="Why this goal?" htmlFor="goal-note"><textarea id="goal-note" name="note" rows={2} maxLength={1000} placeholder="What will success make possible?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="target" /> Save goal</button>
                </div>
              </form>
            </Card>
          ) : (
            <Card>
              <CardHeader title={user.role === "parent" ? "Read-only family view" : "Student-owned goals"} />
              <div className="card-body small muted">
                {user.role === "parent"
                  ? "You can see goals for verified children. Only the student can change a goal."
                  : "Study goals are created by students so the target belongs to the learner. Staff can create sets, share them with classes and review aggregate study activity."}
              </div>
            </Card>
          )}
          <Card>
            <CardHeader title="How progress is measured" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>A review counts every time you rate a card Again, Hard, Good or Easy.</p>
              <p style={{ margin: 0 }}>A mastered card has a review interval of 21 days or more. Spaced repetition decides that interval.</p>
              <p style={{ margin: 0 }}>Progress never changes because a page was opened. It changes only when the study action is saved.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
