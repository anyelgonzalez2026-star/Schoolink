/**
 * School resource library audit.
 * Uses real sessions, the rendered administrator forms, record rows, audit
 * entries, in-app notifications and the scoped CSV endpoint.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/school-resources-test.mjs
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
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const suffix = Math.random().toString(36).slice(2, 9);
const title = `Resource Audit ${suffix}`;
const updatedTitle = `${title} Updated`;
const tokens = {
  admin: `sr-admin-${suffix}`,
  student: `sr-student-${suffix}`,
  other: `sr-other-${suffix}`,
};
const expires = new Date(Date.now() + 3600000).toISOString();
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
    const textareas = {};
    for (const tag of match[1].matchAll(/<textarea\b[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/textarea>/g)) {
      textareas[tag[1]] = tag[2].replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
    }
    out.push({ actionId, inputs: { ...textareas, ...inputs }, html: match[1] });
  }
  return out;
}

function findForm(html, intent) {
  return parseForms(html).find((form) => form.inputs.intent === intent);
}

async function get(path, role = "admin") {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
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
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}

async function one(sql, ...params) {
  const result = await pool.query(sql, params);
  return result.rows[0];
}

let createdId = "";
try {
  await pool.query("DELETE FROM sessions WHERE token LIKE $1", [`sr-%${suffix}`]);
  await pool.query("DELETE FROM records WHERE app = 'school_resource' AND title LIKE $1", [`Resource Audit ${suffix}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`School resource: Resource Audit ${suffix}%`]);
  const admin = await one("SELECT id, school_id FROM users WHERE role = 'admin' AND school_id IS NOT NULL ORDER BY id LIMIT 1");
  const student = await one("SELECT id, school_id FROM users WHERE role = 'student' AND school_id = $1 AND status = 'active' ORDER BY id LIMIT 1", admin.school_id);
  const other = await one("SELECT id, school_id FROM users WHERE school_id <> $1 AND status = 'active' ORDER BY id LIMIT 1", admin.school_id);
  if (!admin || !student || !other) throw new Error("Resource fixtures are missing.");
  for (const [token, userId] of [[tokens.admin, admin.id], [tokens.student, student.id], [tokens.other, other.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,$3)", [token, userId, expires]);
  }

  const page = await get("/admin?tab=resources");
  check("administrator opens the resource library", page.status === 200 && page.text.includes("School resource library"), String(page.status));
  const createForm = findForm(page.text, "create_resource");
  check("create form is rendered with required fields", !!createForm && Object.prototype.hasOwnProperty.call(createForm.inputs, "title") && Object.prototype.hasOwnProperty.call(createForm.inputs, "body"));

  const created = await post("/admin?tab=resources", "admin", createForm, {
    title,
    body: "A school resource body for the audit.",
    category: "Handbook",
    audience: "staff",
    tags: "audit, family",
    pinned: "on",
  });
  check("create action redirects to the new resource", [302, 303, 307].includes(created.status), `${created.status} ${created.location || ""}`);
  const record = await one("SELECT * FROM records WHERE app = 'school_resource' AND title = $1 AND school_id = $2", title, admin.school_id);
  createdId = record?.id || "";
  check("resource row is stored for the administrator school", !!record && record.owner_id === admin.id && record.status === "draft");
  check("server audit row records the create action", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'school_resource.create' AND target = $1 AND school_id = $2", record.id, admin.school_id)));

  const detail = await get(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`);
  check("view renders the saved title, body and draft state", detail.status === 200 && detail.text.includes(title) && detail.text.includes("A school resource body for the audit.") && detail.text.includes("draft"));
  const search = await get(`/admin?tab=resources&rq=${encodeURIComponent(suffix)}&rcategory=Handbook`);
  check("search finds the resource by title and category", search.status === 200 && search.text.includes(title));
  const missing = await get("/admin?tab=resources&rq=definitely-no-resource-match");
  check("search does not render a non-matching resource", missing.status === 200 && !missing.text.includes(title));

  const updateForm = findForm(detail.text, "update_resource");
  const updated = await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", updateForm, {
    title: updatedTitle,
    body: "Updated school resource body for the audit.",
    category: "Policy",
    audience: "families",
    tags: "audit, policy",
  });
  check("edit action redirects after saving", [302, 303, 307].includes(updated.status), String(updated.status));
  const edited = await one("SELECT * FROM records WHERE id = $1", record.id);
  check("edit persists title, content, category and audience", edited.title === updatedTitle && edited.body.includes("Updated") && edited.subtitle === "Policy" && edited.visibility === "families");

  const detail2 = await get(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`);
  const organizeForm = findForm(detail2.text, "organize_resource");
  const beforePin = await one("SELECT meta FROM records WHERE id = $1", record.id);
  const organized = await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", organizeForm);
  const pinned = await one("SELECT meta FROM records WHERE id = $1", record.id);
  const beforePinned = JSON.parse(beforePin.meta).pinned === true;
  check("organize action toggles pinned state", [302, 303, 307].includes(organized.status) && JSON.parse(pinned.meta).pinned === !beforePinned, JSON.stringify({ status: organized.status, before: beforePin.meta, after: pinned.meta }));

  const shareForm = findForm(detail2.text, "share_resource");
  const shared = await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", shareForm, { audience: "students" });
  const sharedRow = await one("SELECT visibility FROM records WHERE id = $1", record.id);
  check("share action changes the audience", [302, 303, 307].includes(shared.status) && sharedRow.visibility === "students");

  const reviewForm = findForm(detail2.text, "review_resource");
  const reviewed = await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", reviewForm, {
    status: "published",
    review_note: "Checked for the audit.",
  });
  const published = await one("SELECT status, meta FROM records WHERE id = $1", record.id);
  check("review action publishes the resource with a note", [302, 303, 307].includes(reviewed.status) && published.status === "published" && JSON.parse(published.meta).review_note === "Checked for the audit.");

  const studentView = await get(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "student");
  check("published resource is readable by its student audience", studentView.status === 200 && studentView.text.includes(updatedTitle) && studentView.text.includes("Updated school resource body"));
  const otherView = await get("/admin?tab=resources", "other");
  check("another school cannot read the resource", otherView.status === 200 && !otherView.text.includes(updatedTitle) && !otherView.text.includes("Updated school resource body"), `${otherView.status}`);

  const notifyForm = findForm(detail2.text, "notify_resource");
  const notified = await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", notifyForm);
  const notification = await one("SELECT category, title FROM notifications WHERE title = $1 AND user_id = $2", `School resource: ${updatedTitle}`, student.id);
  check("notify sends an in-app notification to the selected audience", [302, 303, 307].includes(notified.status) && !!notification && notification.category === "operations");

  const history = await get(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`);
  check("history shows create, edit, share, review and notify audit entries", ["school_resource.create", "school_resource.update", "school_resource.share", "school_resource.review", "school_resource.notify"].every((action) => history.text.includes(action)));

  const report = await fetch(`${BASE}/api/admin/resources/export?q=${encodeURIComponent(suffix)}`, { headers: { Cookie: cookie("admin") } });
  const reportText = await report.text();
  check("administrator CSV report contains the resource and is no-store", report.status === 200 && report.headers.get("cache-control")?.includes("no-store") && reportText.includes(updatedTitle));
  const otherReport = await fetch(`${BASE}/api/admin/resources/export`, { headers: { Cookie: cookie("other") } });
  check("another school cannot export the report", otherReport.status === 403, String(otherReport.status));

  const afterPublish = await get(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`);
  const editAgain = findForm(afterPublish.text, "update_resource");
  await post(`/admin?tab=resources&resource=${encodeURIComponent(record.id)}`, "admin", editAgain, {
    title: updatedTitle,
    body: "A live edit that requires a new review.",
    category: "Policy",
    audience: "students",
    tags: "audit, revised",
  });
  const reverted = await one("SELECT status, meta FROM records WHERE id = $1", record.id);
  check("editing a published resource returns it to draft", reverted.status === "draft" && JSON.parse(reverted.meta).review_note === "", reverted.status);

} catch (error) {
  failed++;
  console.log(`FAIL  School resource audit crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (createdId) {
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`School resource: Resource Audit ${suffix}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [createdId]);
    await pool.query("DELETE FROM records WHERE id = $1", [createdId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nSchool resource suite: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
