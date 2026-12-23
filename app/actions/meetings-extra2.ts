"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { getAttendance, isMeetingHost, meetingAccess, parseJson, type MeetingRow } from "@/lib/meetings";

type MeetingContext = { user: SessionUser; meeting: MeetingRow };

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function checked(formData: FormData, key: string): boolean {
  const value = formData.get(key);
  return value === "on" || value === "1" || value === "true";
}

async function requireMeeting(id: string): Promise<MeetingContext> {
  const user = await requireUser();
  const meeting = await meetingAccess(user, id);
  if (!meeting) throw new Error("Meeting not found or access denied.");
  return { user, meeting };
}

async function requireHost(id: string): Promise<MeetingContext> {
  const context = await requireMeeting(id);
  if (!isMeetingHost(context.user, context.meeting)) {
    throw new Error("Only the meeting host or a school administrator can change this record.");
  }
  return context;
}

function controlsPath(meetingId: string, suffix: string): string {
  return `/meetings/${meetingId}/controls?saved=${suffix}#${suffix}`;
}

async function joinedUser(context: MeetingContext, userId: string): Promise<{ id: string; name: string } | undefined> {
  const attendance = await getAttendance(context.meeting.id);
  const row = attendance.find((item) => item.owner_id === userId);
  if (!row) return undefined;
  const user = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    userId, context.meeting.school_id
  );
  return user ? { id: user.id, name: row.subtitle || user.name } : undefined;
}

async function meetingAdmins(meeting: MeetingRow): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'",
    meeting.school_id
  );
  return rows.map((row) => row.id);
}

async function audit(context: MeetingContext, action: string, target: string, meta: Record<string, unknown>): Promise<void> {
  await logAudit(context.user.id, context.user.school_id, action, target, { meeting_id: context.meeting.id, ...meta });
}

async function storeMeta(id: string, app: string, meta: Record<string, unknown>): Promise<void> {
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = ?")
    .run(JSON.stringify(meta), now(), id, app);
}

// ---------------------------------------------------------------- Participant controls

export async function saveParticipantControl(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const targetId = clean(formData.get("user_id"), 90);
  if (targetId === user.id) redirect(`/meetings/${meetingId}/controls?error=The+host+cannot+control+their+own+participant+state#participants`);
  const target = await joinedUser({ user, meeting }, targetId);
  if (!target) redirect(`/meetings/${meetingId}/controls?error=Choose+a+joined+participant#participants`);
  const muted = checked(formData, "muted");
  const hand = checked(formData, "hand_raised");
  const role = ["participant", "cohost"].includes(clean(formData.get("room_role"), 20)) ? clean(formData.get("room_role"), 20) : "participant";
  const reviewNote = clean(formData.get("review_note"), 500);
  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'meeting_control' AND title = ? AND owner_id = ?",
    meetingId, targetId
  );
  const stamp = now();
  const meta = {
    ...(existing ? parseJson<Record<string, unknown>>(existing.meta, {}) : {}),
    meeting_id: meetingId,
    user_id: targetId,
    muted,
    hand_raised: hand,
    room_role: role,
    updated_by: user.id,
    updated_at: stamp,
    review_note: reviewNote || null,
    reviewed_by: reviewNote ? user.id : null,
    reviewed_at: reviewNote ? stamp : null,
  };
  if (existing) {
    await db.prepare("UPDATE records SET subtitle = ?, status = 'active', meta = ?, updated_at = ? WHERE id = ?")
      .run(target.name, JSON.stringify(meta), stamp, existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), meeting.school_id, "meeting_control", targetId, meetingId, target.name, null, "active", "school", JSON.stringify(meta), stamp, stamp);
  }
  if (muted || role === "cohost") {
    await notify([targetId], {
      category: "meetings",
      title: "Meeting controls updated",
      body: `${user.name} ${muted ? "muted your microphone state" : "made you a co-host"} in ${meeting.title}.`,
      link: `/meetings/${meetingId}`,
    });
  }
  await audit({ user, meeting }, "meeting.control.update", meetingId, { user_id: targetId, muted, hand_raised: hand, room_role: role });
  revalidatePath(`/meetings/${meetingId}/controls`);
  revalidatePath(`/meetings/${meetingId}`);
  redirect(controlsPath(meetingId, "participants"));
}

