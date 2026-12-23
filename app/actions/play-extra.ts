"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass, notifySchool } from "@/lib/notify";
import {
  accessibilityFrom,
  clampNumber,
  clean,
  parseGameMeta,
  TOURNAMENT_FORMATS,
  type GameAccessibility,
  type PuzzleMeta,
  type TournamentMeta,
} from "@/lib/games";

const APPS = ["game_config", "game_puzzle", "game_tournament", "game_library"] as const;
type PlayApp = (typeof APPS)[number];

type ExtraMeta = {
  shared_with?: string[];
  review_note?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  notified_at?: string;
  previous_status?: string;
};

type PlayRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};

function auditPrefix(app: PlayApp): string {
  if (app === "game_config") return "game.config";
  if (app === "game_puzzle") return "game.puzzle";
  if (app === "game_tournament") return "game.tournament";
  return "game.library";
}

function labelFor(app: PlayApp): string {
  if (app === "game_config") return "game";
  if (app === "game_puzzle") return "puzzle";
  if (app === "game_tournament") return "tournament";
  return "game library";
}

function pathFor(app: PlayApp, id: string): string {
  if (app === "game_config") return `/play/games/${id}`;
  if (app === "game_puzzle") return `/play/puzzles/${id}`;
  if (app === "game_tournament") return `/play/tournaments/${id}`;
  return `/play/libraries?library=${id}`;
}

function parseExtra(raw: string | null): ExtraMeta {
  try {
    return JSON.parse(raw || "{}") as ExtraMeta;
  } catch {
    return {};
  }
}

async function staffUser(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can manage game content.");
  return user as SessionUser & { school_id: string };
}

async function loadManaged(app: PlayApp, id: string, user: SessionUser & { school_id: string }): Promise<PlayRow> {
  const row = await one<PlayRow>("SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", id, app, user.school_id);
  if (!row) throw new Error(`This ${labelFor(app)} was not found in your school.`);
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error(`Only the owner or a school administrator can manage this ${labelFor(app)}.`);
  return row;
}

async function activeStaff(user: SessionUser & { school_id: string }, targetId: string) {
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin')",
    targetId, user.school_id
  );
  if (!target || target.id === user.id) throw new Error("Choose another active staff member.");
  return target;
}

async function updateMeta(row: PlayRow, meta: Record<string, unknown>, status?: string) {
  await run(
    "UPDATE records SET meta = ?, status = COALESCE(?, status), updated_at = ? WHERE id = ?",
    JSON.stringify(meta), status || null, now(), row.id
  );
}

/* ------------------------------------------------------------------ sharing */

export async function sharePlayItemAction(formData: FormData) {
  const user = await staffUser();
  const app = clean(formData.get("app"), 30) as PlayApp;
  if (!APPS.includes(app)) throw new Error("Unknown game item.");
  const row = await loadManaged(app, clean(formData.get("item_id"), 80), user);
  const target = await activeStaff(user, clean(formData.get("target_user_id"), 80));
  const note = clean(formData.get("note"), 500);
  const extra = parseExtra(row.meta);
  const shared = [...new Set([...(extra.shared_with || []), target.id])];
  await updateMeta(row, { ...(JSON.parse(row.meta || "{}") as Record<string, unknown>), shared_with: shared, share_note: note });
  await logAudit(user.id, row.school_id, `${auditPrefix(app)}.share`, row.id, { target: target.id, note });
  await notify([target.id], {
    category: "games",
    title: `Shared ${labelFor(app)}: ${row.title}`,
    body: note || `${user.name} shared a ${labelFor(app)} with you.`,
    link: pathFor(app, row.id),
  });
  revalidatePath(app === "game_library" ? "/play/libraries" : pathFor(app, row.id));
  redirect(`${pathFor(app, row.id)}${app === "game_library" ? "&" : "?"}saved=shared`);
}

