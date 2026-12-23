"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { batch, one, all, uid, now } from "@/lib/db";
import { requireUser, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  getAttendance,
  getMeetingSettings,
  isMeetingHost,
  meetingAccess,
  parseJson,
  type MeetingRow,
  type MeetingSettings,
  type ParticipantRow,
} from "@/lib/meetings";

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function setting(formData: FormData, key: string): boolean {
  const value = formData.get(key);
  if (value === null) return false;
  return ["on", "1", "true"].includes(String(value));
}

async function requireMeeting(id: string): Promise<{ user: SessionUser; meeting: MeetingRow }> {
  const user = await requireUser();
  const meeting = await meetingAccess(user, id);
  if (!meeting) throw new Error("Meeting not found or access denied.");
  return { user, meeting };
}

async function requireHost(id: string): Promise<{ user: SessionUser; meeting: MeetingRow }> {
  const { user, meeting } = await requireMeeting(id);
  if (!isMeetingHost(user, meeting)) throw new Error("Only the host or a school administrator can change this meeting.");
  return { user, meeting };
}

async function createAttendance(user: SessionUser, meetingId: string): Promise<void> {
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (existing) return;
  await batch([{
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      uid("rec_"), user.school_id, "meeting-attendance", user.id, meetingId, user.name, null,
      "joined", "school", JSON.stringify({ meeting_id: meetingId, name: user.name, role: user.role, joined_at: now() }), now(), now(),
    ],
  }]);
}

async function notifyHost(meeting: MeetingRow, title: string, body: string, link: string): Promise<void> {
  if (meeting.created_by) {
    await notify([meeting.created_by], { category: "meetings", title, body, link, priority: "high" });
    return;
  }
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'",
    meeting.school_id
  );
  await notify(admins.map((a) => a.id), { category: "meetings", title, body, link, priority: "high" });
}

export async function requestMeetingAccess(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireMeeting(meetingId);
  const settings = await getMeetingSettings(meetingId);
  const host = isMeetingHost(user, meeting);
  const attendance = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (attendance) redirect(`/meetings/${meetingId}?joined=1`);

  if (settings.locked && !host) {
    redirect(`/meetings/${meetingId}?error=${encodeURIComponent("The host locked this room.")}`);
  }

  if (host || !settings.waiting_room) {
    await createAttendance(user, meetingId);
    await logAudit(user.id, user.school_id, "meeting.join", meetingId, { approved: true });
    revalidatePath(`/meetings/${meetingId}`);
    redirect(`/meetings/${meetingId}?joined=1`);
  }

  const participant = await one<ParticipantRow>(
    "SELECT * FROM records WHERE app = 'meeting_participant' AND title = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 1",
    meetingId, user.id
  );
  if (participant?.status === "waiting") redirect(`/meetings/${meetingId}?waiting=1`);
  if (participant?.status === "approved") {
    await createAttendance(user, meetingId);
    redirect(`/meetings/${meetingId}?joined=1`);
  }

  const stamp = now();
  if (participant) {
    await batch([{
      sql: "UPDATE records SET status = 'waiting', updated_at = ? WHERE id = ?",
      params: [stamp, participant.id],
    }]);
  } else {
    await batch([{
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("rec_"), user.school_id, "meeting_participant", user.id, meetingId, user.name, null,
        "waiting", "school", JSON.stringify({ meeting_id: meetingId, name: user.name, role: user.role, requested_at: stamp }), stamp, stamp,
      ],
    }]);
  }
  await notifyHost(meeting, "Meeting join request", `${user.name} is waiting to join “${meeting.title}”.`, `/meetings/${meetingId}?pending=1#host`);
  await logAudit(user.id, user.school_id, "meeting.join.request", meetingId, { wait_room: true });
  revalidatePath(`/meetings/${meetingId}`);
  revalidatePath("/meetings");
  redirect(`/meetings/${meetingId}?waiting=1`);
}

