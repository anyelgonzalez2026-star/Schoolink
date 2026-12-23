export const FAMILY_UPDATE_CATEGORIES = [
  "General",
  "Academics",
  "Attendance",
  "Events",
  "Health",
  "Safety",
  "Volunteer",
] as const;

export type FamilyUpdateCategory = (typeof FAMILY_UPDATE_CATEGORIES)[number];

export type FamilyUpdateMeta = {
  class_id?: string | null;
  class_name?: string | null;
  category?: FamilyUpdateCategory;
  priority?: "normal" | "high" | "urgent";
  pinned?: boolean;
  require_ack?: boolean;
  published_at?: string | null;
  notified_at?: string | null;
  updated_by?: string | null;
};

export type FamilyUpdateRow = {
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

export function parseFamilyMeta(value: string | null): FamilyUpdateMeta {
  try {
    const parsed = JSON.parse(value || "{}") as FamilyUpdateMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function familyCategory(value: unknown): FamilyUpdateCategory {
  return (FAMILY_UPDATE_CATEGORIES as readonly string[]).includes(String(value))
    ? (String(value) as FamilyUpdateCategory)
    : "General";
}

export function familyPriority(value: unknown): "normal" | "high" | "urgent" {
  return value === "high" || value === "urgent" ? value : "normal";
}

export function familyAudienceLabel(visibility: string): string {
  return visibility === "school" ? "Whole school" : "One class";
}

export function familyStatusTone(status: string): "green" | "amber" | "default" {
  if (status === "published") return "green";
  if (status === "draft") return "amber";
  return "default";
}
