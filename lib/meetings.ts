import { all, one } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";

export type MeetingRow = {
  id: string;
  school_id: string;
  class_id: string | null;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  type: string;
  audience: string;
  created_by: string | null;
  created_at: string;
};

export type MeetingSettings = {
  waiting_room: boolean;
  mute_on_entry: boolean;
  locked: boolean;
  chat_enabled: boolean;
  captions_enabled: boolean;
  updated_by?: string | null;
  updated_at?: string | null;
};

export type ParticipantRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

export type BreakoutRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

export type AttendanceRow = {
  id: string;
  owner_id: string;
  subtitle: string | null;
  meta: string | null;
  created_at: string;
};

export const DEFAULT_MEETING_SETTINGS: MeetingSettings = {
  waiting_room: true,
  mute_on_entry: true,
  locked: false,
  chat_enabled: true,
  captions_enabled: true,
};

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function parseMeetingSettings(value: string | null | undefined): MeetingSettings {
  const raw = parseJson<Partial<MeetingSettings>>(value, {});
  return {
    waiting_room: raw.waiting_room !== false,
    mute_on_entry: raw.mute_on_entry !== false,
    locked: raw.locked === true,
    chat_enabled: raw.chat_enabled !== false,
    captions_enabled: raw.captions_enabled !== false,
    updated_by: raw.updated_by ?? null,
    updated_at: raw.updated_at ?? null,
  };
}

export async function meetingAccess(user: SessionUser, id: string): Promise<MeetingRow | null> {
  if (!user.school_id || user.role === "district_admin") return null;
  const event = await one<MeetingRow>("SELECT * FROM events WHERE id = ? AND type = 'meeting'", id);
  if (!event || event.school_id !== user.school_id) return null;
  if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return event;
  if (event.class_id && (await canAccessClass(user, event.class_id))) return event;
  if (!event.class_id && event.audience === "school") return event;
  return null;
}

export function isMeetingHost(user: SessionUser, meeting: MeetingRow): boolean {
  return isSchoolAdmin(user) || (!!meeting.created_by && meeting.created_by === user.id);
}

export async function getMeetingSettings(meetingId: string): Promise<MeetingSettings> {
  const row = await one<{ meta: string | null }>(
    "SELECT meta FROM records WHERE app = 'meeting_settings' AND title = ? ORDER BY updated_at DESC LIMIT 1",
    meetingId
  );
  return parseMeetingSettings(row?.meta);
}

export async function getParticipant(meetingId: string, userId: string): Promise<ParticipantRow | undefined> {
  return one<ParticipantRow>(
    "SELECT * FROM records WHERE app = 'meeting_participant' AND title = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 1",
    meetingId, userId
  );
}

export async function getPendingParticipants(meetingId: string): Promise<ParticipantRow[]> {
  return all<ParticipantRow>(
    "SELECT * FROM records WHERE app = 'meeting_participant' AND title = ? AND status = 'waiting' ORDER BY created_at ASC",
    meetingId
  );
}

export async function getAttendance(meetingId: string): Promise<AttendanceRow[]> {
  return all<AttendanceRow>(
    "SELECT id, owner_id, subtitle, meta, created_at FROM records WHERE app = 'meeting-attendance' AND title = ? ORDER BY created_at ASC",
    meetingId
  );
}

export async function getBreakouts(meetingId: string): Promise<BreakoutRow[]> {
  return all<BreakoutRow>(
    "SELECT * FROM records WHERE app = 'breakout_room' AND title = ? ORDER BY created_at ASC",
    meetingId
  );
}

export function canJoinWithoutApproval(user: SessionUser, meeting: MeetingRow, settings: MeetingSettings): boolean {
  return isMeetingHost(user, meeting) || !settings.waiting_room;
}

export function isSameSchool(user: SessionUser, schoolId: string | null | undefined): boolean {
  return !!user.school_id && user.school_id === schoolId;
}

export function canScheduleMeeting(user: SessionUser): boolean {
  return isStaff(user) && user.role !== "district_admin";
}
