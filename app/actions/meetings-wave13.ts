"use server";

import { cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { labelsFrom, meetingPath, parseMeetingMeta, topicByKey } from "@/lib/meetings-wave13";

type MeetingRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};

const STAFF_ROLES = ["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"];

const clean = (value: unknown, max = 2000) => cleanText(value, max);

function fail(key: string, message: string): never {
  redirect(meetingPath(key, { error: message }));
}

function staffSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (!isStaff(user)) redirect("/dashboard");
  return user.school_id;
}

async function recordFor(user: SessionUser, key: string, id: string, mode: "view" | "manage") {
  const topic = topicByKey(key);
  if (!topic) throw new Error("Unknown meeting workspace topic.");
  const schoolId = staffSchool(user);
  const record = await one<MeetingRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, topic.app, schoolId
  );
  if (!record) throw new Error("Record not found in your school.");
  const meta = parseMeetingMeta(record.meta);
  if (mode === "manage" && record.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the owner or a school administrator can change this record.");
  }
  return { topic, schoolId, record, meta };
}

function auditAction(key: string, verb: string): string {
  return `meeting.${key}.${verb}`;
}

export async function saveMeetingRecordAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  const key = clean(formData.get("topic"), 30);
  const topic = topicByKey(key);
  if (!topic) fail("scheduling", "Choose a valid workspace section.");
  const schoolId = staffSchool(user);
  const recordId = clean(formData.get("record_id"), 80);
  const title = clean(formData.get("title"), 180);
  const subtitle = clean(formData.get("subtitle"), 180);
  const body = clean(formData.get("body"), 4000);
  const scheduledFor = clean(formData.get("scheduled_for"), 40);
  const duration = Math.max(0, Math.min(600, Number(formData.get("duration_min") || 0)));
  const providerState = clean(formData.get("provider_state"), 60) || "in-app room only";
  if (!title) fail(key, "Add a title.");
  if (!body) fail(key, "Add the meeting notes or rules.");

  const stamp = now();
  if (recordId) {
    let ctx: Awaited<ReturnType<typeof recordFor>>;
    try {
      ctx = await recordFor(user, key, recordId, "manage");
    } catch (error) {
      fail(key, error instanceof Error ? error.message : "Record not found.");
    }
    const meta = {
      ...ctx.meta,
      scheduled_for: scheduledFor,
      duration_min: duration,
      provider_state: providerState,
      updated_by: user.id,
      updated_at: stamp,
    };
    await batch([
      {
        sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
        params: [title, subtitle, body, JSON.stringify(meta), stamp, recordId, schoolId],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), schoolId, user.id, auditAction(key, "update"), recordId, JSON.stringify({ topic: key }), stamp],
      },
    ]);
    revalidatePath("/meetings/workspace");
    redirect(meetingPath(key, { record: recordId, saved: "updated" }));
  }

  const id = uid("mtg_");
  const meta = {
    pinned: false,
    labels: [],
    shared_with: [],
    review: null,
    created_by: user.id,
    updated_by: user.id,
    scheduled_for: scheduledFor,
    duration_min: duration,
    provider_state: providerState,
    created_at: stamp,
    updated_at: stamp,
  };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, topic.app, user.id, title, subtitle, body, "active", "school", JSON.stringify(meta), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, auditAction(key, "create"), id, JSON.stringify({ topic: key }), stamp],
    },
  ]);
  revalidatePath("/meetings/workspace");
  redirect(meetingPath(key, { record: id, saved: "created" }));
}

export async function organizeMeetingRecordAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  const key = clean(formData.get("topic"), 30);
  const recordId = clean(formData.get("record_id"), 80);
  let ctx: Awaited<ReturnType<typeof recordFor>>;
  try {
    ctx = await recordFor(user, key, recordId, "manage");
  } catch (error) {
    fail(key || "scheduling", error instanceof Error ? error.message : "Record not found.");
  }
  const pinned = formData.get("pinned") === "on";
  const labels = labelsFrom(formData.get("labels"));
  const archived = formData.get("archived") === "on";
  const meta = { ...ctx.meta, pinned, labels, archived, updated_by: user.id, updated_at: now() };
  await batch([
    {
      sql: "UPDATE records SET meta = ?, status = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(meta), archived ? "archived" : "active", now(), recordId, ctx.schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), ctx.schoolId, user.id, auditAction(key, "organize"), recordId, JSON.stringify({ pinned, labels, archived }), now()],
    },
  ]);
  revalidatePath("/meetings/workspace");
  redirect(meetingPath(key, { record: recordId, saved: "organized" }));
}

