"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { isMeetingHost, meetingAccess, type MeetingRow } from "@/lib/meetings";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

async function requireMeeting(id: string): Promise<{ user: SessionUser; meeting: MeetingRow }> {
  const user = await requireUser();
  const meeting = await meetingAccess(user, id);
  if (!meeting) throw new Error("Meeting not found or access denied.");
  return { user, meeting };
}

async function requireHost(id: string): Promise<{ user: SessionUser; meeting: MeetingRow }> {
  const { user, meeting } = await requireMeeting(id);
  if (!isMeetingHost(user, meeting)) throw new Error("Only the meeting host or a school administrator can change this record.");
  return { user, meeting };
}

async function activeMember(user: SessionUser, id: string): Promise<{ id: string; name: string } | undefined> {
  if (!user.school_id || !id) return undefined;
  return one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    id, user.school_id
  );
}

function meetingPath(meetingId: string, suffix: string): string {
  return `/meetings/${meetingId}/workspace?saved=${suffix}`;
}

export async function addMeetingAgendaItem(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const title = clean(formData.get("title"), 180);
  const body = clean(formData.get("body"), 1200);
  const presenterId = clean(formData.get("presenter_id"), 80);
  if (!title) redirect(`/meetings/${meetingId}/workspace?error=Add+an+agenda+title`);
  const presenter = presenterId ? await activeMember(user, presenterId) : { id: user.id, name: user.name };
  if (!presenter) redirect(`/meetings/${meetingId}/workspace?error=Choose+a+presenter+from+your+school`);
  const last = await one<{ position: number }>(
    "SELECT COALESCE(MAX((meta::jsonb ->> 'position')::int), -1) AS position FROM records WHERE app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ?",
    meetingId
  );
  const position = Number(last?.position ?? -1) + 1;
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, meeting.school_id, "meeting_agenda", user.id, title, presenter.name, body || null, "active", "school",
    JSON.stringify({ meeting_id: meetingId, presenter_id: presenter.id, presenter_name: presenter.name, position, created_by: user.id }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "meeting.agenda.create", id, { meetingId, position, presenterId: presenter.id });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "agenda"));
}

export async function moveMeetingAgendaItem(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const itemId = clean(formData.get("item_id"), 90);
  const direction = clean(formData.get("direction"), 10);
  const { user, meeting } = await requireHost(meetingId);
  if (!["up", "down"].includes(direction)) throw new Error("Choose a valid agenda direction.");
  const items = await all<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? AND status = 'active'",
    meetingId, meeting.school_id
  );
  const parsed = items.map((item) => {
    let position = 0;
    try { position = Number(JSON.parse(item.meta || "{}").position) || 0; } catch {}
    return { ...item, position };
  }).sort((a, b) => a.position - b.position);
  const index = parsed.findIndex((item) => item.id === itemId);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || swapIndex < 0 || swapIndex >= parsed.length) {
    redirect(`/meetings/${meetingId}/workspace?error=That+agenda+item+cannot+move+further`);
  }
  const current = parsed[index];
  const other = parsed[swapIndex];
  const metaFor = (raw: string | null, position: number) => {
    let meta: Record<string, unknown> = {};
    try { meta = JSON.parse(raw || "{}"); } catch {}
    return JSON.stringify({ ...meta, position });
  };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [metaFor(current.meta, other.position), stamp, current.id] },
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [metaFor(other.meta, current.position), stamp, other.id] },
  ]);
  await logAudit(user.id, user.school_id, "meeting.agenda.reorder", meetingId, { itemId, direction });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "agenda-order"));
}

export async function deleteMeetingAgendaItem(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const itemId = clean(formData.get("item_id"), 90);
  const { user, meeting } = await requireHost(meetingId);
  const item = await one<{ id: string }>(
    "SELECT id FROM records WHERE id = ? AND app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ?",
    itemId, meetingId, meeting.school_id
  );
  if (!item) throw new Error("Agenda item not found.");
  await db.prepare("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), item.id);
  await logAudit(user.id, user.school_id, "meeting.agenda.delete", item.id, { meetingId });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "agenda-removed"));
}

export async function addMeetingCoordination(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const title = clean(formData.get("title"), 180);
  const body = clean(formData.get("body"), 1200);
  const kind = clean(formData.get("kind"), 20) === "availability" ? "availability" : "task";
  const dueRaw = clean(formData.get("due_at"), 40);
  if (!title) redirect(`/meetings/${meetingId}/workspace?error=Add+a+coordination+item`);
  const due = dueRaw ? new Date(dueRaw) : null;
  if (due && Number.isNaN(due.getTime())) redirect(`/meetings/${meetingId}/workspace?error=Choose+a+valid+due+time`);
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, meeting.school_id, "meeting_coordination", user.id, title, kind, body || null, "open", "school",
    JSON.stringify({ meeting_id: meetingId, kind, due_at: due ? due.toISOString() : null, created_by: user.id }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "meeting.coordination.create", id, { meetingId, kind });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "coordination"));
}

