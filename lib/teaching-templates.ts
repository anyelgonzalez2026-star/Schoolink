export const TEACHING_TEMPLATE_APP = "teacher_template";

export const TEMPLATE_CATEGORIES = [
  "Lesson",
  "Assessment",
  "Discussion",
  "Lab",
  "Project",
  "Intervention",
  "Routine",
  "Other",
] as const;

export const TEMPLATE_KINDS = [
  { value: "lesson", label: "Lesson plan" },
  { value: "prep", label: "Prep checklist" },
  { value: "task", label: "Teacher task" },
  { value: "feedback", label: "Feedback comment" },
] as const;

export const TEMPLATE_STATUSES = ["draft", "reviewed", "published", "archived", "active"] as const;

export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];
export type TemplateKind = (typeof TEMPLATE_KINDS)[number]["value"];

export type TeachingTemplateMeta = {
  kind?: TemplateKind;
  category?: TemplateCategory;
  tags?: string[];
  pinned?: boolean;
  shared_with?: string[];
  review_note?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  published_at?: string;
  updated_by?: string;
  objectives?: string;
  standards?: string;
  materials?: string;
  differentiation?: string;
  assessment?: string;
  items?: string[];
  priority?: string;
  feedback_text?: string;
};

export type TeachingTemplateRow = {
  id: string;
  school_id: string | null;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string | null;
};

export function templateMeta(value: string | null | undefined): TeachingTemplateMeta {
  try {
    const parsed = JSON.parse(value || "{}") as TeachingTemplateMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function templateCategory(value: unknown): TemplateCategory {
  return (TEMPLATE_CATEGORIES as readonly string[]).includes(String(value))
    ? (String(value) as TemplateCategory)
    : "Other";
}

export function templateKind(value: unknown): TemplateKind {
  return TEMPLATE_KINDS.some((entry) => entry.value === value) ? (value as TemplateKind) : "lesson";
}

export function templateTags(value: unknown): string[] {
  return String(value || "")
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => /^[a-z0-9][a-z0-9 -]{0,23}$/.test(tag))
    .filter((tag, index, all) => all.indexOf(tag) === index)
    .slice(0, 8);
}

export function templateStatus(value: unknown): (typeof TEMPLATE_STATUSES)[number] {
  return (TEMPLATE_STATUSES as readonly string[]).includes(String(value))
    ? (String(value) as (typeof TEMPLATE_STATUSES)[number])
    : "draft";
}

export function templateStatusLabel(value: string): string {
  if (value === "active") return "published";
  return value;
}

export function templateStatusTone(value: string): "green" | "amber" | "blue" | "red" | "default" {
  if (value === "published" || value === "active") return "green";
  if (value === "reviewed") return "blue";
  if (value === "draft") return "amber";
  if (value === "archived") return "red";
  return "default";
}

export function templateKindLabel(value: string | undefined): string {
  return TEMPLATE_KINDS.find((entry) => entry.value === value)?.label || "Lesson plan";
}

export function canReadTemplate(
  user: { id: string; school_id: string | null; role: string },
  row: TeachingTemplateRow
): boolean {
  if (!user.school_id || row.school_id !== user.school_id) return false;
  if (row.owner_id === user.id || ["admin", "principal"].includes(user.role)) return true;
  const meta = templateMeta(row.meta);
  if (row.status !== "published" && row.status !== "active") return false;
  if (row.visibility === "school") return true;
  return (meta.shared_with || []).includes(user.id);
}

export function canManageTemplate(
  user: { id: string; school_id: string | null; role: string },
  row: TeachingTemplateRow
): boolean {
  return !!user.school_id && row.school_id === user.school_id &&
    (row.owner_id === user.id || ["admin", "principal"].includes(user.role));
}
