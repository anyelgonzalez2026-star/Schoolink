import type { SessionUser } from "./auth";

export type SchedulingTopic = {
  key: string;
  label: string;
  app: string;
  description: string;
  adminOnly?: boolean;
  requiresClass?: boolean;
};

export const SCHED_APP_PREFIX = "sched_";

export const SCHED_TOPICS: SchedulingTopic[] = [
  { key: "personal", label: "Personal calendars", app: "sched_personal", description: "Personal availability windows, focus time and private reminders." },
  { key: "class", label: "Class schedules", app: "sched_class", description: "Class period plans, room changes and recurring lesson slots.", requiresClass: true },
  { key: "school", label: "School calendars", app: "sched_school", description: "Whole-school dates, closures, assemblies and term events.", adminOnly: true },
  { key: "academic", label: "Academic calendars", app: "sched_academic", description: "Term start and end, exam windows and reporting deadlines.", adminOnly: true },
  { key: "events", label: "Event management", app: "sched_events", description: "School events with venue, audience and share settings." },
  { key: "meetings", label: "Meeting coordination", app: "sched_meetings", description: "Staff and family meetings with agenda and room." },
  { key: "deadlines", label: "Deadline planning", app: "sched_deadlines", description: "Assignment, marking and reporting deadlines." },
  { key: "timezone", label: "Time zone handling", app: "sched_timezone", description: "Per-record IANA time zones and conversion notes." },
  { key: "recurring", label: "Recurring schedules", app: "sched_recurring", description: "Daily, weekly and monthly repeat rules with computed next dates." },
  { key: "sharing", label: "Calendar sharing", app: "sched_sharing", description: "Share calendars with named staff and track access." },
];

export function topicByKey(key: string): SchedulingTopic | undefined {
  return SCHED_TOPICS.find((topic) => topic.key === key);
}

export function topicsFor(user: SessionUser): SchedulingTopic[] {
  return SCHED_TOPICS.filter((topic) => !topic.adminOnly || user.role === "admin" || user.role === "principal");
}

export type SchedulingMeta = {
  date?: string;
  start_time?: string;
  end_time?: string;
  timezone?: string;
  repeat?: string;
  class_id?: string;
  class_name?: string;
  location?: string;
  labels?: string[];
  pinned?: boolean;
  archived?: boolean;
  shared_with?: string[];
  review?: { status?: string; note?: string; by?: string; at?: string } | null;
  created_by_name?: string;
  updated_by?: string;
  next_dates?: string[];
};

export function parseSchedMeta(raw: string | null | undefined): SchedulingMeta {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? (value as SchedulingMeta) : {};
  } catch {
    return {};
  }
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function validTimezone(value: string): boolean {
  if (!value) return true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export const REPEAT_VALUES = ["none", "daily", "weekly", "monthly"] as const;

export function repeatRule(value: unknown): string {
  const text = String(value ?? "none");
  return (REPEAT_VALUES as readonly string[]).includes(text) ? text : "none";
}

/** Next occurrences computed on read. No background scheduler is claimed. */
export function nextOccurrences(rule: string, date: string, count = 3): string[] {
  if (!date || rule === "none") return [];
  const base = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(base.getTime())) return [];
  const out: string[] = [];
  for (let i = 1; i <= count; i++) {
    const next = new Date(base);
    if (rule === "daily") next.setUTCDate(base.getUTCDate() + i);
    else if (rule === "weekly") next.setUTCDate(base.getUTCDate() + i * 7);
    else if (rule === "monthly") next.setUTCMonth(base.getUTCMonth() + i);
    else break;
    out.push(next.toISOString().slice(0, 10));
  }
  return out;
}

export type SchedulingRecord = {
  id: string;
  school_id: string | null;
  owner_id: string;
  app: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

export function canManageSchedRecord(user: SessionUser, record: SchedulingRecord): boolean {
  if (record.school_id !== user.school_id) return false;
  if (user.role === "admin" || user.role === "principal") return true;
  return record.owner_id === user.id;
}

export function canReadSchedRecord(user: SessionUser, record: SchedulingRecord): boolean {
  if (record.school_id !== user.school_id) return false;
  if (canManageSchedRecord(user, record)) return true;
  const meta = parseSchedMeta(record.meta);
  if (stringList(meta.shared_with).includes(user.id)) return true;
  return record.visibility === "school" && ["teacher", "admin", "principal", "librarian", "counselor", "it_admin", "assistant", "substitute"].includes(user.role);
}

export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
