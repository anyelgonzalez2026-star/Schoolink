/**
 * Planner, portfolio and forms lifecycle audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/planner-portfolio-forms-test.mjs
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
const marker = `Planner Portfolio Forms Audit ${suffix}`;
const formMarker = `${marker} Form`;
const tokens = { teacher: `ppf-teacher-${suffix}`, student: `ppf-student-${suffix}`, teacher2: `ppf-teacher2-${suffix}`, admin: `ppf-admin-${suffix}` };
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });
const started = new Date().toISOString();

function decode(value) {
  return String(value || "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}
function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = decode(value);
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && !(name in inputs)) inputs[name] = "";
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
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let taskId = "";
let portfolioId = "";
let formId = "";
let copyFormId = "";
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student'"),
    teacher2: await one("SELECT id FROM users WHERE id = 'u-teacher3'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Planner/portfolio/forms fixtures are missing.");
  for (const [role, user] of Object.entries(fixtures)) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [tokens[role], user.id]);
  }

  // Planner: create, search, edit, owner authorization.
  const plannerPage = await get("/planner");
  check("planner renders the create form", plannerPage.status === 200 && plannerPage.text.includes("Add a task"), String(plannerPage.status));
  const createTask = findForm(plannerPage.text, ["title", "due", "priority", "notes"], "Add to planner");
  check("planner create form has real fields", !!createTask);
  const createdTask = await post("/planner", "teacher", createTask, { title: `${marker} task`, due: "2026-12-20", priority: "high", notes: `${marker} notes` });
  const task = await one("SELECT id, owner_id, title, meta FROM records WHERE app = 'task' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} task`);
  taskId = task?.id || "";
  check("planner task persists for its owner", [302, 303, 307].includes(createdTask.status) && task?.owner_id === "u-teacher" && JSON.parse(task?.meta || "{}").priority === "high", `${createdTask.status}`);
  const taskSearch = await get(`/planner?q=${encodeURIComponent(marker)}`);
  check("planner search finds the task", taskSearch.status === 200 && taskSearch.text.includes(`${marker} task`));
  const noTask = await get(`/planner?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("planner search excludes a non-match", !noTask.text.includes(`${marker} task`));
  const editForm = findForm(taskSearch.text, ["task_id", "title", "due", "priority", "notes"], "Save task");
  const edited = await post("/planner", "teacher", editForm, { task_id: taskId, title: `${marker} task edited`, due: "2026-12-22", priority: "low", notes: `${marker} edited notes` });
  const editedTask = await one("SELECT id, title, meta FROM records WHERE id = $1 AND app = 'task'", taskId);
  const editedMeta = JSON.parse(editedTask?.meta || "{}");
  check("planner edit updates the same task", [302, 303, 307].includes(edited.status) && editedTask?.id === taskId && editedTask?.title === `${marker} task edited` && editedMeta.priority === "low" && editedMeta.notes === `${marker} edited notes`, `${edited.status}`);
  check("planner edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'planner.task.update' AND target = $1", taskId)));
  const forbiddenTask = await post("/planner", "student", editForm, { task_id: taskId, title: "Forbidden planner edit", due: "", priority: "normal", notes: "" });
  const afterForbiddenTask = await one("SELECT title FROM records WHERE id = $1", taskId);
  check("another user cannot edit the task", [302, 303, 307, 500].includes(forbiddenTask.status) && afterForbiddenTask?.title === `${marker} task edited`, `${forbiddenTask.status}`);

  // Portfolio: private item, search, explicit staff share, notification and revoke.
  const portfolioPage = await get("/portfolio");
  check("portfolio renders its create form", portfolioPage.status === 200 && portfolioPage.text.includes("Add a portfolio item"), String(portfolioPage.status));
  const createPortfolio = findForm(portfolioPage.text, ["title", "subtitle", "body", "tags", "visibility", "file"], "Add to portfolio");
  check("portfolio create form has real fields", !!createPortfolio);
  const createdPortfolio = await post("/portfolio", "teacher", createPortfolio, {
    title: `${marker} portfolio`, subtitle: "Audit project", body: `${marker} reflection`, tags: "audit, reflection", visibility: "private",
  });
  const portfolio = await one("SELECT id, owner_id, visibility, title FROM records WHERE app = 'portfolio' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${marker} portfolio`);
  portfolioId = portfolio?.id || "";
  check("private portfolio item persists", [200, 302, 303, 307].includes(createdPortfolio.status) && portfolio?.owner_id === "u-teacher" && portfolio?.visibility === "private", `${createdPortfolio.status}`);
  const portfolioSearch = await get(`/portfolio?q=${encodeURIComponent(marker)}`);
  check("portfolio search finds the item", portfolioSearch.status === 200 && portfolioSearch.text.includes(`${marker} portfolio`));
  const shareForm = findForm(portfolioSearch.text, ["item_id", "staff_id"], "Share");
  const shared = await post("/portfolio", "teacher", shareForm, { item_id: portfolioId, staff_id: "u-teacher3" });
  const shareRow = await one("SELECT id, status, meta FROM records WHERE app = 'portfolio_share' AND owner_id = 'u-teacher' AND meta::jsonb ->> 'item_id' = $1 AND status = 'active'", portfolioId);
  check("portfolio shares a private item with a staff member", [302, 303, 307].includes(shared.status) && shareRow?.status === "active", `${shared.status}`);
  check("portfolio share notifies the staff member", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1 AND created_at >= $2", `%${marker} portfolio%`, started)));
  const teacher2Portfolio = await get("/portfolio", "teacher2");
  check("shared staff member sees the private item", teacher2Portfolio.status === 200 && teacher2Portfolio.text.includes(`${marker} portfolio`));
  const studentPortfolio = await get("/portfolio", "student");
  check("unshared student cannot see the private item", !studentPortfolio.text.includes(`${marker} portfolio`));
  const ownerAfterShare = await get("/portfolio");
  const revokeForm = findForm(ownerAfterShare.text, ["share_id"]);
  const revoked = await post("/portfolio", "teacher", revokeForm);
  const revokedShare = await one("SELECT status FROM records WHERE id = $1", shareRow?.id || "");
  const teacher2After = await get("/portfolio", "teacher2");
  check("portfolio revoke removes staff access", [302, 303, 307].includes(revoked.status) && revokedShare?.status === "revoked" && !teacher2After.text.includes(`${marker} portfolio`), `${revoked.status}`);

  // Forms: create, search, edit details, duplicate, notify and denial.
  const formsPage = await get("/forms");
  check("forms page renders the builder", formsPage.status === 200 && formsPage.text.includes("Create a form"), String(formsPage.status));
  const createFormForm = findForm(formsPage.text, ["title", "description", "fields"], "form-title");
  check("form builder posts real fields", !!createFormForm);
  const fields = JSON.stringify([{ label: "Student name", type: "text", required: true }, { label: "Project title", type: "text", required: true }]);
  const createdForm = await post("/forms", "teacher", createFormForm, { title: formMarker, description: `${marker} form description`, fields });
  const form = await one("SELECT id, owner_id, title, status FROM records WHERE app = 'forms' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", formMarker);
  formId = form?.id || "";
  check("form creates with saved fields", [302, 303, 307].includes(createdForm.status) && form?.status === "open", `${createdForm.status}`);
  const formSearch = await get(`/forms?q=${encodeURIComponent(formMarker)}`);
  check("forms search finds the form", formSearch.status === 200 && formSearch.text.includes(formMarker));
  const formDetail = await get(`/forms/${formId}`);
  check("form detail renders edit and manager controls", formDetail.status === 200 && formDetail.text.includes("Edit form details") && formDetail.text.includes("Duplicate") && formDetail.text.includes("Notify school"), String(formDetail.status));
  const editDetails = findForm(formDetail.text, ["form_id", "title", "description"], "Save details");
  const editedForm = await post(`/forms/${formId}`, "teacher", editDetails, { form_id: formId, title: `${formMarker} edited`, description: `${marker} edited description` });
  const editedFormRow = await one("SELECT title, subtitle FROM records WHERE id = $1 AND app = 'forms'", formId);
  check("form details edit updates the same form", [302, 303, 307].includes(editedForm.status) && editedFormRow?.title === `${formMarker} edited` && editedFormRow?.subtitle === `${marker} edited description`, `${editedForm.status}`);
  const duplicateForm = findForm(formDetail.text, ["form_id"], "Duplicate");
  const duplicated = await post(`/forms/${formId}`, "teacher", duplicateForm, { form_id: formId });
  const copy = await one("SELECT id, title, status, meta FROM records WHERE app = 'forms' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${formMarker} edited (copy)`);
  copyFormId = copy?.id || "";
  check("form duplicate copies fields into a closed form", [302, 303, 307].includes(duplicated.status) && copy?.status === "closed" && JSON.parse(copy?.meta || "{}").fields?.length === 2, `${duplicated.status}`);
  const notifyForm = findForm(formDetail.text, ["form_id"], "Notify school");
  const notified = await post(`/forms/${formId}`, "teacher", notifyForm, { form_id: formId });
  check("form notify reaches a school member", [302, 303, 307].includes(notified.status) && !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${formMarker} edited%`, started)));
  const forbiddenForm = await post(`/forms/${formId}`, "student", editDetails, { form_id: formId, title: "Forbidden form edit", description: "x" });
  const afterForbiddenForm = await one("SELECT title FROM records WHERE id = $1", formId);
  check("student cannot edit a teacher form", [302, 303, 307, 500].includes(forbiddenForm.status) && afterForbiddenForm?.title === `${formMarker} edited`, `${forbiddenForm.status}`);
} catch (error) {
  failed++;
  console.error("Planner/portfolio/forms audit crashed:", error);
} finally {
  try {
    if (taskId) await pool.query("DELETE FROM records WHERE id = $1 AND app = 'task'", [taskId]);
    if (portfolioId) {
      await pool.query("DELETE FROM records WHERE app = 'portfolio_share' AND meta::jsonb ->> 'item_id' = $1", [portfolioId]);
      await pool.query("DELETE FROM records WHERE id = $1 AND app = 'portfolio'", [portfolioId]);
    }
    if (formId || copyFormId) {
      const ids = [formId, copyFormId].filter(Boolean);
      await pool.query("DELETE FROM record_responses WHERE record_id = ANY($1)", [ids]);
      await pool.query("DELETE FROM records WHERE id = ANY($1) AND app = 'forms'", [ids]);
    }
    await pool.query("DELETE FROM notifications WHERE (title LIKE $1 OR body LIKE $1) AND created_at >= $2", [`%${marker}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND (target = ANY($2) OR action LIKE 'planner.%' OR action LIKE 'portfolio.%' OR action LIKE 'form.%')", [started, [taskId, portfolioId, formId, copyFormId].filter(Boolean)]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nPlanner/portfolio/forms suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
