/**
 * Teaching template library audit. Uses real sessions, rendered server-action
 * forms, records, audit rows, in-app notifications and the scoped CSV report.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/teaching-templates-test.mjs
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
const title = `Template Audit ${suffix}`;
const editedTitle = `Template Audit Edited ${suffix}`;
const tokens = {
  owner: `tpl-owner-${suffix}`,
  colleague: `tpl-colleague-${suffix}`,
  other: `tpl-other-${suffix}`,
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
    for (const tag of match[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    for (const tag of match[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}

function findForm(html, required, mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}

async function get(path, role = "owner") {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers };
}

async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location") };
}

async function one(sql, ...params) {
  const result = await pool.query(sql, params);
  return result.rows[0];
}

let createdId = "";
let legacyId = "";
try {
  const owner = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher");
  const colleague = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher3");
  const other = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher2");
  if (!owner || !colleague || !other || owner.school_id !== colleague.school_id || owner.school_id === other.school_id) {
    throw new Error("Teaching template fixtures are missing.");
  }
  const expires = new Date(Date.now() + 3600000).toISOString();
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.query("DELETE FROM records WHERE app = 'teacher_template' AND title LIKE $1", [`Template Audit ${suffix}%`]);
  for (const [token, userId] of [[tokens.owner, owner.id], [tokens.colleague, colleague.id], [tokens.other, other.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)", [token, userId, expires]);
  }

  const page = await get("/teacher-tools/templates");
  check("staff member opens the template library", page.status === 200 && page.text.includes("Teaching template library"), String(page.status));

  const toolsPage = await get("/teacher-tools?tab=templates");
  const legacyForm = findForm(toolsPage.text, ["title", "description", "kind"], "Create template");
  const legacyPost = await post("/teacher-tools?tab=templates", "owner", legacyForm, {
    title: `Template Audit Legacy ${suffix}`,
    description: "A legacy-form template that must start in review.",
    kind: "lesson",
  });
  const legacyRow = await one("SELECT id, status, visibility FROM records WHERE app = 'teacher_template' AND title = $1 AND school_id = $2", `Template Audit Legacy ${suffix}`, owner.school_id);
  legacyId = legacyRow?.id || "";
  check("legacy template form starts a private draft", [302, 303, 307].includes(legacyPost.status) && legacyRow?.status === "draft" && legacyRow?.visibility === "private", `${legacyPost.status} ${legacyRow?.status || ""}`);
  check("legacy template form redirects to the authorized library", String(legacyPost.location || "").includes("/teacher-tools/templates?template="), String(legacyPost.location || ""));
  const createForm = findForm(page.text, ["title", "description", "kind", "category"], "Create draft");
  check("create form is rendered with required metadata", !!createForm);
  const created = await post("/teacher-tools/templates", "owner", createForm, {
    title,
    description: "A reusable lab investigation structure for the audit.",
    kind: "lesson",
    category: "Lab",
    tags: "audit, lab",
    objectives: "Plan a controlled investigation.",
    standards: "NGSS",
    materials: "Lab sheet",
  });
  check("create action redirects to the new draft", [302, 303, 307].includes(created.status), `${created.status} ${created.location || ""}`);
  const record = await one("SELECT * FROM records WHERE app = 'teacher_template' AND title = $1 AND school_id = $2", title, owner.school_id);
  createdId = record?.id || "";
  const meta = record?.meta ? JSON.parse(record.meta) : {};
  check("draft is stored for the owner school", !!record && record.owner_id === owner.id && record.status === "draft" && record.visibility === "private");
  check("create keeps category, tags and template kind", meta.category === "Lab" && meta.kind === "lesson" && meta.tags?.includes("audit"));
  check("create writes an audit row", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'teacher_template.library.create' AND target = $1", record.id)));

  const detail = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`);
  check("view renders the saved title, description and draft state", detail.status === 200 && detail.text.includes(title) && detail.text.includes("A reusable lab investigation") && detail.text.includes("draft"));
  const search = await get(`/teacher-tools/templates?rq=${encodeURIComponent(suffix)}&rcategory=Lab`);
  check("search finds the template by keyword and category", search.status === 200 && search.text.includes(title));
  const missing = await get("/teacher-tools/templates?rq=definitely-no-template-match");
  check("search does not render a non-matching template", missing.status === 200 && !missing.text.includes(title));

  const privateDraft = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "colleague");
  check("another teacher cannot open a private draft", privateDraft.status === 200 && !privateDraft.text.includes(title), String(privateDraft.status));
  const applyForm = findForm(detail.text, ["template_id"], "Use template");
  const deniedApply = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "colleague", applyForm, { template_id: record.id });
  check("another teacher cannot apply a private draft", deniedApply.status >= 400, String(deniedApply.status));

  const editForm = findForm(detail.text, ["template_id", "title", "description", "category", "tags"], "Save changes");
  const edited = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", editForm, {
    title: editedTitle,
    description: "Updated reusable lab investigation structure for the audit.",
    category: "Project",
    tags: "audit, revised",
    objectives: "Revised objective.",
  });
  check("edit action redirects after saving", [302, 303, 307].includes(edited.status), String(edited.status));
  const editedRow = await one("SELECT * FROM records WHERE id = $1", record.id);
  const editedMeta = JSON.parse(editedRow.meta);
  check("edit persists title, description, category and tags", editedRow.title === editedTitle && editedRow.body.includes("Updated reusable") && editedMeta.category === "Project" && editedMeta.tags?.includes("revised"));

  const reviewForm = findForm(detail.text, ["template_id", "status", "review_note"], "Save review");
  const reviewed = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", reviewForm, {
    status: "published",
    review_note: "Checked for the audit.",
  });
  const reviewedRow = await one("SELECT status, meta FROM records WHERE id = $1", record.id);
  check("review publishes the template with a note", [302, 303, 307].includes(reviewed.status) && reviewedRow.status === "published" && JSON.parse(reviewedRow.meta).review_note === "Checked for the audit.");

  const privatePublished = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "colleague");
  check("published but unshared template stays private", privatePublished.status === 200 && !privatePublished.text.includes(editedTitle));

  const shareForm = findForm(detail.text, ["template_id", "audience", "shared_with"], "Update sharing");
  const targeted = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", shareForm, { audience: "private", shared_with: colleague.id });
  const targetedRow = await one("SELECT visibility, meta FROM records WHERE id = $1", record.id);
  const targetedMeta = JSON.parse(targetedRow.meta);
  const targetedView = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "colleague");
  check("share can target a selected staff member", [302, 303, 307].includes(targeted.status) && targetedRow.visibility === "private" && targetedMeta.shared_with?.includes(colleague.id) && targetedView.text.includes(editedTitle));
  const shared = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", shareForm, { audience: "school" });
  const sharedRow = await one("SELECT visibility FROM records WHERE id = $1", record.id);
  check("share action changes the audience to all staff", [302, 303, 307].includes(shared.status) && sharedRow.visibility === "school");
  const colleagueView = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "colleague");
  check("shared published template is readable by another teacher", colleagueView.status === 200 && colleagueView.text.includes(editedTitle));
  const legacyDetail = await get(`/teacher-tools/templates/${encodeURIComponent(record.id)}`, "colleague");
  check("legacy template detail redirects to the authorized library", legacyDetail.status >= 300 && legacyDetail.status < 400 && String(legacyDetail.headers.get("location") || "").includes("template="), `${legacyDetail.status} ${legacyDetail.headers.get("location") || ""}`);

  const detail2 = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`);
  const organizeForm = findForm(detail2.text, ["template_id"], "Pin template");
  const before = await one("SELECT meta FROM records WHERE id = $1", record.id);
  const organized = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", organizeForm);
  const after = await one("SELECT meta FROM records WHERE id = $1", record.id);
  check("organize action pins the template", [302, 303, 307].includes(organized.status) && JSON.parse(before.meta).pinned !== true && JSON.parse(after.meta).pinned === true);

  const notifyForm = findForm(detail2.text, ["template_id"], "Notify shared staff");
  const notified = await post(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "owner", notifyForm);
  const notification = await one("SELECT category, title FROM notifications WHERE title = $1 AND user_id = $2", `Teaching template: ${editedTitle}`, colleague.id);
  check("notify creates an in-app notification for shared staff", [302, 303, 307].includes(notified.status) && !!notification && notification.category === "teacher_tools");

  const history = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`);
  check("history shows create, edit, review, share, notify and pin actions", [
    "teacher_template.library.create", "teacher_template.library.update", "teacher_template.library.review",
    "teacher_template.library.share", "teacher_template.library.notify", "teacher_template.library.pin",
  ].every((action) => history.text.includes(action)));

  const report = await fetch(`${BASE}/api/teaching-templates/export?q=${encodeURIComponent(suffix)}`, { headers: { Cookie: cookie("owner") } });
  const reportText = await report.text();
  check("CSV report contains the template and is no-store", report.status === 200 && report.headers.get("cache-control")?.includes("no-store") && reportText.includes(editedTitle) && reportText.includes("Project"));
  const otherReport = await fetch(`${BASE}/api/teaching-templates/export`, { headers: { Cookie: cookie("other") } });
  const otherReportText = await otherReport.text();
  check("another school cannot read this template in its report", otherReport.status === 200 && !otherReportText.includes(editedTitle) && !otherReportText.includes("Updated reusable"), String(otherReport.status));
  const otherView = await get(`/teacher-tools/templates?template=${encodeURIComponent(record.id)}`, "other");
  check("another school cannot open the template detail", otherView.status === 200 && !otherView.text.includes(editedTitle));
} catch (error) {
  failed++;
  console.log(`FAIL  Teaching template audit crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (createdId) {
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`Teaching template: Template Audit%${suffix}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [createdId]);
    await pool.query("DELETE FROM records WHERE id = $1", [createdId]);
  }
  if (legacyId) {
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [legacyId]);
    await pool.query("DELETE FROM records WHERE id = $1", [legacyId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nTeaching template suite: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
