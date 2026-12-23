"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, run, uid } from "@/lib/db";
import { canAccessClass, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { allowedToolsFor, runAgent, type AgentRow } from "@/lib/agents";
import {
  canPublishAgent,
  canRunAgent,
  isAgentAdmin,
  parseJson,
  type AgentModelMeta,
  type CoordinationAssignment,
  type CoordinationMeta,
  type MarketplaceMeta,
} from "@/lib/agents-extra";

type RecordRow = {
  id: string;
  school_id: string;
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
};

function clean(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  return user.school_id;
}

function requireAdmin(user: SessionUser): string {
  if (!["admin", "principal", "it_admin"].includes(user.role)) {
    throw new Error("Only a school administrator or IT administrator can change agent governance.");
  }
  return requireSchool(user);
}

/* ------------------------------ Coordination ------------------------------ */

export async function createCoordinationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const goal = clean(formData.get("goal"), 900);
  const classId = clean(formData.get("class_id"), 80) || null;
  const note = clean(formData.get("note"), 1000);
  const selected = [...new Set(formData.getAll("agent_ids").map(String).filter(Boolean))].slice(0, 3);
  if (goal.length < 4) redirect("/agents/coordination?error=Describe+the+team+goal");
  if (selected.length < 2) redirect("/agents/coordination?error=Choose+at+least+two+agents");
  if (classId && !(await canAccessClass(user, classId))) redirect("/agents/coordination?error=You+cannot+use+that+class");

  const rows = await all<AgentRow>(
    `SELECT * FROM agents WHERE school_id = ? AND id IN (${selected.map(() => "?").join(",")})`,
    schoolId, ...selected
  );
  const byId = new Map(rows.map((agent) => [agent.id, agent]));
  const agents = selected.map((id) => byId.get(id)).filter((agent): agent is AgentRow => !!agent);
  if (agents.length !== selected.length) redirect("/agents/coordination?error=One+or+more+agents+are+not+available");
  if (agents.some((agent) => !canRunAgent(user, agent))) {
    redirect("/agents/coordination?error=A+selected+agent+is+not+available+to+your+role+or+age+group");
  }

  const id = uid("coord_");
  const stamp = now();
  const initial: CoordinationMeta = {
    goal,
    class_id: classId,
    requested_by: user.id,
    requested_by_name: user.name,
    started_at: stamp,
    note,
    assignments: agents.map((agent) => ({ agent_id: agent.id, agent_name: agent.name })),
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "agent_coordination", user.id, goal.slice(0, 140), `${agents.length} agents`, note || null,
    "running", "private", JSON.stringify(initial), stamp, stamp
  );
  await logAudit(user.id, schoolId, "agent.coordination.start", id, { agentIds: agents.map((a) => a.id), classId });

  const assignments: CoordinationAssignment[] = [];
  for (const agent of agents) {
    try {
      const runId = await runAgent({ agent, user, goal, classId });
      const child = await one<{ status: string; approval_status: string }>(
        "SELECT status, approval_status FROM agent_runs WHERE id = ?", runId
      );
      assignments.push({
        agent_id: agent.id,
        agent_name: agent.name,
        run_id: runId,
        run_status: child?.status || "unknown",
        approval_status: child?.approval_status || "unknown",
      });
    } catch (error) {
      assignments.push({
        agent_id: agent.id,
        agent_name: agent.name,
        error: error instanceof Error ? error.message.slice(0, 300) : "Run failed.",
      });
    }
  }

  const statuses = assignments.map((assignment) => assignment.run_status || "failed");
  const coordinationStatus = statuses.every((status) => status === "completed")
    ? "completed"
    : statuses.some((status) => status === "awaiting_approval")
      ? "awaiting_approval"
      : statuses.some((status) => status === "completed")
        ? "partial"
        : "failed";
  const finished = now();
  const meta: CoordinationMeta = { ...initial, assignments, finished_at: finished };
  const body = [
    note,
    `${assignments.filter((a) => a.run_id).length} child run${assignments.length === 1 ? "" : "s"} launched.`,
    coordinationStatus === "awaiting_approval" ? "One or more child runs wait for human approval." : "",
    assignments.some((a) => a.error) ? "Some child runs failed and were recorded as failed." : "",
  ].filter(Boolean).join(" ");

  await run(
    "UPDATE records SET status = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?",
    coordinationStatus, body, JSON.stringify(meta), finished, id
  );
  await logAudit(user.id, schoolId, "agent.coordination.finish", id, { status: coordinationStatus, assignments });
  revalidatePath("/agents/coordination");
  redirect(`/agents/coordination?created=1#${id}`);
}