export async function cancelMeetingRequest(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user } = await requireMeeting(meetingId);
  const participant = await one<ParticipantRow>(
    "SELECT * FROM records WHERE app = 'meeting_participant' AND title = ? AND owner_id = ? AND status = 'waiting' LIMIT 1",
    meetingId, user.id
  );
  if (participant) {
    await batch([{
      sql: "UPDATE records SET status = 'cancelled', updated_at = ? WHERE id = ?",
      params: [now(), participant.id],
    }]);
    await logAudit(user.id, user.school_id, "meeting.join.cancel", meetingId, {});
  }
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}`);
}

export async function decideMeetingParticipant(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const participantId = clean(formData.get("participant_id"), 90);
  const decision = clean(formData.get("decision"), 20);
  if (!["approved", "denied"].includes(decision)) throw new Error("Choose approve or deny.");
  const { user, meeting } = await requireHost(meetingId);
  const participant = await one<ParticipantRow>(
    "SELECT * FROM records WHERE id = ? AND app = 'meeting_participant' AND title = ? AND school_id = ?",
    participantId, meetingId, meeting.school_id
  );
  if (!participant) throw new Error("Join request not found.");
  if (participant.status !== "waiting") redirect(`/meetings/${meetingId}?error=This+request+was+already+decided#host`);

  const stamp = now();
  if (decision === "approved") {
    const attendance = await one<{ id: string }>(
      "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
      meetingId, participant.owner_id
    );
    const auditId = uid("log_");
    const statements: Array<{ sql: string; params: unknown[] }> = [{
      sql: "UPDATE records SET status = 'approved', meta = ?, updated_at = ? WHERE id = ?",
      params: [JSON.stringify({ ...parseJson<Record<string, unknown>>(participant.meta, {}), approved_by: user.id, approved_at: stamp }), stamp, participant.id],
    }, {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [auditId, meeting.school_id, user.id, "meeting.join.approve", participant.id, JSON.stringify({ meeting_id: meetingId, user_id: participant.owner_id }), stamp],
    }];
    if (!attendance) {
      statements.push({
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [
          uid("rec_"), meeting.school_id, "meeting-attendance", participant.owner_id, meetingId,
          participant.subtitle || "Participant", null, "joined", "school",
          JSON.stringify({ meeting_id: meetingId, name: participant.subtitle || "Participant", approved_by: user.id, joined_at: stamp }), stamp, stamp,
        ],
      });
    }
    await batch(statements);
    await notify([participant.owner_id], {
      category: "meetings", title: "You can join the meeting",
      body: `${meeting.title} admitted you from the waiting room.`, link: `/meetings/${meetingId}`, priority: "high",
    });
    revalidatePath(`/meetings/${meetingId}`);
    redirect(`/meetings/${meetingId}?approved=1#host`);
  }

  await batch([{
    sql: "UPDATE records SET status = 'denied', meta = ?, updated_at = ? WHERE id = ?",
    params: [JSON.stringify({ ...parseJson<Record<string, unknown>>(participant.meta, {}), decided_by: user.id, decided_at: stamp }), stamp, participant.id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), meeting.school_id, user.id, "meeting.join.deny", participant.id, JSON.stringify({ meeting_id: meetingId, user_id: participant.owner_id }), stamp],
  }]);
  await notify([participant.owner_id], {
    category: "meetings", title: "Meeting join request declined",
    body: `The host did not admit you to ${meeting.title}.`, link: `/meetings/${meetingId}`, priority: "normal",
  });
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}?denied=1#host`);
}

export async function removeMeetingParticipant(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const participantId = clean(formData.get("participant_id"), 90);
  const { user, meeting } = await requireHost(meetingId);
  const attendance = await one<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM records WHERE id = ? AND app = 'meeting-attendance' AND title = ? AND school_id = ?",
    participantId, meetingId, meeting.school_id
  );
  if (!attendance) throw new Error("Participant not found.");
  if (attendance.owner_id === user.id || attendance.owner_id === meeting.created_by) {
    throw new Error("The meeting host cannot be removed from the room.");
  }
  const participant = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting_participant' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, attendance.owner_id
  );
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: "DELETE FROM records WHERE id = ?",
    params: [attendance.id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), meeting.school_id, user.id, "meeting.participant.remove", meetingId, JSON.stringify({ attendance_id: attendance.id, user_id: attendance.owner_id }), stamp],
  }];
  if (participant) {
    statements.push({ sql: "UPDATE records SET status = 'removed', updated_at = ? WHERE id = ?", params: [stamp, participant.id] });
  }
  await batch(statements);
  await notify([attendance.owner_id], {
    category: "meetings", title: "Removed from a meeting",
    body: `${user.name} removed you from ${meeting.title}.`, link: `/meetings/${meetingId}`, priority: "high",
  });
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}?removed=1#host`);
}