export async function clearRaisedHands(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const rows = await all<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'meeting_control' AND title = ? AND status = 'active'",
    meetingId
  );
  const raised = rows.filter((row) => parseJson<{ hand_raised?: boolean }>(row.meta, {}).hand_raised);
  for (const row of raised) {
    const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), hand_raised: false, updated_at: now(), updated_by: user.id };
    await storeMeta(row.id, "meeting_control", meta);
  }
  await audit({ user, meeting }, "meeting.control.hands.clear", meetingId, { cleared: raised.length });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "hands"));
}

// ---------------------------------------------------------------- Breakout controls

export async function saveBreakoutDetails(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const breakoutId = clean(formData.get("breakout_id"), 90);
  const row = await one<{ id: string; meta: string | null; status: string }>(
    "SELECT id, meta, status FROM records WHERE id = ? AND app = 'breakout_room' AND title = ? AND school_id = ?",
    breakoutId, meetingId, meeting.school_id
  );
  if (!row) throw new Error("Breakout room not found.");
  const name = clean(formData.get("name"), 100);
  if (!name) redirect(`/meetings/${meetingId}/controls?error=Name+the+breakout+room#breakouts`);
  const members = formData.getAll("members").map(String).filter(Boolean).slice(0, 30);
  const attendance = await getAttendance(meetingId);
  const joined = new Set(attendance.map((item) => item.owner_id));
  if (members.some((id) => !joined.has(id))) redirect(`/meetings/${meetingId}/controls?error=Only+joined+participants+can+be+assigned#breakouts`);
  const status = clean(formData.get("status"), 20) === "closed" ? "closed" : "open";
  const reviewNote = clean(formData.get("review_note"), 600);
  const previous = parseJson<{ members?: string[] }>(row.meta, {});
  const added = members.filter((id) => !(previous.members || []).includes(id));
  const stamp = now();
  const meta = {
    ...parseJson<Record<string, unknown>>(row.meta, {}),
    meeting_id: meetingId,
    name,
    members,
    status,
    review_note: reviewNote || null,
    reviewed_by: reviewNote ? user.id : null,
    reviewed_at: reviewNote ? stamp : null,
  };
  await db.prepare("UPDATE records SET subtitle = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(name, status, JSON.stringify(meta), stamp, breakoutId);
  if (added.length) {
    await notify(added, {
      category: "meetings",
      title: `Breakout room: ${name}`,
      body: `${user.name} assigned you to ${name} in ${meeting.title}.`,
      link: `/meetings/${meetingId}#breakouts`,
    });
  }
  await audit({ user, meeting }, "meeting.breakout.update", breakoutId, { meeting_id: meetingId, status, members });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "breakouts"));
}

// ---------------------------------------------------------------- Chat moderation

