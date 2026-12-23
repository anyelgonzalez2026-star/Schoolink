import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { classesFor } from "@/lib/queries";

export const runtime = "nodejs";

type Room = { code: string; quiz_title: string; host_name: string; class_name: string | null; status: string; players: number; answers: number; correct: number; average: number; created_at: string };
type Config = { title: string; status: string; attempts: number; average: number; created_at: string };
type Tournament = { title: string; status: string; meta: string | null; created_at: string };

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin" || !isStaff(user)) {
    return NextResponse.json({ error: "A staff school account is required." }, { status: 403 });
  }
  const type = new URL(request.url).searchParams.get("type") || "rooms";
  if (!["rooms", "challenges", "puzzles", "tournaments"].includes(type)) {
    return NextResponse.json({ error: "Unknown report type." }, { status: 400 });
  }
  const admin = isSchoolAdmin(user);
  const classIds = (await classesFor(user)).filter((cls) => cls.my_role === "teacher" || admin).map((cls) => cls.id);
  const classClause = admin ? "" : classIds.length ? `AND (q.class_id IS NULL OR q.class_id IN (${classIds.map(() => "?").join(",")}))` : "AND q.class_id IS NULL";
  let header: string[] = [];
  let rows: unknown[][] = [];

  if (type === "rooms") {
    const data = await all<Room>(
      `SELECT r.code, q.title AS quiz_title, u.name AS host_name, c.name AS class_name, r.status, r.created_at,
         (SELECT COUNT(*)::int FROM play_players p WHERE p.room_id = r.id) AS players,
         (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id) AS answers,
         (SELECT COUNT(*)::int FROM play_answers a WHERE a.room_id = r.id AND a.correct = 1) AS correct,
         (SELECT COALESCE(AVG(p.score),0) FROM play_players p WHERE p.room_id = r.id) AS average
       FROM play_rooms r JOIN quizzes q ON q.id = r.quiz_id JOIN users u ON u.id = r.host_id LEFT JOIN classes c ON c.id = q.class_id
       WHERE q.school_id = ? ${classClause} ORDER BY r.created_at DESC LIMIT 1000`,
      user.school_id, ...(admin ? [] : classIds)
    );
    header = ["Room", "Quiz", "Host", "Class", "Status", "Players", "Answers", "Correct", "Average", "Created"];
    rows = data.map((row) => [row.code, row.quiz_title, row.host_name, row.class_name || "", row.status, row.players, row.answers, row.correct, Math.round(Number(row.average)), row.created_at]);
  } else if (type === "challenges" || type === "puzzles") {
    const app = type === "challenges" ? "game_config" : "game_puzzle";
    const configs = await all<Config & { meta: string | null }>(
      `SELECT r.title, r.status, r.meta, r.created_at,
         (SELECT COUNT(*)::int FROM record_responses x WHERE x.record_id = r.id) AS attempts,
         (SELECT COALESCE(AVG((x.data::jsonb ->> 'score')::numeric),0) FROM record_responses x WHERE x.record_id = r.id) AS average
       FROM records r WHERE r.app = ? AND r.school_id = ?
         ${admin ? "" : `AND (r.owner_id = ? OR (r.meta::jsonb ->> 'class_id') = ANY(ARRAY[${classIds.length ? classIds.map(() => "?").join(",") : "''"}]::text[]))`}
       ORDER BY r.created_at DESC LIMIT 1000`,
      app, user.school_id, ...(admin ? [] : [user.id, ...classIds])
    );
    header = ["Title", "Status", "Attempts", "Average", "Created"];
    rows = configs.map((row) => [row.title, row.status, row.attempts, Math.round(Number(row.average)), row.created_at]);
  } else {
    const tournaments = await all<Tournament>(
      `SELECT title, status, meta, created_at FROM records WHERE app = 'game_tournament' AND school_id = ?
       ${admin ? "" : `AND (owner_id = ? OR (meta::jsonb ->> 'class_id') = ANY(ARRAY[${classIds.length ? classIds.map(() => "?").join(",") : "''"}]::text[]))`}
       ORDER BY created_at DESC LIMIT 1000`,
      user.school_id, ...(admin ? [] : [user.id, ...classIds])
    );
    header = ["Title", "Status", "Participants", "Rounds", "Created"];
    rows = tournaments.map((row) => {
      let meta: { participants?: string[]; rounds?: number } = {};
      try { meta = JSON.parse(row.meta || "{}"); } catch {}
      return [row.title, row.status, meta.participants?.length || 0, meta.rounds || 1, row.created_at];
    });
  }

  const lines = [header.map(csv).join(","), ...rows.map((row) => row.map(csv).join(","))];
  await logAudit(user.id, user.school_id, "game.report.export", type, { rows: rows.length, schoolWide: admin });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-play-${type}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
