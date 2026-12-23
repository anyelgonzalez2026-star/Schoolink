import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  createLearningGoal,
  createLearningPath,
  createLearningReflection,
  createStudyGroup,
  deleteLearningGoal,
  deleteLearningReflection,
  learningContext,
  refreshLearningRecommendations,
  updateLearningGoal,
  updateLearningReflection,
} from "@/app/actions/learning-paths";
import {
  canViewGoal,
  canViewGroup,
  canViewPath,
  canViewReflection,
  goalMeta,
  groupMeta,
  pathMeta,
  safeLearningUrl,
  stepMeta,
  type LearningGoalRow,
  type LearningPathRow,
  type LearningReflectionRow,
  type LearningStepRow,
  type StudyGroupRow,
} from "@/components/learning-paths/access";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, timeAgo } from "@/lib/utils";

export const metadata = { title: "Learning Paths" };

type Tab = "paths" | "goals" | "groups" | "reflections" | "resources";
type GoalHistory = { target: string; meta: string | null; created_at: string; actor_name: string };

function goalHistoryText(meta: string | null): string {
  try {
    const value = JSON.parse(meta || "{}") as { previous?: { current?: number; target?: number }; current?: number; target?: number; studentId?: string; skill?: string };
    if (value.previous) return `Progress changed from ${value.previous.current ?? 0}% to ${value.current ?? 0}% (target ${value.target ?? 100}%)`;
    return `Goal created at ${value.current ?? 0}% of ${value.target ?? 100}%${value.skill ? ` for ${value.skill}` : ""}`;
  } catch { return "Goal updated"; }
}

function progressFor(path: LearningPathRow, steps: LearningStepRow[], completed: Set<string>) {
  const own = steps.filter((step) => stepMeta(step.meta).path_id === path.id);
  const done = own.filter((step) => completed.has(step.id)).length;
  return { total: own.length, done, pct: own.length ? Math.round((done / own.length) * 100) : 0 };
}