export async function editMeetingChatMessage(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireMeeting(meetingId);
  const messageId = clean(formData.get("message_id"), 90);
  const body = clean(formData.get("body"), 3000);
  if (!body) redirect(`/meetings/${meetingId}/controls?error=Write+a+message#chat`);
  const message = await one<{ id: string; owner_id: string; meta: string | null; status: string }>(
    "SELECT id, owner_id, meta, status FROM records WHERE id = ? AND app = 'meeting-chat' AND title = ? AND school_id = ?",
    messageId, meetingId, meeting.school_id
  );
  if (!message) throw new Error("Chat message not found.");
  if (message.owner_id !== user.id && !isMeetingHost(user, meeting)) {
    throw new Error("You can only edit your own chat message.");
  }
  if (message.status === "archived") throw new Error("An archived message cannot be edited.");
  const stamp = now();
  const meta = { ...parseJson<Record<string, unknown>>(message.meta, {}), edited_at: stamp, edited_by: user.id };
  await db.prepare("UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(body, JSON.stringify(meta), stamp, messageId);
  await audit({ user, meeting }, "meeting.chat.edit", messageId, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  revalidatePath(`/meetings/${meetingId}`);
  redirect(controlsPath(meetingId, "chat"));
}

export async function archiveMeetingChatMessage(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const messageId = clean(formData.get("message_id"), 90);
  const message = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'meeting-chat' AND title = ? AND school_id = ?",
    messageId, meetingId, meeting.school_id
  );
  if (!message) throw new Error("Chat message not found.");
  const meta = { ...parseJson<Record<string, unknown>>(message.meta, {}), archived_by: user.id, archived_at: now() };
  await db.prepare("UPDATE records SET status = 'archived', meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), now(), messageId);
  await audit({ user, meeting }, "meeting.chat.archive", messageId, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  revalidatePath(`/meetings/${meetingId}`);
  redirect(controlsPath(meetingId, "chat"));
}

export async function pinMeetingChatMessage(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const messageId = clean(formData.get("message_id"), 90);
  const message = await one<{ id: string; body: string | null; meta: string | null }>(
    "SELECT id, body, meta FROM records WHERE id = ? AND app = 'meeting-chat' AND title = ? AND school_id = ?",
    messageId, meetingId, meeting.school_id
  );
  if (!message) throw new Error("Chat message not found.");
  const meta = parseJson<{ pinned?: boolean }>(message.meta, {});
  const pinned = !meta.pinned;
  await storeMeta(messageId, "meeting-chat", { ...meta, pinned, pinned_by: pinned ? user.id : null, pinned_at: pinned ? now() : null });
  if (pinned) {
    const attendees = await getAttendance(meetingId);
    await notify(attendees.map((row) => row.owner_id), {
      category: "meetings",
      title: `Pinned in ${meeting.title}`,
      body: (message.body || "").slice(0, 200),
      link: `/meetings/${meetingId}`,
    });
  }
  await audit({ user, meeting }, checked(formData, "unpin") ? "meeting.chat.unpin" : "meeting.chat.pin", messageId, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "chat"));
}

export async function reviewMeetingChat(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const note = clean(formData.get("review_note"), 800);
  if (!note) redirect(`/meetings/${meetingId}/controls?error=Write+a+moderation+note#chat`);
  const stamp = now();
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting_chat_review' AND title = ? AND owner_id = ?",
    meetingId, user.id
  );
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, updated_at = ? WHERE id = ?").run(note, stamp, existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("rec_"), meeting.school_id, "meeting_chat_review", user.id, meetingId, user.name, note, "reviewed", "private",
      JSON.stringify({ meeting_id: meetingId, reviewer: user.id, reviewed_at: stamp }), stamp, stamp);
  }
  await audit({ user, meeting }, "meeting.chat.review", meetingId, {});
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "chat"));
}

// ---------------------------------------------------------------- Attendance notes / minutes

export async function saveMeetingMinutes(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const minutesId = clean(formData.get("minutes_id"), 90);
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 8000);
  if (!title || !body) redirect(`/meetings/${meetingId}/controls?error=Add+a+minutes+title+and+body#minutes`);
  const pinned = checked(formData, "pinned");
  const stamp = now();
  if (minutesId) {
    const row = await one<{ id: string; meta: string | null; status: string }>(
      "SELECT id, meta, status FROM records WHERE id = ? AND app = 'meeting_minutes' AND title = ? AND school_id = ?",
      minutesId, meetingId, meeting.school_id
    );
    if (!row) throw new Error("Meeting minutes not found.");
    if (row.status === "reviewed") throw new Error("Reviewed minutes cannot be edited.");
    const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), pinned, updated_by: user.id };
    await db.prepare("UPDATE records SET subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(title, body, JSON.stringify(meta), stamp, row.id);
    await audit({ user, meeting }, "meeting.minutes.edit", row.id, { meeting_id: meetingId });
  } else {
    const id = uid("rec_");
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, meeting.school_id, "meeting_minutes", user.id, meetingId, title, body, "draft", "private",
      JSON.stringify({ meeting_id: meetingId, pinned, shared_with: [], notified_at: null, created_by: user.id }), stamp, stamp);
    await audit({ user, meeting }, "meeting.minutes.create", id, { meeting_id: meetingId });
  }
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "minutes"));
}