export async function saveMeetingSettings(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const next: MeetingSettings = {
    waiting_room: setting(formData, "waiting_room"),
    mute_on_entry: setting(formData, "mute_on_entry"),
    locked: setting(formData, "locked"),
    chat_enabled: setting(formData, "chat_enabled"),
    captions_enabled: setting(formData, "captions_enabled"),
    updated_by: user.id,
    updated_at: now(),
  };
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting_settings' AND title = ? LIMIT 1", meetingId
  );
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET meta = ?, status = 'active', updated_at = ? WHERE id = ?",
      params: [JSON.stringify(next), stamp, existing.id],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("rec_"), meeting.school_id, "meeting_settings", user.id, meetingId, "Host controls", null,
        "active", "school", JSON.stringify(next), stamp, stamp,
      ],
    });
  }
  const summary = [
    next.waiting_room ? "waiting room on" : "waiting room off",
    next.locked ? "room locked" : "room open",
    next.chat_enabled ? "chat on" : "chat off",
    next.captions_enabled ? "captions allowed" : "captions off",
    next.mute_on_entry ? "mute on entry" : "mute optional",
  ].join(" · ");
  statements.push({
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      uid("rec_"), meeting.school_id, "meeting_safety", user.id, meetingId, "Host safety settings", summary,
      "active", "school", JSON.stringify(next), stamp, stamp,
    ],
  });
  await batch(statements);
  await logAudit(user.id, user.school_id, "meeting.settings.update", meetingId, next);
  revalidatePath(`/meetings/${meetingId}`);
  revalidatePath("/meetings");
  redirect(`/meetings/${meetingId}?saved=1#host`);
}

export async function createBreakoutRoom(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const { user, meeting } = await requireHost(meetingId);
  const name = clean(formData.get("name"), 100);
  const members = formData.getAll("members").map(String).filter(Boolean).slice(0, 12);
  if (!name) redirect(`/meetings/${meetingId}?error=Name+the+breakout+room#breakouts`);
  if (!members.length) redirect(`/meetings/${meetingId}?error=Choose+at+least+one+participant#breakouts`);
  const attendance = await getAttendance(meetingId);
  const present = new Set(attendance.map((a) => a.owner_id));
  if (members.some((id) => !present.has(id))) {
    redirect(`/meetings/${meetingId}?error=Only+joined+participants+can+be+assigned#breakouts`);
  }
  const existing = await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'breakout_room' AND title = ?", meetingId
  );
  if ((existing?.c || 0) >= 8) redirect(`/meetings/${meetingId}?error=Eight+breakout+rooms+is+the+limit#breakouts`);
  const id = uid("rec_");
  const stamp = now();
  await batch([{
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      id, meeting.school_id, "breakout_room", user.id, meetingId, name, null, "open", "school",
      JSON.stringify({ meeting_id: meetingId, name, members, created_by: user.id, created_at: stamp }), stamp, stamp,
    ],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), meeting.school_id, user.id, "meeting.breakout.create", id, JSON.stringify({ meetingId, members }), stamp],
  }]);
  await notify(members, {
    category: "meetings", title: `Breakout room: ${name}`,
    body: `You were assigned to ${name} in ${meeting.title}.`, link: `/meetings/${meetingId}#breakouts`, priority: "normal",
  });
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}?breakout=1#breakouts`);
}

export async function deleteBreakoutRoom(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const breakoutId = clean(formData.get("breakout_id"), 90);
  const { user, meeting } = await requireHost(meetingId);
  const breakout = await one<{ id: string; subtitle: string | null }>(
    "SELECT id, subtitle FROM records WHERE id = ? AND app = 'breakout_room' AND title = ? AND school_id = ?",
    breakoutId, meetingId, meeting.school_id
  );
  if (!breakout) throw new Error("Breakout room not found.");
  await batch([{
    sql: "DELETE FROM records WHERE id = ?", params: [breakoutId],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), meeting.school_id, user.id, "meeting.breakout.delete", breakoutId, JSON.stringify({ meetingId, name: breakout.subtitle }), now()],
  }]);
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}?breakout=deleted#breakouts`);
}