export async function shareMeetingRecordAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  const key = clean(formData.get("topic"), 30);
  const recordId = clean(formData.get("record_id"), 80);
  let ctx: Awaited<ReturnType<typeof recordFor>>;
  try {
    ctx = await recordFor(user, key, recordId, "manage");
  } catch (error) {
    fail(key || "scheduling", error instanceof Error ? error.message : "Record not found.");
  }
  const requested = formData.getAll("share_ids").map((value) => clean(value, 80)).filter((id) => /^[A-Za-z0-9_-]{2,80}$/.test(id));
  let recipients: string[] = [];
  if (requested.length) {
    const marks = requested.map(() => "?").join(",");
    const roleMarks = STAFF_ROLES.map(() => "?").join(",");
    const rows = await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${marks}) AND role IN (${roleMarks})`,
      ctx.schoolId, ...requested, ...STAFF_ROLES
    );
    recipients = rows.map((row) => row.id);
  }
  if (!recipients.length) fail(key, "Choose at least one active colleague in your school.");
  const meta = { ...ctx.meta, shared_with: recipients, updated_by: user.id, updated_at: now() };
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(meta), now(), recordId, ctx.schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), ctx.schoolId, user.id, auditAction(key, "share"), recordId, JSON.stringify({ shared_with: recipients }), now()],
    },
  ]);
  revalidatePath("/meetings/workspace");
  redirect(meetingPath(key, { record: recordId, saved: "shared" }));
}

export async function notifyMeetingRecordAction(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/dashboard");
  const key = clean(formData.get("topic"), 30);
  const recordId = clean(formData.get("record_id"), 80);
  let ctx: Awaited<ReturnType<typeof recordFor>>;
  try {
    ctx = await recordFor(user, key, recordId, "manage");
  } catch (error) {
    fail(key || "scheduling", error instanceof Error ? error.message : "Record not found.");
  }
  const recipients = (ctx.meta.shared_with || []).filter(Boolean);
  if (!recipients.length) fail(key, "Share the record with a colleague before you notify.");
  const message = clean(formData.get("message"), 400) || `Updated: ${ctx.record.title}`;
  await notify(recipients, {
    category: "meetings",
    title: `Meeting update: ${ctx.record.title}`.slice(0, 180),
    body: message,
    link: meetingPath(key, { record: recordId }),
    priority: "normal",
  });
  await run(
    "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("log_"), ctx.schoolId, user.id, auditAction(key, "notify"), recordId, JSON.stringify({ recipients }), now()
  );
  revalidatePath("/meetings/workspace");
  redirect(meetingPath(key, { record: recordId, saved: "notified" }));
}

export async function reviewMeetingRecordAction(formData: FormData) {
  const user = await requireUser();
  if (!isSchoolAdmin(user)) redirect("/dashboard");
  const key = clean(formData.get("topic"), 30);
  const recordId = clean(formData.get("record_id"), 80);
  let ctx: Awaited<ReturnType<typeof recordFor>>;
  try {
    ctx = await recordFor(user, key, recordId, "manage");
  } catch (error) {
    fail(key || "scheduling", error instanceof Error ? error.message : "Record not found.");
  }
  const decision = clean(formData.get("decision"), 20);
  const note = clean(formData.get("note"), 1000);
  if (!["approved", "changes_requested", "rejected"].includes(decision)) fail(key, "Choose a review decision.");
  if (!note) fail(key, "Add a review note.");
  const meta = {
    ...ctx.meta,
    review: { status: decision, note, by: user.id, at: now() },
    updated_at: now(),
  };
  await batch([
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [JSON.stringify(meta), now(), recordId, ctx.schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), ctx.schoolId, user.id, auditAction(key, "review"), recordId, JSON.stringify({ decision }), now()],
    },
  ]);
  revalidatePath("/meetings/workspace");
  redirect(meetingPath(key, { record: recordId, saved: "reviewed" }));
}