export async function shareMeetingMinutes(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const minutesId = clean(formData.get("minutes_id"), 90);
  const targetId = clean(formData.get("target_user_id"), 90);
  const row = await one<{ id: string; meta: string | null; subtitle: string | null }>(
    "SELECT id, meta, subtitle FROM records WHERE id = ? AND app = 'meeting_minutes' AND title = ? AND school_id = ?",
    minutesId, meetingId, meeting.school_id
  );
  if (!row) throw new Error("Meeting minutes not found.");
  const target = await joinedUser({ user, meeting }, targetId);
  if (!target) redirect(`/meetings/${meetingId}/controls?error=Choose+a+joined+participant#minutes`);
  const meta = parseJson<{ shared_with?: string[] }>(row.meta, {});
  const sharedWith = [...new Set([...(meta.shared_with || []), targetId])];
  await storeMeta(row.id, "meeting_minutes", { ...meta, shared_with: sharedWith, shared_at: now() });
  await db.prepare("UPDATE records SET status = 'shared', visibility = 'school', updated_at = ? WHERE id = ?").run(now(), row.id);
  await notify([targetId], {
    category: "meetings",
    title: `Meeting minutes: ${row.subtitle || meeting.title}`,
    body: `${user.name} shared the minutes from ${meeting.title}.`,
    link: `/meetings/${meetingId}/controls`,
  });
  await audit({ user, meeting }, "meeting.minutes.share", row.id, { meeting_id: meetingId, target_id: targetId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "minutes"));
}

export async function notifyMeetingMinutes(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const minutesId = clean(formData.get("minutes_id"), 90);
  const row = await one<{ id: string; meta: string | null; subtitle: string | null; body: string | null }>(
    "SELECT id, meta, subtitle, body FROM records WHERE id = ? AND app = 'meeting_minutes' AND title = ? AND school_id = ?",
    minutesId, meetingId, meeting.school_id
  );
  if (!row) throw new Error("Meeting minutes not found.");
  const attendance = await getAttendance(meetingId);
  const recipients = attendance.map((item) => item.owner_id).filter((id) => id !== user.id);
  if (recipients.length) {
    await notify(recipients, {
      category: "meetings",
      title: `Meeting minutes: ${row.subtitle || meeting.title}`,
      body: `${user.name} published the minutes from ${meeting.title}.`,
      link: `/meetings/${meetingId}/controls`,
    });
  }
  const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), notified_at: now(), notified_by: user.id };
  await storeMeta(row.id, "meeting_minutes", meta);
  await db.prepare("UPDATE records SET status = CASE WHEN status = 'draft' THEN 'shared' ELSE status END, updated_at = ? WHERE id = ?").run(now(), row.id);
  await audit({ user, meeting }, "meeting.minutes.notify", row.id, { meeting_id: meetingId, recipients: recipients.length });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "minutes"));
}

export async function reviewMeetingMinutes(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const minutesId = clean(formData.get("minutes_id"), 90);
  const note = clean(formData.get("review_note"), 800);
  if (!note) redirect(`/meetings/${meetingId}/controls?error=Write+a+review+note#minutes`);
  const row = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'meeting_minutes' AND title = ? AND school_id = ?",
    minutesId, meetingId, meeting.school_id
  );
  if (!row) throw new Error("Meeting minutes not found.");
  const stamp = now();
  const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_at: stamp };
  await db.prepare("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), stamp, row.id);
  await audit({ user, meeting }, "meeting.minutes.review", row.id, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "minutes"));
}

