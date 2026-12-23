import { canAccessClass, isSchoolAdmin, type SessionUser } from "./auth";

/** Record types that the Teacher Tools workspace manages. */
export const TEACHER_TOOL_APPS = [
  "lesson_plan",
  "teaching_material",
  "prep_checklist",
  "differentiation_group",
  "teacher_workspace",
  "feedback_bank",
  "teacher_collab",
  "teacher_task",
  "teacher_report",
] as const;

export type TeacherToolApp = (typeof TEACHER_TOOL_APPS)[number];

export const TEACHER_APP_LABELS: Record<TeacherToolApp, string> = {
  lesson_plan: "Lesson plan",
  teaching_material: "Teaching material",
  prep_checklist: "Prep checklist",
  differentiation_group: "Differentiation group",
  teacher_workspace: "Teacher workspace",
  feedback_bank: "Feedback comment",
  teacher_collab: "Collaboration note",
  teacher_task: "Teacher task",
  teacher_report: "Teacher report",
};

export const REVIEW_DECISIONS = ["approved", "changes_requested"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const WORKSPACE_LAYOUTS = ["board", "grid", "list"] as const;
export type WorkspaceLayout = (typeof WORKSPACE_LAYOUTS)[number];

export const WORKSPACE_WIDGETS = [
  "lesson_plans",
  "materials",
  "prep",
  "tasks",
  "collab",
  "reports",
  "calendar",
] as const;

export type TeacherRecordLike = {
  id: string;
  school_id: string;
  app: string;
  owner_id: string;
  title: string;
  subtitle?: string | null;
  body?: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at?: string;
  updated_at?: string;
  owner_name?: string;
};

export function isTeacherToolApp(value: unknown): value is TeacherToolApp {
  return TEACHER_TOOL_APPS.includes(String(value) as TeacherToolApp);
}

export function parseTeacherMeta<T extends Record<string, unknown> = Record<string, unknown>>(
  value: string | null | undefined
): T & Record<string, unknown> {
  if (!value) return {} as T & Record<string, unknown>;
  try {
    const parsed = JSON.parse(value) as unknown;
    return (parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}) as T & Record<string, unknown>;
  } catch {
    return {} as T & Record<string, unknown>;
  }
}

export function canManageTeacherRecord(user: SessionUser, rec: TeacherRecordLike): boolean {
  return !!user.school_id && rec.school_id === user.school_id && (rec.owner_id === user.id || isSchoolAdmin(user));
}

/** Read access mirrors the page checks: owner, admin, named staff, school, or class staff. */
export async function canReadTeacherRecord(user: SessionUser, rec: TeacherRecordLike): Promise<boolean> {
  if (!user.school_id || rec.school_id !== user.school_id) return false;
  if (rec.owner_id === user.id || isSchoolAdmin(user)) return true;
  const meta = parseTeacherMeta(rec.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  if (shared.includes(user.id)) return true;
  if (rec.visibility === "school") return true;
  const classId = typeof meta.class_id === "string" ? meta.class_id : "";
  if (rec.visibility === "class" && classId) return canAccessClass(user, classId);
  return false;
}

export function reviewMeta(rec: TeacherRecordLike): {
  status: string;
  note: string;
  reviewer: string;
  reviewedAt: string;
} {
  const meta = parseTeacherMeta<Record<string, unknown>>(rec.meta);
  const review = meta.review && typeof meta.review === "object" && !Array.isArray(meta.review)
    ? (meta.review as Record<string, unknown>)
    : {};
  return {
    status: String(review.status || ""),
    note: String(review.note || ""),
    reviewer: String(review.reviewer_name || ""),
    reviewedAt: String(review.reviewed_at || ""),
  };
}

export function shareCount(rec: TeacherRecordLike): number {
  const meta = parseTeacherMeta(rec.meta);
  return Array.isArray(meta.shared_with) ? meta.shared_with.length : 0;
}

export function isPinned(rec: TeacherRecordLike): boolean {
  return parseTeacherMeta(rec.meta).pinned === true;
}

export function labelsOf(rec: TeacherRecordLike): string[] {
  const meta = parseTeacherMeta(rec.meta);
  return Array.isArray(meta.labels) ? meta.labels.map(String).slice(0, 12) : [];
}

/** Only allow an in-app Teacher Tools path as a redirect target. */
export function safeTeacherReturn(value: unknown, fallback = "/teacher-tools"): string {
  const raw = String(value ?? "").trim();
  if (!raw.startsWith("/teacher-tools")) return fallback;
  if (raw.startsWith("//") || raw.includes("\\") || raw.includes("\n") || raw.includes("\r")) return fallback;
  return raw.slice(0, 400);
}

export function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[\",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildTeacherCsv(header: string[], rows: Array<Array<string | number>>): string {
  return [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
}
