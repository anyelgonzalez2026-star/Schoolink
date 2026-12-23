import Link from "next/link";
import { isStaff, isSchoolAdmin, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { createStudySessionAction, deleteStudySessionAction, updateStudySessionStatusAction } from "@/app/actions/flashcards";
import {
  notifyStudySessionAction,
  organizeStudySessionAction,
  reviewStudySessionAction,
  shareStudySessionAction,
} from "@/app/actions/flashcards-wave11";
import { parseJson, visibleStudySets, type StudySessionMeta } from "@/lib/flashcards";
import { classesFor } from "@/lib/queries";
import { toolMeta } from "@/lib/study-tools";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Study planner" };

type SessionRow = {
  id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  meta: string | null;
  created_at: string;
};

export default async function StudySessionsPage({ searchParams }: {
  searchParams: Promise<{ error?: string; created?: string; completed?: string; saved?: string; deleted?: string; q?: string; shared?: string; notified?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);
  const children = user.role === "parent"
    ? (await all<{ id: string }>(
      "SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
    )).map((row) => row.id)
    : [];
  const owners = user.role === "parent" ? children : [user.id];
  const scope: string[] = [];
  const scopeParams: unknown[] = [];
  if (owners.length) {
    scope.push(`r.owner_id IN (${owners.map(() => "?").join(",")})`);
    scopeParams.push(...owners);
  }
  if (staff && user.school_id) {
    scope.push(`EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb)) shared
      WHERE shared = ?
    )`);
    scopeParams.push(user.id);
    if (admin) {
      scope.push("1 = 1");
    } else {
      scope.push(`EXISTS (
        SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
        WHERE e.user_id = r.owner_id AND e.role = 'student' AND c.archived = 0
          AND (c.teacher_id = ? OR EXISTS (
            SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
          ))
      )`);
      scopeParams.push(user.id, user.id);
    }
  }
  const sessions = user.school_id && scope.length
    ? await all<SessionRow>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_session' AND r.school_id = ? AND (${scope.join(" OR ")})
       ${q ? "AND (lower(r.title) LIKE ? OR lower(COALESCE(r.body,'')) LIKE ? OR lower(r.meta::text) LIKE ?)" : ""}
       ORDER BY (r.status = 'planned') DESC, r.created_at DESC LIMIT 100`,
      user.school_id, ...scopeParams, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])
    )
    : [];
  const sets = user.role === "parent" ? [] : await visibleStudySets(user);
  const classes = staff ? await classesFor(user) : [];
  const colleagues = staff && user.school_id
    ? await all<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id <> ?
       AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin') ORDER BY name`,
      user.school_id, user.id
    )
    : [];
  const sharableStaff = staff
    ? colleagues
    : user.role === "student" && user.school_id
      ? await all<{ id: string; name: string }>(
        `SELECT DISTINCT t.id, t.name FROM enrollments e
         JOIN classes c ON c.id = e.class_id JOIN users t ON t.id = c.teacher_id
         WHERE e.user_id = ? AND e.status = 'enrolled' AND t.school_id = ? AND t.status = 'active'
         ORDER BY t.name`,
        user.id, user.school_id
      )
      : [];
  const now = Date.now();
  const parse = (row: SessionRow) => parseJson<StudySessionMeta>(row.meta, {});
  const planned = sessions
    .filter((row) => row.status === "planned")
    .sort((a, b) => String(parse(a).scheduled_at || "").localeCompare(String(parse(b).scheduled_at || "")));
  const past = sessions.filter((row) => row.status !== "planned");
  const next = planned.find((row) => new Date(parse(row).scheduled_at || 0).getTime() >= now) || planned[0];
  const readOnly = user.role === "parent";

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Study planner"
        subtitle="Save a focused study session with a set, a time and a realistic length. Completion is recorded, not guessed."
        actions={<div className="row"><Badge tone="blue"><Icon name="calendar" size={12} /> {planned.length} planned</Badge><a className="btn btn-sm" href="/api/study/sessions/export"><Icon name="download" /> CSV</a></div>}
      />
      <StudyTabs active="sessions" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.created ? <div className="alert alert-success mb-2">Study session saved.</div> : null}
      {params.completed ? <div className="alert alert-success mb-2">Study session marked complete.</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Study session updated.</div> : null}
      {params.deleted ? <div className="alert alert-success mb-2">Study session removed.</div> : null}
      {params.shared ? <div className="alert alert-success mb-2">Study session shared with {params.shared}.</div> : null}
      {params.notified ? <div className="alert alert-success mb-2">Study reminder delivered in the app.</div> : null}

      <div className="grid grid-3 mb-3">
        <Stat label="Planned" value={planned.length} hint="Upcoming or ready" icon="planner" tone="amber" />
        <Stat label="Completed" value={past.filter((row) => row.status === "complete").length} hint="Saved history" icon="checkCircle" tone="green" />
        <Stat label="Next session" value={next ? parse(next).scheduled_at ? formatDateTime(parse(next).scheduled_at || "") : "Planned" : "None"} hint={next ? next.title : "Create a session"} icon="clock" tone="blue" />
      </div>

      {readOnly ? (
        <div className="alert alert-info mb-2">
          <Icon name="lock" />
          <div>Parents can view study sessions for verified children. Students create and complete their own sessions.</div>
        </div>
      ) : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Planned sessions" subtitle={q ? `${planned.length} planned result${planned.length === 1 ? "" : "s"} for “${params.q}”` : "A session is a saved intention with a real date, set and length."} action={<form method="get" action="/study/sessions" className="row" style={{ gap: 4 }}><input name="q" defaultValue={params.q || ""} placeholder="Search sessions" aria-label="Search study sessions" style={{ width: 130, fontSize: 11.5 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{q ? <Link className="btn btn-sm btn-ghost" href="/study/sessions">Clear</Link> : null}</form>} />
            {planned.length ? (
              <div className="list">
                {planned.map((row) => {
                  const meta = parse(row);
                  const when = meta.scheduled_at ? new Date(meta.scheduled_at) : null;
                  const overdue = when && when.getTime() < now;
                  return (
                    <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="clock" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          <Badge tone={overdue ? "red" : "amber"}>{overdue ? "Ready" : "Planned"}</Badge>
                          {meta.set_title ? <Badge tone="blue">{meta.set_title}</Badge> : null}
                        </div>
                        <div className="sub">
                          {meta.scheduled_at ? formatDateTime(meta.scheduled_at) : "No time"} · {meta.minutes || 25} minutes
                          {row.owner_id !== user.id ? ` · ${row.owner_name}` : ""}
                        </div>
                        {meta.note || row.body ? <p className="small muted" style={{ margin: "4px 0 0" }}>{meta.note || row.body}</p> : null}
                        {toolMeta(row.meta).pinned ? <Badge tone="amber">Pinned</Badge> : null}
                        {toolMeta(row.meta).review_status ? <Badge tone={toolMeta(row.meta).review_status === "needs_work" ? "red" : "green"}>Review: {toolMeta(row.meta).review_status}</Badge> : null}
                        {!readOnly && row.owner_id === user.id ? (
                          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            {meta.set_id ? <Link href={`/study/${meta.set_id}`} className="btn btn-sm">Open set</Link> : null}
                            <form action={updateStudySessionStatusAction}>
                              <input type="hidden" name="session_id" value={row.id} />
                              <input type="hidden" name="status" value="complete" />
                              <button className="btn btn-sm btn-primary" type="submit"><Icon name="check" /> Mark complete</button>
                            </form>
                            <form action={deleteStudySessionAction}>
                              <input type="hidden" name="session_id" value={row.id} />
                              <button className="btn btn-sm btn-ghost" type="submit"><Icon name="trash" /> Remove</button>
                            </form>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share session</summary>
                              <form action={shareStudySessionAction} className="stack-sm mt-1">
                                <input type="hidden" name="session_id" value={row.id} />
                                {staff ? (
                                  <select name="share_class" aria-label={`Share ${row.title} with a class`} defaultValue="">
                                    <option value="">No class</option>
                                    {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                                  </select>
                                ) : null}
                                {sharableStaff.length ? (
                                  <select name="share_teacher" aria-label={`Share ${row.title} with a colleague`} defaultValue="">
                                    <option value="">No colleague</option>
                                    {sharableStaff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                                  </select>
                                ) : null}
                                <button className="btn btn-sm" type="submit">Share session</button>
                              </form>
                            </details>
                            <form action={notifyStudySessionAction}>
                              <input type="hidden" name="session_id" value={row.id} />
                              <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify session readers</button>
                            </form>
                            <form action={organizeStudySessionAction} className="row" style={{ gap: 4 }}>
                              <input type="hidden" name="session_id" value={row.id} />
                              <select name="session_flag" aria-label={`Organize ${row.title}`} defaultValue="pin">
                                <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                              </select>
                              <button className="btn btn-sm" type="submit">Organize session</button>
                            </form>
                          </div>
                        ) : null}
                        {staff && row.owner_id !== user.id && row.status === "complete" ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review session</summary>
                            <form action={reviewStudySessionAction} className="stack-sm mt-1">
                              <input type="hidden" name="session_id" value={row.id} />
                              <select name="session_review" aria-label={`Review ${row.title}`} defaultValue="approved">
                                <option value="approved">Approved</option><option value="needs_work">Needs work</option>
                              </select>
                              <input name="session_review_note" placeholder="Review note" aria-label={`Review note for ${row.title}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save session review</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="planner" title="No planned sessions" message={readOnly ? "No study sessions are planned for your children." : "Create a short session you can keep, then open the set and study."} />}
          </Card>

          <Card>
            <CardHeader title="Completed history" subtitle="Evidence of study time you planned and finished." />
            {past.length ? (
              <div className="list">
                {past.map((row) => {
                  const meta = parse(row);
                  return (
                    <div key={row.id} className="list-item">
                      <div className="list-icon" style={{ background: "var(--green-soft)" }}><Icon name="checkCircle" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{row.title}</div>
                        <div className="sub">{meta.scheduled_at ? formatDateTime(meta.scheduled_at) : "Saved session"} · {meta.minutes || 25} min{meta.set_title ? ` · ${meta.set_title}` : ""}</div>
                      </div>
                      <Badge tone="green">Complete</Badge>
                      {!readOnly && row.owner_id === user.id ? (
                        <form action={deleteStudySessionAction}>
                          <input type="hidden" name="session_id" value={row.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">Remove</button>
                        </form>
                      ) : null}
                      {staff && row.owner_id !== user.id ? (
                        <details>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review session</summary>
                          <form action={reviewStudySessionAction} className="stack-sm mt-1">
                            <input type="hidden" name="session_id" value={row.id} />
                            <select name="session_review" aria-label={`Review ${row.title}`} defaultValue="approved">
                              <option value="approved">Approved</option><option value="needs_work">Needs work</option>
                            </select>
                            <input name="session_review_note" placeholder="Review note" aria-label={`Review note for ${row.title}`} maxLength={1000} />
                            <button className="btn btn-sm" type="submit">Save session review</button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No completed sessions yet.</p></div>}
          </Card>
        </div>

        <div className="stack">
          {!readOnly ? (
            <Card>
              <CardHeader title="Plan a study session" subtitle="Keep it short enough to start today." />
              <form action={createStudySessionAction}>
                <div className="card-body stack-sm">
                  <Field label="Session title" htmlFor="session-title" required><input id="session-title" name="title" required maxLength={160} placeholder="e.g. Cell terms before lab" /></Field>
                  <div className="form-grid">
                    <Field label="When" htmlFor="session-when" required><input id="session-when" name="scheduled_at" type="datetime-local" required /></Field>
                    <Field label="Minutes" htmlFor="session-minutes"><input id="session-minutes" name="minutes" type="number" min={5} max={240} defaultValue={25} /></Field>
                  </div>
                  <Field label="Study set (optional)" htmlFor="session-set">
                    <select id="session-set" name="set_id" defaultValue="">
                      <option value="">Any set</option>
                      {sets.map((set) => <option key={set.id} value={set.id}>{set.title}</option>)}
                    </select>
                  </Field>
                  <Field label="Note" htmlFor="session-note"><textarea id="session-note" name="note" rows={2} maxLength={1000} placeholder="What will you finish?" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Save session</button>
                </div>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="A realistic session" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>25 minutes is enough for a focused pass through a small queue.</p>
              <p style={{ margin: 0 }}>Open the set after saving the session. The planner does not mark work complete for you.</p>
              <p style={{ margin: 0 }}>Short, repeated sessions beat one long session before a test.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