export async function sendMeetingChat(meetingId: string, body: string): Promise<{ ok: boolean; error?: string }> {
  const user = await requireUser();
  const meeting = await meetingAccess(user, meetingId);
  if (!meeting) return { ok: false, error: "Meeting access denied." };
  const settings = await getMeetingSettings(meetingId);
  if (!settings.chat_enabled) return { ok: false, error: "The host has turned off meeting chat." };
  const attendance = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (!attendance && !isMeetingHost(user, meeting)) return { ok: false, error: "Join the meeting before sending a message." };
  const text = clean(body, 3000);
  if (!text) return { ok: false, error: "Write a message first." };
  await batch([{
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [
      uid("rec_"), meeting.school_id, "meeting-chat", user.id, meetingId, user.name, text, "active", "school",
      JSON.stringify({ meeting_id: meetingId, name: user.name }), now(), now(),
    ],
  }]);
  return { ok: true };
}

export async function getMeetingChat(meetingId: string) {
  const user = await requireUser();
  const meeting = await meetingAccess(user, meetingId);
  if (!meeting) return [];
  const settings = await getMeetingSettings(meetingId);
  if (!settings.chat_enabled) return [];
  const attendance = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (!attendance && !isMeetingHost(user, meeting)) return [];
  const rows = await all<{ id: string; body: string; created_at: string; owner_id: string; subtitle: string | null }>(
    "SELECT id, body, created_at, owner_id, subtitle FROM records WHERE app = 'meeting-chat' AND title = ? ORDER BY created_at ASC LIMIT 200",
    meetingId
  );
  return rows.map((r) => ({ id: r.id, body: r.body, created_at: r.created_at, owner_id: r.owner_id, name: r.subtitle || "Participant" }));
}

export async function removeMeetingChat(formData: FormData) {
  const meetingId = clean(formData.get("meeting_id"), 80);
  const recordId = clean(formData.get("record_id"), 90);
  const { user, meeting } = await requireHost(meetingId);
  const message = await one<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM records WHERE id = ? AND app = 'meeting-chat' AND title = ? AND school_id = ?",
    recordId, meetingId, meeting.school_id
  );
  if (!message) throw new Error("Chat message not found.");
  await batch([{
    sql: "DELETE FROM records WHERE id = ?", params: [recordId],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), meeting.school_id, user.id, "meeting.chat.remove", recordId, JSON.stringify({ meetingId, sender: message.owner_id }), now()],
  }]);
  revalidatePath(`/meetings/${meetingId}`);
}

export async function saveMeetingTranscript(meetingId: string, text: string): Promise<{ ok: boolean; error?: string; savedAt?: string }> {
  const user = await requireUser();
  const meeting = await meetingAccess(user, meetingId);
  if (!meeting) return { ok: false, error: "Meeting access denied." };
  const settings = await getMeetingSettings(meetingId);
  if (!settings.captions_enabled) return { ok: false, error: "The host has turned off captions for this meeting." };
  const attendance = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (!attendance && !isMeetingHost(user, meeting)) return { ok: false, error: "Join the meeting before saving a transcript." };
  const body = clean(text, 20000);
  if (!body) return { ok: false, error: "There is no transcript text to save yet." };
  const stamp = now();
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting_transcript' AND title = ? AND owner_id = ? LIMIT 1",
    meetingId, user.id
  );
  if (existing) {
    await batch([{
      sql: "UPDATE records SET body = ?, updated_at = ? WHERE id = ?",
      params: [body, stamp, existing.id],
    }]);
  } else {
    await batch([{
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("rec_"), meeting.school_id, "meeting_transcript", user.id, meetingId, user.name, body,
        "captured", "school", JSON.stringify({ meeting_id: meetingId, source: "browser-speech-recognition", saved_at: stamp }), stamp, stamp,
      ],
    }]);
  }
  await logAudit(user.id, user.school_id, "meeting.transcript.save", meetingId, { length: body.length });
  revalidatePath(`/meetings/${meetingId}`);
  return { ok: true, savedAt: stamp };
}

