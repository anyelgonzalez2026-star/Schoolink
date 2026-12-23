"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  CONTROL_KINDS,
  controlKind,
  controlMeta,
  type AgentControlKind,
  type AgentControlMeta,
} from "@/lib/agent-controls";

type Rec = {
  id: string; school_id: string | null; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};
type AgentRow = {
  id: string; school_id: string; owner_id: string | null; name: string; description: string | null;
  instructions: string | null; tools: string | null; autonomy: string; status: string;
};

function text(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}
function list(value: unknown, max = 12): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? "").split(",");
  return Array.from(new Set(raw.map((v) => text(v, 80)).filter(Boolean))).slice(0, max);
}
function requireSchool(user: SessionUser): string {
  if (!user.school_id || user.role === "district_admin") throw new Error("A school account is required.");
  return user.school_id;
}
function requireStaff(user: SessionUser): string {
  if (!isStaff(user) || user.role === "student" || user.role === "parent") throw new Error("Staff access is required.");
  return requireSchool(user);
}
function requireAdmin(user: SessionUser): string {
  if (!isSchoolAdmin(user) && user.role !== "it_admin") throw new Error("Only a school administrator can change this control.");
  return requireSchool(user);
}
function back(tab: AgentControlKind, key: string, value: string): never {
  redirect(`/agents/control-center?tab=${tab}&${key}=${encodeURIComponent(value)}`);
}
function tabOf(formData: FormData): AgentControlKind {
  try { return controlKind(formData.get("kind")); } catch { return "profile"; }
}

async function recordFor(user: SessionUser, id: string): Promise<Rec> {
  const rec = await one<Rec>("SELECT * FROM records WHERE id = ?", id);
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Record not found in your school.");
  return rec;
}
async function agentFor(_user: SessionUser, id: string, schoolId: string): Promise<AgentRow> {
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ? AND school_id = ?", id, schoolId);
  if (!agent || agent.status === "archived") throw new Error("Agent not found in your school.");
  return agent;
}
async function staffTarget(schoolId: string, id: string) {
  return await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    id, schoolId
  );
}

async function findControl(schoolId: string, kind: AgentControlKind, agentId: string): Promise<Rec | undefined> {
  return await one<Rec>(
    `SELECT * FROM records WHERE app = 'agent_control' AND school_id = ?
       AND (meta::jsonb ->> 'kind') = ? AND (meta::jsonb ->> 'agent_id') = ? ORDER BY created_at LIMIT 1`,
    schoolId, kind, agentId
  );
}

/** Finds or creates the policy record that holds organize/share/review state for an agent. */
async function controlFor(user: SessionUser, schoolId: string, kind: AgentControlKind, agent: AgentRow): Promise<Rec> {
  const existing = await findControl(schoolId, kind, agent.id);
  if (existing) return existing;
  const id = uid("agctl_");
  const stamp = now();
  const meta: AgentControlMeta = { kind, agent_id: agent.id, labels: [], pinned: false, shared_with: [], version: 1 };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "agent_control", user.id, agent.name, CONTROL_KINDS[kind].label, agent.description || null,
    "active", "school", JSON.stringify(meta), stamp, stamp
  );
  await logAudit(user.id, schoolId, "agent.control.create", id, { kind, agent_id: agent.id });
  return (await one<Rec>("SELECT * FROM records WHERE id = ?", id)) as Rec;
}

async function saveMeta(rec: Rec, patch: Record<string, unknown>, user: SessionUser, action: string) {
  const meta = { ...controlMeta(rec.meta), ...patch, version: (controlMeta(rec.meta).version || 0) + 1 };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, rec.school_id);
  await logAudit(user.id, rec.school_id, action, rec.id, { kind: meta.kind || rec.app });
}

/* ---------------------------------- Create ---------------------------------- */

export async function createAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = controlKind(formData.get("kind"));
  const schoolId = CONTROL_KINDS[kind].adminOnly ? requireAdmin(user) : requireStaff(user);
  const title = text(formData.get("title"), 160);
  if (title.length < 3) back(kind, "error", "Enter a name of at least 3 characters.");
  const body = text(formData.get("body"), 4000);
  const summary = text(formData.get("summary"), 300);
  const meta: AgentControlMeta = {
    kind, labels: [], pinned: false, shared_with: [], version: 1,
    workflow_steps: kind === "approval" ? body : undefined,
    approvers: kind === "approval" ? list(formData.getAll("approvers")) : undefined,
    memory_scope: kind === "memory" ? text(formData.get("memory_scope"), 40) || "term" : undefined,
    provider: kind === "model" ? text(formData.get("provider"), 60) || "local" : undefined,
    listing_category: kind === "marketplace" ? text(formData.get("listing_category"), 60) || "Teaching" : undefined,
    summary: kind === "marketplace" ? summary : undefined,
    public: kind === "marketplace" ? formData.get("public") === "on" : undefined,
  };
  const id = uid("agctl_");
  const status = kind === "marketplace" ? "pending" : kind === "model" ? "pending" : "active";
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, CONTROL_KINDS[kind].app, user.id, title, summary || CONTROL_KINDS[kind].label, body, status,
    kind === "marketplace" && meta.public ? "school" : "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "agent.control.create", id, { kind, title });
  revalidatePath("/agents/control-center");
  back(kind, "ok", `${title} saved`);
}

