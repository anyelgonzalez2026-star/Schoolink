import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { assignmentsFor } from "@/lib/queries";
import { createPlannerTask, deletePlannerTask, togglePlannerTask } from "@/app/actions/operations";
import { updatePlannerTaskAction } from "@/app/actions/planner-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Planner" };

type Task = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string;
  created_at: string; updated_at: string;
};

type TaskMeta = { due?: string | null; priority?: string; done?: boolean; notes?: string };

function localDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default async function PlannerPage({ searchParams }: { searchParams: Promise<{ view?: string; created?: string; q?: string; saved?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const view = params.view || "all";
  const q = (params.q || "").trim().toLowerCase();
  const today = localDate();
  const rows = await all<Task>("SELECT id, title, subtitle, body, status, meta, created_at, updated_at FROM records WHERE app = 'task' AND owner_id = ? ORDER BY created_at DESC", user.id);
  const tasks = rows.map((r) => {
    let meta: TaskMeta = {};
    try { meta = JSON.parse(r.meta || "{}"); } catch {}
    return { ...r, metaObj: meta, done: !!meta.done };
  });
  const open = tasks.filter((t) => !t.done);
  const completed = tasks.filter((t) => t.done);
  const dueToday = open.filter((t) => t.metaObj.due === today);
  const overdue = open.filter((t) => t.metaObj.due && t.metaObj.due < today);
  const weekEnd = new Date(); weekEnd.setDate(weekEnd.getDate() + 7);
  const weekStr = weekEnd.toISOString().slice(0, 10);
  const thisWeek = open.filter((t) => t.metaObj.due && t.metaObj.due >= today && t.metaObj.due <= weekStr);
  const filtered = (view === "today" ? dueToday : view === "overdue" ? overdue : view === "week" ? thisWeek : view === "completed" ? completed : open)
    .filter((t) => !q || `${t.title} ${t.body || ""} ${t.metaObj.notes || ""}`.toLowerCase().includes(q))
    .sort((a, b) => (a.metaObj.due || "9999").localeCompare(b.metaObj.due || "9999"));
  const upcoming = (await assignmentsFor(user, 40))
    .filter((a) => a.due_at && new Date(a.due_at).getTime() > Date.now() - 86400000)
    .filter((a) => user.role !== "student" || !a.submission_status)
    .slice(0, 8);

  return (
    <div className="fade-in">
      <PageHeader eyebrow="Personal organization" title="Planner" subtitle="Your tasks and deadlines in one place. Tasks are private to your account." />
      {params.created ? <div className="mb-2"><Alert tone="success">Task added to your planner.</Alert></div> : null}
      {params.saved === "edit" ? <div className="mb-2"><Alert tone="success">Task updated.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="grid grid-4 mb-3">
        <Stat label="Open tasks" value={open.length} hint="Still to do" icon="planner" />
        <Stat label="Due today" value={dueToday.length} hint={formatDate(today)} icon="clock" tone="amber" />
        <Stat label="Overdue" value={overdue.length} hint="Past their due date" icon="warning" tone={overdue.length ? "red" : "blue"} />
        <Stat label="Completed" value={completed.length} hint="All time" icon="checkCircle" tone="green" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="To do"
              subtitle={`${filtered.length} shown · ${view === "completed" ? "completed" : "open"}`}
              action={
                <div className="row" style={{ gap: 3 }}>
                  {[["all", "Open"], ["today", "Today"], ["week", "This week"], ["overdue", "Overdue"], ["completed", "Done"]].map(([v, l]) => (
                    <Link key={v} href={`/planner?view=${v}`} className={`badge ${view === v ? "badge-blue" : ""}`} style={{ padding: "4px 8px" }}>{l}</Link>
                  ))}
                </div>
              }
            />
            <div className="card-body" style={{ paddingBottom: 0 }}>
              <form method="get" className="row" style={{ gap: 6 }}>
                <input type="hidden" name="view" value={view} />
                <input name="q" defaultValue={params.q || ""} placeholder="Search tasks" aria-label="Search tasks" style={{ flex: 1, minWidth: 0 }} />
                <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                {q ? <Link className="btn btn-sm" href={`/planner?view=${view}`}>Clear</Link> : null}
              </form>
            </div>
            <div className="list">
              {filtered.map((t) => {
                const priority = t.metaObj.priority || "normal";
                const isOverdue = !!t.metaObj.due && t.metaObj.due < today && !t.done;
                return (
                  <div key={t.id} className="list-item" style={{ alignItems: "center", opacity: t.done ? 0.65 : 1, flexWrap: "wrap" }}>
                    <form action={togglePlannerTask}>
                      <input type="hidden" name="task_id" value={t.id} />
                      <button className="icon-btn" type="submit" aria-label={t.done ? `Mark ${t.title} incomplete` : `Mark ${t.title} complete`} title={t.done ? "Mark incomplete" : "Mark complete"} style={{ color: t.done ? "var(--green)" : "var(--text-3)" }}>
                        <Icon name={t.done ? "checkCircle" : "check"} />
                      </button>
                    </form>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title" style={{ textDecoration: t.done ? "line-through" : undefined }}>{t.title}</div>
                      <div className="sub row wrap" style={{ gap: 6 }}>
                        {t.metaObj.due ? <span className={isOverdue ? "badge badge-red" : ""}>{isOverdue ? "Overdue · " : "Due "}{formatDate(t.metaObj.due)}</span> : <span>No due date</span>}
                        {priority === "high" ? <Badge tone="red">High</Badge> : priority === "low" ? <Badge>Low</Badge> : <Badge tone="blue">Normal</Badge>}
                        {t.body ? <span className="truncate" style={{ maxWidth: 260 }}>{t.body}</span> : null}
                      </div>
                    </div>
                    <form action={deletePlannerTask}><input type="hidden" name="task_id" value={t.id} /><button className="icon-btn" type="submit" aria-label={`Delete ${t.title}`} title="Delete"><Icon name="trash" /></button></form>
                    <details style={{ flexBasis: "100%", marginTop: 2 }}>
                      <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit task</summary>
                      <form action={updatePlannerTaskAction} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="task_id" value={t.id} />
                        <div className="form-grid">
                          <Field label="Task" htmlFor={`edit-title-${t.id}`} required><input id={`edit-title-${t.id}`} name="title" defaultValue={t.title} required maxLength={140} /></Field>
                          <Field label="Due date" htmlFor={`edit-due-${t.id}`}><input id={`edit-due-${t.id}`} name="due" type="date" defaultValue={t.metaObj.due || ""} /></Field>
                        </div>
                        <div className="form-grid">
                          <Field label="Priority" htmlFor={`edit-priority-${t.id}`}>
                            <select id={`edit-priority-${t.id}`} name="priority" defaultValue={t.metaObj.priority || "normal"}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
                          </Field>
                          <Field label="Notes" htmlFor={`edit-notes-${t.id}`}><input id={`edit-notes-${t.id}`} name="notes" defaultValue={t.metaObj.notes || ""} maxLength={4000} /></Field>
                        </div>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save task</button>
                      </form>
                    </details>
                  </div>
                );
              })}
              {!filtered.length ? <Empty icon="checkCircle" title={view === "completed" ? "Nothing completed yet" : "No open tasks"} message="Add a task or check a different view." /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Upcoming assignment deadlines" subtitle="From your authorized classes" action={<Link href="/assignments" className="btn btn-sm btn-ghost">Assignments</Link>} />
            <div className="list">
              {upcoming.map((a) => (
                <Link key={a.id} href={`/assignments/${a.id}`} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "center" }}>
                  <div className="list-icon"><Icon name="assignments" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title truncate">{a.title}</div>
                    <div className="sub">{a.class_name} · {a.points} points</div>
                  </div>
                  <Badge tone="blue">{formatDate(a.due_at)}</Badge>
                </Link>
              ))}
              {!upcoming.length ? <p className="small muted" style={{ padding: 16 }}>No upcoming assignment deadlines.</p> : null}
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Add a task" />
            <form action={createPlannerTask}>
              <div className="card-body">
                <Field label="Task" htmlFor="task-title" required><input id="task-title" name="title" required placeholder="e.g. Prepare lab materials" /></Field>
                <div className="form-grid">
                  <Field label="Due date" htmlFor="task-due"><input id="task-due" name="due" type="date" /></Field>
                  <Field label="Priority" htmlFor="task-priority">
                    <select id="task-priority" name="priority" defaultValue="normal"><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select>
                  </Field>
                </div>
                <Field label="Notes" htmlFor="task-notes"><textarea id="task-notes" name="notes" rows={3} placeholder="Optional detail" /></Field>
                <button className="btn btn-primary btn-block" type="submit"><Icon name="plus" /> Add to planner</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="How planner works" />
            <div className="card-body small muted">
              <p>Tasks are private. Only you see them.</p>
              <p>Assignment deadlines come from the classes you can access and cannot be edited here.</p>
              <p>Completion and deletion are immediate; the planner does not send notifications.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
