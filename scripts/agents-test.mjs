/**
 * Agent platform audit. Exercises real forms, role authorization, editing,
 * approval boundaries and the memory switch. Usage: SMOKE_BASE=... node --env-file=.env.local scripts/agents-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Agent Audit ${suffix}`;
const tokens = { teacher: `agent-teacher-${suffix}`, teacher2: `agent-teacher2-${suffix}`, admin: `agent-admin-${suffix}`, student: `agent-student-${suffix}` };
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });
const createdAgents = [];
const createdRuns = [];
const createdDocs = [];
const createdDecks = [];
const createdQuizzes = [];

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) value.forEach((entry) => fd.append(key, String(entry)));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}
async function waitFor(predicate, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return predicate();
}

let teacher;
let student;
try {
  teacher = await one("SELECT id, school_id, role FROM users WHERE id = $1", "u-teacher");
  student = await one("SELECT id, school_id, role FROM users WHERE id = $1", "u-student");
  const teacher2 = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher2");
  const admin = await one("SELECT id, school_id FROM users WHERE id = $1", "u-admin");
  if (!teacher || !student || !teacher2 || !admin) throw new Error("Agent fixtures are missing.");
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.teacher2, teacher2.id], [tokens.admin, admin.id], [tokens.student, student.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [token, userId]);
  }

  const signedOut = await fetch(BASE + "/agents", { redirect: "manual" });
  check("signed-out agents page redirects to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.headers.get("location") || "").includes("/sign-in"));

  const page = await get("/agents", "teacher");
  check("agents page renders custom-agent controls", page.status === 200 && page.text.includes("Create a custom agent") && page.text.includes("Schoolink Agents"));
  const createForm = findForm(page.text, ["name", "description", "instructions", "tools", "autonomy", "visibility"], "Create agent");
  check("create form exposes tools, autonomy, memory and visibility", !!createForm && createForm.inputs.memory !== undefined && createForm.inputs.memory !== null && page.text.includes("Memory off"));

  const agentName = `${marker} Draft Coach`;
  const createPost = await post("/agents?tab=agents", "teacher", createForm, {
    name: agentName, description: `${marker} description`, instructions: `${marker} instructions`,
    tools: ["docs"], autonomy: "guided", memory: "on", visibility: "private", min_age: "0",
  });
  const agent = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", agentName, teacher.id);
  if (agent) createdAgents.push(agent.id);
  check("teacher creates a private custom agent", [302, 303, 307].includes(createPost.status) && !!agent && agent.visibility === "private" && agent.status === "active" && agent.memory === "on", JSON.stringify(agent ? { visibility: agent.visibility, status: agent.status, memory: agent.memory } : null));

  const editPage = await get("/agents?tab=agents", "teacher");
  const editForm = parseForms(editPage.text).find((form) => form.inputs.agent_id === agent?.id);
  check("custom agent has an edit form", !!editForm && editPage.text.includes("Edit agent"));
  const updated = await post("/agents?tab=agents", "teacher", editForm, {
    agent_id: agent.id, name: `${agentName} Updated`, description: `${marker} changed`, instructions: `${marker} new instructions`,
    tools: ["docs"], autonomy: "manual", memory: "off", visibility: "private", min_age: "12",
  });
  const afterEdit = await one("SELECT name, description, autonomy, memory, min_age, tools FROM agents WHERE id = $1", agent.id);
  check("owner edits name, instructions, autonomy and memory", [302, 303, 307].includes(updated.status) && afterEdit?.name === `${agentName} Updated` && afterEdit?.description === `${marker} changed` && afterEdit?.autonomy === "manual" && afterEdit?.memory === "off" && afterEdit?.min_age === 12, JSON.stringify(afterEdit));
  const updateAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'agent.update' AND target = $1", agent.id);
  check("agent edit writes an audit entry", !!updateAudit);

  const escalation = await post("/agents?tab=agents", "teacher", editForm, {
    agent_id: agent.id, name: `${agentName} Escalate`, description: "Tool filter", instructions: "Try a forbidden tool",
    tools: ["docs", "library"], autonomy: "guided", memory: "on", visibility: "private", min_age: "0",
  });
  const filtered = await one("SELECT tools FROM agents WHERE id = $1", agent.id);
  check("edit cannot grant a tool outside the owner role", [302, 303, 307].includes(escalation.status) && JSON.stringify(JSON.parse(filtered?.tools || "[]")) === JSON.stringify(["docs"]), filtered?.tools || "");

  const otherEdit = await post("/agents?tab=agents", "teacher2", editForm, {
    agent_id: agent.id, name: `${agentName} Hijacked`, description: "No", instructions: "No", tools: ["docs"], autonomy: "manual", memory: "off", visibility: "private", min_age: "0",
  });
  const afterOther = await one("SELECT name FROM agents WHERE id = $1", agent.id);
  check("another teacher cannot edit a private agent", [302, 303, 307, 500].includes(otherEdit.status) && afterOther?.name !== `${agentName} Hijacked`, `${otherEdit.status} ${afterOther?.name}`);

  const schoolName = `${marker} School Agent`;
  const schoolPost = await post("/agents?tab=agents", "teacher", createForm, {
    name: schoolName, description: `${marker} school`, instructions: "Staff only", tools: ["docs"], autonomy: "guided", memory: "on", visibility: "school", min_age: "0",
  });
  const pendingAgent = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", schoolName, teacher.id);
  if (pendingAgent) createdAgents.push(pendingAgent.id);
  check("school-visible agent waits for administrator approval", [302, 303, 307].includes(schoolPost.status) && pendingAgent?.status === "pending" && pendingAgent?.visibility === "school", JSON.stringify(pendingAgent ? { status: pendingAgent.status, visibility: pendingAgent.visibility } : null));

  const studentCreate = await post("/agents?tab=agents", "student", createForm, {
    name: `${marker} Student School`, description: "Must stay private", instructions: "No school sharing", tools: ["study", "docs", "library"], autonomy: "guided", memory: "on", visibility: "school", min_age: "0",
  });
  const studentAgent = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", `${marker} Student School`, student.id);
  check("student cannot make a school-visible agent", [302, 303, 307].includes(studentCreate.status) && !studentAgent, String(studentCreate.status));
  const studentPrivatePost = await post("/agents?tab=agents", "student", createForm, {
    name: `${marker} Student Private`, description: "Private only", instructions: "Use approved tools", tools: ["study", "docs", "classroom"], autonomy: "guided", memory: "on", visibility: "private", min_age: "0",
  });
  const studentPrivate = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", `${marker} Student Private`, student.id);
  if (studentPrivate) createdAgents.push(studentPrivate.id);
  check("student can create a private agent with role tools only", [302, 303, 307].includes(studentPrivatePost.status) && !!studentPrivate && JSON.parse(studentPrivate.tools).every((tool) => ["study", "docs"].includes(tool)), studentPrivate?.tools || "");

  const adminPage = await get("/agents?tab=agents", "admin");
  const approveAgentForm = parseForms(adminPage.text).find((form) => form.inputs.agent_id === pendingAgent?.id && form.html.includes("Approve"));
  const approveAgent = await post("/agents?tab=agents", "admin", approveAgentForm, { agent_id: pendingAgent.id, status: "active" });
  const approved = await one("SELECT status FROM agents WHERE id = $1", pendingAgent.id);
  check("administrator approves a school-visible custom agent", [200, 302, 303, 307].includes(approveAgent.status) && approved?.status === "active", JSON.stringify({ form: !!approveAgentForm, post: approveAgent.status, approved }));

  const adminEditForm = parseForms(adminPage.text).find((form) => form.inputs.agent_id === pendingAgent.id);
  const adminEdit = await post("/agents?tab=agents", "admin", adminEditForm, {
    agent_id: pendingAgent.id, name: `${schoolName} Admin Edit`, description: "Admin reviewed", instructions: "Reviewed by admin",
    tools: ["docs"], autonomy: "guided", memory: "on", visibility: "school", min_age: "0",
  });
  const adminEdited = await one("SELECT name, owner_id, status FROM agents WHERE id = $1", pendingAgent.id);
  check("administrator can edit a teacher-owned school agent", [302, 303, 307].includes(adminEdit.status) && adminEdited?.name === `${schoolName} Admin Edit` && adminEdited?.status === "active");
  await post("/agents?tab=agents", "admin", adminEditForm, {
    agent_id: pendingAgent.id, name: `${schoolName} Admin Edit`, description: "Admin reviewed", instructions: "Reviewed by admin",
    tools: ["docs", "library"], autonomy: "guided", memory: "on", visibility: "school", min_age: "0",
  });
  const adminTools = await one("SELECT tools FROM agents WHERE id = $1", pendingAgent.id);
  check("administrator cannot grant a tool outside the owner role", JSON.stringify(JSON.parse(adminTools?.tools || "[]")) === JSON.stringify(["docs"]), adminTools?.tools || "");

  const memoryAgentName = `${marker} Memory Agent`;
  const memoryCreate = await post("/agents?tab=agents", "teacher", createForm, {
    name: memoryAgentName, description: "Memory test", instructions: "Use context", tools: ["docs"], autonomy: "guided", memory: "on", visibility: "private", min_age: "0",
  });
  const memoryAgent = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", memoryAgentName, teacher.id);
  if (memoryAgent) createdAgents.push(memoryAgent.id);
  check("agent with memory on is created", [302, 303, 307].includes(memoryCreate.status) && memoryAgent?.memory === "on");
  const memoryPage = await get("/agents?tab=memory", "teacher");
  const memoryForm = findForm(memoryPage.text, ["agent_id", "title", "value"], "Save memory");
  const memoryPost = await post("/agents?tab=memory", "teacher", memoryForm, { agent_id: memoryAgent.id, title: `${marker} preference`, value: "Always use a 60 minute lesson and a short exit ticket." });
  const memoryRow = await one("SELECT 1 FROM agent_memory WHERE agent_id = $1 AND user_id = $2 AND title = $3", memoryAgent.id, teacher.id, `${marker} preference`);
  check("memory note saves for the owner", [302, 303, 307].includes(memoryPost.status) && !!memoryRow);

  const runPage = await get("/agents?tab=run", "teacher");
  const runForm = findForm(runPage.text, ["agent_id", "goal"], "Run agent");
  const goal = `Create a research brief about ${marker} Memory`;
  const runOn = await post("/agents?tab=run", "teacher", runForm, { agent_id: memoryAgent.id, goal, class_id: "" });
  const runOnRow = await one("SELECT id, status, result FROM agent_runs WHERE agent_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1", memoryAgent.id, teacher.id);
  if (runOnRow) createdRuns.push(runOnRow.id);
  const memoryResult = JSON.parse(runOnRow?.result || "{}");
  const memoryDocId = memoryResult.items?.find((item) => item.type === "Document")?.id;
  if (memoryDocId) createdDocs.push(memoryDocId);
  const memoryDoc = memoryDocId ? await one("SELECT id, content FROM docs WHERE id = $1 AND owner_id = $2", memoryDocId, teacher.id) : undefined;
  check("run with memory on includes saved context", [302, 303, 307].includes(runOn.status) && !!runOnRow && !!memoryDoc && memoryDoc.content.includes("Always use a 60 minute lesson"), JSON.stringify({ post: runOn.status, run: runOnRow?.status, items: memoryResult.items?.length || 0, doc: memoryDoc?.id || null }));

  const editAgainPage = await get("/agents?tab=agents", "teacher");
  const editAgainForm = parseForms(editAgainPage.text).find((form) => form.inputs.agent_id === memoryAgent.id);
  await post("/agents?tab=agents", "teacher", editAgainForm, {
    agent_id: memoryAgent.id, name: memoryAgentName, description: "Memory test", instructions: "Use context", tools: ["docs"], autonomy: "guided", memory: "off", visibility: "private", min_age: "0",
  });
  const goalOff = `Create a research brief about ${marker} NoMemory`;
  const runOffPage = await get("/agents?tab=run", "teacher");
  const runOffForm = findForm(runOffPage.text, ["agent_id", "goal"], "Run agent");
  await post("/agents?tab=run", "teacher", runOffForm, { agent_id: memoryAgent.id, goal: goalOff, class_id: "" });
  const offRow = await one("SELECT id, result FROM agent_runs WHERE agent_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1", memoryAgent.id, teacher.id);
  if (offRow) createdRuns.push(offRow.id);
  const offResult = JSON.parse(offRow?.result || "{}");
  const offDocId = offResult.items?.find((item) => item.type === "Document")?.id;
  if (offDocId) createdDocs.push(offDocId);
  const offDoc = offDocId ? await one("SELECT id, content FROM docs WHERE id = $1 AND owner_id = $2", offDocId, teacher.id) : undefined;
  check("run with memory off excludes saved context", !!offDoc && !offDoc.content.includes("Always use a 60 minute lesson"), JSON.stringify({ items: offResult.items?.length || 0, doc: offDoc?.id || null }));

  const lessonAgentName = `${marker} Lesson`;
  const lessonCreate = await post("/agents?tab=agents", "teacher", createForm, {
    name: lessonAgentName, description: "Approval test", instructions: "Draft only", tools: ["docs", "slides", "assess"], autonomy: "guided", memory: "on", visibility: "private", min_age: "0",
  });
  const lessonAgent = await one("SELECT * FROM agents WHERE name = $1 AND owner_id = $2", lessonAgentName, teacher.id);
  if (lessonAgent) createdAgents.push(lessonAgent.id);
  const lessonRunPage = await get("/agents?tab=run", "teacher");
  const lessonRunForm = findForm(lessonRunPage.text, ["agent_id", "goal"], "Run agent");
  await post("/agents?tab=run", "teacher", lessonRunForm, { agent_id: lessonAgent.id, goal: `Create a lesson package about ${marker} Cellular Respiration`, class_id: "c-bio" });
  const pendingRun = await one("SELECT id, status, approval_status, result FROM agent_runs WHERE agent_id = $1 ORDER BY created_at DESC LIMIT 1", lessonAgent.id);
  if (pendingRun) createdRuns.push(pendingRun.id);
  const lessonItems = JSON.parse(pendingRun?.result || "{}").items || [];
  for (const item of lessonItems) {
    if (item.type === "Document") createdDocs.push(item.id);
    if (item.type === "Slides") createdDecks.push(item.id);
    if (item.type === "Assessment") createdQuizzes.push(item.id);
  }
  check("lesson package stops for approval", !!pendingRun && pendingRun.status === "awaiting_approval" && pendingRun.approval_status === "pending");

  const approvalsPage = await get("/agents?tab=approvals", "teacher");
  const approveForm = parseForms(approvalsPage.text).find((form) => form.inputs.run_id === pendingRun?.id);
  const deniedApproval = await post("/agents?tab=approvals", "teacher2", approveForm, { run_id: pendingRun.id });
  const stillPending = await one("SELECT status, approval_status, approved_by FROM agent_runs WHERE id = $1", pendingRun.id);
  check("another teacher cannot approve a run", [302, 303, 307, 500].includes(deniedApproval.status) && stillPending?.status === "awaiting_approval" && stillPending?.approval_status === "pending", `${deniedApproval.status}`);
} catch (error) {
  failed++;
  console.error("Agent audit crashed:", error);
} finally {
  for (const runId of createdRuns) {
    await pool.query("DELETE FROM agent_steps WHERE run_id = $1", [runId]);
    await pool.query("DELETE FROM agent_runs WHERE id = $1", [runId]);
  }
  for (const id of createdAgents) {
    await pool.query("DELETE FROM agent_memory WHERE agent_id = $1", [id]);
    await pool.query("DELETE FROM agent_steps WHERE run_id IN (SELECT id FROM agent_runs WHERE agent_id = $1)", [id]);
    await pool.query("DELETE FROM agent_runs WHERE agent_id = $1", [id]);
    await pool.query("DELETE FROM agents WHERE id = $1", [id]);
  }
  await pool.query("DELETE FROM slides WHERE deck_id = ANY($1) OR deck_id IN (SELECT id FROM decks WHERE owner_id = $2 AND title LIKE $3)", [createdDecks, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM decks WHERE id = ANY($1) OR (owner_id = $2 AND title LIKE $3)", [createdDecks, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM questions WHERE quiz_id = ANY($1) OR quiz_id IN (SELECT id FROM quizzes WHERE owner_id = $2 AND title LIKE $3)", [createdQuizzes, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM quizzes WHERE id = ANY($1) OR (owner_id = $2 AND title LIKE $3)", [createdQuizzes, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM doc_revisions WHERE doc_id = ANY($1) OR doc_id IN (SELECT id FROM docs WHERE owner_id = $2 AND title LIKE $3)", [createdDocs, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM docs WHERE id = ANY($1) OR (owner_id = $2 AND title LIKE $3)", [createdDocs, teacher?.id || "", `%${marker}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  if (createdAgents.length) await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdAgents]);
  if (createdRuns.length) await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdRuns]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAgent suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
