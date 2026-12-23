import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff, canAccessClass } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import {
  deleteGameConfigAction, hideGameAction, reportGameAction, setGameStatusAction, updateGameConfigAction,
} from "@/app/actions/games";
import {
  archivePlayItemAction, notifyPlayItemAction, restorePlayItemAction, reviewPlayItemAction, sharePlayItemAction,
} from "@/app/actions/play-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type GameMeta } from "@/lib/games";

export const metadata = { title: "Game" };

type Config = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

type ResultRow = { id: string; user_id: string; name: string; data: string; created_at: string };

export default async function GameDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; saved?: string; reported?: string; hidden?: string; status?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  const config = await one<Config>("SELECT * FROM records WHERE id = ? AND app = 'game_config'", id);
  if (!config || !user.school_id || config.school_id !== user.school_id) notFound();
  const meta = parseGameMeta<GameMeta>(config.meta, {});
  const management = parseGameMeta<{ shared_with?: string[]; review_note?: string; notified_at?: string }>(config.meta, {});
  const owner = config.owner_id === user.id;
  const admin = isSchoolAdmin(user);
  const manager = owner || admin;
  const sharedStaff = !!user.school_id && (management.shared_with || []).includes(user.id);
  if (!manager && !sharedStaff && (config.status !== "published" || config.visibility === "private")) notFound();
  if (!manager && meta.class_id && !(await canAccessClass(user, meta.class_id))) notFound();
  if (!isStaff(user) && user.role === "parent") notFound();

  const quiz = meta.quiz_id
    ? await one<{ id: string; title: string; class_id: string | null; question_count: number }>(
      `SELECT q.id, q.title, q.class_id,
        (SELECT COUNT(*)::int FROM questions x WHERE x.quiz_id = q.id AND x.type = 'mcq') AS question_count
       FROM quizzes q WHERE q.id = ?`, meta.quiz_id
    )
    : undefined;
  const responses = await all<ResultRow>(
    `SELECT r.id, r.user_id, u.name, r.data, r.created_at FROM record_responses r JOIN users u ON u.id = r.user_id
     WHERE r.record_id = ? ${manager ? "" : "AND r.user_id = ?"} ORDER BY r.created_at DESC LIMIT 50`,
    ...(manager ? [id] : [id, user.id])
  );
  const parsed = responses.map((row) => {
    let data: { score?: number; total?: number; correct?: number; duration_seconds?: number; questions?: number } = {};
    try { data = JSON.parse(row.data || "{}"); } catch {}
    return { ...row, data };
  });
  const average = parsed.length ? Math.round(parsed.reduce((sum, row) => sum + (Number(row.data.score) || 0), 0) / parsed.length) : 0;
  const best = parsed.reduce((max, row) => Math.max(max, Number(row.data.score) || 0), 0);
  const openReports = admin
    ? await all<{ id: string; body: string | null; created_at: string; reporter: string }>(
      `SELECT r.id, r.body, r.created_at, u.name AS reporter FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'game_moderation' AND r.school_id = ? AND r.status = 'open' AND (r.meta::jsonb ->> 'target_id') = ?
       ORDER BY r.created_at DESC`, user.school_id, id
    )
    : [];
  const classes = manager ? (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)) : [];
  const staffRows = manager ? await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name",
    user.school_id, user.id
  ) : [];
  const history = manager ? await all<{ action: string; actor_name: string; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? AND a.action LIKE 'game.config.%' ORDER BY a.created_at DESC LIMIT 20`, id
  ) : [];
  const a11y = meta.accessibility || {};
  const canPlay = config.status === "published" && user.role === "student" && (!meta.class_id || (await canAccessClass(user, meta.class_id)));

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/play/games">Game library</Link><Icon name="chevron-right" size={12} /><span>{config.title}</span></div>
      <PageHeader
        eyebrow="Classroom game"
        title={config.title}
        subtitle={`${quiz?.title || "No quiz"} · ${meta.mode === "team" ? "Team" : "Individual"} · ${quiz?.question_count || 0} multiple-choice questions`}
        actions={
          <div className="row wrap">
            <Badge tone={config.status === "published" ? "green" : config.status === "hidden" ? "red" : config.status === "archived" ? "default" : "amber"}>{config.status}</Badge>
            {canPlay ? <Link href={`/play/games/${config.id}/play`} className="btn btn-primary btn-sm"><Icon name="play" /> Start challenge</Link> : null}
            {isStaff(user) && manager ? <Link href={`/play/games/${config.id}/play`} className="btn btn-sm"><Icon name="eye" /> Preview</Link> : null}
          </div>
        }
      />
      {qp.error ? <div className="alert alert-danger mb-2">{qp.error}</div> : null}
      {qp.saved ? <div className="alert alert-success mb-2">Game settings saved.</div> : null}
      {qp.reported ? <div className="alert alert-success mb-2">Report sent to school administrators.</div> : null}
      {qp.hidden ? <div className="alert alert-success mb-2">Game hidden from students.</div> : null}
      {config.status === "hidden" ? <div className="alert alert-warn mb-2"><Icon name="lock" /><div><strong>Hidden from students.</strong>{meta.hidden_reason ? ` ${meta.hidden_reason}` : ""}</div></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Questions" value={quiz?.question_count || 0} hint={`${meta.question_limit || 10} used per challenge`} icon="assess" />
        <Stat label="Attempts" value={parsed.length} hint="Submitted challenge results" icon="activity" tone="purple" />
        <Stat label="Average score" value={`${average}%`} hint="Server-scored attempts" icon="reports" tone={average >= 70 ? "green" : "amber"} />
        <Stat label="Best score" value={`${best}%`} hint="Highest recorded" icon="trophy" tone="green" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="About this game" />
            <div className="card-body stack-sm">
              <p className="small" style={{ margin: 0 }}>{config.body || meta.instructions || "No description has been added."}</p>
              <div className="row-between small"><span>Subject</span><strong>{meta.subject || "General"}</strong></div>
              <div className="row-between small"><span>Audience</span><strong>{meta.class_id ? "Class" : config.visibility === "school" ? "Whole school" : "Private"}</strong></div>
              <div className="row-between small"><span>Pace</span><strong>{meta.seconds_per_question || 20} seconds per question</strong></div>
              <div className="row-between small"><span>Version</span><strong>{meta.version || 1}</strong></div>
              <div className="row-between small"><span>Updated</span><strong>{formatDateTime(config.updated_at)}</strong></div>
              <div className="pill-row" style={{ marginTop: 4 }}>
                {a11y.large_text ? <Badge tone="blue">Large text</Badge> : null}
                {a11y.high_contrast ? <Badge tone="purple">High contrast</Badge> : null}
                {a11y.extra_time ? <Badge tone="amber">Extra time</Badge> : null}
                {a11y.reduce_motion ? <Badge>Reduced motion</Badge> : null}
              </div>
              {!canPlay && config.status === "published" ? <Alert tone="info">Only a student in the assigned class can submit a scored attempt. Staff can preview without saving a score.</Alert> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title={manager ? "Challenge results" : "Your attempts"} subtitle={manager ? "Every result is scored on the server from the quiz answer key." : "Only your own attempts are shown."} />
            {parsed.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Student</th><th className="num">Score</th><th className="num">Correct</th><th className="num">Time</th><th>When</th></tr></thead>
                  <tbody>
                    {parsed.map((row) => (
                      <tr key={row.id}>
                        <td className="small">{manager ? row.name : "You"}</td>
                        <td className="num"><strong>{row.data.score ?? 0}%</strong></td>
                        <td className="num">{row.data.correct ?? 0}/{row.data.questions ?? "—"}</td>
                        <td className="num">{row.data.duration_seconds ? `${row.data.duration_seconds}s` : "—"}</td>
                        <td className="small">{formatDateTime(row.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon="activity" title="No attempts yet" message={manager ? "Student results will appear after a challenge is submitted." : "Play the challenge to record your first result."} />}
          </Card>

          {admin ? (
            <Card id="moderation">
              <CardHeader title="Moderation reports" subtitle={`${openReports.length} open report${openReports.length === 1 ? "" : "s"}`} />
              {openReports.length ? openReports.map((report) => (
                <div key={report.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="warning" /></div>
                  <div style={{ flex: 1 }}><div className="title">{report.reporter}</div><div className="sub">{report.body || "No reason given."}</div><div className="tiny muted">{formatDateTime(report.created_at)}</div></div>
                  <Link href="/play/reports?tab=moderation" className="btn btn-sm">Review</Link>
                </div>
              )) : <div className="card-body small muted">No open reports for this game.</div>}
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {manager ? (
            <>
              <Card>
                <CardHeader title="Edit game" subtitle="Editing creates a new version. Previous results stay in place." />
                <form action={updateGameConfigAction}>
                  <input type="hidden" name="game_id" value={config.id} />
                  <div className="card-body stack-sm">
                    <Field label="Title" htmlFor="edit-title" required><input id="edit-title" name="title" defaultValue={config.title} required maxLength={160} /></Field>
                    <Field label="Subject" htmlFor="edit-subject"><input id="edit-subject" name="subject" defaultValue={meta.subject || ""} maxLength={80} /></Field>
                    <div className="form-grid">
                      <Field label="Mode" htmlFor="edit-mode"><select id="edit-mode" name="mode" defaultValue={meta.mode || "individual"}><option value="individual">Individual</option><option value="team">Team</option></select></Field>
                      <Field label="Seconds" htmlFor="edit-seconds"><input id="edit-seconds" name="seconds_per_question" type="number" min={10} max={120} defaultValue={meta.seconds_per_question || 20} /></Field>
                    </div>
                    <Field label="Question limit" htmlFor="edit-limit"><input id="edit-limit" name="question_limit" type="number" min={1} max={30} defaultValue={meta.question_limit || 10} /></Field>
                    <Field label="Class" htmlFor="edit-class"><select id="edit-class" name="class_id" defaultValue={meta.class_id || ""}><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                    <Field label="Instructions" htmlFor="edit-instructions"><textarea id="edit-instructions" name="instructions" rows={3} defaultValue={meta.instructions || ""} maxLength={3000} /></Field>
                    <Field label="Description" htmlFor="edit-description"><textarea id="edit-description" name="description" rows={2} defaultValue={config.body || ""} maxLength={3000} /></Field>
                    <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                      <legend className="small strong" style={{ marginBottom: 6 }}>Accessibility</legend>
                      <label className="check"><input type="checkbox" name="large_text" defaultChecked={a11y.large_text} /> Larger question text</label>
                      <label className="check"><input type="checkbox" name="high_contrast" defaultChecked={a11y.high_contrast} /> High-contrast play surface</label>
                      <label className="check"><input type="checkbox" name="extra_time" defaultChecked={a11y.extra_time} /> Extra time</label>
                      <label className="check"><input type="checkbox" name="reduce_motion" defaultChecked={a11y.reduce_motion} /> Reduce motion</label>
                    </fieldset>
                    <Field label="Visibility" htmlFor="edit-visibility"><select id="edit-visibility" name="visibility" defaultValue={config.visibility === "school" ? "school" : "private"}><option value="private">Private</option><option value="school">Whole school</option></select></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="save" /> Save game</button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Share, review and history" subtitle="Staff sharing is in-app and scoped to this school." />
                <div className="card-body stack-sm">
                  <form action={sharePlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="app" value="game_config" />
                    <input type="hidden" name="item_id" value={config.id} />
                    <Field label="Share with" htmlFor="game-share"><select id="game-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{staffRows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                    <input name="note" placeholder="Optional note" aria-label="Share note" style={{ maxWidth: 170 }} />
                    <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                  </form>
                  <form action={notifyPlayItemAction}><input type="hidden" name="app" value="game_config" /><input type="hidden" name="item_id" value={config.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify {meta.class_id ? "class" : "school"}</button></form>
                  <form action={reviewPlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                    <input type="hidden" name="app" value="game_config" />
                    <input type="hidden" name="item_id" value={config.id} />
                    <input name="review_note" defaultValue={management.review_note || ""} placeholder="Review note" aria-label="Review note" required style={{ flex: "1 1 180px" }} />
                    <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                  </form>
                  {config.status === "archived" ? <form action={restorePlayItemAction}><input type="hidden" name="app" value="game_config" /><input type="hidden" name="item_id" value={config.id} /><button className="btn btn-sm" type="submit">Restore game</button></form> : <form action={archivePlayItemAction}><input type="hidden" name="app" value="game_config" /><input type="hidden" name="item_id" value={config.id} /><button className="btn btn-sm" type="submit">Archive game</button></form>}
                  {history.length ? history.map((entry, index) => <div key={`${entry.action}-${index}`} className="row-between small" style={{ padding: "3px 0" }}><span>{entry.action}</span><span className="muted">{entry.actor_name || "Staff"} · {formatDateTime(entry.created_at)}</span></div>) : <p className="small muted" style={{ margin: 0 }}>No history yet.</p>}
                </div>
              </Card>
              <Card>
                <CardHeader title="Publish and moderation" />
                <div className="card-body stack-sm">
                  <form action={setGameStatusAction} className="row wrap">
                    <input type="hidden" name="game_id" value={config.id} />
                    <input type="hidden" name="status" value="published" />
                    <button className="btn btn-sm btn-primary" type="submit" disabled={config.status === "published"}><Icon name="send" /> Publish</button>
                  </form>
                  <form action={setGameStatusAction} className="row wrap">
                    <input type="hidden" name="game_id" value={config.id} />
                    <input type="hidden" name="status" value="archived" />
                    <button className="btn btn-sm" type="submit">Archive</button>
                  </form>
                  <form action={hideGameAction} className="stack-sm">
                    <input type="hidden" name="game_id" value={config.id} />
                    <Field label="Hide reason" htmlFor="hide-reason"><input id="hide-reason" name="reason" maxLength={1000} placeholder="Why should this game be hidden?" /></Field>
                    <button className="btn btn-sm btn-danger" type="submit"><Icon name="lock" /> Hide from students</button>
                  </form>
                  <form action={deleteGameConfigAction}><input type="hidden" name="game_id" value={config.id} /><button className="btn btn-sm btn-danger" type="submit">Delete game</button></form>
                </div>
              </Card>
            </>
          ) : (
            <Card>
              <CardHeader title="Report this game" subtitle="A school administrator reviews reports." />
              <form action={reportGameAction}>
                <input type="hidden" name="game_id" value={config.id} />
                <div className="card-body">
                  <Field label="Reason" htmlFor="report-reason" required><textarea id="report-reason" name="reason" rows={3} required maxLength={1000} placeholder="What is inappropriate or broken?" /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="warning" /> Send report</button>
                </div>
              </form>
            </Card>
          )}
          <Card>
            <CardHeader title="Keyboard and access" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>All answer and match controls are native buttons. Use Tab and Enter or Space to play.</p>
              <p style={{ margin: 0 }}>Pause when needed. Challenge answers are checked by the server after submission.</p>
              <Link href="/accessibility" className="btn btn-sm"><Icon name="accessibility" /> Accessibility settings</Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
