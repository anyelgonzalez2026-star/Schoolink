import { all } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";

export type ScheduleRecord = {
  id: string;
  school_id: string | null;
  app: string;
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

export type Recurrence = {
  frequency?: "none" | "daily" | "weekly";
  until?: string;
};

export type ScheduleMeta = {
  type?: string;
  visibility?: string;
  starts_at?: string;
  ends_at?: string;
  timezone?: string;
  location?: string;
  class_id?: string | null;
  recurrence?: Recurrence;
  requester_id?: string;
  requester_name?: string;
  requester_role?: string;
  decided_by?: string;
  decided_at?: string;
  decision_note?: string;
  event_id?: string;
  term_type?: string;
  start_date?: string;
  end_date?: string;
  shared_with_type?: string;
  shared_with_id?: string;
  shared_with_name?: string;
  permission?: string;
};

export function parseMeta(value: string | null | undefined): ScheduleMeta {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as ScheduleMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function recurrenceLabel(meta: ScheduleMeta): string {
  const frequency = meta.recurrence?.frequency;
  if (frequency === "daily") return "Repeats daily";
  if (frequency === "weekly") return "Repeats weekly";
  return "One time";
}

/** Expand a stored schedule into concrete start times inside a date range. */
export function occurrenceDates(meta: ScheduleMeta, from: Date, to: Date): Date[] {
  const start = meta.starts_at ? new Date(meta.starts_at) : null;
  if (!start || Number.isNaN(start.getTime())) return [];
  const frequency = meta.recurrence?.frequency || "none";
  const until = meta.recurrence?.until ? new Date(`${meta.recurrence.until}T23:59:59`) : to;
  const limit = Math.min(to.getTime(), until.getTime());
  if (frequency === "none") return start >= from && start <= to ? [start] : [];
  const step = frequency === "daily" ? 86400000 : 7 * 86400000;
  const out: Date[] = [];
  let cursor = new Date(start);
  for (let i = 0; i < 120 && cursor.getTime() <= limit; i++) {
    if (cursor >= from) out.push(new Date(cursor));
    cursor = new Date(cursor.getTime() + step);
  }
  return out;
}

export function eventEnd(meta: ScheduleMeta): Date | null {
  if (!meta.starts_at) return null;
  const start = new Date(meta.starts_at);
  if (Number.isNaN(start.getTime())) return null;
  const end = meta.ends_at ? new Date(meta.ends_at) : new Date(start.getTime() + 3600000);
  return Number.isNaN(end.getTime()) ? new Date(start.getTime() + 3600000) : end;
}

/** One query for every class the user may open. Avoids one query per event. */
export async function accessibleClassIds(user: SessionUser): Promise<Set<string>> {
  if (!user.school_id || user.role === "district_admin") return new Set();
  const broad = ["admin", "principal", "it_admin", "librarian", "counselor"].includes(user.role);
  const rows = await all<{ id: string }>(
    `SELECT c.id FROM classes c
     WHERE c.school_id = ? AND c.archived = 0 AND (
       ? = 1 OR c.teacher_id = ?
       OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.status = 'enrolled'
         AND (e.role = 'student' OR e.role IN ('co_teacher','teacher')))
       OR EXISTS (SELECT 1 FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id
         AND pl.parent_id = ? AND pl.status = 'verified' WHERE e.class_id = c.id)
     )`,
    user.school_id, broad ? 1 : 0, user.id, user.id, user.id
  );
  return new Set(rows.map((r) => r.id));
}

export function canViewSchedule(user: SessionUser, rec: ScheduleRecord, classIds: Set<string>): boolean {
  if (!user.school_id || rec.school_id !== user.school_id || user.role === "district_admin") return false;
  if (rec.owner_id === user.id) return true;
  const meta = parseMeta(rec.meta);
  const admin = ["admin", "principal"].includes(user.role);
  if (rec.app === "schedule_request") {
    if (admin) return true;
    if (["teacher", "assistant", "substitute", "counselor"].includes(user.role)) {
      return !!meta.class_id && classIds.has(meta.class_id);
    }
    return false;
  }
  if (rec.app === "academic_term") return true;
  if (rec.app === "schedule_share") return false;
  if (admin || ["it_admin", "librarian", "counselor"].includes(user.role)) return true;
  if (rec.visibility === "school") return true;
  if (rec.visibility === "class" && meta.class_id) return classIds.has(meta.class_id);
  return false;
}

export function canManageSchedule(user: SessionUser, rec: ScheduleRecord): boolean {
  return !!user.school_id && rec.school_id === user.school_id && (rec.owner_id === user.id || ["admin", "principal"].includes(user.role));
}

export function icsStamp(value: Date): string {
  return value.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function icsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}