export async function notifyPlayItemAction(formData: FormData) {
  const user = await staffUser();
  const app = clean(formData.get("app"), 30) as PlayApp;
  if (!APPS.includes(app)) throw new Error("Unknown game item.");
  const row = await loadManaged(app, clean(formData.get("item_id"), 80), user);
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  const meta = parseGameMeta<{ class_id?: string | null }>(row.meta, {});
  const link = pathFor(app, row.id);
  const body = clean(formData.get("body"), 500) || `Open the ${labelFor(app)} in Play.`;
  if (meta.class_id) {
    if (!(await canAccessClass(user, meta.class_id))) throw new Error("You cannot notify that class.");
    await notifyClass(meta.class_id, { category: "games", title: `New in Play: ${row.title}`, body, link }, user.id);
  } else {
    await notifySchool(user.school_id, { category: "games", title: `New in Play: ${row.title}`, body, link }, user.id);
  }
  const extra = parseExtra(row.meta);
  await updateMeta(row, { ...base, ...extra, notified_at: now() });
  await logAudit(user.id, row.school_id, `${auditPrefix(app)}.notify`, row.id, { audience: meta.class_id || "school" });
  redirect(`${pathFor(app, row.id)}${app === "game_library" ? "&" : "?"}saved=notified`);
}

export async function reviewPlayItemAction(formData: FormData) {
  const user = await staffUser();
  const app = clean(formData.get("app"), 30) as PlayApp;
  if (!APPS.includes(app)) throw new Error("Unknown game item.");
  const row = await loadManaged(app, clean(formData.get("item_id"), 80), user);
  const note = clean(formData.get("review_note"), 1000);
  if (!note) throw new Error("Add a review note.");
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  const extra = parseExtra(row.meta);
  await updateMeta(row, { ...base, ...extra, review_note: note, reviewed_by: user.id, reviewed_at: now() });
  await logAudit(user.id, row.school_id, `${auditPrefix(app)}.review`, row.id, { note });
  revalidatePath(pathFor(app, row.id));
  redirect(`${pathFor(app, row.id)}${app === "game_library" ? "&" : "?"}saved=reviewed`);
}

export async function archivePlayItemAction(formData: FormData) {
  const user = await staffUser();
  const app = clean(formData.get("app"), 30) as PlayApp;
  if (!APPS.includes(app)) throw new Error("Unknown game item.");
  const row = await loadManaged(app, clean(formData.get("item_id"), 80), user);
  if (row.status === "archived") return;
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  await updateMeta(row, { ...base, ...parseExtra(row.meta), previous_status: row.status }, "archived");
  await logAudit(user.id, row.school_id, `${auditPrefix(app)}.archive`, row.id, { previous: row.status });
  revalidatePath(pathFor(app, row.id));
  redirect(`${pathFor(app, row.id)}${app === "game_library" ? "&" : "?"}saved=archived`);
}

export async function restorePlayItemAction(formData: FormData) {
  const user = await staffUser();
  const app = clean(formData.get("app"), 30) as PlayApp;
  if (!APPS.includes(app)) throw new Error("Unknown game item.");
  const row = await loadManaged(app, clean(formData.get("item_id"), 80), user);
  if (row.status !== "archived") return;
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  const extra = parseExtra(row.meta);
  const previous = extra.previous_status === "published" ? "published" : extra.previous_status === "open" ? "open" : "draft";
  await updateMeta(row, { ...base, ...extra, previous_status: undefined }, previous);
  await logAudit(user.id, row.school_id, `${auditPrefix(app)}.restore`, row.id, { status: previous });
  revalidatePath(pathFor(app, row.id));
  redirect(`${pathFor(app, row.id)}${app === "game_library" ? "&" : "?"}saved=restored`);
}

/* ------------------------------------------------------------------ puzzle */

export async function updatePuzzleAction(formData: FormData) {
  const user = await staffUser();
  const row = await loadManaged("game_puzzle", clean(formData.get("puzzle_id"), 80), user);
  const meta = parseGameMeta<PuzzleMeta>(row.meta, {});
  const title = clean(formData.get("title"), 160) || row.title;
  const subject = clean(formData.get("subject"), 80) || meta.subject || "General";
  const description = clean(formData.get("description"), 3000);
  const timeLimit = clampNumber(formData.get("time_limit_sec"), 60, 900, meta.time_limit_sec || 240);
  const classId = clean(formData.get("class_id"), 80) || null;
  if (classId && !(await canAccessClass(user, classId))) throw new Error("Class access denied.");
  const accessibility: GameAccessibility = accessibilityFrom(formData);
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  await run(
    "UPDATE records SET title = ?, body = ?, meta = ?, visibility = ?, updated_at = ? WHERE id = ?",
    title, description || row.body, JSON.stringify({ ...base, ...meta, subject, class_id: classId, time_limit_sec: timeLimit, accessibility, version: (meta.version || 1) + 1 }), classId ? "class" : "school", now(), row.id
  );
  await logAudit(user.id, row.school_id, "game.puzzle.update", row.id, { subject, timeLimit, classId });
  revalidatePath(`/play/puzzles/${row.id}`);
  redirect(`/play/puzzles/${row.id}?saved=edited`);
}

