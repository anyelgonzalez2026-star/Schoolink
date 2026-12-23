/**
 * Classroom management toolkit.
 *
 * Shared record shapes for classroom setup plans, roster notes, invitations and
 * the management verbs applied to existing class resources, groups,
 * participation and settings. Records stay in the generic `records` table so no
 * schema change is needed.
 */

export type ClassMeta = {
  class_id?: string;
  pinned?: boolean;
  archived?: boolean;
  labels?: string[];
  shared_with?: string[];
  shared_audience?: string | null;
  review?: {
    status?: string;
    note?: string;
    reviewer_id?: string;
    reviewer_name?: string;
    at?: string;
  } | null;
  [key: string]: unknown;
};

export type ToolkitTopic = {
  key: string;
  app: string;
  label: string;
  plural: string;
  audit: string;
};

export const TOOLKIT_TOPICS: ToolkitTopic[] = [
  { key: "setup", app: "class_setup_plan", label: "Classroom setup plan", plural: "Classroom setup plans", audit: "class.setup" },
  { key: "roster", app: "class_roster_note", label: "Roster note", plural: "Roster notes", audit: "class.roster" },
  { key: "invites", app: "class_invitation", label: "Invitation", plural: "Invitations", audit: "class.invite" },
  { key: "resources", app: "class_resource", label: "Class resource", plural: "Class resources", audit: "class.resource" },
  { key: "groups", app: "class_group", label: "Class group", plural: "Class groups", audit: "class.group" },
  { key: "participation", app: "class_participation", label: "Participation record", plural: "Participation records", audit: "class.participation" },
  { key: "settings", app: "class_settings", label: "Class settings", plural: "Class settings", audit: "class.settings" },
];

export const MANAGED_APPS = TOOLKIT_TOPICS.map((topic) => topic.app);
export const SETUP_LAYOUTS = ["rows", "pairs", "pods", "circle", "stations"] as const;
export const ROSTER_CATEGORIES = ["support", "accommodation", "concern", "celebration"] as const;
export const INVITE_ROLES = ["student", "co_teacher", "observer"] as const;

export function topicByApp(app: string): ToolkitTopic | undefined {
  return TOOLKIT_TOPICS.find((topic) => topic.app === app);
}

export function parseClassMeta(value: string | null | undefined): ClassMeta {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ClassMeta) : {};
  } catch {
    return {};
  }
}

export function labelsFrom(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 8);
}

export function cleanCode(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 20);
}

export function safeClassPath(classId: string, params: Record<string, string>): string {
  const query = new URLSearchParams({ tab: "manage", ...params });
  return `/classroom/${encodeURIComponent(classId)}?${query.toString()}`;
}

export function reviewTone(status: string | undefined): "green" | "amber" | "red" | "default" {
  if (status === "approved") return "green";
  if (status === "changes_requested") return "amber";
  if (status === "rejected") return "red";
  return "default";
}