export default async function LearningPathsPage({ searchParams }: {
  searchParams: Promise<{ tab?: string; error?: string; student?: string; q?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const tab: Tab = ["paths", "goals", "groups", "reflections", "resources"].includes(String(params.tab)) ? (params.tab as Tab) : "paths";
  const q = (params.q || "").trim().toLowerCase();
  const matches = (text: string | null | undefined) => !q || String(text || "").toLowerCase().includes(q);
  const context = await learningContext(user);
  const classes = await classesFor(user);
  const canCreatePath = !!user.school_id && user.role !== "parent" && user.role !== "district_admin";
  const canCreateGoal = canCreatePath;
  const canCreateReflection = user.role === "student";
  const canCreateGroup = isStaff(user) && user.role !== "district_admin";

  const [rawPaths, rawSteps, rawGoals, rawReflections, rawGroups, recommendations, responses, students, rawGoalHistory] = await Promise.all([
    user.school_id ? all<LearningPathRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_path' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`, user.school_id
    ) : Promise.resolve([]),
    user.school_id ? all<LearningStepRow>(
      `SELECT s.* FROM records s WHERE s.app = 'learning_step' AND s.school_id = ? ORDER BY s.created_at ASC LIMIT 1000`, user.school_id
    ) : Promise.resolve([]),
    user.school_id ? all<LearningGoalRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_goal' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`, user.school_id
    ) : Promise.resolve([]),
    user.school_id ? all<LearningReflectionRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'learning_reflection' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 200`, user.school_id
    ) : Promise.resolve([]),
    user.school_id ? all<StudyGroupRow>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_group' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 100`, user.school_id
    ) : Promise.resolve([]),
    all<LearningPathRow>("SELECT * FROM records WHERE app = 'learning_recommendation' AND owner_id = ? ORDER BY created_at DESC LIMIT 12", user.id),
    all<{ record_id: string; data: string | null }>(
      `SELECT rr.record_id, rr.data FROM record_responses rr JOIN records s ON s.id = rr.record_id
       WHERE s.app = 'learning_step' AND rr.user_id = ?`, user.id
    ),
    isStaff(user) && user.school_id
      ? all<{ id: string; name: string }>("SELECT id, name FROM users WHERE school_id = ? AND role = 'student' AND status = 'active' ORDER BY name", user.school_id)
      : Promise.resolve([]),
    user.school_id
      ? all<GoalHistory>(
        `SELECT l.target, l.meta, l.created_at, COALESCE(u.name, 'Unknown user') AS actor_name
         FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
         WHERE l.school_id = ? AND l.action IN ('learning_goal.create','learning_goal.update')
         ORDER BY l.created_at DESC LIMIT 500`, user.school_id
      )
      : Promise.resolve([]),
  ]);

  const paths = rawPaths.filter((path) => canViewPath(user, path, context) && (matches(path.title) || matches(path.subtitle) || matches(path.body) || matches(path.owner_name)));
  const pathIds = new Set(paths.map((path) => path.id));
  const steps = rawSteps.filter((step) => pathIds.has(stepMeta(step.meta).path_id || "") && (matches(step.title) || matches(step.body)));
  const completed = new Set(responses.filter((row) => {
    try { return JSON.parse(row.data || "{}").status === "complete"; } catch { return false; }
  }).map((row) => row.record_id));
  const goals = rawGoals.filter((goal) => canViewGoal(user, goal, context) && (matches(goal.title) || matches(goal.subtitle) || matches(goal.body) || matches(goal.owner_name)));
  const reflections = rawReflections.filter((reflection) => canViewReflection(user, reflection, context) && (matches(reflection.title) || matches(reflection.subtitle) || matches(reflection.body) || matches(reflection.owner_name)));
  const groups = rawGroups.filter((group) => canViewGroup(user, group, context) && (matches(group.title) || matches(group.subtitle) || matches(group.body) || matches(group.owner_name)));
  const resources = steps.filter((step) => stepMeta(step.meta).type === "resource" && (matches(step.title) || matches(step.body)));
  const visibleStudents = students.filter((student) => context.studentIds.has(student.id));
  const activePaths = paths.filter((path) => path.status === "active");
  const completedSteps = steps.filter((step) => completed.has(step.id)).length;
  const openGoals = goals.filter((goal) => goal.status !== "complete").length;
  const myGroups = groups.filter((group) => groupMeta(group.meta).members?.includes(user.id)).length;
  const goalIds = new Set(goals.map((goal) => goal.id));
  const goalHistory = rawGoalHistory.filter((entry) => goalIds.has(entry.target));

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Student learning"
        title="Learning Paths"
        subtitle="Build a path, practise a skill, set a goal, and reflect on progress. Students own their learning; staff see only authorized students."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/learning-paths/export"><Icon name="download" /> Export CSV</a>{canCreatePath ? <a className="btn btn-primary" href="#new-path"><Icon name="plus" /> New path</a> : null}</div>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <form action="/learning-paths" className="card card-pad row wrap mb-2" style={{ gap: 8 }}>
        <input type="hidden" name="tab" value={tab} />
        <input name="q" defaultValue={params.q || ""} placeholder="Search paths, goals, groups, reflections" aria-label="Search learning records" style={{ flex: 1, minWidth: 220 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {q ? <Link className="btn btn-sm" href={`/learning-paths?tab=${tab}`}>Clear</Link> : null}
      </form>

      <div className="grid grid-4 mb-3">
        <Stat label="Active paths" value={activePaths.length} hint={`${paths.length} visible`} icon="academy" />
        <Stat label="Steps complete" value={completedSteps} hint={`${steps.length} total steps`} icon="checkCircle" tone="green" />
        <Stat label="Open goals" value={openGoals} hint={`${goals.length} visible goals`} icon="target" tone="amber" />
        <Stat label="Study groups" value={groups.length} hint={`${myGroups} joined`} icon="users" tone="purple" />
      </div>

      <Tabs items={[
        { href: "/learning-paths?tab=paths", label: "Paths", active: tab === "paths", count: paths.length },
        { href: "/learning-paths?tab=goals", label: "Goals", active: tab === "goals", count: goals.length },
        { href: "/learning-paths?tab=groups", label: "Study groups", active: tab === "groups", count: groups.length },
        { href: "/learning-paths?tab=reflections", label: "Reflections", active: tab === "reflections", count: reflections.length },
        { href: "/learning-paths?tab=resources", label: "Resources", active: tab === "resources", count: resources.length },
      ]} />

      {tab === "paths" ? (
        <div className="stack">
          {user.role === "student" ? (
            <Card>
              <CardHeader title="Recommended next steps" subtitle="Generated from your open goals. Refresh after you update a goal." action={
                <form action={refreshLearningRecommendations}><button className="btn btn-sm" type="submit"><Icon name="activity" /> Refresh</button></form>
              } />
              <div className="card-body stack-sm">
                {recommendations.length ? recommendations.map((rec) => (
                  <div key={rec.id} className="row-between" style={{ gap: 10, alignItems: "flex-start" }}>
                    <div><strong className="small">{rec.title}</strong><div className="tiny muted">{rec.body}</div></div>
                    <Badge tone="amber">Goal</Badge>
                  </div>
                )) : <Empty icon="activity" title="No recommendations yet" message="Set a goal, then refresh to get a suggested next step." />}
              </div>
            </Card>
          ) : null}

          {paths.length ? (
            <div className="grid grid-auto">
              {paths.map((path) => {
                const meta = pathMeta(path.meta);
                const progress = progressFor(path, steps, completed);
                return (
                  <Card key={path.id}>
                    <div className="card-body">
                      <div className="row-between" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name={meta.kind === "independent" ? "study" : "academy"} /></div>
                        <Badge tone={path.status === "completed" ? "green" : path.status === "archived" ? "default" : "blue"}>{path.status}</Badge>
                      </div>
                      <h3 style={{ fontSize: 15, margin: "10px 0 2px" }}><Link href={`/learning-paths/${path.id}`} style={{ color: "var(--text)" }}>{path.title}</Link></h3>
                      <div className="small muted">{meta.subject || path.subtitle || "Learning path"} · {path.owner_name}</div>
                      <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{path.body ? `${path.body.slice(0, 130)}${path.body.length > 130 ? "…" : ""}` : "No description yet."}</p>
                      <Progress value={progress.pct} label={`${progress.done} of ${progress.total} steps`} tone={progress.pct === 100 ? "green" : "blue"} />
                      <div className="row-between" style={{ marginTop: 10 }}>
                        <span className="tiny muted">{meta.due_at ? `Due ${formatDate(meta.due_at)}` : `Updated ${timeAgo(path.updated_at)}`}</span>
                        <Link href={`/learning-paths/${path.id}`} className="btn btn-sm">Open <Icon name="arrowRight" /></Link>
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Card><Empty icon="academy" title="No learning paths yet" message={canCreatePath ? "Create a path, or wait for a teacher to assign one." : "Assigned paths will appear here."} /></Card>}

          {canCreatePath ? (
            <Card id="new-path">
              <CardHeader title="Create a learning path" subtitle="Add ordered steps now, or add them after the path is created." />
              <form action={createLearningPath}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Path title" htmlFor="lp_title" required><input id="lp_title" name="title" required maxLength={160} placeholder="e.g. Photosynthesis Mastery" /></Field>
                    <Field label="Subject or skill" htmlFor="lp_subject"><input id="lp_subject" name="subject" maxLength={80} placeholder="Biology" /></Field>
                  </div>
                  <Field label="Description" htmlFor="lp_description"><textarea id="lp_description" name="description" rows={3} maxLength={6000} placeholder="What will the learner be able to do?" /></Field>
                  <div className="form-grid">
                    <Field label="Path type" htmlFor="lp_kind">
                      <select id="lp_kind" name="kind" defaultValue="path"><option value="path">Guided path</option><option value="independent">Independent study plan</option></select>
                    </Field>
                    <Field label="Due date (optional)" htmlFor="lp_due"><input id="lp_due" name="due_at" type="date" /></Field>
                  </div>
                  {isStaff(user) ? (
                    <div className="form-grid">
                      <Field label="Assign to class (optional)" htmlFor="lp_class">
                        <select id="lp_class" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                      </Field>
                      <Field label="Assign to one student (optional)" htmlFor="lp_student">
                        <select id="lp_student" name="student_id" defaultValue=""><option value="">No individual student</option>{visibleStudents.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                      </Field>
                    </div>
                  ) : null}
                  <Field label="Skills" htmlFor="lp_skills" hint="Separate with commas."><input id="lp_skills" name="skills" maxLength={400} placeholder="vocabulary, diagram reading, explanation" /></Field>
                  <Field label="Starting steps (optional)" htmlFor="lp_steps" hint="One step per line. Use Title | lesson/practice/resource/reflection | https://link."><textarea id="lp_steps" name="steps" rows={4} placeholder={"Read the chapter | lesson\nLabel the diagram | practice\nWatch the review | resource | https://example.com"} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create path</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "goals" ? (
        <div className="stack">
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <a className="btn btn-sm" href="/api/learning-paths/export?type=goals"><Icon name="download" /> Export goals CSV</a>
          </div>
          {goals.length ? (
            <div className="grid grid-auto">
              {goals.map((goal) => {
                const meta = goalMeta(goal.meta);
                const target = Number(meta.target || 100);
                const current = Number(meta.current || 0);
                const pct = target ? Math.round((current / target) * 100) : 0;
                const canEdit = goal.owner_id === user.id || isSchoolAdmin(user) || (isStaff(user) && context.studentIds.has(goal.owner_id));
                const history = goalHistory.filter((entry) => entry.target === goal.id).slice(0, 8);
                return (
                  <Card key={goal.id}>
                    <div className="card-body">
                      <div className="row-between"><Badge tone={goal.status === "complete" ? "green" : "amber"}>{goal.status}</Badge><span className="tiny muted">{goal.owner_name}</span></div>
                      <h3 style={{ fontSize: 15, margin: "8px 0 2px" }}>{goal.title}</h3>
                      <div className="small muted">{meta.skill || goal.subtitle || "Learning goal"}</div>
                      <div className="mt-2"><Progress value={pct} label={`${current}% of ${target}%`} tone={pct >= 100 ? "green" : "blue"} /></div>
                      {meta.note ? <p className="small muted" style={{ marginBottom: 0 }}>{meta.note}</p> : null}
                      {canEdit ? (
                        <details style={{ marginTop: 10 }}>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}><Icon name="save" /> Update progress</summary>
                          <form action={updateLearningGoal} style={{ marginTop: 10 }}>
                            <input type="hidden" name="goal_id" value={goal.id} />
                            <div className="form-grid">
                              <Field label="Current %" htmlFor={`gc-${goal.id}`}><input id={`gc-${goal.id}`} name="current" type="number" min={0} max={100} defaultValue={current} /></Field>
                              <Field label="Target %" htmlFor={`gt-${goal.id}`}><input id={`gt-${goal.id}`} name="target" type="number" min={1} max={100} defaultValue={target} /></Field>
                            </div>
                            <Field label="Status" htmlFor={`gs-${goal.id}`}><select id={`gs-${goal.id}`} name="status" defaultValue={goal.status}><option value="active">Active</option><option value="paused">Paused</option></select></Field>
                            <Field label="Note" htmlFor={`gn-${goal.id}`}><input id={`gn-${goal.id}`} name="note" defaultValue={meta.note || ""} maxLength={1000} /></Field>
                            <div className="row"><button className="btn btn-sm btn-primary" type="submit">Save goal</button></div>
                          </form>
                          <form action={deleteLearningGoal} style={{ marginTop: 8 }}><input type="hidden" name="goal_id" value={goal.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete</button></form>
                          {history.length ? (
                            <div style={{ marginTop: 12, borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                              <strong className="small">Goal history</strong>
                              <div className="stack-sm" style={{ marginTop: 6 }}>
                                {history.map((entry) => (
                                  <div key={`${entry.target}-${entry.created_at}`} className="tiny muted">
                                    {goalHistoryText(entry.meta)} · {entry.actor_name} · {formatDate(entry.created_at)}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : null}
                        </details>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Card><Empty icon="target" title="No learning goals yet" message={canCreateGoal ? "Set a skill goal and update it as you practise." : "Goals shared with you will appear here."} /></Card>}

          {canCreateGoal ? (
            <Card id="new-goal">
              <CardHeader title="Set a learning goal" subtitle="Goals are private by default. Share one with staff when you want support." />
              <form action={createLearningGoal}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Goal title" htmlFor="lg_title" required><input id="lg_title" name="title" required maxLength={160} placeholder="e.g. Explain photosynthesis without notes" /></Field>
                    <Field label="Skill" htmlFor="lg_skill"><input id="lg_skill" name="skill" maxLength={120} placeholder="Photosynthesis" /></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Current %" htmlFor="lg_current"><input id="lg_current" name="current" type="number" min={0} max={100} defaultValue={0} /></Field>
                    <Field label="Target %" htmlFor="lg_target"><input id="lg_target" name="target" type="number" min={1} max={100} defaultValue={80} /></Field>
                  </div>
                  {isStaff(user) ? (
                    <Field label="Student" htmlFor="lg_student" required>
                      <select id="lg_student" name="student_id" required defaultValue=""><option value="">Choose a student</option>{visibleStudents.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                    </Field>
                  ) : null}
                  <Field label="Visibility" htmlFor="lg_visibility"><select id="lg_visibility" name="visibility" defaultValue="private"><option value="private">Private — only me</option><option value="school">Share with authorized staff and family</option></select></Field>
                  <Field label="Note" htmlFor="lg_note"><input id="lg_note" name="note" maxLength={1000} placeholder="What will success look like?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="target" /> Save goal</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "groups" ? (
        <div className="stack">
          {groups.length ? (
            <div className="grid grid-auto">
              {groups.map((group) => {
                const meta = groupMeta(group.meta);
                const joined = meta.members?.includes(user.id);
                return (
                  <Card key={group.id}>
                    <div className="card-body">
                      <div className="row-between"><div className="list-icon"><Icon name="users" /></div><Badge tone={joined ? "green" : "blue"}>{joined ? "Joined" : "Open"}</Badge></div>
                      <h3 style={{ fontSize: 15, margin: "8px 0 2px" }}><Link href={`/learning-paths/groups/${group.id}`} style={{ color: "var(--text)" }}>{group.title}</Link></h3>
                      <div className="small muted">{meta.focus || group.subtitle || "Study group"} · {group.owner_name}</div>
                      <div className="tiny muted" style={{ marginTop: 6 }}>{meta.members?.length || 0} member{(meta.members?.length || 0) === 1 ? "" : "s"}{meta.meeting_at ? ` · ${formatDate(meta.meeting_at)}` : ""}</div>
                      <div className="row-between" style={{ marginTop: 10 }}><span className="tiny muted">{timeAgo(group.updated_at)}</span><Link href={`/learning-paths/groups/${group.id}`} className="btn btn-sm">Open <Icon name="arrowRight" /></Link></div>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Card><Empty icon="users" title="No study groups yet" message={canCreateGroup ? "Create a group for one of your classes." : "Class study groups will appear here."} /></Card>}

          {canCreateGroup ? (
            <Card id="new-group">
              <CardHeader title="Create a study group" subtitle="The group is tied to one class. Class members can join and post." />
              <form action={createStudyGroup}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Group name" htmlFor="sg_title" required><input id="sg_title" name="title" required maxLength={160} placeholder="e.g. Biology Exam Review" /></Field>
                    <Field label="Class" htmlFor="sg_class" required><select id="sg_class" name="class_id" required defaultValue=""><option value="">Choose a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  </div>
                  <Field label="Focus" htmlFor="sg_focus"><input id="sg_focus" name="focus" maxLength={300} placeholder="What will the group work on?" /></Field>
                  <Field label="Next meeting" htmlFor="sg_meeting"><input id="sg_meeting" name="meeting_at" type="datetime-local" /></Field>
                  <Field label="Description" htmlFor="sg_description"><textarea id="sg_description" name="description" rows={3} maxLength={3000} /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="users" /> Create group</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "reflections" ? (
        <div className="stack">
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <a className="btn btn-sm" href="/api/learning-paths/export?type=reflections"><Icon name="download" /> Export reflections CSV</a>
          </div>
          {reflections.length ? (
            <div className="grid grid-auto">
              {reflections.map((reflection) => {
                const meta = (() => { try { return JSON.parse(reflection.meta || "{}") as { mood?: string; skill?: string }; } catch { return {}; } })();
                const own = reflection.owner_id === user.id;
                return (
                  <Card key={reflection.id}>
                    <div className="card-body">
                      <div className="row-between"><Badge tone={reflection.visibility === "school" ? "green" : "default"}>{reflection.visibility === "school" ? "Shared" : "Private"}</Badge><span className="tiny muted">{reflection.owner_name}</span></div>
                      <h3 style={{ fontSize: 15, margin: "8px 0 2px" }}>{reflection.title}</h3>
                      <div className="small muted">{meta.skill || reflection.subtitle || "Reflection"}{meta.mood ? ` · ${meta.mood}` : ""}</div>
                      <p className="small" style={{ whiteSpace: "pre-wrap", margin: "8px 0" }}>{reflection.body || "No reflection text yet."}</p>
                      {own ? (
                        <details>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}><Icon name="save" /> Edit</summary>
                          <form action={updateLearningReflection} style={{ marginTop: 10 }}>
                            <input type="hidden" name="reflection_id" value={reflection.id} />
                            <Field label="Title" htmlFor={`rt-${reflection.id}`} required><input id={`rt-${reflection.id}`} name="title" defaultValue={reflection.title} required maxLength={160} /></Field>
                            <div className="form-grid">
                              <Field label="Skill" htmlFor={`rs-${reflection.id}`}><input id={`rs-${reflection.id}`} name="skill" defaultValue={meta.skill || ""} maxLength={120} /></Field>
                              <Field label="Mood" htmlFor={`rm-${reflection.id}`}><input id={`rm-${reflection.id}`} name="mood" defaultValue={meta.mood || ""} maxLength={40} /></Field>
                            </div>
                            <Field label="Reflection" htmlFor={`rb-${reflection.id}`}><textarea id={`rb-${reflection.id}`} name="body" rows={5} defaultValue={reflection.body || ""} maxLength={8000} /></Field>
                            <Field label="Visibility" htmlFor={`rv-${reflection.id}`}><select id={`rv-${reflection.id}`} name="visibility" defaultValue={reflection.visibility}><option value="private">Private</option><option value="school">Share with authorized staff and family</option></select></Field>
                            <div className="row"><button className="btn btn-sm btn-primary" type="submit">Save reflection</button></div>
                          </form>
                          <form action={deleteLearningReflection} style={{ marginTop: 8 }}><input type="hidden" name="reflection_id" value={reflection.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Delete</button></form>
                        </details>
                      ) : null}
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : <Card><Empty icon="notes" title="No reflections yet" message={canCreateReflection ? "Write what you learned, what was hard, and what you will try next." : "Shared reflections will appear here."} /></Card>}

          {canCreateReflection ? (
            <Card id="new-reflection">
              <CardHeader title="Write a reflection" subtitle="Private by default. Share it when you want a teacher or family member to see it." />
              <form action={createLearningReflection}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Title" htmlFor="lr_title" required><input id="lr_title" name="title" required maxLength={160} placeholder="e.g. What clicked today" /></Field>
                    <Field label="Skill" htmlFor="lr_skill"><input id="lr_skill" name="skill" maxLength={120} placeholder="Photosynthesis" /></Field>
                  </div>
                  <div className="form-grid">
                    <Field label="Mood" htmlFor="lr_mood"><input id="lr_mood" name="mood" maxLength={40} placeholder="Curious, stuck, proud" /></Field>
                    <Field label="Visibility" htmlFor="lr_visibility"><select id="lr_visibility" name="visibility" defaultValue="private"><option value="private">Private — only me</option><option value="school">Share with authorized staff and family</option></select></Field>
                  </div>
                  <Field label="Reflection" htmlFor="lr_body" required><textarea id="lr_body" name="body" rows={6} required maxLength={8000} placeholder="What did you learn? What was difficult? What will you do next?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="notes" /> Save reflection</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "resources" ? (
        <Card>
          <CardHeader title="Learning resources" subtitle="Safe links attached to paths you can see. Resources open in a new tab." />
          <div className="card-body">
            {resources.length ? (
              <div className="stack-sm">
                {resources.map((resource) => {
                  const meta = stepMeta(resource.meta);
                  const path = paths.find((p) => p.id === meta.path_id);
                  const url = safeLearningUrl(meta.url);
                  return (
                    <div key={resource.id} className="row-between" style={{ gap: 10, alignItems: "flex-start", borderBottom: "1px solid var(--line)", paddingBottom: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <div className="small strong">{resource.title}</div>
                        <div className="tiny muted">{path?.title || "Learning path"}{meta.estimated_min ? ` · ${meta.estimated_min} min` : ""}</div>
                      </div>
                      {url ? <a className="btn btn-sm" href={url} target="_blank" rel="noopener noreferrer"><Icon name="link" /> Open</a> : <Badge>No link</Badge>}
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="link" title="No resources yet" message="Add a resource step to a path you own." />}
          </div>
        </Card>
      ) : null}
    </div>
  );
}
