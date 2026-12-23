/**
 * AI Agents and Automation wave 13 audit: agent profiles, instructions, tool
 * grants, approvals, memory, marketplace and models. Real forms, DB re-reads,
 * role and school checks.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/agents-wave13-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set."); process.exit(2); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W13 Agent ${suffix}`;
const tokens = {
  teacher: `w13a-teacher-${suffix}`, teacher3: `w13a-teacher3-${suffix}`,
  admin: `w13a-admin-${suffix}`, other: `w13a-other-${suffix}`, student: `w13a-student-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;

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
      if (name && inputs[name] === undefined) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], label = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!label || form.html.includes(label)));
}
function forRecord(html, id, label) {
  return parseForms(html).find((form) => form.html.includes(`value="${id}"`) && (!label || form.html.includes(label)));
}
function reviewFor(html, value) {
  return parseForms(html).find((form) => form.inputs.review_note !== undefined && form.html.includes(`value="${value}"`));
}
function forKind(html, kind, label, required = []) {
  return parseForms(html).find((form) =>
    form.inputs.kind === kind &&
    (!label || form.html.includes(label)) &&
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)));
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) for (const item of value) fd.append(key, String(item));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const createdIds = [];
const started = new Date().toISOString();
let teacher, teacher3, admin, other, student, backups = [];

async function controlRow(kind, agentId = "ag-lab") {
  return await one(
    "SELECT * FROM records WHERE app = 'agent_control' AND school_id = 's-northfield' AND (meta::jsonb ->> 'kind') = $1 AND (meta::jsonb ->> 'agent_id') = $2 ORDER BY created_at LIMIT 1",
    kind, agentId
  );
}

try {
  teacher = await one("SELECT id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id FROM users WHERE id = 'u-teacher3'");
  admin = await one("SELECT id FROM users WHERE id = 'u-admin'");
  other = await one("SELECT id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id FROM users WHERE id = 'u-student'");
  if (!teacher || !teacher3 || !admin || !other || !student) throw new Error("Agent fixtures are missing.");
  const agents = await all("SELECT id FROM agents WHERE school_id = 's-northfield'");
  if (!agents.length) throw new Error("Agent fixtures are missing.");
  backups = await all("SELECT * FROM records WHERE app = 'agent_control' AND school_id = 's-northfield' AND (meta::jsonb ->> 'agent_id') = 'ag-lab'");
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.admin, admin.id], [tokens.other, other.id], [tokens.student, student.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  /* ------------------------------- Profiles ------------------------------- */
  const p0 = await get("/agents/control-center?tab=profile", "teacher");
  check("[SK-0204] Search Agent Profiles", p0.status === 200 && p0.text.includes("Lab Report Coach"), String(p0.status));
  const filtered = await get("/agents/control-center?tab=profile&q=Lab", "teacher");
  check("[SK-0204] Search Agent Profiles filters", filtered.text.includes("Lab Report Coach") && !filtered.text.includes("Parent Agent"));

  const p1 = await post("/agents/control-center?tab=profile", "teacher", forRecord(p0.text, "ag-lab", "Organize"), { labels: `${marker}-focus`, pinned: "on" });
  let ctl = await controlRow("profile");
  let meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0205] Organize Agent Profiles", [302, 303].includes(p1.status) && meta.pinned === true && (meta.labels || []).includes(`${marker}-focus`), `${p1.status}`);

  const p2 = await post("/agents/control-center?tab=profile", "teacher", forRecord(p0.text, "ag-lab", "Share"), { target_user_id: "u-teacher3" });
  ctl = await controlRow("profile"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0206] Share Agent Profiles", [302, 303].includes(p2.status) && (meta.shared_with || []).includes("u-teacher3"), `${p2.status}`);

  const p3 = await post("/agents/control-center?tab=profile", "teacher", forRecord(p0.text, "ag-lab", "Notify"));
  const pNote = await one("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE 'Agent control:%' AND created_at >= $1", started);
  check("[SK-0207] Notify Agent Profiles", [302, 303].includes(p3.status) && pNote.n > 0, `${p3.status}/${pNote.n}`);

  const pAdmin = await get("/agents/control-center?tab=profile", "admin");
  const p4 = await post("/agents/control-center?tab=profile", "admin", reviewFor(pAdmin.text, "ag-lab"), { decision: "approved", review_note: `${marker} profile ok` });
  ctl = await controlRow("profile"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0208] Review Agent Profiles", [302, 303].includes(p4.status) && meta.review?.status === "approved" && meta.review?.note === `${marker} profile ok`, `${p4.status}/${meta.review?.status}`);

  const pHist = await get("/agents/control-center?tab=profile", "teacher");
  check("[SK-0209] History Agent Profiles", pHist.status === 200 && pHist.text.includes("agent.control.organize") && pHist.text.includes("agent.control.share"));

  const pCsv = await fetch(BASE + "/api/agents/control/export?tab=profile", { headers: { Cookie: cookie("teacher") } });
  const pCsvText = await pCsv.text();
  check("[SK-0210] Report Agent Profiles", pCsv.status === 200 && pCsvText.includes("Lab Report Coach") && pCsvText.includes(`${marker}-focus`), `${pCsv.status}`);
  const otherCsv = await fetch(BASE + "/api/agents/control/export?tab=profile", { headers: { Cookie: cookie("other") } });
  const otherCsvText = await otherCsv.text();
  check("another school exports no Lab Report Coach", !otherCsvText.includes("Lab Report Coach"));

  /* ----------------------------- Instructions ----------------------------- */
  const i0 = await get("/agents/control-center?tab=instruction", "teacher");
  check("[SK-0213] View Agent Instructions", i0.status === 200 && i0.text.includes("Review drafts against the class rubric"), String(i0.status));
  const i1 = await get("/agents/control-center?tab=instruction&q=rubric", "teacher");
  check("[SK-0214] Search Agent Instructions", i1.text.includes("Lab Report Coach") && !i1.text.includes("Parent Agent"));
  const i2 = await post("/agents/control-center?tab=instruction", "teacher", forRecord(i0.text, "ag-lab", "Organize"), { labels: `${marker}-rule` });
  ctl = await controlRow("instruction"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0215] Organize Agent Instructions", [302, 303].includes(i2.status) && (meta.labels || []).includes(`${marker}-rule`));
  const i3 = await post("/agents/control-center?tab=instruction", "teacher", forRecord(i0.text, "ag-lab", "Share"), { target_user_id: "u-teacher3" });
  ctl = await controlRow("instruction"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0216] Share Agent Instructions", [302, 303].includes(i3.status) && (meta.shared_with || []).includes("u-teacher3"));
  const i4 = await post("/agents/control-center?tab=instruction", "teacher", forRecord(i0.text, "ag-lab", "Notify"));
  check("[SK-0217] Notify Agent Instructions", [302, 303].includes(i4.status));
  const iAdmin = await get("/agents/control-center?tab=instruction", "admin");
  const i5 = await post("/agents/control-center?tab=instruction", "admin", reviewFor(iAdmin.text, "ag-lab"), { decision: "approved", review_note: `${marker} instructions ok` });
  ctl = await controlRow("instruction"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0218] Review Agent Instructions", [302, 303].includes(i5.status) && meta.review?.note === `${marker} instructions ok`, `${i5.status}`);
  const iHist = await get("/agents/control-center?tab=instruction", "teacher");
  check("[SK-0219] History Agent Instructions", iHist.text.includes("agent.control.review"));
  const iCsv = await fetch(BASE + "/api/agents/control/export?tab=instruction", { headers: { Cookie: cookie("teacher") } });
  const iCsvText = await iCsv.text();
  check("[SK-0220] Report Agent Instructions", iCsv.status === 200 && iCsvText.includes("Review drafts against the class rubric"));

  /* --------------------------- Tool permissions --------------------------- */
  const t0 = await get("/agents/control-center?tab=tool", "teacher");
  check("[SK-0223] View Tool Permissions", t0.status === 200 && t0.text.includes("Docs") && t0.text.includes("Classroom"), String(t0.status));
  const t1 = await get("/agents/control-center?tab=tool&q=Lab", "teacher");
  check("[SK-0224] Search Tool Permissions", t1.text.includes("Lab Report Coach") && !t1.text.includes("Parent Agent"));
  const t2 = await post("/agents/control-center?tab=tool", "teacher", forRecord(t0.text, "ag-lab", "Organize"), { labels: `${marker}-tools` });
  ctl = await controlRow("tool"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0225] Organize Tool Permissions", [302, 303].includes(t2.status) && (meta.labels || []).includes(`${marker}-tools`));
  const t3 = await post("/agents/control-center?tab=tool", "teacher", forRecord(t0.text, "ag-lab", "Share"), { target_user_id: "u-teacher3" });
  ctl = await controlRow("tool"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0226] Share Tool Permissions", [302, 303].includes(t3.status) && (meta.shared_with || []).includes("u-teacher3"));
  const t4 = await post("/agents/control-center?tab=tool", "teacher", forRecord(t0.text, "ag-lab", "Notify"));
  check("[SK-0227] Notify Tool Permissions", [302, 303].includes(t4.status));
  const tAdmin = await get("/agents/control-center?tab=tool", "admin");
  const t5 = await post("/agents/control-center?tab=tool", "admin", reviewFor(tAdmin.text, "ag-lab"), { decision: "approved", review_note: `${marker} tools ok` });
  ctl = await controlRow("tool"); meta = JSON.parse(ctl?.meta || "{}");
  check("[SK-0228] Review Tool Permissions", [302, 303].includes(t5.status) && meta.review?.note === `${marker} tools ok`);
  const tHist = await get("/agents/control-center?tab=tool", "teacher");
  check("[SK-0229] History Tool Permissions", tHist.text.includes("agent.control.organize"));
  const tCsv = await fetch(BASE + "/api/agents/control/export?tab=tool", { headers: { Cookie: cookie("teacher") } });
  const tCsvText = await tCsv.text();
  check("[SK-0230] Report Tool Permissions", tCsv.status === 200 && tCsvText.includes("docs") && tCsvText.includes("classroom"));

  /* ------------------------- Human approval flows ------------------------- */
  const a0 = await get("/agents/control-center?tab=approval", "admin");
  const approvalTitle = `${marker} publish approval`;
  const aCreate = await post("/agents/control-center?tab=approval", "admin", forKind(a0.text, "approval", "Create", ["title"]), { title: approvalTitle, body: "Teacher request, principal approval", summary: "Two-step" });
  const approval = await one("SELECT * FROM records WHERE app = 'agent_approval_workflow' AND title = $1 AND school_id = 's-northfield'", approvalTitle);
  createdIds.push(approval?.id);
  check("approval workflow created", [302, 303].includes(aCreate.status) && !!approval, `${aCreate.status}`);

  const a0b = await get("/agents/control-center?tab=approval", "admin");
  const a1 = await post("/agents/control-center?tab=approval", "admin", forRecord(a0b.text, approval?.id || "", "Save"), { title: approvalTitle, body: "Teacher request, principal approval, IT review" });
  const aEdit = await one("SELECT body FROM records WHERE id = $1", approval?.id || "");
  check("[SK-0252] Edit Human Approval Workflows", [302, 303].includes(a1.status) && aEdit?.body?.includes("IT review"), `${a1.status}`);
  const a2 = await get(`/agents/control-center?tab=approval&q=${encodeURIComponent(marker)}`, "admin");
  check("[SK-0254] Search Human Approval Workflows", a2.text.includes(approvalTitle));
  const a3 = await post("/agents/control-center?tab=approval", "admin", forRecord(a2.text, approval?.id || "", "Organize"), { labels: `${marker}-flow`, pinned: "on" });
  const aMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", approval?.id || ""))?.meta || "{}");
  check("[SK-0255] Organize Human Approval Workflows", [302, 303].includes(a3.status) && aMeta.pinned === true && (aMeta.labels || []).includes(`${marker}-flow`));
  const a4 = await post("/agents/control-center?tab=approval", "admin", forRecord(a2.text, approval?.id || "", "Share"), { target_user_id: "u-teacher" });
  const aShared = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", approval?.id || ""))?.meta || "{}");
  check("[SK-0256] Share Human Approval Workflows", [302, 303].includes(a4.status) && (aShared.shared_with || []).includes("u-teacher"));
  const a5 = await post("/agents/control-center?tab=approval", "admin", forRecord(a2.text, approval?.id || "", "Notify"));
  const aNote = await one("SELECT count(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title LIKE 'Agent control:%' AND created_at >= $1", started);
  check("[SK-0257] Notify Human Approval Workflows", [302, 303].includes(a5.status) && aNote.n > 0);
  const aHist = await get("/agents/control-center?tab=approval", "admin");
  check("[SK-0259] History Human Approval Workflows", aHist.text.includes("agent.control.share"));
  const aCsv = await fetch(BASE + "/api/agents/control/export?tab=approval", { headers: { Cookie: cookie("admin") } });
  const aCsvText = await aCsv.text();
  check("[SK-0260] Report Human Approval Workflows", aCsv.status === 200 && aCsvText.includes(approvalTitle));

  /* ------------------------------ Memory ---------------------------------- */
  const m0 = await get("/agents/control-center?tab=memory", "teacher");
  const memoryTitle = `${marker} term memory`;
  const mCreate = await post("/agents/control-center?tab=memory", "teacher", forKind(m0.text, "memory", "Create", ["title"]), { title: memoryTitle, body: "Remember reading level for one term", memory_scope: "term" });
  const memory = await one("SELECT * FROM records WHERE app = 'agent_memory_control' AND title = $1 AND school_id = 's-northfield'", memoryTitle);
  createdIds.push(memory?.id);
  check("memory control created", [302, 303].includes(mCreate.status) && !!memory);
  const m1 = await get(`/agents/control-center?tab=memory&q=${encodeURIComponent(marker)}`, "teacher");
  check("[SK-0264] Search Agent Memory Controls", m1.text.includes(memoryTitle));
  const m2 = await post("/agents/control-center?tab=memory", "teacher", forRecord(m1.text, memory?.id || "", "Organize"), { labels: `${marker}-memory`, pinned: "on" });
  const m2meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", memory?.id || ""))?.meta || "{}");
  check("[SK-0265] Organize Agent Memory Controls", [302, 303].includes(m2.status) && (m2meta.labels || []).includes(`${marker}-memory`));
  const m3 = await post("/agents/control-center?tab=memory", "teacher", forRecord(m1.text, memory?.id || "", "Share"), { target_user_id: "u-teacher3" });
  const m3meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", memory?.id || ""))?.meta || "{}");
  check("[SK-0266] Share Agent Memory Controls", [302, 303].includes(m3.status) && (m3meta.shared_with || []).includes("u-teacher3"));
  const m4 = await post("/agents/control-center?tab=memory", "teacher", forRecord(m1.text, memory?.id || "", "Notify"));
  check("[SK-0267] Notify Agent Memory Controls", [302, 303].includes(m4.status));
  const mAdmin = await get("/agents/control-center?tab=memory", "admin");
  const m5 = await post("/agents/control-center?tab=memory", "admin", reviewFor(mAdmin.text, memory?.id || ""), { decision: "approved", review_note: `${marker} memory ok` });
  const m5meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", memory?.id || ""))?.meta || "{}");
  check("[SK-0268] Review Agent Memory Controls", [302, 303].includes(m5.status) && m5meta.review?.status === "approved", `${m5.status}`);
  const mHist = await get("/agents/control-center?tab=memory", "teacher");
  check("[SK-0269] History Agent Memory Controls", mHist.text.includes("agent.control.review"));
  const mCsv = await fetch(BASE + "/api/agents/control/export?tab=memory", { headers: { Cookie: cookie("teacher") } });
  const mCsvText = await mCsv.text();
  check("[SK-0270] Report Agent Memory Controls", mCsv.status === 200 && mCsvText.includes(memoryTitle));

  /* ---------------------------- Marketplace ------------------------------- */
  const k0 = await get("/agents/control-center?tab=marketplace", "teacher");
  const listingTitle = `${marker} lab coach listing`;
  const kCreate = await post("/agents/control-center?tab=marketplace", "teacher", forKind(k0.text, "marketplace", "Create", ["title"]), { title: listingTitle, summary: "Rubric helper", body: "Use the class rubric. Never grade.", listing_category: "Teaching" });
  const listing = await one("SELECT * FROM records WHERE app = 'agent_marketplace' AND title = $1 AND school_id = 's-northfield'", listingTitle);
  createdIds.push(listing?.id);
  check("[SK-0271] Create Agent Marketplace", [302, 303].includes(kCreate.status) && !!listing && listing.status === "pending", `${kCreate.status}/${listing?.status}`);

  const k0b = await get("/agents/control-center?tab=marketplace", "teacher");
  const k1 = await post("/agents/control-center?tab=marketplace", "teacher", forRecord(k0b.text, listing?.id || "", "Save"), { title: listingTitle, body: "Use the class rubric and cite evidence. Never grade.", summary: "Rubric helper v2", listing_category: "Teaching" });
  const kEdit = await one("SELECT body, subtitle FROM records WHERE id = $1", listing?.id || "");
  check("[SK-0272] Edit Agent Marketplace", [302, 303].includes(k1.status) && kEdit?.body?.includes("cite evidence"), `${k1.status}`);
  const k2 = await get(`/agents/control-center?tab=marketplace&q=${encodeURIComponent(marker)}`, "teacher");
  check("[SK-0273] View Agent Marketplace", k2.text.includes(listingTitle) && k2.text.includes("cite evidence"));
  check("[SK-0274] Search Agent Marketplace", k2.text.includes(listingTitle) && !k2.text.includes("Parent Agent"));
  const k3 = await post("/agents/control-center?tab=marketplace", "teacher", forRecord(k2.text, listing?.id || "", "Organize"), { labels: `${marker}-listing`, pinned: "on" });
  const k3meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", listing?.id || ""))?.meta || "{}");
  check("[SK-0275] Organize Agent Marketplace", [302, 303].includes(k3.status) && k3meta.pinned === true);
  const k4 = await post("/agents/control-center?tab=marketplace", "teacher", forRecord(k2.text, listing?.id || "", "Share"), { target_user_id: "u-teacher3" });
  const k4meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", listing?.id || ""))?.meta || "{}");
  check("[SK-0276] Share Agent Marketplace", [302, 303].includes(k4.status) && (k4meta.shared_with || []).includes("u-teacher3"));
  const k5 = await post("/agents/control-center?tab=marketplace", "teacher", forRecord(k2.text, listing?.id || "", "Notify"));
  check("[SK-0277] Notify Agent Marketplace", [302, 303].includes(k5.status));
  const kAdmin = await get(`/agents/control-center?tab=marketplace&q=${encodeURIComponent(marker)}`, "admin");
  const k6 = await post("/agents/control-center?tab=marketplace", "admin", reviewFor(kAdmin.text, listing?.id || ""), { decision: "approved", review_note: `${marker} listing ok` });
  const kApproved = await one("SELECT status FROM records WHERE id = $1", listing?.id || "");
  check("[SK-0278] Review Agent Marketplace", [302, 303].includes(k6.status) && kApproved?.status === "approved", `${k6.status}/${kApproved?.status}`);
  const kHist = await get("/agents/control-center?tab=marketplace", "admin");
  check("[SK-0279] History Agent Marketplace", kHist.text.includes("agent.control.review"));
  const kCsv = await fetch(BASE + "/api/agents/control/export?tab=marketplace", { headers: { Cookie: cookie("admin") } });
  const kCsvText = await kCsv.text();
  check("[SK-0280] Report Agent Marketplace", kCsv.status === 200 && kCsvText.includes(listingTitle));

  /* ------------------------------- Models --------------------------------- */
  const d0 = await get("/agents/control-center?tab=model", "admin");
  const modelTitle = `${marker} local model`;
  const dCreate = await post("/agents/control-center?tab=model", "admin", forKind(d0.text, "model", "Create", ["title"]), { title: modelTitle, body: "School-hosted small model", provider: "local" });
  const model = await one("SELECT * FROM records WHERE app = 'agent_model' AND title = $1 AND school_id = 's-northfield'", modelTitle);
  createdIds.push(model?.id);
  check("model profile created", [302, 303].includes(dCreate.status) && !!model);
  const d0b = await get("/agents/control-center?tab=model", "admin");
  const d1 = await post("/agents/control-center?tab=model", "admin", forRecord(d0b.text, model?.id || "", "Save"), { title: modelTitle, body: "School-hosted small model, term licence", provider: "school" });
  const dEdit = await one("SELECT body, meta FROM records WHERE id = $1", model?.id || "");
  check("[SK-0292] Edit Local Model Management", [302, 303].includes(d1.status) && dEdit?.body?.includes("term licence") && JSON.parse(dEdit?.meta || "{}").provider === "school", `${d1.status}`);
  const d2 = await post("/agents/control-center?tab=model", "admin", forRecord(d0b.text, model?.id || "", "Organize"), { labels: `${marker}-model`, pinned: "on" });
  const d2meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", model?.id || ""))?.meta || "{}");
  check("[SK-0295] Organize Local Model Management", [302, 303].includes(d2.status) && d2meta.pinned === true && (d2meta.labels || []).includes(`${marker}-model`));

  /* -------------------------------- Denials ------------------------------- */
  const studentPage = await get("/agents/control-center?tab=profile", "student");
  check("student cannot open agent controls", studentPage.status === 307 && studentPage.location === "/dashboard", `${studentPage.status} ${studentPage.location}`);
  const outsider = await get(`/agents/control-center?tab=marketplace&q=${encodeURIComponent(marker)}`, "other");
  check("another school sees no listing", !outsider.text.includes(listingTitle));
  const teacherModelTab = await get("/agents/control-center?tab=model", "teacher");
  check("teacher cannot open model governance", teacherModelTab.status === 307, String(teacherModelTab.status));
} catch (error) {
  failed++;
  console.log(`FAIL  suite aborted — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  for (const id of createdIds.filter(Boolean)) await pool.query("DELETE FROM records WHERE id = $1", [id]);
  const keep = new Set(backups.map((row) => row.id));
  const extras = await all("SELECT id FROM records WHERE app = 'agent_control' AND school_id = 's-northfield' AND (meta::jsonb ->> 'agent_id') = 'ag-lab'");
  for (const row of extras) if (!keep.has(row.id)) await pool.query("DELETE FROM records WHERE id = $1", [row.id]);
  for (const row of backups) await pool.query("UPDATE records SET title = $2, subtitle = $3, body = $4, status = $5, visibility = $6, meta = $7, updated_at = $8 WHERE id = $1", [row.id, row.title, row.subtitle, row.body, row.status, row.visibility, row.meta, row.updated_at]);
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'agent.control.%' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM notifications WHERE title LIKE 'Agent control:%' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  console.log(`Cleanup: ${createdIds.filter(Boolean).length} records removed, ${backups.length} controls restored.`);
  console.log(`Suite: ${passed} passed, ${failed} failed.`);
  await pool.end();
  if (failed) process.exitCode = 1;
}