export async function pinMeetingMinutes(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const minutesId = clean(formData.get("minutes_id"), 90);
  const row = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'meeting_minutes' AND title = ? AND school_id = ?",
    minutesId, meetingId, meeting.school_id
  );
  if (!row) throw new Error("Meeting minutes not found.");
  const meta = parseJson<{ pinned?: boolean }>(row.meta, {});
  await storeMeta(row.id, "meeting_minutes", { ...meta, pinned: !meta.pinned });
  await audit({ user, meeting }, "meeting.minutes.pin", row.id, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "minutes"));
}

// ---------------------------------------------------------------- Safety incidents

export async function saveSafetyIncident(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const incidentId = clean(formData.get("incident_id"), 90);
  const title = clean(formData.get("title"), 180);
  const details = clean(formData.get("details"), 4000);
  const severity = ["low", "medium", "high"].includes(clean(formData.get("severity"), 20)) ? clean(formData.get("severity"), 20) : "medium";
  if (!title || !details) redirect(`/meetings/${meetingId}/controls?error=Add+a+safety+title+and+details#safety`);
  const assignedTo = clean(formData.get("assigned_to"), 90);
  const assignee = assignedTo ? await joinedUser({ user, meeting }, assignedTo) : undefined;
  const stamp = now();
  if (incidentId) {
    const row = await one<{ id: string; meta: string | null; status: string }>(
      "SELECT id, meta, status FROM records WHERE id = ? AND app = 'meeting_safety_incident' AND school_id = ? AND meta::jsonb->>'meeting_id' = ?",
      incidentId, meeting.school_id, meetingId
    );
    if (!row) throw new Error("Safety record not found.");
    if (row.status === "closed") throw new Error("A closed safety record cannot be edited.");
    const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), severity, assigned_to: assignee?.id || null, assigned_name: assignee?.name || null, updated_by: user.id };
    await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(title, `${severity} severity`, details, JSON.stringify(meta), stamp, row.id);
    await audit({ user, meeting }, "meeting.safety.edit", row.id, { meeting_id: meetingId, severity });
  } else {
    const id = uid("rec_");
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, meeting.school_id, "meeting_safety_incident", user.id, title, `${severity} severity`, details, "open", "private",
      JSON.stringify({ meeting_id: meetingId, severity, assigned_to: assignee?.id || null, assigned_name: assignee?.name || null, reported_by: user.id, reported_at: stamp, shared_with: [], notified_at: null }), stamp, stamp);
    await audit({ user, meeting }, "meeting.safety.create", id, { meeting_id: meetingId, severity });
  }
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety"));
}

