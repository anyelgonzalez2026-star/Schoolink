"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now } from "@/lib/db";
import { requireUser, logAudit, canAccessClass, type SessionUser } from "@/lib/auth";
import { AgentRow, allowedToolsFor, runAgent, approveRun, canUseAgent } from "@/lib/agents";
import { notify } from "@/lib/notify";

async function visibleAgent(user: SessionUser, agentId: string): Promise<AgentRow> {
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ?", agentId);
  if (!agent || agent.school_id !== user.school_id || agent.status !== "active") throw new Error("Agent not found or not approved for your school.");
  if (agent.system === 1) {
    if (!canUseAgent(user, agent)) throw new Error("This agent is not available for your role.");
    return agent;
  }
  if (agent.owner_id === user.id) return agent;
  if (agent.visibility === "school") return agent;
  if (["admin", "principal"].includes(user.role)) return agent;
  throw new Error("This agent is private.");
}

export async function runAgentAction(formData: FormData) {
  const user = await requireUser();
  const agentId = String(formData.get("agent_id") || "");
  const goal = String(formData.get("goal") || "").trim();
  const classId = String(formData.get("class_id") || "") || null;
  if (goal.length < 4) redirect(`/agents?tab=run&agent=${agentId}&error=Describe+what+you+want+the+agent+to+do`);
  if (goal.length > 1200) redirect(`/agents?tab=run&agent=${agentId}&error=Keep+the+goal+under+1200+characters`);
  const agent = await visibleAgent(user, agentId);
  if (classId && !(await canAccessClass(user, classId))) redirect(`/agents?tab=run&agent=${agentId}&error=You+cannot+use+that+class`);
  if (agent.min_age > 0 && user.role === "student") {
    redirect(`/agents?tab=run&agent=${agentId}&error=This+agent+is+restricted+by+age+policy`);
  }
  const runId = await runAgent({ agent, user, goal, classId });
  redirect(`/agents?tab=runs&run=${runId}`);
}