export async function respondToMeetingCoordination(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const itemId = clean(formData.get("item_id"), 90);
  const response = clean(formData.get("response"), 20);
  const note = clean(formData.get("note"), 500);
  if (!["available", "unavailable", "done"].includes(response)) throw new Error("Choose a valid response.");
  const { user, meeting } = await requireMeeting(meetingId);
  const item = await one<{ id: string; title: string; subtitle: string | null; owner_id: string }>(
    "SELECT id, title, subtitle, owner_id FROM records WHERE id = ? AND app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? AND status = 'open'",
    itemId, meetingId, meeting.school_id
  );
  if (!item) throw new Error("Coordination item not found.");
  const stamp = now();
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting_coordination_response' AND title = ? AND owner_id = ?",
    itemId, user.id
  );
  const meta = JSON.stringify({ meeting_id: meetingId, item_id: itemId, responded_at: stamp, response });
  if (existing) {
    await db.prepare(
      "UPDATE records SET body = ?, subtitle = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND owner_id = ?"
    ).run(note || null, response, response, meta, stamp, existing.id, user.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), meeting.school_id, "meeting_coordination_response", user.id, itemId, response, note || null, response, "school", meta, stamp, stamp);
  }
  if (item.owner_id !== user.id) {
    await notify([item.owner_id], {
      category: "meetings",
      title: `Meeting response: ${item.title}`,
      body: `${user.name} marked ${response}.${note ? ` Note: ${note.slice(0, 120)}` : ""}`,
      link: `/meetings/${meetingId}/workspace`,
    });
  }
  await logAudit(user.id, user.school_id, "meeting.coordination.respond", itemId, { meetingId, response });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "coordination-response"));
}

export async function closeMeetingCoordination(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const itemId = clean(formData.get("item_id"), 90);
  const { user, meeting } = await requireHost(meetingId);
  const item = await one<{ id: string }>(
    "SELECT id FROM records WHERE id = ? AND app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ?",
    itemId, meetingId, meeting.school_id
  );
  if (!item) throw new Error("Coordination item not found.");
  await db.prepare("UPDATE records SET status = 'closed', updated_at = ? WHERE id = ?").run(now(), item.id);
  await logAudit(user.id, user.school_id, "meeting.coordination.close", item.id, { meetingId });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "coordination-closed"));
}

export async function addMeetingDecision(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const title = clean(formData.get("title"), 220);
  const body = clean(formData.get("body"), 2000);
  if (!title) redirect(`/meetings/${meetingId}/workspace?error=Add+a+decision`);
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, meeting.school_id, "meeting_decision", user.id, title, user.name, body || null, "decided", "school",
    JSON.stringify({ meeting_id: meetingId, decided_by: user.id, decided_by_name: user.name, decided_at: stamp }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "meeting.decision.create", id, { meetingId });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "decision"));
}

export async function addMeetingActionItem(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const title = clean(formData.get("title"), 220);
  const body = clean(formData.get("body"), 1600);
  const assigneeId = clean(formData.get("assignee_id"), 80);
  const dueRaw = clean(formData.get("due_at"), 40);
  if (!title) redirect(`/meetings/${meetingId}/workspace?error=Add+an+action+item`);
  const assignee = await activeMember(user, assigneeId);
  if (!assignee) redirect(`/meetings/${meetingId}/workspace?error=Assign+the+action+to+an+active+school+member`);
  const due = dueRaw ? new Date(dueRaw) : null;
  if (due && Number.isNaN(due.getTime())) redirect(`/meetings/${meetingId}/workspace?error=Choose+a+valid+action+due+date`);
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, meeting.school_id, "meeting_action", user.id, title, assignee.name, body || null, "open", "school",
    JSON.stringify({
      meeting_id: meetingId, assignee_id: assignee.id, assignee_name: assignee.name,
      due_at: due ? due.toISOString() : null, created_by: user.id,
    }), stamp, stamp
  );
  await notify([assignee.id], {
    category: "meetings",
    title: `Meeting action: ${title}`,
    body: `${user.name} assigned you an action from ${meeting.title}${due ? `, due ${due.toISOString().slice(0, 10)}` : ""}.`,
    link: `/meetings/${meetingId}/workspace`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "meeting.action.create", id, { meetingId, assigneeId: assignee.id });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, "action"));
}

export async function completeMeetingActionItem(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const itemId = clean(formData.get("item_id"), 90);
  const next = clean(formData.get("status"), 20) === "done" ? "done" : "open";
  const { user, meeting } = await requireMeeting(meetingId);
  const item = await one<{ id: string; title: string; owner_id: string; meta: string | null; status: string }>(
    "SELECT id, title, owner_id, meta, status FROM records WHERE id = ? AND app = 'meeting_action' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ?",
    itemId, meetingId, meeting.school_id
  );
  if (!item) throw new Error("Action item not found.");
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(item.meta || "{}"); } catch {}
  const assigneeId = String(meta.assignee_id || "");
  if (assigneeId !== user.id && !isMeetingHost(user, meeting)) {
    throw new Error("Only the assignee or the meeting host can update this action.");
  }
  const stamp = now();
  const nextMeta = {
    ...meta,
    done_at: next === "done" ? stamp : null,
    done_by: next === "done" ? user.id : null,
  };
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(next, JSON.stringify(nextMeta), stamp, item.id);
  if (next === "done" && item.owner_id !== user.id) {
    await notify([item.owner_id], {
      category: "meetings",
      title: `Meeting action complete: ${item.title}`,
      body: `${user.name} marked the action done.`,
      link: `/meetings/${meetingId}/workspace`,
    });
  }
  await logAudit(user.id, user.school_id, next === "done" ? "meeting.action.complete" : "meeting.action.reopen", item.id, { meetingId });
  revalidatePath(`/meetings/${meetingId}/workspace`);
  redirect(meetingPath(meetingId, next === "done" ? "action-done" : "action-reopened"));
}