export async function reviewSafetyIncident(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const incidentId = clean(formData.get("incident_id"), 90);
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect(`/meetings/${meetingId}/controls?error=Write+a+safety+review#safety`);
  const row = await one<{ id: string; meta: string | null; status: string }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'meeting_safety_incident' AND school_id = ? AND meta::jsonb->>'meeting_id' = ?",
    incidentId, meeting.school_id, meetingId
  );
  if (!row) throw new Error("Safety record not found.");
  const stamp = now();
  await db.prepare("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...parseJson<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_at: stamp }), stamp, row.id);
  await audit({ user, meeting }, "meeting.safety.review", row.id, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety"));
}

export async function closeSafetyIncident(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const incidentId = clean(formData.get("incident_id"), 90);
  const next = clean(formData.get("status"), 20) === "archived" ? "archived" : "closed";
  const row = await one<{ id: string }>(
    "SELECT id FROM records WHERE id = ? AND app = 'meeting_safety_incident' AND school_id = ? AND meta::jsonb->>'meeting_id' = ?",
    incidentId, meeting.school_id, meetingId
  );
  if (!row) throw new Error("Safety record not found.");
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").run(next, now(), row.id);
  await audit({ user, meeting }, next === "archived" ? "meeting.safety.archive" : "meeting.safety.close", row.id, { meeting_id: meetingId });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety"));
}

export async function shareSafetyIncident(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const incidentId = clean(formData.get("incident_id"), 90);
  const row = await one<{ id: string; title: string; subtitle: string | null; meta: string | null }>(
    "SELECT id, title, subtitle, meta FROM records WHERE id = ? AND app = 'meeting_safety_incident' AND school_id = ? AND meta::jsonb->>'meeting_id' = ?",
    incidentId, meeting.school_id, meetingId
  );
  if (!row) throw new Error("Safety record not found.");
  const admins = await meetingAdmins(meeting);
  const meta = parseJson<{ assigned_to?: string | null; shared_with?: string[] }>(row.meta, {});
  const recipients = [...new Set([...admins, meta.assigned_to].filter(Boolean) as string[])].filter((id) => id !== user.id);
  if (recipients.length) {
    await notify(recipients, {
      category: "meetings",
      title: `Meeting safety shared: ${row.title}`,
      body: `${user.name} shared a ${row.subtitle || "safety"} record from ${meeting.title}.`,
      link: `/meetings/${meetingId}/controls`,
      priority: "high",
    });
  }
  await storeMeta(row.id, "meeting_safety_incident", { ...meta, shared_with: recipients, shared_at: now() });
  await audit({ user, meeting }, "meeting.safety.share", row.id, { meeting_id: meetingId, recipients: recipients.length });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety"));
}

export async function notifySafetyIncident(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const incidentId = clean(formData.get("incident_id"), 90);
  const row = await one<{ id: string; title: string; subtitle: string | null; meta: string | null }>(
    "SELECT id, title, subtitle, meta FROM records WHERE id = ? AND app = 'meeting_safety_incident' AND school_id = ? AND meta::jsonb->>'meeting_id' = ?",
    incidentId, meeting.school_id, meetingId
  );
  if (!row) throw new Error("Safety record not found.");
  const admins = await meetingAdmins(meeting);
  const recipients = admins.filter((id) => id !== user.id);
  if (recipients.length) {
    await notify(recipients, {
      category: "meetings",
      title: `Safety notice: ${row.title}`,
      body: `${user.name} notified school administrators about a ${row.subtitle || "safety"} issue in ${meeting.title}.`,
      link: `/meetings/${meetingId}/controls`,
      priority: "high",
    });
  }
  await storeMeta(row.id, "meeting_safety_incident", { ...parseJson<Record<string, unknown>>(row.meta, {}), notified_at: now(), notified_by: user.id });
  await audit({ user, meeting }, "meeting.safety.notify", row.id, { meeting_id: meetingId, recipients: recipients.length });
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety"));
}

export async function reviewMeetingSafetySettings(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const note = clean(formData.get("review_note"), 1000);
  if (!note) redirect(`/meetings/${meetingId}/controls?error=Write+a+safety+settings+review#safety-settings`);
  const stamp = now();
  const id = uid("rec_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, meeting.school_id, "meeting_safety_review", user.id, meetingId, "Settings review", note, "reviewed", "private",
    JSON.stringify({ meeting_id: meetingId, reviewer: user.id, reviewed_at: stamp }), stamp, stamp);
  await audit({ user, meeting }, "meeting.safety.settings.review", meetingId, {});
  revalidatePath(`/meetings/${meetingId}/controls`);
  redirect(controlsPath(meetingId, "safety-settings"));
}

// Keep the staff helper imported for future meeting moderation without changing shared files.
export async function canModerateMeeting(): Promise<boolean> {
  const user = await requireUser();
  return isStaff(user);
}
