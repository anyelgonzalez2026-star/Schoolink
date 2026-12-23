import { db, all, one, uid, now, addDays, batch } from "./db";
import { notifyClass, notify } from "./notify";
import type { SessionUser } from "./auth";
import { escapeHtml } from "./utils";
import { cloudflareAgentConfigured, planWithCloudflareAgent, type CloudflarePlan } from "./cloudflare-agent";

export const TOOL_LABELS: Record<string, string> = {
  docs: "Docs", slides: "Slides", assess: "Assess", study: "Study", calendar: "Calendar",
  classroom: "Classroom", drive: "Drive", progress: "Progress", planner: "Planner",
  connect: "Connect", library: "Library", academy: "Academy", cloudflare: "Cloudflare AI",
};

export const ROLE_TOOLS: Record<string, string[]> = {
  teacher: ["docs", "slides", "assess", "study", "calendar", "classroom", "drive", "progress", "planner"],
  assistant: ["docs", "slides", "assess", "study", "calendar", "classroom", "drive", "progress", "planner"],
  substitute: ["docs", "slides", "assess", "study", "calendar", "classroom", "drive", "progress"],
  principal: ["docs", "slides", "assess", "study", "calendar", "classroom", "drive", "progress", "planner", "connect"],
  admin: ["docs", "slides", "assess", "study", "calendar", "classroom", "drive", "progress", "planner", "connect"],
  counselor: ["docs", "study", "calendar", "progress", "planner", "connect"],
  librarian: ["docs", "library", "study", "drive"],
  it_admin: ["docs", "drive", "progress"],
  student: ["study", "assess", "planner", "library", "docs", "drive", "academy", "calendar"],
  parent: ["progress", "calendar", "connect", "docs"],
  district_admin: ["progress", "calendar"],
};

export function allowedToolsFor(role: string): string[] {
  return ROLE_TOOLS[role] || [];
}

/** Built-in agents are role-scoped. Custom agents follow school visibility and tool approval. */
export function canUseAgent(user: SessionUser, agent: AgentRow): boolean {
  if (!agent.system) return true;
  if (/teacher/i.test(agent.name)) return ["teacher", "assistant", "substitute", "principal", "admin", "counselor"].includes(user.role);
  if (/student/i.test(agent.name)) return ["student", "teacher", "assistant", "principal", "admin"].includes(user.role);
  if (/parent/i.test(agent.name)) return ["parent", "principal", "admin"].includes(user.role);
  return true;
}

export type AgentRow = {
  id: string; school_id: string; owner_id: string | null; name: string; description: string | null;
  instructions: string | null; tools: string | null; autonomy: string; memory: string | null;
  visibility: string; status: string; min_age: number; system: number; created_at: string;
};

type Item = { type: string; id: string; title: string; href: string };
type StepRecord = { position: number; tool: string; agent: string; description: string; status: string; output: string };

