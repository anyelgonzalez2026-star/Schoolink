#!/usr/bin/env node
/**
 * Real integration test for the deployed Schoolink agent Worker.
 * Requires CLOUDFLARE_AGENT_URL and SCHOOLINK_AGENT_KEY in the environment.
 */
import process from "node:process";

const base = (process.env.CLOUDFLARE_AGENT_URL || "").replace(/\/$/, "");
const key = process.env.SCHOOLINK_AGENT_KEY || "";
const instance = process.env.SCHOOLINK_AGENT_NAME || "integration-test";

if (!base || !key) {
  console.error("BLOCKED: set CLOUDFLARE_AGENT_URL and SCHOOLINK_AGENT_KEY.");
  process.exit(2);
}

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const agentPath = `${base}/agents/${process.env.SCHOOLINK_AGENT_CLASS || "schoolink-agent"}/${instance}`;

let res = await fetch(`${base}/agents/schoolink-agent/${instance}`, { method: "POST" });
check("Agent route rejects a request with no key", res.status === 401, `status ${res.status}`);

res = await fetch(`${base}/agents/schoolink-agent/${instance}`, {
  method: "POST",
  headers: { Authorization: "Bearer wrong-key" },
});
check("Agent route rejects a wrong key", res.status === 401, `status ${res.status}`);

res = await fetch(`${agentPath}/health`, { headers: { Authorization: `Bearer ${key}` } });
const health = await res.json().catch(() => null);
check("Authorized health check succeeds", res.status === 200 && health?.ok === true, `status ${res.status}`);

res = await fetch(`${agentPath}/plan`, {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({ goal: "hi" }),
});
check("Short goal is rejected", res.status === 400, `status ${res.status}`);

const started = Date.now();
res = await fetch(`${agentPath}/plan`, {
  method: "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify({
    goal: "Create a lesson plan about photosynthesis for Biology 10A",
    role: "teacher",
    tools: ["docs", "slides", "assess"],
    context: "Grade 10 biology. 60 minute lesson. Schoolink draft only.",
  }),
});
const body = await res.json().catch(() => null);
const plan = body?.plan;
check("Workers AI returns a plan", res.status === 200 && body?.ok === true, `status ${res.status} ${body?.error || ""}`);
check(
  "Plan has a title, summary, steps and safety notes",
  typeof plan?.title === "string" &&
    plan.title.length > 0 &&
    typeof plan?.summary === "string" &&
    plan.summary.length > 0 &&
    Array.isArray(plan?.steps) &&
    plan.steps.length >= 1 &&
    plan.steps.every((s) => typeof s.title === "string" && typeof s.detail === "string") &&
    Array.isArray(plan?.safety),
  JSON.stringify(plan ?? {}).slice(0, 200)
);
check("Plan does not claim the work was sent", !/has been sent|published to|graded automatically/i.test(plan?.summary || ""), plan?.summary || "");
console.log(`INFO  model ${body?.model || "?"}; ${Date.now() - started} ms; ${plan?.steps?.length || 0} steps`);
console.log(`INFO  title: ${plan?.title || "?"}`);
console.log(`INFO  first step: ${plan?.steps?.[0]?.title || "?"}`);

console.log(`\nCloudflare agent suite: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
