export const NOTIFICATION_CATEGORIES = [
  "announcements",
  "assignments",
  "assessments",
  "agents",
  "achievements",
  "classroom",
  "clubs",
  "conferences",
  "docs",
  "drive",
  "events",
  "extensions",
  "family",
  "forms",
  "games",
  "grades",
  "integrations",
  "learning",
  "library",
  "marketplace",
  "meetings",
  "messages",
  "operations",
  "scheduling",
  "security",
  "submissions",
  "teacher_tools",
  "workflows",
] as const;

export const STAFF_AUDIENCE_ROLES = [
  "teacher",
  "principal",
  "admin",
  "librarian",
  "counselor",
  "it_admin",
  "substitute",
  "assistant",
] as const;

export const AUDIENCE_OPTIONS = [
  { value: "self", label: "Only me" },
  { value: "class", label: "One class and its verified families" },
  { value: "school", label: "Everyone in the school" },
  { value: "staff", label: "All school staff" },
  { value: "students", label: "All students" },
  { value: "parents", label: "All verified parents" },
] as const;

export type Audience = (typeof AUDIENCE_OPTIONS)[number]["value"] | "role";
export type ReminderPriority = "normal" | "high" | "urgent";
export type ReminderRecurrence = "none" | "daily" | "weekly" | "monthly";

export type ReminderMeta = {
  due_at?: string;
  audience?: Audience;
  class_id?: string | null;
  role?: string | null;
  priority?: ReminderPriority;
  recurrence?: ReminderRecurrence;
  link?: string | null;
  created_by?: string;
  sent_at?: string | null;
  last_sent_at?: string | null;
  next_due_at?: string | null;
  sent_count?: number;
  recipient_count?: number;
  error?: string | null;
};

export function parseReminderRecurrence(value: unknown): ReminderRecurrence {
  return value === "daily" || value === "weekly" || value === "monthly" ? value : "none";
}

function addMonthsClamped(date: Date, months: number): Date {
  const day = date.getUTCDate();
  const first = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1,
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, lastDay));
  return first;
}

/** Returns the next occurrence strictly after now, catching up overdue schedules. */
export function nextReminderDue(value: string, recurrence: ReminderRecurrence, from = new Date()): string | null {
  if (recurrence === "none") return null;
  const start = new Date(value);
  if (Number.isNaN(start.getTime())) return null;
  let candidate = start;
  for (let guard = 0; guard < 5000 && candidate.getTime() <= from.getTime(); guard++) {
    if (recurrence === "daily") candidate = new Date(candidate.getTime() + 86400000);
    else if (recurrence === "weekly") candidate = new Date(candidate.getTime() + 7 * 86400000);
    else candidate = addMonthsClamped(candidate, 1);
  }
  return candidate > from ? candidate.toISOString() : null;
}

/** Converts a datetime-local wall time in the school time zone to UTC ISO. */
export function parseReminderDue(raw: unknown, timeZone: string): string | null {
  const value = String(raw ?? "").trim().slice(0, 60);
  if (!value) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const [, y, mo, d, h, mi, sec] = match.map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi, sec || 0);
  if (Number.isNaN(guess)) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const offsetAt = (instant: number): number => {
    const parts = formatter.formatToParts(new Date(instant));
    const part = (type: string) => Number(parts.find((item) => item.type === type)?.value || 0);
    return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second")) - instant;
  };
  const first = guess - offsetAt(guess);
  const corrected = guess - offsetAt(first);
  const result = new Date(corrected);
  return Number.isNaN(result.getTime()) ? null : result.toISOString();
}

export type DeliveryMeta = {
  channel?: string;
  status?: string;
  detail?: string;
  recipients?: number;
  reminder_id?: string;
  alert_id?: string;
  checked_at?: string;
};

export type NotificationPrefs = {
  email: number;
  push: number;
  browser: number;
  quiet_start: string;
  quiet_end: string;
  digest: string;
  categories: string | null;
};

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function safeReminderLink(raw: unknown): string {
  const value = String(raw ?? "").trim().slice(0, 600);
  if (!value) return "";
  return value.startsWith("/") && !value.startsWith("//") ? value : "";
}

export function safeNotificationReturn(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value.startsWith("/notifications")) return "/notifications";
  return value.slice(0, 500);
}

export function reminderAudienceLabel(meta: ReminderMeta): string {
  if (meta.audience === "class") return meta.class_id ? "Class and verified families" : "Class";
  if (meta.audience === "role") return `Role: ${meta.role || "selected role"}`;
  const option = AUDIENCE_OPTIONS.find((item) => item.value === meta.audience);
  return option?.label || "Only me";
}

export function deliveryChannelLabel(channel: string): string {
  if (channel === "in_app") return "In-app inbox";
  if (channel === "browser") return "Browser notification";
  if (channel === "email") return "Email";
  if (channel === "push") return "Push";
  if (channel === "sms") return "SMS";
  return channel;
}

export function deliveryStatusTone(status: string): "green" | "amber" | "red" | "default" {
  if (status === "delivered" || status === "working") return "green";
  if (status === "client" || status === "permission") return "amber";
  if (status === "blocked" || status === "failed") return "red";
  return "default";
}

export const DELIVERY_CHANNELS = [
  { key: "in_app", label: "In-app inbox", status: "delivered", detail: "Stored for the signed-in recipient." },
  { key: "browser", label: "Browser notification", status: "client", detail: "Requires browser permission; no provider key." },
  { key: "email", label: "Email", status: "blocked", detail: "No email provider or sender credential is configured." },
  { key: "push", label: "Push", status: "blocked", detail: "No push provider or device registration is configured." },
  { key: "sms", label: "SMS", status: "blocked", detail: "No SMS provider is configured." },
] as const;