/* -------------------------------------------------------------- tournament */

export async function updateTournamentAction(formData: FormData) {
  const user = await staffUser();
  const row = await loadManaged("game_tournament", clean(formData.get("tournament_id"), 80), user);
  const meta = parseGameMeta<TournamentMeta>(row.meta, {});
  const title = clean(formData.get("title"), 160) || row.title;
  const format = TOURNAMENT_FORMATS.includes(String(formData.get("format")) as (typeof TOURNAMENT_FORMATS)[number])
    ? (String(formData.get("format")) as (typeof TOURNAMENT_FORMATS)[number]) : meta.format || "individual";
  const rounds = clampNumber(formData.get("rounds"), 1, 10, meta.rounds || 3);
  const startsAt = clean(formData.get("starts_at"), 40) || undefined;
  const description = clean(formData.get("description"), 3000);
  const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
  await run(
    "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?",
    title, description || row.body, JSON.stringify({ ...base, ...meta, format, rounds, starts_at: startsAt }), now(), row.id
  );
  await logAudit(user.id, row.school_id, "game.tournament.update", row.id, { format, rounds, startsAt });
  revalidatePath(`/play/tournaments/${row.id}`);
  redirect(`/play/tournaments/${row.id}?saved=edited`);
}

/* ---------------------------------------------------------------- libraries */

export async function saveGameLibraryAction(formData: FormData) {
  const user = await staffUser();
  const id = clean(formData.get("library_id"), 80);
  const title = clean(formData.get("title"), 160);
  const subject = clean(formData.get("subject"), 80) || "General";
  const gradeBand = clean(formData.get("grade_band"), 40);
  const description = clean(formData.get("description"), 3000);
  const gameIds = formData.getAll("game_ids").map((value) => clean(value, 80)).filter(Boolean).slice(0, 60);
  if (!title) redirect("/play/libraries?error=Add+a+library+title");
  if (!gameIds.length) redirect("/play/libraries?error=Choose+at+least+one+game");
  if (gameIds.length) {
    const owned = await all<{ id: string }>(
      `SELECT id FROM records WHERE app = 'game_config' AND school_id = ? AND id IN (${gameIds.map(() => "?").join(",")})`,
      user.school_id, ...gameIds
    );
    if (owned.length !== gameIds.length) throw new Error("One or more games are not in your school.");
  }
  const status = clean(formData.get("status"), 20) === "published" ? "published" : "draft";
  const meta = {
    subject, grade_band: gradeBand, game_ids: gameIds, created_by: user.id,
    version: 1, shared_with: [], review_note: null, notified_at: null,
  };
  if (id) {
    const row = await loadManaged("game_library", id, user);
    const base = JSON.parse(row.meta || "{}") as Record<string, unknown>;
    const extra = parseExtra(row.meta);
    await run(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?",
      title, subject, description || null, status, JSON.stringify({ ...base, ...meta, ...extra, version: Number((base as { version?: number }).version || 1) + 1 }), now(), row.id
    );
    await logAudit(user.id, row.school_id, "game.library.update", row.id, { subject, games: gameIds.length, status });
    revalidatePath("/play/libraries");
    redirect(`/play/libraries?library=${row.id}&saved=edited`);
  }
  const newId = uid("glib_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, user.school_id, "game_library", user.id, title, subject, description || null, status, "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, user.school_id, "game.library.create", newId, { subject, games: gameIds.length, status });
  revalidatePath("/play/libraries");
  redirect(`/play/libraries?library=${newId}&saved=created`);
}
