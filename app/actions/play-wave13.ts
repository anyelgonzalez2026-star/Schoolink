"use server";

import { checkbox, cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid, audit } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { PLAY_AUDIENCES, PLAY_MODES, kindByKey, parsePlayMeta } from "@/lib/play-wave13";

type Row = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

const clean = (value: unknown, max = 2000) => cleanText(value, max);

const bool = checkbox;

function staffUser(user: SessionUser): string {
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can manage game content.");
  return user.school_id;
}

function back(kind: string, params: Record<string, string> = {}): never {
  const search = new URLSearchParams({ tab: kind, ...params });
  redirect(`/play/workspace?${search.toString()}`);
}

async function loadRecord(user: SessionUser, id: string): Promise<{ row: Row; kind: ReturnType<typeof kindByKey> }> {
  const schoolId = staffUser(user);
  const row = await one<Row>("SELECT * FROM records WHERE id = ? AND school_id = ?", id, schoolId);
  if (!row) throw new Error("Record not found in your school.");
  const kind = kindByKey(parsePlayMeta(row.meta).kind);
  if (!kind || kind.app !== row.app) throw new Error("Record not found in this workspace.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the owner or a school administrator can change this record.");
  }
  return { row, kind };
}

async function recipients(user: SessionUser, raw: unknown): Promise<{ id: string; name: string }[]> {
  const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(",");
  const ids = list.map((id) => id.trim()).filter((id) => /^[A-Za-z0-9_-]{2,80}$/.test(id));
  if (!ids.length) return [];
  const marks = ids.map(() => "?").join(",");
  const roles = STAFF_ROLES.map(() => "?").join(",");
  return all<{ id: string; name: string }>(
    `SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id IN (${marks}) AND role IN (${roles})`,
    user.school_id, ...ids, ...STAFF_ROLES
  );
}

async function writeMeta(row: Row, meta: Record<string, unknown>, extra: Partial<Row> = {}) {
  await run(
    "UPDATE records SET meta = ?, title = ?, body = ?, updated_at = ? WHERE id = ?",
    JSON.stringify(meta), extra.title ?? row.title, extra.body ?? row.body, now(), row.id
  );
}

export async function createPlayRecord(formData: FormData) {
  const user = await requireUser();
  const schoolId = staffUser(user);
  const kind = kindByKey(clean(formData.get("kind"), 30));
  if (!kind || !kind.verbs.includes("create")) throw new Error("This game record type cannot be created.");
  const title = clean(formData.get("title"), 160);
  if (title.length < 2) back(kind.kind, { error: "Enter a title." });
  const body = clean(formData.get("body"), 4000);
  const mode = PLAY_MODES.includes(clean(formData.get("mode"), 20) as typeof PLAY_MODES[number]) ? clean(formData.get("mode"), 20) : "solo";
  const audience = PLAY_AUDIENCES.includes(clean(formData.get("audience"), 20) as typeof PLAY_AUDIENCES[number]) ? clean(formData.get("audience"), 20) : "staff";
  const grade = clean(formData.get("grade"), 40);
  const id = uid("play_");
  const meta = { kind: kind.kind, mode, audience, grade, pinned: false, labels: [], shared_with: [] };
  await run(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    id, schoolId, kind.app, user.id, title, kind.label, body, "active", audience, JSON.stringify(meta), now(), now()
  );
  await audit(user.id, schoolId, `${kind.kind}.create`, id, { title });
  revalidatePath("/play/workspace");
  back(kind.kind, { ok: "Record created." });
}

export async function editPlayRecord(formData: FormData) {
  const user = await requireUser();
  const { row, kind } = await loadRecord(user, clean(formData.get("id"), 120));
  if (!kind || !kind.verbs.includes("edit")) throw new Error("This game record type cannot be edited.");
  const title = clean(formData.get("title"), 160);
  if (title.length < 2) back(kind.kind, { error: "Enter a title." });
  const meta = parsePlayMeta(row.meta);
  const body = clean(formData.get("body"), 4000);
  const mode = clean(formData.get("mode"), 20);
  const audience = clean(formData.get("audience"), 20);
  const grade = clean(formData.get("grade"), 40);
  await writeMeta(row, {
    ...meta,
    mode: (PLAY_MODES as readonly string[]).includes(mode) ? mode : meta.mode,
    audience: (PLAY_AUDIENCES as readonly string[]).includes(audience) ? audience : meta.audience,
    grade,
  }, { title, body });
  await audit(user.id, row.school_id, `${kind.kind}.edit`, row.id, { title });
  revalidatePath("/play/workspace");
  revalidatePath(`/play/workspace/${row.id}`);
  back(kind.kind, { ok: "Record saved." });
}

