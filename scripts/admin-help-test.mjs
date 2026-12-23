/**
 * Administration and Help verification. It runs only after a preview deploy.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/admin-help-test.mjs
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
const marker = `Admin Help Audit ${suffix}`;
const tokens = {
  admin: `ah-admin-${suffix}`,
  teacher: `ah-teacher-${suffix}`,
  student: `ah-student-${suffix}`,
  otherTeacher: `ah-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });

function parseForms(html) {
  const forms = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = tag[0].match(/value="([^"]*)"/)?.[1] || "";
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    forms.push({ actionId, inputs, html: match[1] });
  }
  return forms;
}
function findForm(html, required, mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const response = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: response.status, location: response.headers.get("location"), text: await response.text(), headers: response.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const response = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: response.status, location: response.headers.get("location"), text: await response.text().catch(() => "") };
}
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}
async function all(sql, ...params) {
  return (await pool.query(sql, params)).rows;
}

const started = new Date().toISOString();
const ticketIds = [];
let linkId = "";
let schoolBackup = null;
let otherBackup = null;
let teacher3Backup = null;

try {
  const admin = await one("SELECT id FROM users WHERE id = 'u-admin'");
  const parent = await one("SELECT id FROM users WHERE id = 'u-parent' AND status = 'active'");
  const student2 = await one("SELECT id FROM users WHERE id = 'u-student2' AND status = 'active'");
  if (!admin || !parent || !student2) throw new Error("Admin/help fixtures are missing.");
  for (const [token, userId] of [
    [tokens.admin, "u-admin"], [tokens.teacher, "u-teacher"], [tokens.student, "u-student"], [tokens.otherTeacher, "u-teacher2"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [token, userId]);
  }
  schoolBackup = await one("SELECT city, country FROM schools WHERE id = 's-northfield'");
  otherBackup = await one("SELECT role FROM users WHERE id = 'u-teacher2'");
  teacher3Backup = await one("SELECT role FROM users WHERE id = 'u-teacher3'");

  const anonymous = await fetch(BASE + "/help", { redirect: "manual" });
  check("signed-out help redirects to sign in", anonymous.status === 307 && anonymous.headers.get("location") === "/sign-in", `${anonymous.status} ${anonymous.headers.get("location")}`);

  const help = await get("/help", "student");
  check("student opens the help center", help.status === 200 && help.text.includes("Create a support ticket"), String(help.status));
  const ticketForm = findForm(help.text, ["subject", "category", "urgency", "details"], "Send to school support");
  check("support form has real fields", !!ticketForm);

  const studentSubject = `${marker} student ticket`;
  const created = await post("/help", "student", ticketForm, {
    subject: studentSubject,
    category: "technical",
    urgency: "high",
    details: `${marker} details from the student account.`,
  });
  const studentTicket = await one("SELECT * FROM records WHERE app = 'support_ticket' AND title = $1 AND school_id = 's-northfield'", studentSubject);
  if (studentTicket) ticketIds.push(studentTicket.id);
  check("student creates a school support ticket", [302, 303, 307].includes(created.status) && !!studentTicket && studentTicket.status === "open", `${created.status}`);
  check("support ticket writes an audit entry", !!await one("SELECT 1 FROM audit_logs WHERE action = 'support.ticket.create' AND target = $1", studentTicket?.id || ""));
  check("school administrator is notified of the ticket", !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-admin' AND body LIKE $1 AND created_at >= $2", `%${marker}%`, started));

  const teacherSubject = `${marker} teacher ticket`;
  const teacherHelp = await get("/help", "teacher");
  const teacherForm = findForm(teacherHelp.text, ["subject", "details"], "Send to school support");
  const teacherCreated = await post("/help", "teacher", teacherForm, {
    subject: teacherSubject, category: "classroom", urgency: "normal", details: `${marker} teacher-only ticket body.`,
  });
  const teacherTicket = await one("SELECT * FROM records WHERE app = 'support_ticket' AND title = $1", teacherSubject);
  if (teacherTicket) ticketIds.push(teacherTicket.id);
  check("teacher creates a second ticket", [302, 303, 307].includes(teacherCreated.status) && !!teacherTicket, `${teacherCreated.status}`);
  const studentHelpAgain = await get("/help", "student");
  check("student cannot see another teacher's ticket", !studentHelpAgain.text.includes(teacherSubject));

  const adminHelp = await get("/admin?tab=support", "admin");
  check("administrator opens the help desk", adminHelp.status === 200 && adminHelp.text.includes("School help desk") && adminHelp.text.includes(studentSubject), String(adminHelp.status));
  const replyForm = findForm(adminHelp.text, ["ticket_id", "body", "from_admin"], "Reply");
  const replied = await post("/admin?tab=support", "admin", replyForm, {
    ticket_id: studentTicket?.id || "", body: `${marker} administrator reply`, from_admin: "1",
  });
  check("administrator replies to the ticket", [302, 303, 307].includes(replied.status) && !!await one("SELECT 1 FROM records WHERE app = 'support_reply' AND title = $1 AND body = $2", studentTicket?.id || "", `${marker} administrator reply`), `${replied.status}`);
  check("requester is notified of the reply", !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND body = $1 AND created_at >= $2", studentSubject, started));
  const studentHelpReplied = await get("/help", "student");
  check("student sees the administrator reply", studentHelpReplied.status === 200 && studentHelpReplied.text.includes(`${marker} administrator reply`), String(studentHelpReplied.status));

  const statusForm = findForm(adminHelp.text, ["ticket_id", "status"], "Save status");
  const resolved = await post("/admin?tab=support", "admin", statusForm, { ticket_id: studentTicket?.id || "", status: "resolved" });
  const resolvedRow = await one("SELECT status FROM records WHERE id = $1", studentTicket?.id || "");
  check("administrator resolves the ticket", [302, 303, 307].includes(resolved.status) && resolvedRow?.status === "resolved", `${resolved.status}/${resolvedRow?.status}`);
  check("ticket status change is audited", !!await one("SELECT 1 FROM audit_logs WHERE action = 'support.ticket.status' AND target = $1 AND created_at >= $2", studentTicket?.id || "", started));
  const resolvedHelp = await get("/help", "student");
  check("student sees the resolved status", resolvedHelp.status === 200 && resolvedHelp.text.includes("resolved"), String(resolvedHelp.status));

  const forgedStatus = await post("/admin?tab=support", "student", statusForm, { ticket_id: studentTicket?.id || "", status: "open" });
  const afterForged = await one("SELECT status FROM records WHERE id = $1", studentTicket?.id || "");
  check("student cannot change a support ticket status", afterForged?.status === "resolved", `${forgedStatus.status}/${afterForged?.status}`);
  const studentAdmin = await get("/admin?tab=support", "student");
  check("student cannot open the school help desk", studentAdmin.status === 307 && studentAdmin.location === "/dashboard", `${studentAdmin.status} ${studentAdmin.location}`);

  linkId = `pl_ah_${suffix}`;
  await pool.query("DELETE FROM parent_links WHERE id = $1", [linkId]);
  await pool.query("DELETE FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student2'");
  await pool.query("INSERT INTO parent_links (id, parent_id, student_id, status, created_at) VALUES ($1,'u-parent','u-student2','pending',now())", [linkId]);
  const requestsPage = await get("/admin?tab=requests", "admin");
  check("pending family link renders in review", requestsPage.status === 200 && requestsPage.text.includes(linkId), String(requestsPage.status));
  const approveForm = findForm(requestsPage.text, ["link_id"], "Approve");
  const approved = await post("/admin?tab=requests", "admin", approveForm, { link_id: linkId });
  const approvedRow = await one("SELECT status, verified_by FROM parent_links WHERE id = $1", linkId);
  check("administrator approves a family link", [302, 303, 307].includes(approved.status) && approvedRow?.status === "verified" && approvedRow?.verified_by === "u-admin", `${approved.status}/${approvedRow?.status}`);
  check("family-link approval is audited", !!await one("SELECT 1 FROM audit_logs WHERE action = 'parent_link.approve' AND target = $1", linkId));
  await pool.query("UPDATE parent_links SET status = 'pending', verified_by = NULL WHERE id = $1", [linkId]);
  const requestsAgain = await get("/admin?tab=requests", "admin");
  const rejectForm = findForm(requestsAgain.text, ["link_id"], "Reject");
  const rejected = await post("/admin?tab=requests", "admin", rejectForm, { link_id: linkId });
  const rejectedRow = await one("SELECT status FROM parent_links WHERE id = $1", linkId);
  check("administrator rejects a family link", [302, 303, 307].includes(rejected.status) && rejectedRow?.status === "rejected", `${rejected.status}/${rejectedRow?.status}`);

  const membersPage = await get("/admin?tab=members&q=Nora", "admin");
  const roleForm = findForm(membersPage.text, ["user_id", "role"], "Save role");
  const changedRole = await post("/admin?tab=members&q=Nora", "admin", roleForm, { user_id: "u-teacher3", role: "assistant" });
  const roleRow = await one("SELECT role FROM users WHERE id = 'u-teacher3'");
  check("administrator changes a member role", [200, 302, 303, 307].includes(changedRole.status) && roleRow?.role === "assistant", `${changedRole.status}/${roleRow?.role}`);
  check("role change is audited and notified", !!await one("SELECT 1 FROM audit_logs WHERE action = 'user.role.change' AND target = 'u-teacher3' AND created_at >= $1", started) && !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher3' AND created_at >= $1", started));

  const settingsPage = await get("/admin?tab=settings", "admin");
  check("administrator sees the school privacy inventory control", settingsPage.status === 200 && settingsPage.text.includes("Data inventory and privacy") && settingsPage.text.includes("/api/admin/privacy/export"), String(settingsPage.status));
  const locationForm = findForm(settingsPage.text, ["city", "country"], "Save school location");
  const newCity = `Audit City ${suffix}`;
  const located = await post("/admin?tab=settings", "admin", locationForm, { city: newCity, country: "United States" });
  const schoolRow = await one("SELECT city FROM schools WHERE id = 's-northfield'");
  check("administrator saves school location", [302, 303, 307].includes(located.status) && schoolRow?.city === newCity, `${located.status}/${schoolRow?.city}`);
  check("school location change is audited", !!await one("SELECT 1 FROM audit_logs WHERE action = 'school.location.update' AND created_at >= $1", started));

  const exportResponse = await fetch(BASE + "/api/admin/privacy/export", { headers: headers("admin") });
  const exportText = await exportResponse.text();
  let inventory = null;
  try { inventory = JSON.parse(exportText); } catch {}
  check("administrator downloads the school data inventory", exportResponse.status === 200 && inventory?.format === "schoolink-school-data-inventory" && inventory?.school?.id === "s-northfield", `${exportResponse.status}`);
  check("inventory excludes passwords and session tokens", exportResponse.status === 200 && !/"(?:password(?:_hash)?|auth_user_id|token|session_token)"\s*:/i.test(exportText), "sensitive key found");
  check("inventory contains the school member and class counts", inventory?.counts?.members > 0 && inventory?.counts?.classes > 0, JSON.stringify(inventory?.counts || {}));
  const exportHeaders = exportResponse.headers;
  check("inventory export is private and no-store", (exportHeaders.get("cache-control") || "").includes("no-store") && (exportHeaders.get("content-disposition") || "").includes("attachment"), `${exportHeaders.get("cache-control")} ${exportHeaders.get("content-disposition")}`);
  check("privacy export writes an audit entry", !!await one("SELECT 1 FROM audit_logs WHERE action = 'privacy.export' AND actor_id = 'u-admin' AND created_at >= $1", started));

  const teacherExport = await fetch(BASE + "/api/admin/privacy/export", { headers: headers("teacher") });
  check("teacher cannot download the school inventory", teacherExport.status === 403, String(teacherExport.status));
  await pool.query("UPDATE users SET role = 'admin' WHERE id = 'u-teacher2'");
  const otherExport = await fetch(BASE + "/api/admin/privacy/export", { headers: headers("otherTeacher") });
  const otherText = await otherExport.text();
  let otherInventory = null;
  try { otherInventory = JSON.parse(otherText); } catch {}
  check("another-school administrator exports only its own school", otherExport.status === 200 && otherInventory?.school?.id === "s-rivergate" && !otherText.includes("s-northfield"), `${otherExport.status}/${otherInventory?.school?.id || "missing"}`);
} catch (error) {
  failed++;
  console.error("Admin/help audit crashed:", error);
} finally {
  await pool.query("UPDATE users SET role = $1 WHERE id = 'u-teacher2'", [otherBackup?.role || "teacher"]);
  await pool.query("UPDATE users SET role = $1 WHERE id = 'u-teacher3'", [teacher3Backup?.role || "teacher"]);
  if (schoolBackup) await pool.query("UPDATE schools SET city = $1, country = $2 WHERE id = 's-northfield'", [schoolBackup.city, schoolBackup.country]);
  if (linkId) {
    await pool.query("DELETE FROM parent_links WHERE id = $1", [linkId]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [linkId, started]);
  }
  if (ticketIds.length) {
    await pool.query("DELETE FROM records WHERE app = 'support_reply' AND title = ANY($1)", [ticketIds]);
    await pool.query("DELETE FROM records WHERE app = 'support_ticket' AND id = ANY($1)", [ticketIds]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) AND created_at >= $2", [ticketIds, started]);
  }
  await pool.query("DELETE FROM audit_logs WHERE target IN ('school_data_inventory', 's-northfield') AND action IN ('privacy.export', 'school.location.update') AND created_at >= $1", [started]);
  await pool.query("DELETE FROM audit_logs WHERE target = 'u-teacher3' AND action = 'user.role.change' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND (body LIKE $2 OR user_id = 'u-teacher3' OR title IN ('Family link verified', 'Family link not approved'))", [started, `%${marker}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAdmin/help suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
