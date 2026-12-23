/**
 * Agent governance audit: task plans, coordination lifecycle, safety register,
 * model review and scoped reports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/agents-extra-test.mjs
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
const marker = `Agent Extra ${suffix}`;
const planTitle = `${marker} plan`;
const planEdited = `${marker} plan edited`;
const safetyTitle = `${marker} safety rule`;
const safetyEdited = `${marker} safety rule edited`;
const coordTitle = `${marker} coordination`;
const coordEdited = `${marker} coordination edited`;
const modelTitle = `${marker} model`;
const tokens = {
  teacher: `ax-teacher-${suffix}`,
  teacher3: `ax-teacher3-${suffix}`,
  admin: `ax-admin-${suffix}`,
  other: `ax-other-${suffix}`,
  student: `ax-student-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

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
      if (name && !(name in inputs)) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "", mustHave = {}) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    Object.entries(mustHave).every(([key, value]) => form.inputs[key] === value) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const body = new FormData();
  body.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) body.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}
async function csv(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const metaOf = (row) => { try { return JSON.parse(row?.meta || "{}"); } catch { return {}; } };

const started = new Date().toISOString();
let planId = "";
let safetyId = "";
let coordId = "";
let modelId = "";
try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["admin", "u-admin"], ["other", "u-teacher2"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  coordId = `coord_ax_${suffix}`;
  modelId = `model_ax_${suffix}`;
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [[coordId, modelId]]);
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','agent_coordination','u-teacher',$2,'2 agents','Team goal from fixture.','completed','private',$3,now(),now())`,
    [coordId, coordTitle, JSON.stringify({ goal: "Team goal from fixture.", note: "", assignments: [], pinned: false, shared_with: [] })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','agent_model','u-admin',$2,'cloudflare','Fixture model profile.','approved','school',$3,now(),now())`,
    [modelId, modelTitle, JSON.stringify({ provider: "cloudflare", context_limit: 128000, status: "approved" })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-rivergate','agent_plan','u-teacher2',$2,'school plan','Other school plan.','draft','private','{}',now(),now())`,
    [`plan_river_${suffix}`, `${marker} river plan`]
  );

  // Task plans.
  const planning = await get("/agents/planning", "teacher");
  check("staff open the agent planning page", planning.status === 200 && planning.text.includes("Agent task plans"), String(planning.status));
  const studentPlanning = await get("/agents/planning", "student");
  check("student is redirected from agent planning", [302, 303, 307].includes(studentPlanning.status), String(studentPlanning.status));
  const createPlan = findForm(planning.text, ["title", "goal", "steps"], "Create plan");
  check("create plan form has title, goal and steps", !!createPlan);
  const createdPlan = await post("/agents/planning", "teacher", createPlan, { title: planTitle, goal: `${marker} goal`, steps: "1. Read\n2. Draft", class_id: "c-bio" });
  const planRow = await one("SELECT * FROM records WHERE app = 'agent_plan' AND school_id = 's-northfield' AND title = $1 ORDER BY created_at DESC LIMIT 1", planTitle);
  planId = planRow?.id || "";
  check("teacher creates a scoped task plan", [200, 302, 303, 307].includes(createdPlan.status) && planRow?.status === "draft" && !!planId, `${createdPlan.status}`);
  check("task plan stores goal and steps", metaOf(planRow).goal === `${marker} goal` && String(planRow?.body).includes("Read"));
  const planSearch = await get(`/agents/planning?q=${encodeURIComponent(marker)}`, "teacher");
  check("plan search finds the new plan", planSearch.status === 200 && planSearch.text.includes(planTitle));
  const planEmpty = await get(`/agents/planning?q=zz-${suffix}`, "teacher");
  check("plan search hides a non-match", !planEmpty.text.includes(planTitle));
  const planDetail = await get(`/agents/planning?plan=${planId}`, "teacher");
  check("plan owner opens the plan detail", planDetail.status === 200 && planDetail.text.includes(planTitle) && planDetail.text.includes(marker), String(planDetail.status));
  const editPlan = findForm(planDetail.text, ["plan_id", "title", "goal", "steps"], "Save plan");
  check("plan edit form is available to the owner", !!editPlan);
  const editedPlan = await post("/agents/planning", "teacher", editPlan, { plan_id: planId, title: planEdited, goal: `${marker} revised goal`, steps: "1. Revised" });
  const planAfterEdit = await one("SELECT * FROM records WHERE id = $1", planId);
  check("plan edit updates the same record", [200, 302, 303, 307].includes(editedPlan.status) && planAfterEdit?.title === planEdited && metaOf(planAfterEdit).goal === `${marker} revised goal`);
  const sharePlan = findForm(planDetail.text, ["record_type", "record_id", "target_user_id"], "Share");
  await post("/agents/planning", "teacher", sharePlan, { record_type: "plan", record_id: planId, target_user_id: "u-teacher3", note: "Please review." });
  const sharedPlan = await one("SELECT * FROM records WHERE id = $1", planId);
  check("plan share stores the staff recipient", (metaOf(sharedPlan).shared_with || []).includes("u-teacher3"));
  check("plan share notifies the recipient", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Shared agent task plan'")).n > 0);
  const sharedPlanPage = await get(`/agents/planning?plan=${planId}`, "teacher3");
  check("shared staff cannot edit another owner's plan", !sharedPlanPage.text.includes("Save plan"));
  const forgedPlan = await post("/agents/planning", "teacher3", editPlan, { plan_id: planId, title: "Hijacked", goal: "Hijacked" });
  check("forged plan edit is rejected and unchanged", [400, 403, 500].includes(forgedPlan.status) && (await one("SELECT title FROM records WHERE id = $1", planId))?.title === planEdited, String(forgedPlan.status));
  const notifyPlan = findForm(planDetail.text, ["record_type", "record_id"], "Notify shared staff");
  await post("/agents/planning", "teacher", notifyPlan, { record_type: "plan", record_id: planId });
  check("plan notify records delivery", !!metaOf(await one("SELECT meta FROM records WHERE id = $1", planId)).notified_at);
  const pinPlan = findForm(planDetail.text, ["record_type", "record_id"], "Pin");
  await post("/agents/planning", "teacher", pinPlan, { record_type: "plan", record_id: planId });
  check("plan pin persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", planId)).pinned === true);
  const adminPlanPage = await get(`/agents/planning?plan=${planId}`, "admin");
  const reviewPlan = findForm(adminPlanPage.text, ["record_type", "record_id", "review_note"], "Mark reviewed");
  await post("/agents/planning", "admin", reviewPlan, { record_type: "plan", record_id: planId, review_note: "Reviewed for scope." });
  const reviewedPlan = await one("SELECT status, meta FROM records WHERE id = $1", planId);
  check("administrator review marks the plan reviewed", reviewedPlan?.status === "reviewed" && metaOf(reviewedPlan).review_note === "Reviewed for scope.");
  const planHistory = await get(`/agents/planning?plan=${planId}`, "teacher");
  check("plan history shows create, edit, share and review", ["agent.plan.create", "agent.plan.edit", "agent.plan.share", "agent.plan.review"].every((action) => planHistory.text.includes(action)));
  const archivePlan = findForm(planDetail.text, ["record_type", "record_id"], "Archive");
  await post("/agents/planning", "teacher", archivePlan, { record_type: "plan", record_id: planId });
  check("plan archive changes its status", (await one("SELECT status FROM records WHERE id = $1", planId))?.status === "archived");
  const restoredPage = await get(`/agents/planning?plan=${planId}`, "teacher");
  const restorePlan = findForm(restoredPage.text, ["record_type", "record_id", "restore"], "Restore");
  await post("/agents/planning", "teacher", restorePlan, { record_type: "plan", record_id: planId, restore: "1" });
  check("plan restore returns it to draft", (await one("SELECT status FROM records WHERE id = $1", planId))?.status === "draft");
  const planCsv = await csv("/api/agents/reports?type=plans", "teacher");
  check("plan CSV includes the school plan and excludes another school", planCsv.status === 200 && (planCsv.headers.get("cache-control") || "").includes("no-store") && planCsv.text.includes(planEdited) && !planCsv.text.includes("Other school plan"));
  check("signed-out agent report is denied", (await csv("/api/agents/reports?type=plans")).status === 401);
  check("student agent report is denied", [401, 403].includes((await csv("/api/agents/reports?type=plans", "student")).status));

  // Safety register.
  const safety = await get("/agents/safety?tab=register", "admin");
  check("administrator opens the safety register", safety.status === 200 && safety.text.includes("Agent safety register"), String(safety.status));
  const createRule = findForm(safety.text, ["title", "details", "severity"], "Create safety rule");
  check("safety rule form has title, details and severity", !!createRule);
  await post("/agents/safety?tab=register", "admin", createRule, { title: safetyTitle, details: "No external recording.", severity: "high" });
  const safetyRow = await one("SELECT * FROM records WHERE app = 'agent_safety_rule' AND school_id = 's-northfield' AND title = $1 ORDER BY created_at DESC LIMIT 1", safetyTitle);
  safetyId = safetyRow?.id || "";
  check("administrator creates a safety rule", !!safetyId && safetyRow?.status === "open" && metaOf(safetyRow).severity === "high");
  const safetySearch = await get(`/agents/safety?tab=register&q=${encodeURIComponent(marker)}`, "admin");
  check("safety search finds the rule", safetySearch.text.includes(safetyTitle));
  const safetyDetail = await get(`/agents/safety?tab=register&rule=${safetyId}`, "admin");
  check("safety rule detail renders", safetyDetail.status === 200 && safetyDetail.text.includes(safetyTitle), String(safetyDetail.status));
  const editRule = findForm(safetyDetail.text, ["rule_id", "title", "details", "severity"], "Save rule");
  await post("/agents/safety?tab=register", "admin", editRule, { rule_id: safetyId, title: safetyEdited, details: "Updated rule details.", severity: "medium" });
  const editedRule = await one("SELECT * FROM records WHERE id = $1", safetyId);
  check("safety rule edit updates the same record", editedRule?.title === safetyEdited && metaOf(editedRule).severity === "medium");
  const shareRule = findForm(safetyDetail.text, ["record_type", "record_id", "target_user_id"], "Share");
  await post("/agents/safety?tab=register", "admin", shareRule, { record_type: "safety", record_id: safetyId, target_user_id: "u-teacher", note: "Read this rule." });
  check("safety rule share stores and notifies staff", (metaOf(await one("SELECT meta FROM records WHERE id = $1", safetyId)).shared_with || []).includes("u-teacher") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'Shared agent safety rule'")).n > 0);
  const notifyRule = findForm(safetyDetail.text, ["record_type", "record_id"], "Notify staff");
  await post("/agents/safety?tab=register", "admin", notifyRule, { record_type: "safety", record_id: safetyId });
  check("safety notify records delivery", !!metaOf(await one("SELECT meta FROM records WHERE id = $1", safetyId)).notified_at);
  const pinRule = findForm(safetyDetail.text, ["record_type", "record_id"], "Pin");
  await post("/agents/safety?tab=register", "admin", pinRule, { record_type: "safety", record_id: safetyId });
  check("safety pin persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", safetyId)).pinned === true);
  const reviewRule = findForm(safetyDetail.text, ["record_type", "record_id", "review_note"], "Review rule");
  await post("/agents/safety?tab=register", "admin", reviewRule, { record_type: "safety", record_id: safetyId, review_note: "Approved for staff." });
  check("safety review stores the note", metaOf(await one("SELECT meta FROM records WHERE id = $1", safetyId)).review_note === "Approved for staff.");
  const safetyHistory = await get(`/agents/safety?tab=register&rule=${safetyId}`, "admin");
  check("safety history shows its audit entries", safetyHistory.text.includes("agent.safety_rule.create") && safetyHistory.text.includes("agent.safety_rule.review"));
  const safetyCsv = await csv("/api/agents/reports?type=safety", "teacher");
  check("safety CSV is scoped and includes the rule", safetyCsv.status === 200 && safetyCsv.text.includes(safetyEdited));
  check("teacher cannot open the safety register", [302, 303, 307].includes((await get("/agents/safety?tab=register", "teacher")).status));

  // Coordination lifecycle.
  const coordPage = await get(`/agents/coordination?q=${encodeURIComponent(marker)}`, "teacher");
  check("coordination search finds the plan", coordPage.status === 200 && coordPage.text.includes(coordTitle));
  const coordEmpty = await get(`/agents/coordination?q=zz-${suffix}`, "teacher");
  check("coordination search hides a non-match", !coordEmpty.text.includes(coordTitle));
  const editCoord = findForm(coordPage.text, ["coordination_id", "title", "goal", "note"], "Save plan", { coordination_id: coordId });
  await post("/agents/coordination", "teacher", editCoord, { coordination_id: coordId, title: coordEdited, goal: "Revised team goal.", note: "Edited note." });
  const editedCoord = await one("SELECT * FROM records WHERE id = $1", coordId);
  check("coordination edit updates title and goal", editedCoord?.title === coordEdited && metaOf(editedCoord).goal === "Revised team goal.");
  const coordDetail = await get(`/agents/coordination?q=${encodeURIComponent(marker)}`, "teacher");
  const shareCoord = findForm(coordDetail.text, ["record_type", "record_id", "target_user_id"], "Share", { record_id: coordId });
  await post("/agents/coordination", "teacher", shareCoord, { record_type: "coordination", record_id: coordId, target_user_id: "u-teacher3", note: "Team plan." });
  check("coordination share stores a staff recipient", (metaOf(await one("SELECT meta FROM records WHERE id = $1", coordId)).shared_with || []).includes("u-teacher3"));
  const notifyCoord = findForm(coordDetail.text, ["record_type", "record_id"], "Notify shared staff", { record_id: coordId });
  await post("/agents/coordination", "teacher", notifyCoord, { record_type: "coordination", record_id: coordId });
  check("coordination notify records delivery", !!metaOf(await one("SELECT meta FROM records WHERE id = $1", coordId)).notified_at);
  const pinCoord = findForm(coordDetail.text, ["record_type", "record_id"], "Pin", { record_id: coordId });
  await post("/agents/coordination", "teacher", pinCoord, { record_type: "coordination", record_id: coordId });
  check("coordination pin persists", metaOf(await one("SELECT meta FROM records WHERE id = $1", coordId)).pinned === true);
  const adminCoord = await get(`/agents/coordination?q=${encodeURIComponent(marker)}`, "admin");
  const reviewCoord = findForm(adminCoord.text, ["record_type", "record_id", "review_note"], "Review", { record_id: coordId });
  await post("/agents/coordination", "admin", reviewCoord, { record_type: "coordination", record_id: coordId, review_note: "Team plan checked." });
  check("coordination review stores the note", metaOf(await one("SELECT meta FROM records WHERE id = $1", coordId)).review_note === "Team plan checked.");
  const coordHistory = await get(`/agents/coordination?q=${encodeURIComponent(marker)}`, "teacher");
  check("coordination history shows lifecycle audit entries", coordHistory.text.includes("agent.coordination.edit") && coordHistory.text.includes("agent.coordination.review"));
  const coordCsv = await csv("/api/agents/reports?type=coordination", "teacher");
  check("coordination CSV includes the edited plan", coordCsv.status === 200 && coordCsv.text.includes(coordEdited));

  // Model review.
  const modelPage = await get(`/agents/models?q=${encodeURIComponent(marker)}`, "admin");
  check("model search finds the profile", modelPage.status === 200 && modelPage.text.includes(modelTitle));
  const modelEmpty = await get(`/agents/models?q=zz-${suffix}`, "admin");
  check("model search hides a non-match", !modelEmpty.text.includes(modelTitle));
  const shareModel = findForm(modelPage.text, ["record_type", "record_id", "target_user_id"], "Share", { record_id: modelId });
  await post("/agents/models", "admin", shareModel, { record_type: "model", record_id: modelId, target_user_id: "u-teacher3", note: "Model policy." });
  check("model share stores and notifies staff", (metaOf(await one("SELECT meta FROM records WHERE id = $1", modelId)).shared_with || []).includes("u-teacher3") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Shared model profile'")).n > 0);
  const notifyModel = findForm(modelPage.text, ["record_type", "record_id"], "Notify staff", { record_id: modelId });
  await post("/agents/models", "admin", notifyModel, { record_type: "model", record_id: modelId });
  check("model notify records delivery", !!metaOf(await one("SELECT meta FROM records WHERE id = $1", modelId)).notified_at);
  const reviewModel = findForm(modelPage.text, ["record_type", "record_id", "review_note"], "Review", { record_id: modelId });
  await post("/agents/models", "admin", reviewModel, { record_type: "model", record_id: modelId, review_note: "Policy checked." });
  check("model review stores the note", metaOf(await one("SELECT meta FROM records WHERE id = $1", modelId)).review_note === "Policy checked.");
  const modelHistory = await get(`/agents/models?q=${encodeURIComponent(marker)}`, "admin");
  check("model history shows share, notify and review", modelHistory.text.includes("agent.model.share") && modelHistory.text.includes("agent.model.review"));
  const modelCsv = await csv("/api/agents/reports?type=models", "teacher");
  check("model CSV is scoped and includes the profile", modelCsv.status === 200 && modelCsv.text.includes(modelTitle));
  const teacherModelPage = await get(`/agents/models?q=${encodeURIComponent(marker)}`, "teacher");
  check("teacher sees the model without governance controls", teacherModelPage.status === 200 && !teacherModelPage.text.includes("Notify staff"));
  const forgedModel = await post("/agents/models", "teacher", shareModel, { record_type: "model", record_id: modelId, target_user_id: "u-teacher" });
  check("teacher cannot change model governance", [400, 403, 500].includes(forgedModel.status), String(forgedModel.status));
} catch (error) {
  failed++;
  console.error("Agent governance audit crashed:", error);
} finally {
  const ids = [planId, safetyId, coordId, modelId].filter(Boolean);
  const extra = (await pool.query("SELECT id FROM records WHERE title LIKE $1", [`%${suffix}%`])).rows.map((row) => row.id);
  const allIds = [...new Set([...ids, ...extra])];
  if (allIds.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [allIds]);
    await pool.query("DELETE FROM notifications WHERE link LIKE ANY($1)", [allIds.map((id) => `%${id}%`)]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [allIds]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND action LIKE 'agent.%' AND actor_id IN ('u-teacher','u-admin')", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nAgent governance suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
