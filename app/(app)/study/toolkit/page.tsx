import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { visibleStudySets } from "@/lib/flashcards";
import { classesFor } from "@/lib/queries";
import {
  createQuestionFormatAction,
  createRepetitionPlanAction,
  notifyGenerationAction,
  notifyQuestionFormatAction,
  notifyRepetitionPlanAction,
  organizeGenerationAction,
  organizeQuestionFormatAction,
  organizeRepetitionPlanAction,
  reviewGenerationAction,
  reviewQuestionFormatAction,
  reviewRepetitionPlanAction,
  shareGenerationAction,
  shareQuestionFormatAction,
  shareRepetitionPlanAction,
  updateGenerationAction,
  updateQuestionFormatAction,
  updateRepetitionPlanAction,
} from "@/app/actions/flashcards-wave11";
import {
  canReadToolRecord,
  questionFormatLabel,
  strategyLabel,
  toolMeta,
  QUESTION_FORMAT_KINDS,
  REPETITION_STRATEGIES,
} from "@/lib/study-tools";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Study toolkit" };

type Rec = {
  id: string;
  app: string;
  school_id: string | null;
  owner_id: string;
  owner_name?: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

const APPS = ["study_repetition_plan", "study_question_format", "study_generation"];

export default async function StudyToolkitPage({ searchParams }: {
  searchParams: Promise<{ q?: string; saved?: string; shared?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const classes = await classesFor(user);
  const classIds = new Set(classes.map((cls) => cls.id));
  const sets = user.role === "parent" ? [] : await visibleStudySets(user);
  const staff = isStaff(user) && user.school_id
    ? await all<{ id: string; name: string; role: string }>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active'
       AND role IN ('teacher','assistant','substitute','librarian','counselor','it_admin','principal','admin') ORDER BY name`,
      user.school_id
    )
    : [];
  const rows = user.school_id && user.role !== "parent"
    ? await all<Rec>(
      `SELECT r.id, r.app, r.school_id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app IN (${APPS.map(() => "?").join(",")})
       ORDER BY r.updated_at DESC LIMIT 300`,
      user.school_id, ...APPS
    )
    : [];
  const readable = rows.filter((row) => canReadToolRecord(user, row, classIds));
  const matches = (row: Rec) => {
    if (!q) return true;
    const meta = toolMeta(row.meta);
    return [row.title, row.subtitle, row.body, row.owner_name, meta.note, meta.instructions, meta.set_title, meta.format]
      .some((value) => String(value || "").toLowerCase().includes(q));
  };
  const byApp = (app: string) => readable.filter((row) => row.app === app).filter(matches);
  const repetition = byApp("study_repetition_plan");
  const formats = byApp("study_question_format");
  const generations = byApp("study_generation");
  const audits = user.school_id && isStaff(user)
    ? await all<{ id: string; action: string; target: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND (
         a.action LIKE 'study.repetition.%' OR a.action LIKE 'study.format.%' OR a.action LIKE 'study.generation.%' OR a.action LIKE 'study.card.%'
       ) ORDER BY a.created_at DESC LIMIT 40`,
      user.school_id
    )
    : [];
  const readOnly = user.role === "parent";

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/study">Study</Link><Icon name="chevron-right" size={12} /><span>Toolkit</span></div>
      <PageHeader
        eyebrow="Study"
        title="Study toolkit"
        subtitle="Spaced repetition plans, reusable question formats and generated quiz records. Every change is saved, scoped and audited."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/api/study/tools/export?type=repetition"><Icon name="download" /> Plans CSV</Link><Link className="btn btn-sm" href="/study">Back to sets</Link></div>}
      />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Toolkit change saved.</div> : null}
      {params.shared ? <div className="alert alert-success mb-2">Shared with {params.shared}. The recipients were notified.</div> : null}
      {params.notified ? <div className="alert alert-success mb-2">Reminder delivered in the app to {params.notified} recipient(s).</div> : null}

      <div className="grid grid-3 mb-3">
        <Stat label="Repetition plans" value={repetition.length} hint="Saved study schedules" icon="refresh" tone="blue" />
        <Stat label="Question formats" value={formats.length} hint="Reusable authoring patterns" icon="study" tone="purple" />
        <Stat label="Generated quizzes" value={generations.length} hint="From real study sets" icon="assess" tone="amber" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Search the toolkit" subtitle="Search plans, formats and generated quiz records you can read." />
        <div className="card-body">
          <form method="get" action="/study/toolkit" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 240px" }}>
              <label htmlFor="toolkit-q">Search</label>
              <input id="toolkit-q" name="q" defaultValue={params.q || ""} placeholder="Exam plan, cloze format, cell quiz" />
            </div>
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
            {q ? <Link className="btn" href="/study/toolkit">Clear</Link> : null}
          </form>
        </div>
      </Card>

      {readOnly ? (
        <div className="alert alert-info mb-2"><Icon name="lock" /><div>Parents can read the study library but cannot change repetition plans or question formats.</div></div>
      ) : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader
              title="Spaced repetition plans"
              subtitle="Choose a set, a daily limit and a strategy. Sharing a plan notifies the class or colleague."
              action={<a className="btn btn-sm" href="/api/study/tools/export?type=repetition"><Icon name="download" /> CSV</a>}
            />
            {repetition.length ? (
              <div className="list">
                {repetition.map((row) => {
                  const meta = toolMeta(row.meta);
                  const isOwner = row.owner_id === user.id || isSchoolAdmin(user);
                  return (
                    <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="refresh" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          <Badge tone="blue">{strategyLabel(meta.strategy)}</Badge>
                          <Badge tone="purple">{Number(meta.daily_limit) || 40}/day</Badge>
                          {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                          {meta.archived ? <Badge tone="default">Archived</Badge> : null}
                          {meta.review_status ? <Badge tone={meta.review_status === "approved" ? "green" : "red"}>{meta.review_status}</Badge> : null}
                        </div>
                        <div className="sub">
                          {meta.set_title ? `Set: ${meta.set_title} · ` : ""}Owner {row.owner_name || "staff"} · updated {formatDateTime(row.updated_at)}
                        </div>
                        {meta.note ? <p className="small muted" style={{ margin: "4px 0 0" }}>{meta.note}</p> : null}
                        {isOwner && !readOnly ? (
                          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Edit plan</summary>
                              <form action={updateRepetitionPlanAction} className="stack-sm mt-1">
                                <input type="hidden" name="plan_id" value={row.id} />
                                <div className="form-grid">
                                  <Field label="Strategy" htmlFor={`rs-${row.id}`}>
                                    <select id={`rs-${row.id}`} name="plan_strategy" defaultValue={meta.strategy || "balanced"}>
                                      {REPETITION_STRATEGIES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                                    </select>
                                  </Field>
                                  <Field label="Cards per day" htmlFor={`rl-${row.id}`}><input id={`rl-${row.id}`} name="plan_limit" type="number" min={5} max={200} defaultValue={Number(meta.daily_limit) || 40} /></Field>
                                </div>
                                <Field label="Note" htmlFor={`rn-${row.id}`}><input id={`rn-${row.id}`} name="plan_note" maxLength={1000} defaultValue={meta.note || ""} /></Field>
                                <button className="btn btn-sm btn-primary" type="submit">Save plan</button>
                              </form>
                            </details>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share</summary>
                              <form action={shareRepetitionPlanAction} className="stack-sm mt-1">
                                <input type="hidden" name="plan_id" value={row.id} />
                                <Field label="Class" htmlFor={`rc-${row.id}`}>
                                  <select id={`rc-${row.id}`} name="share_class" defaultValue="">
                                    <option value="">No class</option>
                                    {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                                  </select>
                                </Field>
                                <Field label="Colleague" htmlFor={`rt-${row.id}`}>
                                  <select id={`rt-${row.id}`} name="share_teacher" defaultValue="">
                                    <option value="">No colleague</option>
                                    {staff.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                                  </select>
                                </Field>
                                <button className="btn btn-sm" type="submit">Share plan</button>
                              </form>
                            </details>
                            <form action={notifyRepetitionPlanAction}>
                              <input type="hidden" name="plan_id" value={row.id} />
                              <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify plan readers</button>
                            </form>
                            <form action={organizeRepetitionPlanAction} className="row" style={{ gap: 4 }}>
                              <input type="hidden" name="plan_id" value={row.id} />
                              <select name="plan_flag" aria-label={`Organize ${row.title}`} defaultValue="pin">
                                <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                              </select>
                              <button className="btn btn-sm" type="submit">Organize plan</button>
                            </form>
                          </div>
                        ) : null}
                        {isStaff(user) && row.owner_id !== user.id ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review plan</summary>
                            <form action={reviewRepetitionPlanAction} className="stack-sm mt-1">
                              <input type="hidden" name="plan_id" value={row.id} />
                              <select name="plan_review" aria-label={`Review decision for ${row.title}`} defaultValue="approved">
                                <option value="approved">Approve</option><option value="needs_work">Needs work</option>
                              </select>
                              <input name="plan_review_note" placeholder="Review note" aria-label={`Review note for ${row.title}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save plan review</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="refresh" title="No repetition plans" message="Create a plan to schedule a daily card limit for a set." />}
          </Card>

          <Card>
            <CardHeader
              title="Question formats"
              subtitle="Reusable patterns for multiple choice, true/false, written answers, matching and cloze questions."
              action={<a className="btn btn-sm" href="/api/study/tools/export?type=formats"><Icon name="download" /> CSV</a>}
            />
            {formats.length ? (
              <div className="list">
                {formats.map((row) => {
                  const meta = toolMeta(row.meta);
                  const isOwner = row.owner_id === user.id || isSchoolAdmin(user);
                  return (
                    <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="study" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          <Badge tone="purple">{questionFormatLabel(meta.kind)}</Badge>
                          <Badge tone="blue">{Number(meta.default_points) || 1} pt</Badge>
                          {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                          {meta.archived ? <Badge tone="default">Archived</Badge> : null}
                        </div>
                        <div className="sub">{meta.instructions || "No instructions yet."}</div>
                        {meta.example ? <p className="tiny muted" style={{ margin: "3px 0 0" }}>Example: {meta.example}</p> : null}
                        {isOwner && !readOnly ? (
                          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Edit format</summary>
                              <form action={updateQuestionFormatAction} className="stack-sm mt-1">
                                <input type="hidden" name="format_id" value={row.id} />
                                <Field label="Name" htmlFor={`fn-${row.id}`}><input id={`fn-${row.id}`} name="format_name" maxLength={120} defaultValue={row.title} /></Field>
                                <Field label="Kind" htmlFor={`fk-${row.id}`}>
                                  <select id={`fk-${row.id}`} name="format_kind" defaultValue={meta.kind || "mcq"}>
                                    {QUESTION_FORMAT_KINDS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                                  </select>
                                </Field>
                                <Field label="Instructions" htmlFor={`fi-${row.id}`}><textarea id={`fi-${row.id}`} name="format_instructions" rows={2} maxLength={1500} defaultValue={meta.instructions || ""} /></Field>
                                <Field label="Example" htmlFor={`fx-${row.id}`}><textarea id={`fx-${row.id}`} name="format_example" rows={2} maxLength={1500} defaultValue={meta.example || ""} /></Field>
                                <Field label="Default points" htmlFor={`fp-${row.id}`}><input id={`fp-${row.id}`} name="format_points" type="number" min={1} max={100} defaultValue={Number(meta.default_points) || 1} /></Field>
                                <button className="btn btn-sm btn-primary" type="submit">Save format</button>
                              </form>
                            </details>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share format</summary>
                              <form action={shareQuestionFormatAction} className="stack-sm mt-1">
                                <input type="hidden" name="format_id" value={row.id} />
                                <Field label="Colleague" htmlFor={`ft-${row.id}`}>
                                  <select id={`ft-${row.id}`} name="share_teacher" defaultValue="" required>
                                    <option value="">Choose a colleague</option>
                                    {staff.filter((person) => person.id !== user.id).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                                  </select>
                                </Field>
                                <button className="btn btn-sm" type="submit">Share format</button>
                              </form>
                            </details>
                            <form action={notifyQuestionFormatAction}>
                              <input type="hidden" name="format_id" value={row.id} />
                              <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify format readers</button>
                            </form>
                            <form action={organizeQuestionFormatAction} className="row" style={{ gap: 4 }}>
                              <input type="hidden" name="format_id" value={row.id} />
                              <select name="format_flag" aria-label={`Organize ${row.title}`} defaultValue="pin">
                                <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                              </select>
                              <button className="btn btn-sm" type="submit">Organize format</button>
                            </form>
                          </div>
                        ) : null}
                        {isStaff(user) && row.owner_id !== user.id ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review format</summary>
                            <form action={reviewQuestionFormatAction} className="stack-sm mt-1">
                              <input type="hidden" name="format_id" value={row.id} />
                              <select name="format_review" aria-label={`Review decision for ${row.title}`} defaultValue="approved">
                                <option value="approved">Approve</option><option value="needs_work">Needs work</option>
                              </select>
                              <input name="format_review_note" placeholder="Review note" aria-label={`Review note for ${row.title}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save format review</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="study" title="No saved formats" message="Save a format with instructions and an example so colleagues can reuse it." />}
          </Card>

          <Card>
            <CardHeader
              title="Generated quiz records"
              subtitle="Each quiz generated from a study set keeps its source, format and review state."
              action={<a className="btn btn-sm" href="/api/study/tools/export?type=generations"><Icon name="download" /> CSV</a>}
            />
            {generations.length ? (
              <div className="list">
                {generations.map((row) => {
                  const meta = toolMeta(row.meta);
                  const isOwner = row.owner_id === user.id || isSchoolAdmin(user);
                  return (
                    <div key={row.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="assess" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          <Badge tone="purple">{String(meta.format || "mcq").toUpperCase()}</Badge>
                          <Badge tone="blue">{Number(meta.count) || 0} questions</Badge>
                          {meta.review_status ? <Badge tone={meta.review_status === "approved" ? "green" : "red"}>{meta.review_status}</Badge> : null}
                          {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                        </div>
                        <div className="sub">{meta.set_title ? `From ${meta.set_title} · ` : ""}{row.subtitle || ""} · {row.owner_name || "staff"}</div>
                        {meta.quiz_id ? <Link className="btn btn-sm mt-1" href={`/assess/${meta.quiz_id}`}>Open quiz</Link> : null}
                        {isOwner && !readOnly ? (
                          <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Edit generation</summary>
                              <form action={updateGenerationAction} className="stack-sm mt-1">
                                <input type="hidden" name="generation_id" value={row.id} />
                                <Field label="Quiz title" htmlFor={`gt-${row.id}`}><input id={`gt-${row.id}`} name="generation_title" maxLength={180} defaultValue={row.title} /></Field>
                                <Field label="Time limit (minutes)" htmlFor={`gm-${row.id}`}><input id={`gm-${row.id}`} name="generation_minutes" type="number" min={0} max={600} defaultValue={0} /></Field>
                                <Field label="Note" htmlFor={`gn-${row.id}`}><input id={`gn-${row.id}`} name="generation_note" maxLength={1000} defaultValue={meta.note || ""} /></Field>
                                <button className="btn btn-sm btn-primary" type="submit">Save generation</button>
                              </form>
                            </details>
                            <details>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share quiz</summary>
                              <form action={shareGenerationAction} className="stack-sm mt-1">
                                <input type="hidden" name="generation_id" value={row.id} />
                                <Field label="Class" htmlFor={`gc-${row.id}`}>
                                  <select id={`gc-${row.id}`} name="share_class" defaultValue="" required>
                                    <option value="">Choose a class</option>
                                    {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                                  </select>
                                </Field>
                                <button className="btn btn-sm" type="submit">Share quiz</button>
                              </form>
                            </details>
                            <form action={notifyGenerationAction}>
                              <input type="hidden" name="generation_id" value={row.id} />
                              <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify quiz class</button>
                            </form>
                            <form action={organizeGenerationAction} className="row" style={{ gap: 4 }}>
                              <input type="hidden" name="generation_id" value={row.id} />
                              <select name="generation_flag" aria-label={`Organize ${row.title}`} defaultValue="pin">
                                <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                              </select>
                              <button className="btn btn-sm" type="submit">Organize generation</button>
                            </form>
                          </div>
                        ) : null}
                        {isStaff(user) && row.owner_id !== user.id ? (
                          <details style={{ marginTop: 8 }}>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review generation</summary>
                            <form action={reviewGenerationAction} className="stack-sm mt-1">
                              <input type="hidden" name="generation_id" value={row.id} />
                              <select name="generation_review" aria-label={`Review decision for ${row.title}`} defaultValue="approved">
                                <option value="approved">Approve</option><option value="needs_work">Needs work</option>
                              </select>
                              <input name="generation_review_note" placeholder="Review note" aria-label={`Review note for ${row.title}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save generation review</button>
                            </form>
                          </details>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="assess" title="No generated quizzes" message="Generate a quiz from a study set and its record appears here for review and sharing." />}
          </Card>
        </div>

        <div className="stack">
          {!readOnly ? (
            <>
              <Card>
                <CardHeader title="Create a repetition plan" subtitle="Pick a set and a daily limit. The plan is private until you share it." />
                <form action={createRepetitionPlanAction}>
                  <div className="card-body stack-sm">
                    <Field label="Plan title" htmlFor="plan-title" required><input id="plan-title" name="plan_title" required maxLength={160} placeholder="e.g. Cell terms, two weeks before the exam" /></Field>
                    <Field label="Study set (optional)" htmlFor="plan-set">
                      <select id="plan-set" name="plan_set_id" defaultValue="">
                        <option value="">Any set</option>
                        {sets.map((set) => <option key={set.id} value={set.id}>{set.title}</option>)}
                      </select>
                    </Field>
                    <div className="form-grid">
                      <Field label="Strategy" htmlFor="plan-strategy">
                        <select id="plan-strategy" name="plan_strategy" defaultValue="balanced">
                          {REPETITION_STRATEGIES.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                        </select>
                      </Field>
                      <Field label="Cards per day" htmlFor="plan-limit"><input id="plan-limit" name="plan_limit" type="number" min={5} max={200} defaultValue={40} /></Field>
                    </div>
                    <Field label="Start date" htmlFor="plan-start"><input id="plan-start" name="plan_start" type="date" /></Field>
                    <Field label="Who can see it" htmlFor="plan-visibility">
                      <select id="plan-visibility" name="plan_visibility" defaultValue="private">
                        <option value="private">Only me</option>
                        <option value="class">Shared class</option>
                        <option value="school">Everyone in my school</option>
                      </select>
                    </Field>
                    <Field label="Note" htmlFor="plan-note"><textarea id="plan-note" name="plan_note" rows={2} maxLength={1000} placeholder="How will this plan fit the week?" /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create repetition plan</button>
                  </div>
                </form>
              </Card>

              <Card>
                <CardHeader title="Create a question format" subtitle="Give colleagues a clear pattern and a real example." />
                <form action={createQuestionFormatAction}>
                  <div className="card-body stack-sm">
                    <Field label="Format name" htmlFor="format-name" required><input id="format-name" name="format_name" required maxLength={120} placeholder="e.g. Evidence-based short answer" /></Field>
                    <Field label="Question kind" htmlFor="format-kind">
                      <select id="format-kind" name="format_kind" defaultValue="mcq">
                        {QUESTION_FORMAT_KINDS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                      </select>
                    </Field>
                    <Field label="Instructions" htmlFor="format-instructions"><textarea id="format-instructions" name="format_instructions" rows={2} maxLength={1500} placeholder="How should a teacher write this question?" /></Field>
                    <Field label="Example" htmlFor="format-example"><textarea id="format-example" name="format_example" rows={2} maxLength={1500} placeholder="A valid example question and answer." /></Field>
                    <Field label="Default points" htmlFor="format-points"><input id="format-points" name="format_points" type="number" min={1} max={100} defaultValue={1} /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create question format</button>
                  </div>
                </form>
              </Card>
            </>
          ) : null}

          <Card>
            <CardHeader title="Toolkit history" subtitle="Recent plan, format, card-review and generation activity in your school." />
            {audits.length ? (
              <div className="list">
                {audits.map((entry) => (
                  <div key={entry.id} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title tiny">{entry.action.replaceAll(".", " · ")}</div>
                      <div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No toolkit activity recorded yet.</p></div>}
          </Card>
        </div>
      </div>
    </div>
  );
}