export async function organizePlayRecord(formData: FormData) {
  const user = await requireUser();
  const { row, kind } = await loadRecord(user, clean(formData.get("id"), 120));
  if (!kind || !kind.verbs.includes("organize")) throw new Error("This game record type cannot be organized.");
  const meta = parsePlayMeta(row.meta);
  const action = clean(formData.get("action"), 20);
  const labels = clean(formData.get("labels"), 200).split(",").map((label) => label.trim()).filter(Boolean).slice(0, 8);
  const pinned = action === "pin" ? true : action === "unpin" ? false : bool(formData.get("pinned"));
  const archived_at = action === "archive" ? now() : action === "restore" ? null : meta.archived_at ?? null;
  if (labels.length || formData.has("labels")) meta.labels = labels;
  meta.pinned = pinned;
  meta.archived_at = archived_at;
  await writeMeta(row, meta);
  await audit(user.id, row.school_id, `${kind.kind}.organize`, row.id, { pinned, labels, archived: !!archived_at });
  revalidatePath("/play/workspace");
  back(kind.kind, { ok: archived_at ? "Record archived." : "Record updated." });
}

export async function sharePlayRecord(formData: FormData) {
  const user = await requireUser();
  const { row, kind } = await loadRecord(user, clean(formData.get("id"), 120));
  if (!kind || !kind.verbs.includes("share")) throw new Error("This game record type cannot be shared.");
  const people = await recipients(user, formData.getAll("staff_csv"));
  if (!people.length) back(kind.kind, { error: "Choose at least one active staff member." });
  const meta = parsePlayMeta(row.meta);
  const ids = [...new Set([...(meta.shared_with || []), ...people.map((p) => p.id)])];
  meta.shared_with = ids;
  await writeMeta(row, meta);
  await audit(user.id, row.school_id, `${kind.kind}.share`, row.id, { with: ids });
  revalidatePath("/play/workspace");
  back(kind.kind, { ok: `Shared with ${people.length} staff member${people.length === 1 ? "" : "s"}.` });
}

export async function notifyPlayRecord(formData: FormData) {
  const user = await requireUser();
  const { row, kind } = await loadRecord(user, clean(formData.get("id"), 120));
  if (!kind || !kind.verbs.includes("notify")) throw new Error("This game record type cannot send notices.");
  const direct = await recipients(user, formData.getAll("staff_csv"));
  const people = direct.length ? direct : (await recipients(user, parsePlayMeta(row.meta).shared_with?.join(",") || "")).filter((p) => p.id !== user.id);
  if (!people.length) back(kind.kind, { error: "Share the record or name a staff member first." });
  await notify(people.map((p) => p.id), {
    category: "games",
    title: `Game update: ${row.title}`,
    body: `${user.name} sent an update for ${kind.label.toLowerCase()}.`,
    link: `/play/workspace/${row.id}`,
  });
  const meta = parsePlayMeta(row.meta);
  meta.notified_at = now();
  await writeMeta(row, meta);
  await audit(user.id, row.school_id, `${kind.kind}.notify`, row.id, { to: people.map((p) => p.id) });
  revalidatePath("/play/workspace");
  back(kind.kind, { ok: `Notified ${people.length} staff member${people.length === 1 ? "" : "s"}.` });
}

export async function reviewPlayRecord(formData: FormData) {
  const user = await requireUser();
  const schoolId = staffUser(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can review game content.");
  const { row, kind } = await loadRecord(user, clean(formData.get("id"), 120));
  if (!kind || !kind.verbs.includes("review")) throw new Error("This game record type cannot be reviewed.");
  const decision = clean(formData.get("decision"), 30);
  if (!["approved", "changes_requested", "rejected"].includes(decision)) back(kind.kind, { error: "Choose a review decision." });
  const note = clean(formData.get("note"), 1000);
  const meta = parsePlayMeta(row.meta);
  meta.review = { status: decision, note, by: user.id, at: now() };
  await writeMeta(row, meta);
  await audit(user.id, schoolId, `${kind.kind}.review`, row.id, { decision, note });
  await notify([row.owner_id], {
    category: "games",
    title: `Game review ${decision === "approved" ? "approved" : decision === "rejected" ? "rejected" : "needs work"}: ${row.title}`,
    body: note || "See the record for details.",
    link: `/play/workspace/${row.id}`,
  });
  revalidatePath("/play/workspace");
  back(kind.kind, { ok: "Review saved." });
}
