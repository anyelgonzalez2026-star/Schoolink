export const CLASSROOM_ROUTINE_APP = "classroom_routine";

export const ROUTINE_CATEGORIES = [
  "Arrival",
  "Transition",
  "Dismissal",
  "Materials",
  "Discussion",
  "Safety",
  "Other",
] as const;

export type RoutineCategory = (typeof ROUTINE_CATEGORIES)[number];

export const ROUTINE_AUDIENCES = [
  { value: "class", label: "Students and families" },
  { value: "families", label: "Families only" },
  { value: "staff", label: "Class staff only" },
] as const;

export type RoutineAudience = (typeof ROUTINE_AUDIENCES)[number]["value"];

export const ROUTINE_STATUSES = ["draft", "published", "archived"] as const;
export type RoutineStatus = (typeof ROUTINE_STATUSES)[number];

export type ClassroomRoutineMeta = {
  class_id?: string | null;
  class_name?: string | null;
  category?: RoutineCategory;
  schedule?: string | null;
  audience?: RoutineAudience;
  pinned?: boolean;
  review_note?: string;
  reviewed_by?: string;
  reviewed_at?: string;
  updated_by?: string;
};

export type ClassroomRoutine = {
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

export function parseRoutineMeta(value: string | null | undefined): ClassroomRoutineMeta {
  try {
    const parsed = JSON.parse(value || "{}") as ClassroomRoutineMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function routineCategory(value: unknown): RoutineCategory {
  return (ROUTINE_CATEGORIES as readonly string[]).includes(String(value))
    ? (String(value) as RoutineCategory)
    : "Other";
}

export function routineAudience(value: unknown): RoutineAudience {
  return ROUTINE_AUDIENCES.some((entry) => entry.value === value)
    ? (value as RoutineAudience)
    : "class";
}

export function routineAudienceLabel(value: string): string {
  return ROUTINE_AUDIENCES.find((entry) => entry.value === value)?.label || "Students and families";
}

export function routineStatus(value: unknown): RoutineStatus {
  return (ROUTINE_STATUSES as readonly string[]).includes(String(value))
    ? (String(value) as RoutineStatus)
    : "draft";
}

export function routineStatusTone(value: string): "green" | "amber" | "red" | "default" {
  if (value === "published") return "green";
  if (value === "draft") return "amber";
  if (value === "archived") return "red";
  return "default";
}
