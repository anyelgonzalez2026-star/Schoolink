import type { SessionUser } from "./auth";
import type { AgentRow } from "./agents";

export const AGENT_ADMIN_ROLES = ["admin", "principal", "it_admin"] as const;
export const AGENT_MARKETPLACE_CATEGORIES = [
  "Teaching", "Planning", "Assessment", "Study", "Family communication", "School operations", "Research",
] as const;

export type CoordinationAssignment = {
  agent_id: string;
  agent_name: string;
  run_id?: string;
  run_status?: string;
  approval_status?: string;
  error?: string;
};

export type CoordinationMeta = {
  goal?: string;
  class_id?: string | null;
  requested_by?: string;
  requested_by_name?: string;
  started_at?: string;
  finished_at?: string;
  assignments?: CoordinationAssignment[];
  note?: string;
};

export type MarketplaceMeta = {
  source_agent_id?: string;
  source_school_id?: string;
  author_name?: string;
  category?: string;
  tags?: string[];
  version?: number;
  public?: boolean;
  share_instructions?: boolean;
  snapshot?: {
    name?: string;
    description?: string;
    instructions?: string;
    tools?: string[];
    autonomy?: string;
    min_age?: number;
  };
  reviewed_by?: string;
  reviewed_at?: string;
  published_at?: string;
  installs?: number;
  summary?: string;
};

export type AgentModelMeta = {
  provider?: string;
  context_limit?: number;
  status?: string;
  notes?: string;
  approved_by?: string;
  approved_at?: string;
};

export function isAgentAdmin(role: string): boolean {
  return (AGENT_ADMIN_ROLES as readonly string[]).includes(role);
}

export function canPublishAgent(role: string): boolean {
  return ["teacher", "assistant", "substitute", "principal", "admin", "counselor", "librarian", "it_admin"].includes(role);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function canRunAgent(user: SessionUser, agent: AgentRow): boolean {
  if (agent.status !== "active") return false;
  if (agent.school_id !== user.school_id) return false;
  if (agent.min_age > 0 && user.role === "student") return false;
  if (agent.system === 1) {
    if (/teacher/i.test(agent.name)) return ["teacher", "assistant", "substitute", "principal", "admin", "counselor"].includes(user.role);
    if (/student/i.test(agent.name)) return ["student", "teacher", "assistant", "principal", "admin"].includes(user.role);
    if (/parent/i.test(agent.name)) return ["parent", "principal", "admin"].includes(user.role);
    return true;
  }
  return agent.owner_id === user.id || agent.visibility === "school" || isAgentAdmin(user.role);
}

export function coordinationTone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (status === "completed") return "green";
  if (status === "awaiting_approval") return "amber";
  if (status === "failed" || status === "partial") return "red";
  if (status === "running" || status === "launched") return "blue";
  return "default";
}
