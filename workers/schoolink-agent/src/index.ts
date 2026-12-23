import { Agent, routeAgentRequest } from "agents";

/**
 * Schoolink planning agent.
 * Runs on Cloudflare Workers with a Workers AI binding. Every agent instance is
 * a Durable Object with its own SQLite state. The public URL is protected by a
 * shared bearer key that only the Schoolink server holds.
 */

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const MAX_GOAL = 1200;
const MAX_CONTEXT = 2000;

type AiResult = {
  response?: string;
  choices?: Array<{ message?: { content?: string } }>;
  usage?: Record<string, number>;
};

type Env = Cloudflare.Env & { SCHOOLINK_AGENT_KEY: string };

type PlanStep = { title: string; detail: string };
type Plan = { title: string; summary: string; steps: PlanStep[]; safety: string[] };
type RunRecord = { at: string; model: string; chars: number };
type State = { runs: RunRecord[] };

function bearer(request: Request): string {
  const header = request.headers.get("Authorization") || "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function textFrom(result: unknown): string {
  const r = result as AiResult;
  if (typeof r?.response === "string") return r.response;
  const choice = r?.choices?.[0]?.message?.content;
  return typeof choice === "string" ? choice : "";
}

function parsePlan(raw: string): Plan | null {
  let text = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  text = text.slice(start, end + 1);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.title !== "string" || typeof v.summary !== "string") return null;
  if (!Array.isArray(v.steps) || v.steps.length < 1) return null;
  const steps: PlanStep[] = [];
  for (const item of v.steps) {
    if (!item || typeof item !== "object") return null;
    const s = item as Record<string, unknown>;
    if (typeof s.title !== "string" || typeof s.detail !== "string") return null;
    steps.push({ title: s.title.slice(0, 120), detail: s.detail.slice(0, 500) });
  }
  const safety = Array.isArray(v.safety)
    ? v.safety.filter((s): s is string => typeof s === "string").slice(0, 6).map((s) => s.slice(0, 300))
    : [];
  return {
    title: v.title.slice(0, 120),
    summary: v.summary.slice(0, 800),
    steps: steps.slice(0, 8),
    safety,
  };
}

function promptFor(goal: string, role: string, tools: string[], context: string): string {
  return [
    "You are Schoolink, a careful planning agent for a K-12 school.",
    "You do not take actions. A person reviews and approves every consequential step.",
    "Never request or repeat student personal data. Never assign grades. Never claim to send messages or change permissions.",
    `The caller's role is: ${role || "unknown"}.`,
    `Approved tools: ${tools.length ? tools.join(", ") : "none"}.`,
    context ? `Authorized context: ${context}` : "No extra context was supplied.",
    "",
    `Goal: ${goal}`,
    "",
    "Return ONLY a JSON object with this shape:",
    '{"title":"short title","summary":"one or two sentences","steps":[{"title":"step name","detail":"what the person should do"}],"safety":["action that needs human approval"]}',
    "Use 3 to 6 steps. Write in plain English. Keep each detail under 60 words.",
  ].join("\n");
}

export class SchoolinkAgent extends Agent<Env, State> {
  initialState: State = { runs: [] };

  async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.endsWith("/health")) {
      return Response.json({ ok: true, agent: "schoolink", model: MODEL, runs: this.state.runs.length });
    }

    if (!url.pathname.endsWith("/plan")) {
      return Response.json({ ok: false, error: "Not found. Use /plan." }, { status: 404 });
    }
    if (request.method !== "POST") {
      return Response.json({ ok: false, error: "Use POST." }, { status: 405 });
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
    }

    const goal = typeof body.goal === "string" ? body.goal.trim() : "";
    if (goal.length < 4 || goal.length > MAX_GOAL) {
      return Response.json({ ok: false, error: `Goal must be 4 to ${MAX_GOAL} characters.` }, { status: 400 });
    }
    const role = typeof body.role === "string" ? body.role.slice(0, 40) : "";
    const context = typeof body.context === "string" ? body.context.slice(0, MAX_CONTEXT) : "";
    const tools = Array.isArray(body.tools)
      ? body.tools.filter((t): t is string => typeof t === "string").slice(0, 20)
      : [];

    try {
      const result = await this.env.AI.run(MODEL, {
        messages: [
          { role: "system", content: promptFor(goal, role, tools, context) },
          { role: "user", content: goal },
        ],
        max_tokens: 700,
        temperature: 0.2,
      });

      const raw = textFrom(result);
      const plan = parsePlan(raw);
      if (!plan) {
        console.error("schoolink_agent_invalid_plan", raw.slice(0, 300));
        return Response.json({ ok: false, error: "The model did not return a valid plan. Try again." }, { status: 502 });
      }

      const run: RunRecord = { at: new Date().toISOString(), model: MODEL, chars: goal.length };
      this.setState({ runs: [...this.state.runs, run].slice(-20) });

      return Response.json({
        ok: true,
        model: MODEL,
        plan,
        usage: (result as AiResult).usage ?? null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("schoolink_agent_failed", message);
      return Response.json({ ok: false, error: `Agent model call failed: ${message}` }, { status: 500 });
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const guarded = url.pathname === "/" || url.pathname.startsWith("/agents/");
    if (guarded && !safeEqual(bearer(request), env.SCHOOLINK_AGENT_KEY)) {
      return Response.json({ ok: false, error: "Unauthorized." }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
    }
    if (url.pathname === "/") {
      return Response.json({ ok: true, service: "schoolink-agent", model: MODEL });
    }
    return (await routeAgentRequest(request, env)) ?? Response.json({ ok: false, error: "Not found." }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
