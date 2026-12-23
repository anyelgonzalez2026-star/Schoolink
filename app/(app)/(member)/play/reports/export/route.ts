import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";

function cell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

function response(body: string, filename: string) {
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) return new Response("Forbidden", { status: 403 });
  const type = (new URL(request.url).searchParams.get("type") || "rooms").slice(0, 20);
  const admin = isSchoolAdmin(user);
  const classes = await classesFor(user);
  const classIds = classes.map((c) => c.id);
  const classFilter = admin ? "" : classIds.length ? `AND (q.class_id IS NULL OR q.class_id IN (${classIds.map(() => "?").join(",")}))` : "AND q.class_id IS NULL";
  const args = admin ? [user.school_id] : [user.school_id, ...classIds];
  const stamp = new Date().toISOString().slice(0, 10);

  if (type === "rooms") {
    const rows = await all<{ code: string; quiz_title: string; host_name: string; status: string; players: number; answers: number; correct: number; average: number; created_at: string }>(
      `SELECT r.code, q.title AS quiz_title, u.name AS host_name, r.status,
        (SELECT COUNT(*)::int FROM play_players p WHERE p.room_id = r.id) AS players,
        (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id) AS answers,
        (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id AND a.correct = 1) AS correct,
        (SELECT COALESCE(AVG(p.score),0) FROM play_players p WHERE p.room_id = r.id) AS average,
        r.created_at
       FROM play_rooms r JOIN quizzes q ON q.id = r.quiz_id JOIN users u ON u.id = r.host_id
       WHERE q.school_id = ? ${classFilter} ORDER BY r.created_at DESC LIMIT 200`,
      ...args
    );
    const body: unknown[][] = [["Room", "Quiz", "Host", "Status", "Players", "Answers", "Correct", "Average score", "Created"]];
    for (const row of rows) body.push([row.code, row.quiz_title, row.host_name, row.status, row.players, row.answers, row.correct, Math.round(Number(row.average)), row.created_at]);
    return response(csv(body), `schoolink-game-rooms-${stamp}.csv`);
  }

  if (type === "challenges") {
    const rows = await all<{ title: string; status: string; meta: string | null; attempts: number; average: number }>(
      `SELECT r.title, r.status, r.meta,
        (SELECT COUNT(*)::int FROM record_responses x WHERE x.record_id = r.id) AS attempts,
        (SELECT COALESCE(AVG((x.data::jsonb ->> 'score')::numeric),0) FROM record_responses x WHERE x.record_id = r.id) AS average
       FROM records r WHERE r.app = 'game_config' AND r.school_id = ?
       ${admin ? "" : "AND (r.owner_id = ? OR (r.meta::jsonb ->> 'class_id') = ANY(ARRAY[" + classIds.map(() => "?").join(",") + "]::text[]))"}
       ORDER BY r.updated_at DESC LIMIT 200`,
      ...(admin ? [user.school_id] : [user.school_id, user.id, ...classIds])
    );
    const body: unknown[][] = [["Game", "Status", "Subject", "Mode", "Attempts", "Average score"]];
    for (const row of rows) {
      let meta: { subject?: string; mode?: string } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      body.push([row.title, row.status, meta.subject || "General", meta.mode || "individual", row.attempts, Math.round(Number(row.average))]);
    }
    return response(csv(body), `schoolink-game-challenges-${stamp}.csv`);
  }

  if (type === "puzzles") {
    const rows = await all<{ title: string; meta: string | null; attempts: number; average: number }>(
      `SELECT r.title, r.meta,
        (SELECT COUNT(*)::int FROM record_responses x WHERE x.record_id = r.id) AS attempts,
        (SELECT COALESCE(AVG((x.data::jsonb ->> 'score')::numeric),0) FROM record_responses x WHERE x.record_id = r.id) AS average
       FROM records r WHERE r.app = 'game_puzzle' AND r.school_id = ? ORDER BY r.created_at DESC LIMIT 200`,
      user.school_id
    );
    const body: unknown[][] = [["Puzzle", "Subject", "Pairs", "Attempts", "Average score"]];
    for (const row of rows) {
      let meta: { subject?: string; pairs?: unknown[] } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      body.push([row.title, meta.subject || "General", Array.isArray(meta.pairs) ? meta.pairs.length : 0, row.attempts, Math.round(Number(row.average))]);
    }
    return response(csv(body), `schoolink-game-puzzles-${stamp}.csv`);
  }

  if (type === "tournaments") {
    const rows = await all<{ title: string; status: string; body: string | null; meta: string | null; created_at: string }>(
      "SELECT title, status, body, meta, created_at FROM records WHERE app = 'game_tournament' AND school_id = ? ORDER BY created_at DESC LIMIT 200",
      user.school_id
    );
    const body: unknown[][] = [["Tournament", "Status", "Format", "Rounds", "Participants", "Linked rooms", "Results", "Created"]];
    for (const row of rows) {
      let meta: { format?: string; rounds?: number; participants?: unknown[]; room_ids?: unknown[]; results?: unknown[] } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      body.push([row.title, row.status, meta.format || "individual", meta.rounds || 0, meta.participants?.length || 0, meta.room_ids?.length || 0, meta.results?.length || 0, row.created_at]);
    }
    return response(csv(body), `schoolink-game-tournaments-${stamp}.csv`);
  }

  if (type === "moderation") {
    if (!admin) return new Response("Forbidden", { status: 403 });
    const rows = await all<{ title: string; body: string | null; status: string; meta: string | null; created_at: string; reporter: string }>(
      `SELECT r.title, r.body, r.status, r.meta, r.created_at, u.name AS reporter FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'game_moderation' AND r.school_id = ? ORDER BY r.created_at DESC LIMIT 200`,
      user.school_id
    );
    const body: unknown[][] = [["Report", "Target", "Reporter", "Status", "Reason", "Created"]];
    for (const row of rows) {
      let meta: { target_title?: string } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      body.push([row.title, meta.target_title || "", row.reporter, row.status, row.body || "", row.created_at]);
    }
    return response(csv(body), `schoolink-game-moderation-${stamp}.csv`);
  }

  return new Response("Unknown export type", { status: 400 });
}