export async function archiveCoordinationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("coordination_id"), 80);
  const record = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_coordination' AND school_id = ?", id, schoolId);
  if (!record) throw new Error("Coordination run not found in your school.");
  if (record.owner_id !== user.id && !isAgentAdmin(user.role)) throw new Error("Only the requester or an administrator can archive this coordination run.");
  await run("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ?", now(), id);
  await logAudit(user.id, schoolId, "agent.coordination.archive", id, {});
  revalidatePath("/agents/coordination");
  redirect("/agents/coordination?archived=1");
}

/* ------------------------------- Marketplace ------------------------------- */

async function adminIds(schoolId: string): Promise<string[]> {
  return (await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", schoolId
  )).map((row) => row.id);
}

export async function publishAgentListingAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!canPublishAgent(user.role)) redirect("/agents/marketplace?error=Only+school+staff+can+publish+agent+listings");
  const agentId = clean(formData.get("agent_id"), 80);
  const category = clean(formData.get("category"), 60) || "Teaching";
  const summary = clean(formData.get("summary"), 1200);
  const tags = clean(formData.get("tags"), 240).split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 8);
  const isPublic = formData.get("visibility") === "public";
  const shareInstructions = !!formData.get("share_instructions");
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ? AND school_id = ?", agentId, schoolId);
  if (!agent || agent.status !== "active") redirect("/agents/marketplace?error=Choose+an+active+agent+from+your+school");
  if (agent.owner_id !== user.id && !isAgentAdmin(user.role)) {
    redirect("/agents/marketplace?error=Only+the+agent+owner+or+an+administrator+can+publish+this+agent");
  }
  const tools = parseJson<string[]>(agent.tools, []).slice(0, 12);
  const meta: MarketplaceMeta = {
    source_agent_id: agent.id,
    source_school_id: schoolId,
    author_name: user.name,
    category,
    tags,
    version: 1,
    public: isPublic,
    share_instructions: shareInstructions,
    summary,
    snapshot: {
      name: agent.name,
      description: agent.description || "",
      instructions: shareInstructions
        ? (agent.instructions || "")
        : "Use the approved tools in this listing. Draft work only; publishing, sending, grading, and permission changes always wait for a person.",
      tools,
      autonomy: agent.autonomy,
      min_age: agent.min_age,
    },
    installs: 0,
  };
  const id = uid("aglist_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "agent_marketplace", user.id, agent.name, category, summary || agent.description, "pending", isPublic ? "public" : "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "agent.marketplace.submit", id, JSON.stringify({ agentId, public: isPublic }), now()],
    },
  ]);
  const admins = await adminIds(schoolId);
  await notify(admins, {
    category: "agents",
    title: "Agent listing needs review",
    body: `${user.name} submitted “${agent.name}” to the agent marketplace.`,
    link: "/agents/marketplace",
    priority: "normal",
  });
  revalidatePath("/agents/marketplace");
  redirect("/agents/marketplace?submitted=1");
}

export async function decideAgentListingAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!["admin", "principal"].includes(user.role)) throw new Error("Only a school administrator or principal can review agent listings.");
  const id = clean(formData.get("listing_id"), 80);
  const decision = clean(formData.get("decision"), 20);
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid review decision.");
  const listing = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_marketplace' AND school_id = ?", id, schoolId);
  if (!listing) throw new Error("Listing not found in your school.");
  if (listing.status !== "pending") redirect("/agents/marketplace?error=This+listing+was+already+reviewed");
  const meta = parseJson<MarketplaceMeta>(listing.meta, {});
  const next: MarketplaceMeta = { ...meta, reviewed_by: user.id, reviewed_at: now() };
  await run(
    "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?",
    decision === "approved" ? "published" : "rejected", JSON.stringify(next), now(), id
  );
  await notify([listing.owner_id], {
    category: "agents",
    title: decision === "approved" ? "Agent listing published" : "Agent listing needs changes",
    body: `“${listing.title}” was ${decision === "approved" ? "published in the marketplace" : "returned for changes"}.`,
    link: "/agents/marketplace",
    priority: "normal",
  });
  await logAudit(user.id, schoolId, `agent.marketplace.${decision}`, id, { public: meta.public });
  revalidatePath("/agents/marketplace");
  redirect(`/agents/marketplace?reviewed=${decision}`);
}