/* ----------------------------------- Edit ----------------------------------- */

export async function editAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = tabOf(formData);
  const schoolId = CONTROL_KINDS[kind].adminOnly ? requireAdmin(user) : requireStaff(user);
  const body = text(formData.get("body"), 8000);

  if (kind === "profile" || kind === "instruction" || kind === "tool") {
    const agent = await agentFor(user, text(formData.get("agent_id"), 80), schoolId);
    if (agent.owner_id && agent.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("You can only edit your own agent.");
    if (kind === "profile") {
      if (body.length < 3) back(kind, "error", "Enter a description.");
      await run("UPDATE agents SET description = ? WHERE id = ? AND school_id = ?", body, agent.id, schoolId);
    } else if (kind === "instruction") {
      if (body.length < 10) back(kind, "error", "Instructions must be at least 10 characters.");
      await run("UPDATE agents SET instructions = ? WHERE id = ? AND school_id = ?", body, agent.id, schoolId);
    } else {
      const tools = list(formData.getAll("tools"));
      await run("UPDATE agents SET tools = ? WHERE id = ? AND school_id = ?", JSON.stringify(tools), agent.id, schoolId);
    }
    const control = await controlFor(user, schoolId, kind, agent);
    if (kind === "profile") await run("UPDATE records SET title = ?, body = ?, updated_at = ? WHERE id = ?", agent.name, body, now(), control.id);
    await logAudit(user.id, schoolId, "agent.control.edit", agent.id, { kind, name: agent.name });
    revalidatePath("/agents/control-center");
    back(kind, "ok", `${agent.name} updated`);
  }

  const rec = await recordFor(user, text(formData.get("id"), 80));
  if (rec.app !== CONTROL_KINDS[kind].app) throw new Error("Control type mismatch.");
  const title = text(formData.get("title"), 160) || rec.title;
  const meta = controlMeta(rec.meta);
  const patch: Record<string, unknown> = {};
  if (kind === "approval") patch.workflow_steps = body;
  if (kind === "memory") patch.memory_scope = text(formData.get("memory_scope"), 40) || meta.memory_scope || "term";
  if (kind === "marketplace") { patch.summary = text(formData.get("summary"), 300); patch.listing_category = text(formData.get("listing_category"), 60) || meta.listing_category; }
  if (kind === "model") patch.provider = text(formData.get("provider"), 60) || meta.provider || "local";
  await run(
    "UPDATE records SET title = ?, body = ?, subtitle = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    title, body, text(formData.get("summary"), 300) || rec.subtitle, JSON.stringify({ ...meta, ...patch, version: (meta.version || 0) + 1 }), now(), rec.id, schoolId
  );
  await logAudit(user.id, schoolId, "agent.control.edit", rec.id, { kind, title });
  revalidatePath("/agents/control-center");
  back(kind, "ok", `${title} updated`);
}

/* --------------------------------- Organize --------------------------------- */

export async function organizeAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = tabOf(formData);
  const schoolId = CONTROL_KINDS[kind].adminOnly ? requireAdmin(user) : requireStaff(user);
  const pinned = formData.get("pinned") === "on";
  const labels = list(formData.getAll("labels"));
  if (kind === "profile" || kind === "instruction" || kind === "tool") {
    const agent = await agentFor(user, text(formData.get("agent_id"), 80), schoolId);
    const control = await controlFor(user, schoolId, kind, agent);
    await saveMeta(control, { labels, pinned }, user, "agent.control.organize");
    revalidatePath("/agents/control-center");
    back(kind, "ok", `${agent.name} organized`);
  }
  const rec = await recordFor(user, text(formData.get("id"), 80));
  if (rec.app !== CONTROL_KINDS[kind].app) throw new Error("Control type mismatch.");
  await saveMeta(rec, { labels, pinned }, user, "agent.control.organize");
  revalidatePath("/agents/control-center");
  back(kind, "ok", `${rec.title} organized`);
}

/* ----------------------------------- Share ---------------------------------- */

