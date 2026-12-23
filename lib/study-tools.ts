import { NextResponse } from "next/server";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";

/** Record-backed study tools that extend the core sets/cards workflow. */
export const STUDY_TOOL_APPS = {
  setFlag: "study_set_flag",
  cardReview: "study_card_review",
  repetitionPlan: "study_repetition_plan",
  generation: "study_generation",
  questionFormat: "study_question_format",
  mistakeNote: "study_mistake_note",
  libraryShelf: "study_library_shelf",
  analyticsView: "study_analytics_view",
} as const;

export const REPETITION_STRATEGIES = [
  { key: "gentle", label: "Gentle", detail: "Shorter daily queue, longer gaps between new cards." },
  { key: "balanced", label: "Balanced", detail: "Default mix of new and review cards." },
  { key: "intense", label: "Intense", detail: "Larger daily queue for a near exam." },
] as const;

export const QUESTION_FORMAT_KINDS = [
  { key: "mcq", label: "Multiple choice" },
  { key: "tf", label: "True / false" },
  { key: "short", label: "Written answer" },
  { key: "matching", label: "Matching pairs" },
  { key: "cloze", label: "Cloze deletion" },
] as const;

export const ANALYTICS_METRICS = [
  { key: "reviews", label: "Reviews completed" },
  { key: "accuracy", label: "Accuracy" },
  { key: "streak", label: "Study streak" },
  { key: "due", label: "Cards due" },
] as const;

export type ToolMeta = {
  set_id?: string | null;
  set_title?: string | null;
  quiz_id?: string | null;
  card_id?: string | null;
  class_id?: string | null;
  daily_limit?: number;
  strategy?: string;
  start_date?: string | null;
  note?: string;
  tags?: string[];
  kind?: string;
  instructions?: string;
  example?: string;
  default_points?: number;
  format?: string;
  count?: number;
  subject?: string | null;
  set_ids?: string[];
  scope?: string;
  metric?: string;
  range_days?: number;
  shared_with?: string[];
  shared_classes?: string[];
  pinned?: boolean;
  archived?: boolean;
  favorite?: boolean;
  decision?: string;
  feedback?: string;
  teacher_note?: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_status?: string | null;
  flag?: string;
  target_reviews?: number;
  target_cards?: number;
  due_date?: string | null;
  feedback_note?: string;
};

export function toolMeta(value: string | null | undefined): ToolMeta {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as ToolMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function clean(value: unknown, max = 1000): string {
  return String(value ?? "").trim().slice(0, max);
}

export function intIn(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

export function boolValue(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

export function listValue(value: unknown, max = 20): string[] {
  const values = Array.isArray(value) ? value : String(value ?? "").split(",");
  return [...new Set(values.map((item) => clean(item, 80)).filter(Boolean))].slice(0, max);
}

export function tagsValue(value: unknown): string[] {
  return [...new Set(String(value ?? "").split(/[,;]/).map((tag) => clean(tag, 40)).filter(Boolean))].slice(0, 12);
}

export function canReviewStudyWork(user: SessionUser): boolean {
  return isStaff(user) || isSchoolAdmin(user);
}

export function isStudyManager(user: SessionUser, ownerId: string): boolean {
  return user.id === ownerId || isSchoolAdmin(user);
}

/** Shared read rule for author-owned study tool records. */
export function canReadToolRecord(
  user: SessionUser,
  row: { owner_id: string; school_id: string | null; visibility: string; meta: string | null },
  classIds: Set<string> = new Set()
): boolean {
  if (!user.school_id || row.school_id !== user.school_id) return false;
  if (user.role === "district_admin") return false;
  if (row.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = toolMeta(row.meta);
  if ((meta.shared_with || []).includes(user.id)) return true;
  if ((meta.shared_classes || []).some((id) => classIds.has(id))) return true;
  if (row.visibility === "school") return true;
  return false;
}

export function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  // Prevent spreadsheet formula injection from user-supplied text.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvResponse(
  header: string[],
  rows: Array<Array<string | number | boolean | null | undefined>>,
  filename: string
): NextResponse {
  const body = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n");
  return new NextResponse(`\uFEFF${body}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function strategyLabel(key: string | null | undefined): string {
  return REPETITION_STRATEGIES.find((item) => item.key === key)?.label || "Balanced";
}

export function questionFormatLabel(key: string | null | undefined): string {
  return QUESTION_FORMAT_KINDS.find((item) => item.key === key)?.label || "Multiple choice";
}

export function metricLabel(key: string | null | undefined): string {
  return ANALYTICS_METRICS.find((item) => item.key === key)?.label || "Reviews completed";
}
