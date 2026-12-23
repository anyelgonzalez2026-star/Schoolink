export type AgentControlKind =
  | "profile" | "instruction" | "tool" | "approval" | "memory" | "marketplace" | "model";

export type AgentControlMeta = {
  kind?: AgentControlKind;
  agent_id?: string;
  labels?: string[];
  pinned?: boolean;
  shared_with?: string[];
  notified?: number;
  review?: { status?: string; note?: string; by?: string; by_name?: string; at?: string };
  workflow_steps?: string;
  approvers?: string[];
  memory_scope?: string;
  version?: number;
  provider?: string;
  listing_category?: string;
  summary?: string;
  public?: boolean;
};

export const CONTROL_KINDS: Record<
  AgentControlKind,
  { label: string; app: string; adminOnly?: boolean; description: string }
> = {
  profile: { label: "Agent profiles", app: "agent_control", description: "Named agents, owners, visibility and age limits." },
  instruction: { label: "Agent instructions", app: "agent_control", description: "System instructions and behaviour rules." },
  tool: { label: "Tool permissions", app: "agent_control", description: "Tools an agent may request. A grant is policy, not live access." },
  approval: { label: "Human approval workflows", app: "agent_approval_workflow", adminOnly: true, description: "Who must approve an agent action before it runs." },
  memory: { label: "Agent memory controls", app: "agent_memory_control", description: "What an agent may remember and for how long." },
  marketplace: { label: "Agent marketplace", app: "agent_marketplace", description: "Published agent templates and their review state." },
  model: { label: "Local model management", app: "agent_model", adminOnly: true, description: "Approved model profiles. Records do not start a model call." },
};

export const CONTROL_TABS = Object.keys(CONTROL_KINDS) as AgentControlKind[];

export function controlKind(value: unknown): AgentControlKind {
  const key = String(value ?? "") as AgentControlKind;
  if (!CONTROL_TABS.includes(key)) throw new Error("Unknown agent control type.");
  return key;
}

export function controlMeta(raw: string | null | undefined): AgentControlMeta {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? (value as AgentControlMeta) : {};
  } catch {
    return {};
  }
}

export function controlLabel(kind: AgentControlKind): string {
  return CONTROL_KINDS[kind].label;
}