export async function shareAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = tabOf(formData);
  const schoolId = CONTROL_KINDS[kind].adminOnly ? requireAdmin(user) : requireStaff(user);
  const targets = list(formData.getAll("target_user_id"));
  if (!targets.length) back(kind, "error", "Choose at least one staff member.");
  for (const target of targets) {
    if (!(await staffTarget(schoolId, target))) back(kind, "error", "A recipient is not active staff in your school.");
  }
  if (kind === "profile" || kind === "instruction" || kind === "tool") {
    const agent = await agentFor(user, text(formData.get("agent_id"), 80), schoolId);
    const control = await controlFor(user, schoolId, kind, agent);
    const current = controlMeta(control.meta).shared_with || [];
    await saveMeta(control, { shared_with: Array.from(new Set([...current, ...targets])) }, user, "agent.control.share");
    revalidatePath("/agents/control-center");
    back(kind, "ok", `${agent.name} shared`);
  }
  const rec = await recordFor(user, text(formData.get("id"), 80));
  if (rec.app !== CONTROL_KINDS[kind].app) throw new Error("Control type mismatch.");
  const current = controlMeta(rec.meta).shared_with || [];
  await saveMeta(rec, { shared_with: Array.from(new Set([...current, ...targets])) }, user, "agent.control.share");
  revalidatePath("/agents/control-center");
  back(kind, "ok", `${rec.title} shared`);
}

/* ---------------------------------- Notify ---------------------------------- */

export async function notifyAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = tabOf(formData);
  const schoolId = CONTROL_KINDS[kind].adminOnly ? requireAdmin(user) : requireStaff(user);
  let targetId = text(formData.get("id"), 80);
  let title = "";
  let link = `/agents/control-center?tab=${kind}`;
  if (kind === "profile" || kind === "instruction" || kind === "tool") {
    const agent = await agentFor(user, text(formData.get("agent_id"), 80), schoolId);
    const control = await controlFor(user, schoolId, kind, agent);
    targetId = control.id;
    title = agent.name;
  } else {
    const rec = await recordFor(user, targetId);
    if (rec.app !== CONTROL_KINDS[kind].app) throw new Error("Control type mismatch.");
    title = rec.title;
    const meta = controlMeta(rec.meta);
    if (meta.shared_with?.length) {
      const recipients = (await all<{ id: string }>(
        `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${meta.shared_with.map(() => "?").join(",")})`,
        schoolId, ...meta.shared_with
      )).map((row) => row.id);
      if (recipients.length) await notify(recipients, { category: "agents", title: `Agent control updated: ${title}`, body: `${user.name} shared a change to ${CONTROL_KINDS[kind].label.toLowerCase()}.`, link });
    }
  }
  const staff = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal','teacher','counselor','it_admin') AND id <> ?",
    schoolId, user.id
  );
  const ids = staff.map((row) => row.id).slice(0, 20);
  if (ids.length) await notify(ids, { category: "agents", title: `Agent control: ${title}`, body: `${user.name} sent a review notice for ${CONTROL_KINDS[kind].label.toLowerCase()}.`, link });
  const rec = await recordFor(user, targetId);
  await saveMeta(rec, { notified: (controlMeta(rec.meta).notified || 0) + 1 }, user, "agent.control.notify");
  revalidatePath("/agents/control-center");
  back(kind, "ok", `Notice sent for ${title}`);
}

/* ---------------------------------- Review ---------------------------------- */

export async function reviewAgentControl(formData: FormData) {
  const user = await requireUser();
  const kind = tabOf(formData);
  const schoolId = requireAdmin(user);
  const decision = text(formData.get("decision"), 40);
  if (!["approved", "changes_requested", "rejected"].includes(decision)) back(kind, "error", "Choose a valid review decision.");
  const note = text(formData.get("review_note"), 600);
  let rec: Rec;
  let label = "";
  if (kind === "profile" || kind === "instruction" || kind === "tool") {
    const agent = await agentFor(user, text(formData.get("agent_id"), 80), schoolId);
    rec = await controlFor(user, schoolId, kind, agent);
    label = agent.name;
  } else {
    rec = await recordFor(user, text(formData.get("id"), 80));
    if (rec.app !== CONTROL_KINDS[kind].app) throw new Error("Control type mismatch.");
    label = rec.title;
  }
  const review = { status: decision, note, by: user.id, by_name: user.name, at: now() };
  await saveMeta(rec, { review }, user, "agent.control.review");
  if (kind === "marketplace" || kind === "model") {
    const status = decision === "approved" ? "approved" : decision;
    await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", status, now(), rec.id);
  }
  revalidatePath("/agents/control-center");
  back(kind, "ok", `${label} ${decision.replace("_", " ")}`);
}
