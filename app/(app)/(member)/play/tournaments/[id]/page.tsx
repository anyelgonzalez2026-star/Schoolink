import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, canAccessClass } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  deleteTournamentAction, joinTournamentAction, linkTournamentRoomAction, setTournamentStatusAction,
} from "@/app/actions/games";
import {
  archivePlayItemAction, notifyPlayItemAction, restorePlayItemAction, reviewPlayItemAction, sharePlayItemAction, updateTournamentAction,
} from "@/app/actions/play-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type TournamentMeta } from "@/lib/games";

export const metadata = { title: "Tournament" };

type Tournament = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string;
};

export default async function TournamentPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ joined?: string; status?: string; linked?: string; error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  if (user.role === "parent") notFound();
  const row = await one<Tournament>("SELECT * FROM records WHERE id = ? AND app = 'game_tournament'", id);
  if (!row || !user.school_id || row.school_id !== user.school_id) notFound();
  const meta = parseGameMeta<TournamentMeta>(row.meta, {});
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) notFound();
  const manager = row.owner_id === user.id || isSchoolAdmin(user);
  if (!manager && row.status === "finished" && !meta.participants?.includes(user.id)) {
    // Finished results are public to the class; keep the page readable.
  }
  const quiz = meta.quiz_id ? await one<{ id: string; title: string; question_count: number }>(
    `SELECT q.id, q.title, (SELECT COUNT(*)::int FROM questions x WHERE x.quiz_id = q.id AND x.type = 'mcq') AS question_count
     FROM quizzes q WHERE q.id = ?`, meta.quiz_id
  ) : undefined;
  const participantIds = meta.participants || [];
  const participants = participantIds.length
    ? await all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id IN (${participantIds.map(() => "?").join(",")})`, ...participantIds)
    : [];
  const participantMap = new Map(participants.map((participant) => [participant.id, participant.name]));
  const joined = !!(await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = ?", row.id, user.id));
  const roomIds = meta.room_ids || [];
  const rooms = roomIds.length
    ? await all<{ id: string; code: string; status: string; created_at: string }>(`SELECT id, code, status, created_at FROM play_rooms WHERE id IN (${roomIds.map(() => "?").join(",")})`, ...roomIds)
    : [];
  const availableRooms = manager && meta.quiz_id
    ? await all<{ id: string; code: string; created_at: string }>(
      `SELECT id, code, created_at FROM play_rooms WHERE quiz_id = ? AND status = 'finished' ORDER BY created_at DESC LIMIT 30`,
      meta.quiz_id
    )
    : [];
  const results = meta.results || [];
  const leader = results[0];
  const staffRows = manager ? await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name",
    user.school_id, user.id
  ) : [];
  const history = manager ? await all<{ action: string; actor_name: string; created_at: string }>(
    `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? AND a.action LIKE 'game.tournament.%' ORDER BY a.created_at DESC LIMIT 20`, id
  ) : [];
  const management = parseGameMeta<{ shared_with?: string[]; review_note?: string; notified_at?: string }>(row.meta, {});

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/play/tournaments">Tournaments</Link><Icon name="chevron-right" size={12} /><span>{row.title}</span></div>
      <PageHeader
        eyebrow="Classroom competition"
        title={row.title}
        subtitle={`${quiz?.title || "Quiz"} · ${meta.format === "team" ? "Team" : "Individual"} · ${meta.rounds || 1} round${(meta.rounds || 1) === 1 ? "" : "s"}`}
        actions={<Badge tone={row.status === "open" ? "amber" : row.status === "active" ? "green" : "default"}>{row.status}</Badge>}
      />
      {qp.error ? <div className="alert alert-danger mb-2">{qp.error}</div> : null}
      {qp.joined ? <div className="alert alert-success mb-2">You joined the tournament.</div> : null}
      {qp.status ? <div className="alert alert-success mb-2">Tournament status changed.</div> : null}
      {qp.linked ? <div className="alert alert-success mb-2">Finished room linked.</div> : null}
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "edited" ? "Tournament updated." : qp.saved === "shared" ? "Tournament shared with staff." : qp.saved === "notified" ? "Tournament notification sent in-app." : qp.saved === "reviewed" ? "Review saved." : qp.saved === "archived" ? "Tournament archived." : "Tournament restored."}</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Participants" value={participants.length} hint="Joined students" icon="users" />
        <Stat label="Linked rooms" value={rooms.length} hint="Finished live games" icon="play" tone="purple" />
        <Stat label="Results" value={results.length} hint="Ranked players" icon="reports" tone="blue" />
        <Stat label="Leader" value={leader ? leader.name.split(" ")[0] : "—"} hint={leader ? `${leader.score} points` : "No result yet"} icon="trophy" tone="green" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Leaderboard" subtitle={results.length ? "Summed from linked finished rooms" : "Finish and link a room to build results"} />
            {results.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Rank</th><th>Player</th><th className="num">Points</th><th className="num">Rooms</th></tr></thead>
                  <tbody>
                    {results.map((result, index) => (
                      <tr key={result.user_id}>
                        <td><Badge tone={index === 0 ? "amber" : "default"}>{index + 1}</Badge></td>
                        <td><strong>{result.name}</strong></td>
                        <td className="num">{result.score}</td>
                        <td className="num">{result.rooms}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon="trophy" title="No tournament results" message="The host links finished live rooms, then marks the tournament finished." />}
          </Card>

          <Card>
            <CardHeader title="Participants" subtitle={`${participants.length} joined`} />
            {participants.length ? (
              <div className="list">
                {participants.map((participant) => (
                  <div key={participant.id} className="list-item">
                    <div className="list-icon"><Icon name="user" /></div>
                    <div style={{ flex: 1 }}><div className="title">{participant.name}</div><div className="sub">{meta.participants?.includes(participant.id) ? "Joined" : "Participant"}</div></div>
                  </div>
                ))}
              </div>
            ) : <div className="card-body small muted">No students have joined yet.</div>}
          </Card>

          <Card>
            <CardHeader title="Linked rooms" subtitle="Only finished rooms for this quiz can be linked." />
            {rooms.length ? rooms.map((room) => (
              <div key={room.id} className="list-item">
                <div className="list-icon"><Icon name="play" /></div>
                <div style={{ flex: 1 }}><div className="title">Room {room.code}</div><div className="sub">{room.status} · {formatDateTime(room.created_at)}</div></div>
                <Link href={`/play/room/${room.code}`} className="btn btn-sm">Open</Link>
              </div>
            )) : <div className="card-body small muted">No finished rooms linked yet.</div>}
            {manager && availableRooms.length ? (
              <form action={linkTournamentRoomAction} className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end", borderTop: "1px solid var(--line)" }}>
                <input type="hidden" name="tournament_id" value={row.id} />
                <Field label="Finished room" htmlFor="tourney-room"><select id="tourney-room" name="room_id" required defaultValue=""><option value="" disabled>Choose a room</option>{availableRooms.map((room) => <option key={room.id} value={room.id}>{room.code} · {formatDateTime(room.created_at)}</option>)}</select></Field>
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="link" /> Link room</button>
              </form>
            ) : null}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Tournament details" />
            <div className="card-body stack-sm">
              <p className="small" style={{ margin: 0 }}>{row.body || "Classroom competition."}</p>
              <div className="row-between small"><span>Host</span><strong>{manager ? "You" : "School staff"}</strong></div>
              <div className="row-between small"><span>Quiz</span><span>{quiz?.title || "—"}</span></div>
              <div className="row-between small"><span>Questions</span><span>{quiz?.question_count || 0}</span></div>
              <div className="row-between small"><span>Starts</span><span>{meta.starts_at ? formatDateTime(meta.starts_at) : "Not set"}</span></div>
              <div className="row-between small"><span>Audience</span><span>{meta.class_id ? "One class" : "Whole school"}</span></div>
            </div>
          </Card>

          {user.role === "student" && row.status === "open" && !joined ? (
            <Card>
              <CardHeader title="Join tournament" subtitle="Join before the host starts the competition." />
              <form action={joinTournamentAction}><input type="hidden" name="tournament_id" value={row.id} /><div className="card-body"><button className="btn btn-primary btn-block" type="submit"><Icon name="plus" /> Join tournament</button></div></form>
            </Card>
          ) : null}

          {manager ? (
            <Card>
              <CardHeader title="Edit tournament" subtitle="Changes keep joined students and linked rooms." />
              <form action={updateTournamentAction}>
                <input type="hidden" name="tournament_id" value={row.id} />
                <div className="card-body stack-sm">
                  <Field label="Title" htmlFor="tourney-title" required><input id="tourney-title" name="title" defaultValue={row.title} required maxLength={160} /></Field>
                  <div className="form-grid">
                    <Field label="Format" htmlFor="tourney-format"><select id="tourney-format" name="format" defaultValue={meta.format || "individual"}><option value="individual">Individual</option><option value="team">Team</option></select></Field>
                    <Field label="Rounds" htmlFor="tourney-rounds"><input id="tourney-rounds" name="rounds" type="number" min={1} max={10} defaultValue={meta.rounds || 3} /></Field>
                  </div>
                  <Field label="Starts at" htmlFor="tourney-starts"><input id="tourney-starts" name="starts_at" type="datetime-local" defaultValue={meta.starts_at ? String(meta.starts_at).slice(0, 16) : ""} /></Field>
                  <Field label="Description" htmlFor="tourney-body"><textarea id="tourney-body" name="description" rows={2} defaultValue={row.body || ""} maxLength={3000} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save tournament</button>
                </div>
              </form>
              <div className="card-body stack-sm" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={sharePlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="app" value="game_tournament" />
                  <input type="hidden" name="item_id" value={row.id} />
                  <Field label="Share with" htmlFor="tourney-share"><select id="tourney-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{staffRows.map((staff) => <option key={staff.id} value={staff.id}>{staff.name}</option>)}</select></Field>
                  <input name="note" placeholder="Optional note" aria-label="Share note" style={{ maxWidth: 150 }} />
                  <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                </form>
                <form action={notifyPlayItemAction}><input type="hidden" name="app" value="game_tournament" /><input type="hidden" name="item_id" value={row.id} /><button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify {meta.class_id ? "class" : "school"}</button></form>
                <form action={reviewPlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                  <input type="hidden" name="app" value="game_tournament" />
                  <input type="hidden" name="item_id" value={row.id} />
                  <input name="review_note" defaultValue={management.review_note || ""} placeholder="Review note" aria-label="Review note" required style={{ flex: "1 1 160px" }} />
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                </form>
                {row.status === "archived" ? <form action={restorePlayItemAction}><input type="hidden" name="app" value="game_tournament" /><input type="hidden" name="item_id" value={row.id} /><button className="btn btn-sm" type="submit">Restore tournament</button></form> : <form action={archivePlayItemAction}><input type="hidden" name="app" value="game_tournament" /><input type="hidden" name="item_id" value={row.id} /><button className="btn btn-sm" type="submit">Archive tournament</button></form>}
                {history.length ? history.map((entry, index) => <div key={`${entry.action}-${index}`} className="row-between small" style={{ padding: "3px 0" }}><span>{entry.action}</span><span className="muted">{entry.actor_name || "Staff"} · {formatDateTime(entry.created_at)}</span></div>) : <p className="small muted" style={{ margin: 0 }}>No history yet.</p>}
              </div>
            </Card>
          ) : null}

          {manager ? (
            <Card>
              <CardHeader title="Host controls" />
              <div className="card-body stack-sm">
                {["open", "active", "finished"].map((status) => (
                  <form action={setTournamentStatusAction} key={status}>
                    <input type="hidden" name="tournament_id" value={row.id} />
                    <input type="hidden" name="status" value={status} />
                    <button className={`btn btn-sm ${row.status === status ? "btn-primary" : ""}`} type="submit" disabled={row.status === status}>
                      {status === "open" ? "Reopen" : status === "active" ? "Start tournament" : "Finish and rank"}
                    </button>
                  </form>
                ))}
                <form action={deleteTournamentAction}><input type="hidden" name="tournament_id" value={row.id} /><button className="btn btn-sm btn-danger" type="submit">Delete tournament</button></form>
                <p className="hint">Start adds the competition to the class. Finish computes results from every linked finished room.</p>
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Audience" />
            <div className="card-body small muted">
              {participantMap.size ? `${participantMap.size} joined participant${participantMap.size === 1 ? "" : "s"}.` : "No participants yet."} Results are visible to the class. Only the host or an administrator can change the tournament.
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