export async function installAgentListingAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("listing_id"), 80);
  const listing = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_marketplace'", id);
  if (!listing) throw new Error("Listing not found.");
  const meta = parseJson<MarketplaceMeta>(listing.meta, {});
  const visible = listing.school_id === schoolId || (listing.status === "published" && meta.public === true);
  if (!visible) throw new Error("This listing is not available to your school.");
  const snapshot = meta.snapshot || {};
  const tools = (snapshot.tools || []).filter((tool) => allowedToolsFor(user.role).includes(tool));
  if (!snapshot.name || !tools.length) {
    redirect("/agents/marketplace?error=This+listing+has+no+tools+your+role+can+use");
  }
  const agentId = uid("ag_");
  await batch([
    {
      sql: `INSERT INTO agents (id, school_id, owner_id, name, description, instructions, tools, autonomy, memory, visibility, status, min_age, system, created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        agentId, schoolId, user.id, `${snapshot.name}`.slice(0, 80),
        (snapshot.description || "Installed from the agent marketplace.").slice(0, 400),
        (snapshot.instructions || "Use approved tools only and wait for human approval before publishing or sending.").slice(0, 4000),
        JSON.stringify(tools), snapshot.autonomy === "manual" || snapshot.autonomy === "autonomous" ? snapshot.autonomy : "guided",
        null, "private", "active", Math.max(0, Math.min(18, Number(snapshot.min_age || 0))), 0, now(),
      ],
    },
    {
      sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
      params: [JSON.stringify({ ...meta, installs: Number(meta.installs || 0) + 1 }), now(), id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "agent.marketplace.install", id, JSON.stringify({ agentId, tools }), now()],
    },
  ]);
  if (listing.owner_id !== user.id) {
    await notify([listing.owner_id], {
      category: "agents",
      title: "Your agent was installed",
      body: `${user.name} installed “${listing.title}”.`,
      link: "/agents/marketplace",
      priority: "normal",
    });
  }
  revalidatePath("/agents/marketplace");
  revalidatePath("/agents");
  redirect("/agents/marketplace?installed=1");
}

export async function archiveAgentListingAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("listing_id"), 80);
  const listing = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_marketplace' AND school_id = ?", id, schoolId);
  if (!listing) throw new Error("Listing not found in your school.");
  if (listing.owner_id !== user.id && !isAgentAdmin(user.role)) throw new Error("Only the owner or an administrator can archive this listing.");
  await run("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ?", now(), id);
  await logAudit(user.id, schoolId, "agent.marketplace.archive", id, {});
  revalidatePath("/agents/marketplace");
  redirect("/agents/marketplace?archived=1");
}

/* --------------------------------- Models --------------------------------- */

export async function saveAgentModelAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const id = clean(formData.get("model_id"), 80);
  const name = clean(formData.get("name"), 140);
  const provider = clean(formData.get("provider"), 40);
  const contextLimit = Math.max(1000, Math.min(2_000_000, Number(formData.get("context_limit") || 128000)));
  const status = formData.get("status") === "disabled" ? "disabled" : "approved";
  const notes = clean(formData.get("notes"), 1200);
  if (!name) redirect("/agents/models?error=Add+a+model+profile+name");
  if (!["cloudflare", "local", "school", "other"].includes(provider)) redirect("/agents/models?error=Choose+a+supported+provider+type");
  const meta: AgentModelMeta = {
    provider, context_limit: contextLimit, status, notes, approved_by: user.id, approved_at: now(),
  };
  if (id) {
    const existing = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_model' AND school_id = ?", id, schoolId);
    if (!existing) throw new Error("Model profile not found in your school.");
    await run(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?",
      name, provider, notes || null, status, JSON.stringify(meta), now(), id
    );
    await logAudit(user.id, schoolId, "agent.model.update", id, { name, provider, status });
  } else {
    const newId = uid("model_");
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      newId, schoolId, "agent_model", user.id, name, provider, notes || null, status, "school", JSON.stringify(meta), now(), now()
    );
    await logAudit(user.id, schoolId, "agent.model.create", newId, { name, provider, status });
  }
  revalidatePath("/agents/models");
  redirect("/agents/models?saved=1");
}

export async function setAgentModelStatusAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const id = clean(formData.get("model_id"), 80);
  const status = formData.get("status") === "approved" ? "approved" : "disabled";
  const model = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = 'agent_model' AND school_id = ?", id, schoolId);
  if (!model) throw new Error("Model profile not found in your school.");
  const meta = { ...parseJson<AgentModelMeta>(model.meta, {}), status };
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", status, JSON.stringify(meta), now(), id);
  await logAudit(user.id, schoolId, "agent.model.status", id, { status });
  revalidatePath("/agents/models");
  redirect(`/agents/models?updated=${status}`);
}

/* ------------------------- Planning and safety records ------------------------- */

type GovernedKey = "plan" | "safety" | "coordination" | "model";
const GOVERNED: Record<GovernedKey, { app: string; label: string; prefix: string; audit: string }> = {
  plan: { app: "agent_plan", label: "agent task plan", prefix: "plan_", audit: "agent.plan" },
  safety: { app: "agent_safety_rule", label: "agent safety rule", prefix: "asafe_", audit: "agent.safety_rule" },
  coordination: { app: "agent_coordination", label: "coordination plan", prefix: "coord_", audit: "agent.coordination" },
  model: { app: "agent_model", label: "model profile", prefix: "model_", audit: "agent.model" },
};

function requireStaff(user: SessionUser): string {
  if (!["teacher", "assistant", "substitute", "counselor", "librarian", "principal", "admin", "it_admin"].includes(user.role)) {
    throw new Error("School staff access is required.");
  }
  return requireSchool(user);
}

async function staffRecipients(schoolId: string, exclude: string): Promise<string[]> {
  return (await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('teacher','assistant','substitute','counselor','librarian','principal','admin','it_admin') AND id <> ?",
    schoolId, exclude
  )).map((row) => row.id);
}

async function governedRow(key: GovernedKey, id: string, schoolId: string): Promise<RecordRow> {
  const row = await one<RecordRow>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, GOVERNED[key].app, schoolId
  );
  if (!row) throw new Error(`${GOVERNED[key].label} not found in your school.`);
  return row;
}

function canManageGoverned(user: SessionUser, key: GovernedKey, row: RecordRow): boolean {
  if (key === "model") return isAgentAdmin(user.role);
  return row.owner_id === user.id || isAgentAdmin(user.role);
}

export async function saveAgentPlanAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("plan_id"), 90);
  const title = clean(formData.get("title"), 160);
  const goal = clean(formData.get("goal"), 2000);
  const steps = clean(formData.get("steps"), 6000);
  const classId = clean(formData.get("class_id"), 90) || null;
  if (!title || !goal) redirect("/agents/planning?error=Add+a+title+and+goal");
  if (classId && !(await canAccessClass(user, classId))) redirect("/agents/planning?error=You+cannot+use+that+class");
  if (id) {
    const row = await governedRow("plan", id, schoolId);
    if (!canManageGoverned(user, "plan", row)) throw new Error("Only the owner or an administrator can edit this plan.");
    const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), goal, class_id: classId, steps };
    await run("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", title, steps || goal, JSON.stringify(meta), now(), id);
    await logAudit(user.id, schoolId, "agent.plan.edit", id, { title });
    revalidatePath("/agents/planning");
    redirect(`/agents/planning?plan=${id}&saved=edited`);
  }
  const newId = uid("plan_");
  const meta = { goal, class_id: classId, steps, pinned: false, shared_with: [], review_note: null, created_by: user.id };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, "agent_plan", user.id, title, classId ? "class plan" : "school plan", steps || goal, "draft", "private", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "agent.plan.create", newId, { title, classId });
  revalidatePath("/agents/planning");
  redirect(`/agents/planning?plan=${newId}&saved=created`);
}

export async function saveAgentSafetyRuleAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("rule_id"), 90);
  const title = clean(formData.get("title"), 160);
  const details = clean(formData.get("details"), 4000);
  const severity = ["low", "medium", "high"].includes(clean(formData.get("severity"), 20)) ? clean(formData.get("severity"), 20) : "medium";
  if (!title || !details) redirect("/agents/safety?tab=register&error=Add+a+rule+title+and+details");
  if (id) {
    const row = await governedRow("safety", id, schoolId);
    if (!canManageGoverned(user, "safety", row)) throw new Error("Only the owner or an administrator can edit this rule.");
    if (row.status === "archived") throw new Error("Archived safety rules cannot be edited.");
    const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), severity };
    await run("UPDATE records SET title = ?, body = ?, subtitle = ?, meta = ?, updated_at = ? WHERE id = ?", title, details, `${severity} severity`, JSON.stringify(meta), now(), id);
    await logAudit(user.id, schoolId, "agent.safety_rule.edit", id, { severity });
    revalidatePath("/agents/safety");
    redirect(`/agents/safety?tab=register&rule=${id}&saved=edited`);
  }
  const newId = uid("asafe_");
  const meta = { severity, pinned: false, shared_with: [], review_note: null, created_by: user.id };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    newId, schoolId, "agent_safety_rule", user.id, title, `${severity} severity`, details, "open", "private", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "agent.safety_rule.create", newId, { severity });
  revalidatePath("/agents/safety");
  redirect(`/agents/safety?tab=register&rule=${newId}&saved=created`);
}

export async function shareAgentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const key = clean(formData.get("record_type"), 20) as GovernedKey;
  if (!GOVERNED[key]) throw new Error("Unknown record type.");
  const id = clean(formData.get("record_id"), 90);
  const targetId = clean(formData.get("target_user_id"), 90);
  const note = clean(formData.get("note"), 500);
  const row = await governedRow(key, id, schoolId);
  if (!canManageGoverned(user, key, row)) throw new Error(`Only the owner or an administrator can share this ${GOVERNED[key].label}.`);
  if (!targetId || targetId === user.id) redirect(`/agents/${key === "plan" ? "planning" : key === "safety" ? "safety?tab=register&" : key === "model" ? "models" : "coordination"}&error=Choose+another+staff+member`);
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role <> 'student' AND role <> 'parent'",
    targetId, schoolId
  );
  if (!target) throw new Error("That staff member is not active in your school.");
  const meta = parseJson<{ shared_with?: string[]; share_note?: string }>(row.meta, {});
  const sharedWith = [...new Set([...(meta.shared_with || []), targetId])];
  await run("UPDATE records SET visibility = 'school', meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...meta, shared_with: sharedWith, share_note: note }), now(), id);
  await notify([targetId], {
    category: "agents",
    title: `Shared ${GOVERNED[key].label}`,
    body: `${user.name} shared “${row.title}” with you.${note ? ` ${note}` : ""}`,
    link: key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety?tab=register" : key === "model" ? "/agents/models" : "/agents/coordination",
  });
  await logAudit(user.id, schoolId, `${GOVERNED[key].audit}.share`, id, { targetId });
  revalidatePath(key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety" : key === "model" ? "/agents/models" : "/agents/coordination");
  redirect(key === "plan" ? `/agents/planning?plan=${id}&saved=shared` : key === "safety" ? `/agents/safety?tab=register&rule=${id}&saved=shared` : key === "model" ? "/agents/models?saved=shared" : "/agents/coordination?saved=shared");
}

export async function notifyAgentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const key = clean(formData.get("record_type"), 20) as GovernedKey;
  if (!GOVERNED[key]) throw new Error("Unknown record type.");
  const id = clean(formData.get("record_id"), 90);
  const row = await governedRow(key, id, schoolId);
  if (!canManageGoverned(user, key, row)) throw new Error(`Only the owner or an administrator can notify staff about this ${GOVERNED[key].label}.`);
  const meta = parseJson<{ shared_with?: string[]; notified_at?: string }>(row.meta, {});
  const recipients = (meta.shared_with || []).length ? meta.shared_with! : await staffRecipients(schoolId, user.id);
  if (recipients.length) {
    await notify(recipients, {
      category: "agents",
      title: `Agent notice: ${row.title}`,
      body: `${user.name} sent an in-app notice about this ${GOVERNED[key].label}.`,
      link: key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety?tab=register" : key === "model" ? "/agents/models" : "/agents/coordination",
      priority: key === "safety" ? "high" : "normal",
    });
  }
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...meta, notified_at: now() }), now(), id);
  await logAudit(user.id, schoolId, `${GOVERNED[key].audit}.notify`, id, { recipients: recipients.length });
  revalidatePath(key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety" : key === "model" ? "/agents/models" : "/agents/coordination");
  redirect(key === "plan" ? `/agents/planning?plan=${id}&saved=notified` : key === "safety" ? `/agents/safety?tab=register&rule=${id}&saved=notified` : key === "model" ? "/agents/models?saved=notified" : "/agents/coordination?saved=notified");
}

export async function reviewAgentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  if (!isAgentAdmin(user.role)) throw new Error("Only a school administrator can review agent governance records.");
  const key = clean(formData.get("record_type"), 20) as GovernedKey;
  if (!GOVERNED[key]) throw new Error("Unknown record type.");
  const id = clean(formData.get("record_id"), 90);
  const note = clean(formData.get("review_note"), 1200);
  if (!note) redirect("/agents/planning?error=Write+a+review+note");
  const row = await governedRow(key, id, schoolId);
  const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), review_note: note, reviewed_by: user.id, reviewed_at: now() };
  const nextStatus = key === "plan" ? "reviewed" : row.status;
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", nextStatus, JSON.stringify(meta), now(), id);
  await logAudit(user.id, schoolId, `${GOVERNED[key].audit}.review`, id, { note });
  revalidatePath(key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety" : key === "model" ? "/agents/models" : "/agents/coordination");
  redirect(key === "plan" ? `/agents/planning?plan=${id}&saved=reviewed` : key === "safety" ? `/agents/safety?tab=register&rule=${id}&saved=reviewed` : key === "model" ? "/agents/models?saved=reviewed" : "/agents/coordination?saved=reviewed");
}

export async function toggleAgentRecordPinAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const key = clean(formData.get("record_type"), 20) as GovernedKey;
  if (!GOVERNED[key]) throw new Error("Unknown record type.");
  const id = clean(formData.get("record_id"), 90);
  const row = await governedRow(key, id, schoolId);
  if (!canManageGoverned(user, key, row)) throw new Error(`Only the owner or an administrator can organize this ${GOVERNED[key].label}.`);
  const meta = parseJson<{ pinned?: boolean }>(row.meta, {});
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify({ ...meta, pinned: !meta.pinned }), now(), id);
  await logAudit(user.id, schoolId, `${GOVERNED[key].audit}.pin`, id, { pinned: !meta.pinned });
  revalidatePath(key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety" : key === "model" ? "/agents/models" : "/agents/coordination");
  redirect(key === "plan" ? `/agents/planning?plan=${id}&saved=organized` : key === "safety" ? `/agents/safety?tab=register&rule=${id}&saved=organized` : key === "model" ? "/agents/models?saved=organized" : "/agents/coordination?saved=organized");
}

export async function archiveAgentRecordAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const key = clean(formData.get("record_type"), 20) as GovernedKey;
  if (!GOVERNED[key]) throw new Error("Unknown record type.");
  if (key === "model") throw new Error("Use the model status control.");
  const id = clean(formData.get("record_id"), 90);
  const restore = formData.get("restore") === "1";
  const row = await governedRow(key, id, schoolId);
  if (!canManageGoverned(user, key, row)) throw new Error(`Only the owner or an administrator can archive this ${GOVERNED[key].label}.`);
  const next = restore ? (key === "coordination" ? "completed" : key === "safety" ? "open" : "draft") : "archived";
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", next, now(), id);
  await logAudit(user.id, schoolId, `${GOVERNED[key].audit}.${restore ? "restore" : "archive"}`, id, {});
  revalidatePath(key === "plan" ? "/agents/planning" : key === "safety" ? "/agents/safety" : "/agents/coordination");
  redirect(key === "plan" ? `/agents/planning?plan=${id}&saved=${restore ? "restored" : "archived"}` : key === "safety" ? `/agents/safety?tab=register&rule=${id}&saved=${restore ? "restored" : "archived"}` : `/agents/coordination?saved=${restore ? "restored" : "archived"}`);
}

export async function updateCoordinationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("coordination_id"), 90);
  const title = clean(formData.get("title"), 160);
  const goal = clean(formData.get("goal"), 2000);
  const note = clean(formData.get("note"), 1000);
  if (!title || !goal) redirect("/agents/coordination?error=Add+a+title+and+goal");
  const row = await governedRow("coordination", id, schoolId);
  if (!canManageGoverned(user, "coordination", row)) throw new Error("Only the requester or an administrator can edit this coordination plan.");
  const meta = { ...parseJson<Record<string, unknown>>(row.meta, {}), goal, note };
  await run("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", title, note || goal, JSON.stringify(meta), now(), id);
  await logAudit(user.id, schoolId, "agent.coordination.edit", id, { title });
  revalidatePath("/agents/coordination");
  redirect(`/agents/coordination?edit=${id}&saved=edited`);
}