export async function createAgentAction(formData: FormData) {
  const user = await requireUser();
  const name = String(formData.get("name") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const instructions = String(formData.get("instructions") || "").trim();
  const autonomy = ["manual", "guided", "autonomous"].includes(String(formData.get("autonomy"))) ? String(formData.get("autonomy")) : "guided";
  const memory = String(formData.get("memory") || "on") === "off" ? "off" : "on";
  const visibility = String(formData.get("visibility") || "private");
  const minAge = Math.max(0, Math.min(18, Number(formData.get("min_age") || 0)));
  const requested = formData.getAll("tools").map(String);
  const roleTools = allowedToolsFor(user.role);
  const tools = requested.filter((t) => roleTools.includes(t));
  if (!name) redirect("/agents?error=An+agent+name+is+required");
  if (!tools.length) redirect("/agents?error=Choose+at+least+one+tool+that+your+role+can+use");
  if (visibility === "school" && user.role === "student") redirect("/agents?error=Students+can+create+private+agents+only");
  const status = visibility === "school" && !["admin", "principal"].includes(user.role) ? "pending" : "active";
  const id = uid("ag_");
  await db.prepare(
    `INSERT INTO agents (id, school_id, owner_id, name, description, instructions, tools, autonomy, memory, visibility, status, min_age, system, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, user.id, name.slice(0, 80), description.slice(0, 400), instructions.slice(0, 4000), JSON.stringify(tools), autonomy, memory, visibility === "school" ? "school" : "private", status, minAge, 0, now());
  await logAudit(user.id, user.school_id, "agent.create", id, { name, visibility });
  if (status === "pending") {
    const admins = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", user.school_id
    );
    await notify(admins.map((a) => a.id), { category: "agents", title: "Custom agent awaiting approval", body: `${user.name} submitted “${name}” for school use.`, link: "/agents?tab=agents", priority: "normal" });
  }
  redirect("/agents?tab=agents&created=1");
}

export async function updateAgentAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("agent_id") || "");
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ? AND school_id = ?", id, user.school_id);
  if (!agent) redirect("/agents?tab=agents&error=Agent+not+found+in+your+school");
  if (agent.system === 1) redirect("/agents?tab=agents&error=Built-in+agents+cannot+be+edited");
  if (!agent.owner_id) redirect("/agents?tab=agents&error=This+agent+has+no+owner+and+cannot+be+edited");
  const admin = ["admin", "principal"].includes(user.role);
  if (agent.owner_id !== user.id && !admin) redirect("/agents?tab=agents&error=Only+the+owner+or+a+school+administrator+can+edit+this+agent");
  const name = String(formData.get("name") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const instructions = String(formData.get("instructions") || "").trim();
  const autonomy = ["manual", "guided", "autonomous"].includes(String(formData.get("autonomy"))) ? String(formData.get("autonomy")) : "guided";
  const memory = String(formData.get("memory") || "on") === "off" ? "off" : "on";
  const minAge = Math.max(0, Math.min(18, Number(formData.get("min_age") || 0)));
  if (!name) redirect(`/agents?tab=agents&edit=${encodeURIComponent(id)}&error=An+agent+name+is+required`);
  const owner = await one<{ role: string }>("SELECT role FROM users WHERE id = ? AND school_id = ?", agent.owner_id, user.school_id);
  if (!owner) redirect("/agents?tab=agents&error=The+agent+owner+is+not+in+your+school");
  const ownerTools = allowedToolsFor(owner.role);
  const tools = [...new Set(formData.getAll("tools").map(String))].filter((tool) => ownerTools.includes(tool));
  if (!tools.length) redirect(`/agents?tab=agents&edit=${encodeURIComponent(id)}&error=Choose+at+least+one+tool+that+the+owner+role+can+use`);
  let visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  if (owner.role === "student") visibility = "private";
  let status = agent.status;
  if (agent.status === "disabled" && !admin) status = "disabled";
  else if (visibility === "school" && !admin) status = "pending";
  else if (visibility === "private") status = "active";
  await db.prepare(
    "UPDATE agents SET name = ?, description = ?, instructions = ?, tools = ?, autonomy = ?, memory = ?, visibility = ?, status = ?, min_age = ? WHERE id = ? AND school_id = ? AND system = 0"
  ).run(name.slice(0, 80), description.slice(0, 400), instructions.slice(0, 4000), JSON.stringify(tools), autonomy, memory, visibility, status, minAge, id, user.school_id);
  await logAudit(user.id, user.school_id, "agent.update", id, { name, visibility, status, tools, memory });
  if (status === "pending") {
    const admins = await all<{ id: string }>(
      "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", user.school_id
    );
    await notify(admins.map((a) => a.id), { category: "agents", title: "Custom agent awaiting approval", body: `“${name}” was updated for school use.`, link: "/agents?tab=agents", priority: "normal" });
  } else if (admin && agent.owner_id && agent.owner_id !== user.id) {
    await notify([agent.owner_id], { category: "agents", title: "Your agent was updated", body: `An administrator updated “${name}”.`, link: "/agents?tab=agents", priority: "normal" });
  }
  revalidatePath("/agents");
  revalidatePath("/agents/marketplace");
  redirect("/agents?tab=agents&saved=agent");
}

export async function setAgentStatusAction(formData: FormData) {
  const user = await requireUser();
  if (!["admin", "principal"].includes(user.role)) throw new Error("Only school administrators can approve agents.");
  const id = String(formData.get("agent_id") || "");
  const status = String(formData.get("status") || "");
  if (!["active", "disabled"].includes(status)) throw new Error("Invalid status.");
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ? AND school_id = ?", id, user.school_id);
  if (!agent) throw new Error("Agent not found in your school.");
  await db.prepare("UPDATE agents SET status = ? WHERE id = ?").run(status, id);
  if (agent.owner_id) await notify([agent.owner_id], {
    category: "agents", title: `Agent ${status === "active" ? "approved" : "disabled"}`,
    body: `“${agent.name}” is now ${status === "active" ? "available for school use" : "disabled"}.`, link: "/agents?tab=agents",
  });
  await logAudit(user.id, user.school_id, "agent.status", id, { status });
  revalidatePath("/agents");
}

export async function deleteAgentAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("agent_id") || "");
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ?", id);
  if (!agent || agent.system === 1) throw new Error("System agents cannot be deleted.");
  if (agent.owner_id !== user.id && !["admin", "principal"].includes(user.role)) throw new Error("Only the owner or an administrator can delete this agent.");
  if (agent.school_id !== user.school_id) throw new Error("School access denied.");
  await db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "agent.delete", id, {});
  redirect("/agents?tab=agents&deleted=1");
}

export async function approveRunAction(formData: FormData) {
  const user = await requireUser();
  const runId = String(formData.get("run_id") || "");
  const result = await approveRun(runId, user);
  await logAudit(user.id, user.school_id, result.ok ? "agent.approve" : "agent.approve.failed", runId, { message: result.message });
  redirect(`/agents?tab=approvals&approved=${result.ok ? "1" : "0"}`);
}

export async function rejectRunAction(formData: FormData) {
  const user = await requireUser();
  const runId = String(formData.get("run_id") || "");
  const run = await one<{ id: string; approval_status: string; agent_id: string }>(
    "SELECT id, approval_status, agent_id FROM agent_runs WHERE id = ?", runId
  );
  const agent = run ? await one<AgentRow>("SELECT * FROM agents WHERE id = ?", run.agent_id) : undefined;
  if (!run || !agent || agent.school_id !== user.school_id) throw new Error("Run not found.");
  if (run.approval_status !== "pending") throw new Error("This run is not waiting for approval.");
  await db.prepare("UPDATE agent_runs SET status = 'rejected', approval_status = 'rejected', approved_by = ?, finished_at = ? WHERE id = ?").run(user.id, now(), runId);
  await db.prepare("INSERT INTO agent_steps (id, run_id, position, tool, input, output, status, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(uid("step_"), runId, 99, "approval", JSON.stringify({ rejectedBy: user.name }), "Rejected. Nothing was published or sent.", "done", now());
  await logAudit(user.id, user.school_id, "agent.reject", runId, {});
  redirect("/agents?tab=approvals");
}

export async function addAgentMemoryAction(formData: FormData) {
  const user = await requireUser();
  const agentId = String(formData.get("agent_id") || "");
  const title = String(formData.get("title") || "").trim();
  const value = String(formData.get("value") || "").trim();
  if (!title || !value) redirect("/agents?tab=memory&error=Add+a+title+and+value");
  const agent = await visibleAgent(user, agentId);
  await db.prepare("INSERT INTO agent_memory (id, agent_id, user_id, title, value, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("mem_"), agent.id, user.id, title.slice(0, 80), value.slice(0, 1000), now());
  redirect("/agents?tab=memory&saved=1");
}

export async function deleteAgentMemoryAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("memory_id") || "");
  await db.prepare("DELETE FROM agent_memory WHERE id = ? AND user_id = ?").run(id, user.id);
  redirect("/agents?tab=memory");
}
