/**
 * Server client for the Cloudflare Agents SDK Worker (workers/schoolink-agent).
 * The Worker is private: it requires the shared bearer key held only by the
 * Schoolink server. Goal text is sent for the request and is not stored there.
 */

export type CloudflarePlanStep = { title: string; detail: string };
export type CloudflarePlan = {
  title: string;
  summary: string;
  steps: CloudflarePlanStep[];
  safety: string[];
  model: string;
};

export function cloudflareAgentConfigured(): boolean {
  return !!(process.env.CLOUDFLARE_AGENT_URL && process.env.SCHOOLINK_AGENT_KEY);
}

function agentUrl(schoolId: string): string {
  const base = (process.env.CLOUDFLARE_AGENT_URL || "").replace(/\/$/, "");
  const instance = `school-${schoolId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "default"}`;
  return `${base}/agents/schoolink-agent/${encodeURIComponent(instance)}/plan`;
}

export async function planWithCloudflareAgent(input: {
  goal: string;
  role: string;
  tools: string[];
  context?: string;
  schoolId: string;
}): Promise<CloudflarePlan> {
  if (!cloudflareAgentConfigured()) throw new Error("Cloudflare AI is not configured.");
  const response = await fetch(agentUrl(input.schoolId), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SCHOOLINK_AGENT_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      goal: input.goal,
      role: input.role,
      tools: input.tools,
      context: input.context,
    }),
    signal: AbortSignal.timeout(25_000),
  });
  const data = (await response.json().catch(() => null)) as
    | { ok?: boolean; error?: string; model?: string; plan?: Omit<CloudflarePlan, "model"> }
    | null;
  if (!response.ok || !data?.ok || !data.plan) {
    throw new Error(data?.error || `Cloudflare agent returned HTTP ${response.status}.`);
  }
  return { ...data.plan, model: data.model || "cloudflare-workers-ai" };
}