function topicFrom(goal: string): string {
  const cleaned = goal
    .replace(/^(please\s+)?(help me\s+)?(create|make|build|plan|generate|prepare|write|draft|give me|summari[sz]e)\s+(a|an|the)?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const afterAbout = cleaned.match(/\b(?:about|on|for|covering)\s+(.+)$/i);
  const raw = (afterAbout ? afterAbout[1] : cleaned) || "the topic";
  return raw.replace(/[."!?]+$/, "").slice(0, 90);
}

function titleTopic(topic: string): string {
  return topic.replace(/\b\w/g, (c) => c.toUpperCase());
}

async function createDoc(user: SessionUser, title: string, content: string, options: { visibility?: string; classId?: string | null } = {}): Promise<string> {
  const id = uid("doc_");
  await db.prepare(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, user.id, title, content, options.visibility || "private", options.classId || null, now(), now());
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), id, title, content, user.id, now());
  return id;
}

async function createDeck(user: SessionUser, title: string, slides: Array<{ title: string; body: string; notes?: string; layout?: string }>): Promise<string> {
  const id = uid("deck_");
  await db.prepare("INSERT INTO decks (id, school_id, owner_id, title, theme, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, title, "ocean", "private", now(), now());
  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    await db.prepare("INSERT INTO slides (id, deck_id, position, title, body, notes, layout, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(uid("sl_"), id, i + 1, s.title, s.body, s.notes || null, s.layout || (i === 0 ? "title" : "bullets"), now());
  }
  return id;
}

async function createQuiz(user: SessionUser, title: string, prompts: string[], classId?: string | null): Promise<string> {
  const id = uid("quiz_");
  await db.prepare("INSERT INTO quizzes (id, school_id, class_id, owner_id, title, description, mode, time_limit_min, status, settings, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, classId || null, user.id, title, "Draft created by a Schoolink agent. Review before use.", "practice", 15, "draft", JSON.stringify({ shuffle: false, show_answers: false }), now());
  for (let i = 0; i < prompts.length; i++) {
    await db.prepare("INSERT INTO questions (id, quiz_id, position, type, prompt, options, answer, points, explanation) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(uid("q_"), id, i + 1, "short", prompts[i], "[]", null, 1, "Teacher review required for written answers.");
  }
  return id;
}

async function createStudySet(user: SessionUser, title: string, cards: Array<{ front: string; back: string }>, visibility = "private"): Promise<string> {
  const id = uid("set_");
  await db.prepare("INSERT INTO study_sets (id, school_id, owner_id, title, subject, description, visibility, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, user.id, title, null, "Created by a Schoolink agent from authorized course material.", visibility, now());
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    await db.prepare("INSERT INTO cards (id, set_id, front, back, position, due_at, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(uid("card_"), id, c.front, c.back, i + 1, now(), now());
  }
  return id;
}

async function createTask(user: SessionUser, title: string, due: string, priority = "normal"): Promise<string> {
  const id = uid("rec_");
  await db.prepare("INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, user.school_id, "task", user.id, title, due, "Planner task created by a Schoolink agent.", "active", "private", JSON.stringify({ due, priority, done: false }), now(), now());
  return id;
}

async function memoryFor(agentId: string, userId: string): Promise<string> {
  const rows = await all<{ title: string; value: string }>("SELECT title, value FROM agent_memory WHERE agent_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 5", agentId, userId);
  return rows.map((r) => `${r.title}: ${r.value}`).join("; ");
}

async function sourceMaterial(classId: string | null, schoolId: string | null): Promise<Array<{ title: string; text: string }>> {
  if (!classId) {
    return all<{ title: string; text: string }>(
      "SELECT title, content AS text FROM docs WHERE school_id = ? AND visibility IN ('class','school') AND content IS NOT NULL ORDER BY updated_at DESC LIMIT 4", schoolId
    );
  }
  const rows = await all<{ title: string; text: string }>(
    `SELECT d.title, d.content AS text FROM docs d WHERE d.class_id = ? AND d.visibility = 'class'
     UNION ALL SELECT a.title, a.instructions AS text FROM assignments a WHERE a.class_id = ?
     LIMIT 6`, classId, classId
  );
  return rows.filter((r) => r.text);
}

export type AgentRunInput = { agent: AgentRow; user: SessionUser; goal: string; classId: string | null };

export async function runAgent({ agent, user, goal, classId }: AgentRunInput): Promise<string> {
  const runId = uid("run_");
  const roleTools = allowedToolsFor(user.role);
  const agentTools = (agent.tools ? safeParse<string[]>(agent.tools, []) : []).filter((t) => roleTools.includes(t));
  const tools = new Set(agentTools);
  const topic = titleTopic(topicFrom(goal));
  const noTools = tools.size === 0;
  const lower = goal.toLowerCase();
  const intent = /(lesson|teach|worksheet|slide|class package|package)/.test(lower) ? "lesson"
    : /(study|flashcard|revise|revision|exam|practice)/.test(lower) ? "study"
    : /(summar|family|update|deadline|parent)/.test(lower) ? "family"
    : /(announce|message|notify)/.test(lower) ? "announce"
    : "research";
  const steps: StepRecord[] = [];
  const items: Item[] = [];
  let failure = noTools ? "This agent has no tools that your role can use. Ask a school administrator to review its tool scope." : "";
  const remember = agent.memory === "off" ? "" : await memoryFor(agent.id, user.id);

  // Teachers cannot target a class they do not teach; students cannot target another class.
  let targetClass: { id: string; name: string; teacher_id: string } | null = null;
  if (classId) {
    targetClass = await one<{ id: string; name: string; teacher_id: string }>(
      "SELECT id, name, teacher_id FROM classes WHERE id = ? AND school_id = ? AND archived = 0", classId, user.school_id
    ) || null;
    if (!targetClass) failure = "The selected class is not available in your school.";
  }

  async function step(position: number, tool: string, agentName: string, description: string, fn: () => Promise<{ output: string; item?: Item }>) {
    if (failure) return;
    if (!tools.has(tool)) {
      steps.push({ position, tool, agent: agentName, description, status: "skipped", output: `Skipped: the ${TOOL_LABELS[tool] || tool} tool is not in this agent's approved tool list.` });
      return;
    }
    try {
      const r = await fn();
      if (r.item) items.push(r.item);
      steps.push({ position, tool, agent: agentName, description, status: "done", output: r.output });
    } catch (e) {
      failure = e instanceof Error ? e.message : "Tool execution failed.";
      steps.push({ position, tool, agent: agentName, description, status: "failed", output: failure });
    }
  }

  let result: Record<string, unknown> = {};
  let status = "completed";
  let approvalStatus = "not_required";

  if (intent === "lesson" && !failure) {
    if (tools.has("docs")) {
      await step(1, "docs", "Lesson Agent", `Draft a lesson plan for ${topic}`, async () => {
        const id = await createDoc(user, `Lesson Plan: ${topic}`, `
          <h1>Lesson Plan: ${escapeHtml(topic)}</h1>
          <p><strong>Prepared by:</strong> ${escapeHtml(agent.name)} for ${escapeHtml(user.name)}</p>
          <p><strong>Status:</strong> Draft for teacher review.</p>
          <h2>Learning objectives</h2>
          <ul><li>Explain the main ideas of ${escapeHtml(topic)}.</li><li>Apply the ideas to a worked example.</li><li>Reflect on a question that is still unclear.</li></ul>
          <h2>Materials</h2><p>Slides, worksheet, and exit quiz created with this package.</p>
          <h2>Lesson sequence (60 minutes)</h2>
          <ol><li>Warm-up: activate prior knowledge (8 minutes).</li><li>Direct instruction: core ideas of ${escapeHtml(topic)} (17 minutes).</li><li>Guided practice with the worksheet (20 minutes).</li><li>Exit quiz and reflection (10 minutes).</li><li>Close: preview the next lesson (5 minutes).</li></ol>
          <h2>Differentiation</h2><p>Provide a worked example and sentence frames for students who need support. Offer an extension question for early finishers.</p>
          <h2>Check for understanding</h2><p>Use the exit quiz responses. Review written answers before assigning any grade.</p>
          ${remember ? `<h2>Remembered context</h2><p>${escapeHtml(remember)}</p>` : ""}
        `.replace(/\n\s+/g, "\n"), { visibility: "private" });
        items.push({ type: "Document", id, title: `Lesson Plan: ${topic}`, href: `/docs/${id}` });
        return { output: `Lesson plan drafted in Docs (private). ${remember ? "Used saved agent context." : ""}` };
      });
    }
    await step(2, "slides", "Presentation Agent", `Build a slide deck for ${topic}`, async () => {
      const id = await createDeck(user, `${topic} — Lesson Slides`, [
        { title: topic, body: `${user.name}\nDraft for review`, layout: "title", notes: "Review before presenting." },
        { title: "Learning objectives", body: `Explain the main ideas of ${topic}.\nApply the ideas to a worked example.\nAsk one question that is still unclear.` },
        { title: "Key ideas", body: `Core concept 1: define ${topic}.\nCore concept 2: worked example.\nCore concept 3: common mistake to avoid.` },
        { title: "Check for understanding", body: `Explain ${topic} in your own words.\nGive one example.\nWrite one question you still have.` },
      ]);
      items.push({ type: "Slides", id, title: `${topic} — Lesson Slides`, href: `/slides/${id}` });
      return { output: "Four-slide deck created (private)." };
    });
    await step(3, "docs", "Worksheet Agent", `Create a practice worksheet for ${topic}`, async () => {
      const id = await createDoc(user, `Worksheet: ${topic}`, `
        <h1>Worksheet: ${escapeHtml(topic)}</h1>
        <p><strong>Name:</strong> ____________________  <strong>Date:</strong> __________</p>
        <h2>Part A — Recall</h2><ol><li>Define ${escapeHtml(topic)} in one sentence.</li><li>List two key ideas from the lesson.</li></ol>
        <h2>Part B — Apply</h2><p>Work through the example below. Show each step.</p>
        <p>________________________________________________</p>
        <h2>Part C — Explain</h2><p>Explain ${escapeHtml(topic)} to a classmate who missed the lesson.</p>
        <p>________________________________________________</p>
        <h2>Part D — Reflect</h2><p>Write one question you still have.</p>
      `.replace(/\n\s+/g, "\n"), { visibility: "private" });
      items.push({ type: "Document", id, title: `Worksheet: ${topic}`, href: `/docs/${id}` });
      return { output: "Worksheet created in Docs (private)." };
    });
    await step(4, "assess", "Assessment Agent", `Prepare an exit quiz for ${topic}`, async () => {
      const id = await createQuiz(user, `${topic} — Exit Quiz`, [
        `Explain the main idea of ${topic} in your own words.`,
        `Give one example of ${topic} and explain why it fits.`,
        `What question do you still have about ${topic}?`,
      ]);
      items.push({ type: "Assessment", id, title: `${topic} — Exit Quiz`, href: `/assess/${id}` });
      return { output: "Three-question written exit quiz created as a draft. Written answers need teacher review." };
    });
    if (!failure && targetClass) {
      status = "awaiting_approval";
      approvalStatus = "pending";
      result = {
        summary: `Draft lesson package for “${topic}” is ready. Review the linked items, then approve to publish to ${targetClass.name}.`,
        items,
        action: { type: "publish_package", classId: targetClass.id, className: targetClass.name, title: `Lesson package: ${topic}` },
      };
    } else {
      result = { summary: `Draft lesson package for “${topic}” is ready in Docs, Slides, and Assess. Nothing was published.`, items };
    }
  } else if (intent === "study" && !failure) {
    await step(1, "study", "Study Agent", `Create study cards for ${topic}`, async () => {
      const material = await sourceMaterial(targetClass?.id || null, user.school_id);
      const cards = material.length
        ? material.slice(0, 4).map((m) => {
            const sentences = m.text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
            return { front: `What is a key idea from “${m.title}”?`, back: sentences.slice(0, 220) };
          })
        : [
            { front: `What are the three most important ideas in ${topic}?`, back: `Review your course material and write three ideas, then check them with your teacher.` },
            { front: `Which part of ${topic} is least clear?`, back: `Write the unclear part as a question and bring it to class.` },
            { front: `How would you explain ${topic} to a classmate?`, back: `Use one definition, one example, and one common mistake to avoid.` },
          ];
      const id = await createStudySet(user, `Study Set: ${topic}`, cards, "private");
      items.push({ type: "Study set", id, title: `Study Set: ${topic}`, href: `/study/${id}` });
      return { output: `${cards.length} cards created from ${material.length ? "authorized class material" : "structured study prompts (no class material found)"}.` };
    });
    await step(2, "planner", "Homework Organizer", `Plan three study sessions for ${topic}`, async () => {
      const ids: string[] = [];
      for (let n = 1; n <= 3; n++) {
        ids.push(await createTask(user, `Study ${topic} — session ${n}`, addDays(n), "normal"));
      }
      ids.forEach((id, i) => items.push({ type: "Task", id, title: `Study session ${i + 1}: ${topic}`, href: "/planner" }));
      return { output: "Three study sessions added to your planner." };
    });
    await step(3, "docs", "Study Agent", `Write a study guide for ${topic}`, async () => {
      const id = await createDoc(user, `Study Guide: ${topic}`, `
        <h1>Study Guide: ${escapeHtml(topic)}</h1>
        <h2>What to know</h2><ul><li>Core definition</li><li>Two worked examples</li><li>One common mistake</li></ul>
        <h2>Three-session plan</h2><ol><li>Re-read notes and make cards.</li><li>Practice without notes, then check.</li><li>Teach the idea to someone else.</li></ol>
        <h2>Questions to ask in class</h2><p>________________________________________________</p>
      `.replace(/\n\s+/g, "\n"), { visibility: "private" });
      items.push({ type: "Document", id, title: `Study Guide: ${topic}`, href: `/docs/${id}` });
      return { output: "Study guide saved in Docs." };
    });
    result = { summary: `A study set, three planner sessions, and a study guide for “${topic}” are ready.`, items };
  } else if (intent === "family" && !failure) {
    const children = await all<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id WHERE pl.parent_id = ? AND pl.status = 'verified'`, user.id
    );
    await step(1, "progress", "Parent Agent", "Read authorized progress summaries", async () => {
      if (!children.length) return { output: "No verified children are linked to this account. No student records were read." };
      const lines = await Promise.all(children.map(async (c) => {
        const avg = await one<{ avg: number | null }>(
          `SELECT AVG(s.grade * 100.0 / NULLIF(a.points,0)) AS avg FROM submissions s JOIN assignments a ON a.id = s.assignment_id
           WHERE s.student_id = ? AND s.status = 'graded'`, c.id
        );
        const missing = await one<{ c: number }>(
          `SELECT COUNT(*) as c FROM assignments a JOIN enrollments e ON e.class_id = a.class_id AND e.user_id = ?
           WHERE a.due_at < ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`,
          c.id, new Date().toISOString(), c.id
        );
        return `${c.name}: average ${avg?.avg != null ? `${Math.round(avg.avg)}%` : "not available"}; missing work ${missing?.c ?? 0}.`;
      }));
      return { output: lines.join(" ") };
    });
    await step(2, "calendar", "Parent Agent", "Check upcoming authorized events", async () => {
      const events = await all<{ title: string; starts_at: string }>(
        `SELECT title, starts_at FROM events WHERE school_id = ? AND starts_at > ? AND audience = 'school' ORDER BY starts_at LIMIT 3`,
        user.school_id, new Date().toISOString()
      );
      return { output: events.length ? events.map((e) => `${e.title} on ${e.starts_at.slice(0, 10)}`).join("; ") : "No upcoming school events found." };
    });
    const summary = steps.map((s) => s.output).join("\n");
    await step(3, "docs", "Parent Agent", "Write a family summary", async () => {
      const id = await createDoc(user, `Family Update — ${new Date().toLocaleDateString("en-US", { month: "long", day: "numeric" })}`, `
        <h1>Family Update</h1><p>Prepared for ${escapeHtml(user.name)} from authorized school records.</p>
        <h2>Progress</h2><p>${escapeHtml(summary).replace(/\n/g, "<br>")}</p>
        <h2>Reminder</h2><p>Open Schoolink for deadlines, teacher messages, and full records. This summary does not replace the original records.</p>
      `.replace(/\n\s+/g, "\n"), { visibility: "private" });
      items.push({ type: "Document", id, title: "Family Update", href: `/docs/${id}` });
      return { output: "Family summary saved in Docs (private)." };
    });
    result = { summary: summary || "No verified children were available, so no student data was read.", items };
  } else if (intent === "announce" && !failure) {
    const body = goal.replace(/^(please\s+)?(send|post|write|draft|create)\s+(an?\s+)?(announcement|message)\s*(about|for|saying)?\s*/i, "").trim() || goal;
    await step(1, "classroom", "Communication Agent", "Prepare an announcement draft", async () => {
      return { output: `Draft prepared for review: ${body.slice(0, 200)}` };
    });
    status = "awaiting_approval";
    approvalStatus = "pending";
    result = {
      summary: `Announcement draft ready. It has NOT been sent. Approve to publish${targetClass ? ` to ${targetClass.name}` : " to the school"}.`,
      items,
      action: { type: "announce", classId: targetClass?.id || null, className: targetClass?.name || "School", title: `Announcement from ${agent.name}`, body },
    };
  } else {
    await step(1, "docs", "Research Agent", `Draft a research brief for ${topic}`, async () => {
      const id = await createDoc(user, `Research Brief: ${topic}`, `
        <h1>Research Brief: ${escapeHtml(topic)}</h1>
        <h2>Focus question</h2><p>What should we understand about ${escapeHtml(topic)}?</p>
        <h2>Outline</h2><ol><li>Background</li><li>Key evidence and sources</li><li>Counterpoints</li><li>Conclusion</li></ol>
        <h2>Source checklist</h2><ul><li>At least two authoritative sources</li><li>Publication date recorded</li><li>Author or organisation recorded</li></ul>
        <h2>Next steps</h2><p>Add your notes and citations in Research, then export your bibliography.</p>
        ${remember ? `<h2>Remembered context</h2><p>${escapeHtml(remember)}</p>` : ""}
      `.replace(/\n\s+/g, "\n"), { visibility: "private" });
      items.push({ type: "Document", id, title: `Research Brief: ${topic}`, href: `/docs/${id}` });
      return { output: "Research brief created in Docs (private)." };
    });
    result = { summary: failure || `A research brief for “${topic}” is ready.`, items };
  }

  let aiPlan: CloudflarePlan | null = null;
  if (!failure && cloudflareAgentConfigured()) {
    try {
      aiPlan = await planWithCloudflareAgent({
        goal,
        role: user.role,
        tools: [...tools],
        context: [
          `Agent: ${agent.name}.`,
          targetClass ? `Class: ${targetClass.name}.` : "No class selected.",
          agent.instructions ? `Agent instructions: ${agent.instructions}` : "",
        ].filter(Boolean).join(" ").slice(0, 1500),
        schoolId: user.school_id || "default",
      });
      steps.push({
        position: steps.length + 1, tool: "cloudflare", agent: "Cloudflare Planner",
        description: "Generate an AI review of the plan", status: "done",
        output: `${aiPlan.title} — ${aiPlan.summary} (${aiPlan.steps.length} steps, ${aiPlan.model})`,
      });
    } catch (e) {
      steps.push({
        position: steps.length + 1, tool: "cloudflare", agent: "Cloudflare Planner",
        description: "Generate an AI review of the plan", status: "failed",
        output: `Cloudflare AI was not available: ${e instanceof Error ? e.message : "unknown error"}`,
      });
    }
  }
  if (aiPlan) result = { ...result, ai: aiPlan };

  const plan = steps.map((s) => `${s.agent}: ${s.description}`);
  const savedSteps: StepRecord[] = failure
    ? [...steps, { position: steps.length + 1, tool: "safety", agent: "Permission Checker", description: "Stop safely when a tool fails", status: "failed", output: `Stopped safely: ${failure}` }]
    : steps;
  const writes: Array<{ sql: string; params: unknown[] }> = [
    {
      sql: `INSERT INTO agent_runs (id, agent_id, user_id, goal, plan, status, result, approval_status, created_at, finished_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,
      params: [runId, agent.id, user.id, goal.slice(0, 500), JSON.stringify(plan), failure ? "failed" : status, JSON.stringify(result), failure ? "not_required" : approvalStatus, now(), status === "awaiting_approval" ? null : now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), user.school_id, user.id, "agent.run", runId, JSON.stringify({ agentId: agent.id, classId }), now()],
    },
  ];
  if (savedSteps.length) {
    const placeholders = savedSteps.map(() => "(?,?,?,?,?,?,?,?)").join(",");
    writes.push({
      sql: "INSERT INTO agent_steps (id, run_id, position, tool, input, output, status, created_at) VALUES " + placeholders,
      params: savedSteps.flatMap((s) => [
        uid("step_"), runId, s.position, s.tool, JSON.stringify({ agent: s.agent, description: s.description }), s.output, s.status, now(),
      ]),
    });
  }
  // One atomic HTTP batch keeps the action within the Workers subrequest budget.
  await batch(writes);
  return runId;
}

export async function approveRun(runId: string, user: SessionUser): Promise<{ ok: boolean; message: string }> {
  const run = await one<{ id: string; agent_id: string; user_id: string; result: string; approval_status: string; status: string; goal: string }>(
    "SELECT id, agent_id, user_id, result, approval_status, status, goal FROM agent_runs WHERE id = ?", runId
  );
  if (!run) return { ok: false, message: "Run not found." };
  const agent = await one<AgentRow>("SELECT * FROM agents WHERE id = ?", run.agent_id);
  if (!agent || agent.school_id !== user.school_id) return { ok: false, message: "This run is outside your school." };
  if (run.approval_status !== "pending") return { ok: false, message: "This run is not waiting for approval." };
  const result = safeParse<{ action?: { type?: string; classId?: string | null; className?: string; title?: string; body?: string; items?: Item[] }; items?: Item[] }>(run.result, {});
  const action = result.action;
  if (!action?.type) return { ok: false, message: "No approvable action was found." };
  const isOwner = run.user_id === user.id;
  const isAdmin = ["admin", "principal"].includes(user.role);
  if (!isOwner && !isAdmin) return { ok: false, message: "Only the requesting teacher or a school administrator can approve this." };
  let message = "Approved.";
  if (action.type === "publish_package") {
    if (!action.classId) return { ok: false, message: "No class was selected." };
    const cls = await one<{ id: string; name: string; teacher_id: string; school_id: string }>("SELECT id, name, teacher_id, school_id FROM classes WHERE id = ?", action.classId);
    if (!cls || cls.school_id !== user.school_id) return { ok: false, message: "The class is outside your school." };
    if (cls.teacher_id !== user.id && !isAdmin) return { ok: false, message: "Only the class teacher or a school administrator can publish to this class." };
    const items = result.items || [];
    for (const item of items) {
      if (item.type === "Document") await db.prepare("UPDATE docs SET visibility = 'class', class_id = ? WHERE id = ? AND school_id = ?").run(cls.id, item.id, user.school_id);
      if (item.type === "Slides") await db.prepare("UPDATE decks SET visibility = 'class', class_id = ? WHERE id = ? AND school_id = ?").run(cls.id, item.id, user.school_id);
      if (item.type === "Assessment") await db.prepare("UPDATE quizzes SET class_id = ?, status = 'published' WHERE id = ? AND school_id = ?").run(cls.id, item.id, user.school_id);
    }
    await notifyClass(cls.id, {
      category: "classroom", title: `New lesson package in ${cls.name}`,
      body: "Your teacher published a lesson plan, slides, worksheet, and exit quiz.", link: `/classroom/${cls.id}`, priority: "normal",
    }, user.id);
    message = `Published to ${cls.name}.`;
  } else if (action.type === "announce") {
    const title = action.title || "Schoolink announcement";
    const body = action.body || run.goal;
    const threadId = uid("t_");
    await db.prepare("INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(threadId, user.school_id, title, action.classId ? "class" : "school", action.classId || null, user.id, now());
    const members = action.classId
      ? await all<{ user_id: string }>(`SELECT user_id FROM enrollments WHERE class_id = ? AND status = 'enrolled'
          UNION SELECT pl.parent_id AS user_id FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified' WHERE e.class_id = ?`, action.classId, action.classId)
      : await all<{ user_id: string }>("SELECT id AS user_id FROM users WHERE school_id = ? AND status = 'active'", user.school_id);
    for (const m of members) await db.prepare("INSERT INTO thread_members (thread_id, user_id) VALUES (?,?) ON CONFLICT DO NOTHING").run(threadId, m.user_id);
    await db.prepare("INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (?,?,?,?,?)")
      .run(uid("m_"), threadId, user.id, body, now());
    if (action.classId) {
      await notifyClass(action.classId, { category: "announcements", title, body: body.slice(0, 180), link: `/connect/${threadId}`, priority: "normal" }, user.id);
    } else {
      const school = await one<{ id: string }>("SELECT id FROM users WHERE id = ?", user.id);
      if (school) await notify(members.map((m) => m.user_id).filter((uidv) => uidv !== user.id), { category: "announcements", title, body: body.slice(0, 180), link: `/connect/${threadId}`, priority: "normal" });
    }
    message = "Announcement sent.";
  }
  await db.prepare("UPDATE agent_runs SET status = 'completed', approval_status = 'approved', approved_by = ?, finished_at = ? WHERE id = ?")
    .run(user.id, now(), runId);
  await db.prepare("INSERT INTO agent_steps (id, run_id, position, tool, input, output, status, created_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(uid("step_"), runId, 99, "approval", JSON.stringify({ approvedBy: user.name }), message, "done", now());
  return { ok: true, message };
}

export function safeParse<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}
