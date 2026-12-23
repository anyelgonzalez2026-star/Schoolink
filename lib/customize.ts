import type { SessionUser } from "@/lib/auth";
import { isSchoolAdmin } from "@/lib/auth";

export type CustomizeRecord = {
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
  owner_name?: string;
  school_name?: string | null;
};

export type ListingMeta = {
  category?: string;
  subject?: string;
  grade?: string;
  tags?: string[];
  version?: number;
  content?: string;
  public?: boolean;
};

export type LibraryMeta = {
  category?: string;
  target_school_id?: string;
  target_school_name?: string;
  items?: string[];
};

export type WorkflowStep = { title: string; role: string; days: number };
export type WorkflowMeta = { category?: string; steps?: WorkflowStep[] };
export type WorkflowRunData = { status?: string; step?: number; started_by?: string; started_at?: string; completed_at?: string };

export const LISTING_CATEGORIES = [
  "Template",
  "Worksheet",
  "Activity",
  "Lesson plan",
  "Assessment",
  "Design",
  "Agent",
  "Resource",
] as const;

export const WORKFLOW_ROLES = [
  "teacher",
  "assistant",
  "substitute",
  "counselor",
  "librarian",
  "admin",
  "principal",
  "student",
  "parent",
] as const;

export const WIDGETS = [
  "classes",
  "assignments",
  "calendar",
  "notifications",
  "agents",
  "reports",
  "files",
  "messages",
] as const;

export const ACCENTS: Record<string, { color: string; dark: string; soft: string }> = {
  blue: { color: "#2563eb", dark: "#1d4ed8", soft: "#eaf1ff" },
  teal: { color: "#0e7490", dark: "#155e75", soft: "#e6f7fa" },
  purple: { color: "#6d28d9", dark: "#5b21b6", soft: "#f1eafe" },
  green: { color: "#15803d", dark: "#166534", soft: "#e8f7ee" },
  amber: { color: "#b45309", dark: "#92400e", soft: "#fff4e5" },
  red: { color: "#b91c1c", dark: "#991b1b", soft: "#fdecec" },
};

export function parseMeta<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value) as T;
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function canViewListing(user: SessionUser, rec: CustomizeRecord): boolean {
  if (rec.owner_id === user.id) return true;
  if (rec.school_id && rec.school_id === user.school_id) {
    return rec.status === "published" || isSchoolAdmin(user);
  }
  return rec.status === "published" && rec.visibility === "public";
}

export function canManageListing(user: SessionUser, rec: CustomizeRecord): boolean {
  return rec.owner_id === user.id || (!!user.school_id && rec.school_id === user.school_id && isSchoolAdmin(user));
}

export function listingMeta(rec: CustomizeRecord): ListingMeta {
  return parseMeta<ListingMeta>(rec.meta, {});
}

export function libraryMeta(rec: CustomizeRecord): LibraryMeta {
  return parseMeta<LibraryMeta>(rec.meta, {});
}

export function workflowMeta(rec: CustomizeRecord): WorkflowMeta {
  return parseMeta<WorkflowMeta>(rec.meta, { steps: [] });
}

export function workflowRunData(value: string | null): WorkflowRunData {
  return parseMeta<WorkflowRunData>(value, {});
}
