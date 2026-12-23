export const SCHOOL_RESOURCE_APP = "school_resource";

export const RESOURCE_CATEGORIES = [
  "Handbook",
  "Policy",
  "Template",
  "Family guide",
  "Operations",
  "Training",
  "Other",
] as const;

export const RESOURCE_AUDIENCES = [
  { value: "staff", label: "Staff" },
  { value: "students", label: "Students" },
  { value: "families", label: "Families" },
  { value: "school", label: "Whole school" },
] as const;

export const RESOURCE_STATUSES = ["draft", "reviewed", "published", "archived"] as const;

export type ResourceAudience = (typeof RESOURCE_AUDIENCES)[number]["value"];
export type ResourceStatus = (typeof RESOURCE_STATUSES)[number];

export type SchoolResourceMeta = {
  category?: string;
  audience?: ResourceAudience;
  tags?: string[];
  pinned?: boolean;
  review_note?: string;
  reviewed_by?: string;
  reviewed_at?: string;
};

export type SchoolResource = {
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
  owner_name?: string;
};

export function isResourceAdmin(user: { role: string } | null | undefined): boolean {
  return !!user && ["admin", "principal"].includes(user.role);
}

export function resourceMeta(value: string | null | undefined): SchoolResourceMeta {
  try {
    const parsed = JSON.parse(value || "{}") as SchoolResourceMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function resourceTags(value: unknown): string[] {
  return String(value || "")
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .filter((tag) => /^[a-z0-9][a-z0-9 -]{0,23}$/.test(tag))
    .filter((tag, index, all) => all.indexOf(tag) === index)
    .slice(0, 8);
}

export function resourceAudience(value: unknown): ResourceAudience {
  return RESOURCE_AUDIENCES.some((entry) => entry.value === value) ? (value as ResourceAudience) : "staff";
}

export function resourceStatus(value: unknown): ResourceStatus {
  return RESOURCE_STATUSES.includes(value as ResourceStatus) ? (value as ResourceStatus) : "draft";
}

export function audienceLabel(value: string): string {
  return RESOURCE_AUDIENCES.find((entry) => entry.value === value)?.label || "Staff";
}

export function statusTone(value: string): "default" | "green" | "amber" | "red" | "blue" {
  if (value === "published") return "green";
  if (value === "reviewed") return "blue";
  if (value === "draft") return "amber";
  if (value === "archived") return "red";
  return "default";
}

export function resourceSummary(row: SchoolResource): string {
  const meta = resourceMeta(row.meta);
  return `${row.title} · ${meta.category || row.subtitle || "General"} · ${audienceLabel(row.visibility)}`;
}
