/**
 * Parent communication wave-13 record helpers.
 * Six topics: parent accounts, verified family links, teacher communication,
 * school announcements, translation/accessibility review and conference
 * coordination. Every topic stores a real record or acts on a real row.
 */

export type FamilyTopic =
  | "parent_account"
  | "family_link"
  | "teacher_message"
  | "announcement"
  | "translation_review"
  | "conference";

export type FamilyCommMeta = {
  student_id?: string;
  guardian_id?: string;
  parent_user_id?: string;
  link_id?: string;
  labels?: string[];
  pinned?: boolean;
  shared_with?: string[];
  notified_at?: string | null;
  notified_count?: number;
  review?: { status?: string; note?: string; by?: string; at?: string };
  language?: string;
  source_text?: string;
  translated_text?: string;
  starts_at?: string;
  location?: string;
  [key: string]: unknown;
};

export const TOPICS: Array<{ key: FamilyTopic; app: string; label: string; icon: string; adminOnly?: boolean }> = [
  { key: "parent_account", app: "family_parent_account", label: "Parent accounts", icon: "users" },
  { key: "family_link", app: "family_link_meta", label: "Verified family links", icon: "link" },
  { key: "teacher_message", app: "family_teacher_message", label: "Teacher communication", icon: "message" },
  { key: "announcement", app: "announcement_meta", label: "School announcements", icon: "megaphone", adminOnly: true },
  { key: "translation_review", app: "family_translation_review", label: "Translation and accessibility", icon: "translate" },
  { key: "conference", app: "conference_slot", label: "Conference coordination", icon: "calendar" },
];

export function topicByKey(key: string): (typeof TOPICS)[number] {
  return TOPICS.find((topic) => topic.key === key) || TOPICS[0];
}

export function topicByApp(app: string): (typeof TOPICS)[number] | undefined {
  return TOPICS.find((topic) => topic.app === app);
}

export function parseFamilyMeta(value: string | null): FamilyCommMeta {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? (parsed as FamilyCommMeta) : {};
  } catch {
    return {};
  }
}

export function labelsFrom(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((label) => label.trim().slice(0, 32))
    .filter(Boolean)
    .slice(0, 8);
}

export function uniqueIds(values: unknown[]): string[] {
  return [...new Set(values.map((value) => String(value || "").trim()).filter((value) => /^[A-Za-z0-9_-]{2,80}$/.test(value)))];
}

export const REVIEW_DECISIONS = ["approved", "changes_requested", "rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export function decisionFrom(value: unknown): ReviewDecision {
  const raw = String(value ?? "");
  if (raw === "approved" || raw === "changes_requested" || raw === "rejected") return raw;
  throw new Error("Choose a valid review decision.");
}

export function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: Array<Record<string, unknown>>, headers: string[]): string {
  return [headers.join(","), ...rows.map((row) => headers.map((header) => csvCell(row[header])).join(","))].join("\n");
}
