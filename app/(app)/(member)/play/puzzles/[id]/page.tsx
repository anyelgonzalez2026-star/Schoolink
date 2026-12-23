import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff, canAccessClass } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { PuzzleBoard } from "@/components/games/PuzzleBoard";
import {
  archivePlayItemAction, notifyPlayItemAction, restorePlayItemAction, reviewPlayItemAction, sharePlayItemAction, updatePuzzleAction,
} from "@/app/actions/play-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, shuffle, type PuzzleMeta } from "@/lib/games";

export const metadata = { title: "Matching puzzle" };

type Puzzle = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string;
};

export default async function PuzzlePage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  const puzzle = await one<Puzzle>("SELECT * FROM records WHERE id = ? AND app = 'game_puzzle'", id);
  if (!puzzle || !user.school_id || puzzle.school_id !== user.school_id) notFound();
  const meta = parseGameMeta<PuzzleMeta>(puzzle.meta, {});
  const manager = puzzle.owner_id === user.id || isSchoolAdmin(user);
  if (!manager && puzzle.status !== "published") notFound();
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) notFound();
  if (user.role === "parent") notFound();
  const pairs = Array.isArray(meta.pairs) ? meta.pairs.filter((pair) => pair.left && pair.right) : [];
  if (!pairs.length) notFound();
  const preview = isStaff(user);
  const responses = await all<{ id: string; name: string; data: string; created_at: string }>(
    `SELECT r.id, u.name, r.data, r.created_at FROM record_responses r JOIN users u ON u.id = r.user_id
     WHERE r.record_id = ? ${manager ? "" : "AND r.user_id = ?"} ORDER BY r.created_at DESC LIMIT 40`,
    ...(manager ? [id] : [id, user.id])
  );
  const parsed = responses.map((row) => {
    let data: { score?: number; matched?: number; total?: number; attempts?: number; duration_seconds?: number } = {};
    try { data = JSON.parse(row.data || "{}"); } catch {}
    return { ...row, data };
  });
  const average = parsed.length ? Math.round(parsed.reduce((sum, row) => sum + (Number(row.data.score) || 0), 0) / parsed.length) : 0;
  const classes = manager ? (await classesFor(user)).filter((c) => c.my_role === "teacher" || isSchoolAdmin(user)) : [];
  const staffRows = manager ? await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name",
    user.school_id, user.id
  ) : [];
  const history = manager ? await all<{ action: string; actor_name: string; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? AND a.action LIKE 'game.puzzle.%' ORDER BY a.created_at DESC LIMIT 20`, id
  ) : [];
  const management = parseGameMeta<{ shared_with?: string[]; review_note?: string; notified_at?: string }>(puzzle.meta, {});
  const leftItems = shuffle(pairs.map((pair) => ({ id: pair.id, text: pair.left })));
  const rightItems = shuffle(pairs.map((pair) => ({ id: pair.id, text: pair.right })));

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/play/puzzles">Puzzles</Link><Icon name="chevron-right" size={12} /><span>{puzzle.title}</span></div>
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "edited" ? "Puzzle updated." : qp.saved === "shared" ? "Puzzle shared with staff." : qp.saved === "notified" ? "Puzzle notification sent in-app." : qp.saved === "reviewed" ? "Review saved." : qp.saved === "archived" ? "Puzzle archived." : "Puzzle restored."}</Alert></div> : null}
      <PageHeader
        eyebrow="Matching puzzle"
        title={puzzle.title}
        subtitle={`${pairs.length} pairs · ${meta.subject || "General"} · from ${meta.source_type === "study" ? "a study set" : "a quiz"}`}
        actions={<Badge tone="blue">{preview ? "Staff preview" : "Student result saved"}</Badge>}
      />
      <div className="grid grid-wide">
        <div>
          {puzzle.status !== "published" && !manager ? null : (
            <PuzzleBoard
              puzzleId={puzzle.id}
              title={puzzle.title}
              leftItems={leftItems}
              rightItems={rightItems}
              timeLimit={meta.time_limit_sec || 240}
              accessibility={meta.accessibility || {}}
              preview={preview}
            />
          )}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="About this puzzle" />
            <div className="card-body stack-sm">
              <p className="small" style={{ margin: 0 }}>{puzzle.body || "Match each prompt with the correct answer."}</p>
              <div className="row-between small"><span>Source</span><span>{meta.source_title || puzzle.subtitle || "School activity"}</span></div>
              <div className="row-between small"><span>Pairs</span><strong>{pairs.length}</strong></div>
              <div className="row-between small"><span>Time limit</span><strong>{meta.time_limit_sec || 240} seconds</strong></div>
              <div className="row-between small"><span>Audience</span><strong>{meta.class_id ? "One class" : "Whole school"}</strong></div>
              <div className="row-between small"><span>Created</span><span>{formatDateTime(puzzle.created_at)}</span></div>
              {meta.accessibility?.large_text ? <Badge tone="blue">Large text</Badge> : null}
              {meta.accessibility?.high_contrast ? <Badge tone="purple">High contrast</Badge> : null}
            </div>
          </Card>
          {manager ? (
            <Card>
              <CardHeader title="Manage puzzle" subtitle="Edit the activity, share it with staff, review it and read its history." />
              <form action={updatePuzzleAction}>
                <input type="hidden" name="puzzle_id" value={puzzle.id} />
                <div className="card-body stack-sm">
                  <Field label="Title" htmlFor="puzzle-title" required><input id="puzzle-title" name="title" defaultValue={puzzle.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="puzzle-subject"><input id="puzzle-subject" name="subject" defaultValue={meta.subject || "General"} maxLength={80} /></Field>
                    <Field label="Time limit (seconds)" htmlFor="puzzle-time"><input id="puzzle-time" name="time_limit_sec" type="number" min={60} max={900} defaultValue={meta.time_limit_sec || 240} /></Field>
                  </div>
                  <Field label="Class" htmlFor="puzzle-class"><select id="puzzle-class" name="class_id" defaultValue={meta.class_id || ""}><option value="">Whole school</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
                  <Field label="Description" htmlFor="puzzle-description"><textarea id="puzzle-description" name="description" rows={2} defaultValue={puzzle.body || ""} maxLength={3000} /></Field>
                  <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="small strong" style={{ marginBottom: 6 }}>Accessibility</legend>
                    <label className="check"><input type="checkbox" name="large_text" defaultChecked={meta.accessibility?.large_text} /> Larger text</label>
                    <label className="check"><input type="checkbox" name="high_contrast" defaultChecked={meta.accessibility?.high_contrast} /> High contrast</label>
                    <label className="check"><input type="checkbox" name="reduce_motion" defaultChecked={meta.accessibility?.reduce_motion} /> Reduce motion</label>
                    <label className="check"><input type="checkbox" name="extra_time" defaultChecked={meta.accessibility?.extra_time} /> Extra time</label>
                  </fieldset>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save puzzle</button>
                </div>
              </form>
              <div className="card-body stack-sm" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={sharePlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="app" value="game_puzzle" />
                  <input type="hidden" name="item_id" value={puzzle.id} />
                  <Field label="Share with" htmlFor="puzzle-share"><select id="puzzle-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{staffRows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                  <input name="note" placeholder="Optional note" aria-label="Share note" style={{ maxWidth: 160 }} />
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form>
                <form action={notifyPlayItemAction}><input type="hidden" name="app" value="game_puzzle" /><input type="hidden" name="item_id" value={puzzle.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify {meta.class_id ? "class" : "school"}</button></form>
                <form action={reviewPlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="app" value="game_puzzle" />
                  <input type="hidden" name="item_id" value={puzzle.id} />
                  <input name="review_note" defaultValue={management.review_note || ""} placeholder="Review note" aria-label="Review note" required style={{ flex: "1 1 160px" }} />
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                </form>
                {puzzle.status === "archived" ? <form action={restorePlayItemAction}><input type="hidden" name="app" value="game_puzzle" /><input type="hidden" name="item_id" value={puzzle.id} /><button className="btn btn-sm" type="submit">Restore puzzle</button></form> : <form action={archivePlayItemAction}><input type="hidden" name="app" value="game_puzzle" /><input type="hidden" name="item_id" value={puzzle.id} /><button className="btn btn-sm" type="submit">Archive puzzle</button></form>}
                {history.length ? history.map((entry, index) => <div key={`${entry.action}-${index}`} className="row-between small" style={{ padding: "3px 0" }}><span>{entry.action}</span><span className="muted">{entry.actor_name || "Staff"} · {formatDateTime(entry.created_at)}</span></div>) : <p className="small muted" style={{ margin: 0 }}>No history yet.</p>}
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title={manager ? "Attempt summary" : "Your attempts"} subtitle={manager ? `${parsed.length} saved result${parsed.length === 1 ? "" : "s"}` : "Only your results"} />
            <div className="card-body">
              <div className="grid grid-2 mb-2">
                <Stat label="Attempts" value={parsed.length} hint="Recorded results" icon="activity" />
                <Stat label="Average" value={`${average}%`} hint="Matched pairs" icon="reports" tone={average >= 70 ? "green" : "amber"} />
              </div>
              {parsed.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Player</th><th className="num">Score</th><th className="num">Matched</th><th>When</th></tr></thead>
                    <tbody>
                      {parsed.map((row) => (
                        <tr key={row.id}><td className="small">{manager ? row.name : "You"}</td><td className="num"><strong>{row.data.score ?? 0}%</strong></td><td className="num">{row.data.matched ?? 0}/{row.data.total ?? pairs.length}</td><td className="small">{formatDateTime(row.created_at)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty icon="activity" title="No attempts yet" message={manager ? "Student attempts will appear here." : "Finish the puzzle to save a result."} />}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
