/**
 * Security and privacy wave 13: seven security control topics with create/edit/
 * view/search/organize/share/notify/review/history/report and role denial.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/security-wave13-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Security13 ${suffix}`;
const tokens = {
  admin: `s13-admin-${suffix}`, teacher: `s13-teacher-${suffix}`,
  other: `s13-other-${suffix}`, student: `s13-student-${suffix}`,
};
const headers = (role, extra = {}) => ({ Cookie: `schoolink_session=${tokens[role]}`, ...extra });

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
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, text: await res.text(), location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}
function metaOf(row) { try { return JSON.parse(row?.meta || "{}"); } catch { return {}; } }

const createdIds = [];
const started = new Date().toISOString();
const PATH = "/settings/security/records";

try {
  const fixtures = {
    admin: await one("SELECT id FROM users WHERE id='u-admin' AND school_id='s-northfield' AND status='active'"),
    teacher: await one("SELECT id FROM users WHERE id='u-teacher' AND school_id='s-northfield' AND status='active'"),
    other: await one("SELECT id FROM users WHERE id='u-teacher2' AND school_id='s-rivergate' AND status='active'"),
    student: await one("SELECT id FROM users WHERE id='u-student' AND school_id='s-northfield' AND status='active'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Security fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["admin", "u-admin"], ["teacher", "u-teacher"], ["other", "u-teacher2"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token,user_id,expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  await pool.query("DELETE FROM records WHERE app='security_control' AND title LIKE $1", [`%${suffix}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
  await pool.query("DELETE FROM audit_logs WHERE target LIKE 'sec13_%' AND created_at >= $1", [started]);

  const signedOut = await get(PATH);
  check("signed-out security records redirect to sign in", [301, 302, 303, 307].includes(signedOut.status) && String(signedOut.location || "").includes("/sign-in"), String(signedOut.status));
  const teacherPage = await get(`${PATH}?tab=account_recovery`, "teacher");
  check("teacher cannot open school security controls", [307, 308].includes(teacherPage.status) && String(teacherPage.location || "").includes("/dashboard"), `${teacherPage.status} ${teacherPage.location}`);
  const studentPage = await get(`${PATH}?tab=session_management`, "student");
  check("student cannot open school security controls", [307, 308].includes(studentPage.status) && String(studentPage.location || "").includes("/dashboard"), String(studentPage.status));
  const adminPage = await get(`${PATH}?tab=account_recovery`, "admin");
  check("administrator opens the security controls workspace", adminPage.status === 200 && adminPage.text.includes("Security controls"), String(adminPage.status));

  const kinds = ["account_recovery", "audit_logging", "authentication", "data_isolation", "membership_verification", "secure_file_access", "session_management"];
  const rows = {};
  for (const kind of kinds) {
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const form = findForm(page.text, ["title", "body", "status"], "Create control record");
    const title = `${marker} ${kind} control`;
    const created = await post(`${PATH}?tab=${kind}`, "admin", form, { title, subject: `${kind} scope ${suffix}`, body: `Policy note ${suffix}`, status: "active" });
    const row = await one("SELECT * FROM records WHERE app='security_control' AND title=$1 AND school_id='s-northfield'", title);
    if (row) createdIds.push(row.id);
    rows[kind] = row;
    check(`create ${kind} record persists`, [200, 303].includes(created.status) && !!row && metaOf(row).kind === kind && row.status === "active", `${created.status}/${row ? "row" : "missing"}`);
  }
  const id = (kind) => rows[kind]?.id || "";
  const reload = async (kind) => await one("SELECT * FROM records WHERE id=$1", [id(kind)]);

  // ---------------------------------------------------------------- Account recovery (10)
  {
    const kind = "account_recovery";
    let row = await reload(kind);
    check("[SK-1651] Create Account Recovery", !!row && metaOf(row).subject.includes("account_recovery"), row?.id);
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} account_recovery updated`, subject: "Recovery desk", body: "Admin reset requested", status: "active" });
    row = await reload(kind);
    check("[SK-1652] Edit Account Recovery", row.title.includes("updated") && metaOf(row).subject === "Recovery desk", row.title);
    const view = await get(`${PATH}?tab=${kind}`, "admin");
    check("[SK-1653] View Account Recovery", view.text.includes("account_recovery updated") && view.text.includes("Recovery desk"));
    const search = await get(`${PATH}?tab=${kind}&q=${suffix}`, "admin");
    const miss = await get(`${PATH}?tab=${kind}&q=zzznomatch${suffix}`, "admin");
    check("[SK-1654] Search Account Recovery", search.text.includes("account_recovery updated") && !miss.text.includes("account_recovery updated"));
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), pin: "on", labels: `recovery,${suffix}` });
    row = await reload(kind);
    check("[SK-1655] Organize Account Recovery", metaOf(row).pin === true && (metaOf(row).labels || []).includes("recovery"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1656] Share Account Recovery", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    const notice = await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%account_recovery updated%`]);
    check("[SK-1657] Notify Account Recovery", !!notice);
    const review = findForm(page.text, ["record_id", "decision", "review_note"], "Save review");
    await post(`${PATH}?tab=${kind}`, "admin", review, { record_id: id(kind), decision: "approved", review_note: `recovery checked ${suffix}` });
    row = await reload(kind);
    check("[SK-1658] Review Account Recovery", metaOf(row).review?.status === "approved" && metaOf(row).review?.note === `recovery checked ${suffix}`);
    const history = await one("SELECT id FROM audit_logs WHERE action='security13.review' AND target=$1", [id(kind)]);
    check("[SK-1659] History Account Recovery", !!history);
    const csv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "admin");
    const otherCsv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "other");
    check("[SK-1660] Report Account Recovery", csv.status === 200 && csv.text.includes("account_recovery updated") && otherCsv.status === 403, `${csv.status}/${otherCsv.status}`);
  }

  // ---------------------------------------------------------------- Audit logging (6)
  {
    const kind = "audit_logging";
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} audit policy`, subject: "School audit log", body: "Keep 365 days", status: "active" });
    let row = await reload(kind);
    check("[SK-1641] Create Audit Logging", !!row && row.title === `${marker} audit policy`);
    check("[SK-1642] Edit Audit Logging", metaOf(row).subject === "School audit log" && row.body === "Keep 365 days");
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), labels: `audit,${suffix}` });
    row = await reload(kind);
    check("[SK-1645] Organize Audit Logging", (metaOf(row).labels || []).includes("audit"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1646] Share Audit Logging", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    check("[SK-1647] Notify Audit Logging", !!(await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%audit policy%`])));
    const review = findForm(page.text, ["record_id", "decision", "review_note"], "Save review");
    await post(`${PATH}?tab=${kind}`, "admin", review, { record_id: id(kind), decision: "approved", review_note: `audit checked ${suffix}` });
    row = await reload(kind);
    check("[SK-1648] Review Audit Logging", metaOf(row).review?.status === "approved");
  }

  // ---------------------------------------------------------------- Authentication (6)
  {
    const kind = "authentication";
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} sign-in policy`, subject: "Password and Google", body: "MFA policy only", status: "active" });
    let row = await reload(kind);
    check("[SK-1602] Edit Authentication", row.title === `${marker} sign-in policy` && metaOf(row).subject === "Password and Google");
    const search = await get(`${PATH}?tab=${kind}&q=${suffix}`, "admin");
    const miss = await get(`${PATH}?tab=${kind}&q=zzznomatch${suffix}`, "admin");
    check("[SK-1604] Search Authentication", search.text.includes("sign-in policy") && !miss.text.includes("sign-in policy"));
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), labels: `auth,${suffix}` });
    row = await reload(kind);
    check("[SK-1605] Organize Authentication", (metaOf(row).labels || []).includes("auth"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1606] Share Authentication", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    check("[SK-1607] Notify Authentication", !!(await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%sign-in policy%`])));
    const csv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "admin");
    check("[SK-1610] Report Authentication", csv.status === 200 && csv.text.includes("sign-in policy"));
  }

  // ---------------------------------------------------------------- Data isolation (7)
  {
    const kind = "data_isolation";
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} school boundary`, subject: "School boundary", body: "School id required", status: "active" });
    let row = await reload(kind);
    check("[SK-1632] Edit Data Isolation", row.title === `${marker} school boundary`);
    const search = await get(`${PATH}?tab=${kind}&q=${suffix}`, "admin");
    const miss = await get(`${PATH}?tab=${kind}&q=zzznomatch${suffix}`, "admin");
    check("[SK-1634] Search Data Isolation", search.text.includes("school boundary") && !miss.text.includes("school boundary"));
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), labels: `isolation,${suffix}` });
    row = await reload(kind);
    check("[SK-1635] Organize Data Isolation", (metaOf(row).labels || []).includes("isolation"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1636] Share Data Isolation", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    check("[SK-1637] Notify Data Isolation", !!(await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%school boundary%`])));
    const review = findForm(page.text, ["record_id", "decision", "review_note"], "Save review");
    await post(`${PATH}?tab=${kind}`, "admin", review, { record_id: id(kind), decision: "approved", review_note: `boundary checked ${suffix}` });
    check("[SK-1639] History Data Isolation", !!(await one("SELECT id FROM audit_logs WHERE action='security13.review' AND target=$1", [id(kind)])));
    const csv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "admin");
    check("[SK-1640] Report Data Isolation", csv.status === 200 && csv.text.includes("school boundary"));
  }

  // ---------------------------------------------------------------- Membership verification (8)
  {
    const kind = "membership_verification";
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} member check`, subject: "Staff member", body: "Verified by admin", status: "active" });
    let row = await reload(kind);
    check("[SK-1612] Edit School Membership Verification", row.title === `${marker} member check`);
    const view = await get(`${PATH}?tab=${kind}`, "admin");
    check("[SK-1613] View School Membership Verification", view.text.includes("member check") && view.text.includes("Staff member"));
    const search = await get(`${PATH}?tab=${kind}&q=${suffix}`, "admin");
    const miss = await get(`${PATH}?tab=${kind}&q=zzznomatch${suffix}`, "admin");
    check("[SK-1614] Search School Membership Verification", search.text.includes("member check") && !miss.text.includes("member check"));
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), labels: `membership,${suffix}` });
    row = await reload(kind);
    check("[SK-1615] Organize School Membership Verification", (metaOf(row).labels || []).includes("membership"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1616] Share School Membership Verification", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    check("[SK-1617] Notify School Membership Verification", !!(await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%member check%`])));
    const review = findForm(page.text, ["record_id", "decision", "review_note"], "Save review");
    await post(`${PATH}?tab=${kind}`, "admin", review, { record_id: id(kind), decision: "approved", review_note: `member checked ${suffix}` });
    check("[SK-1619] History School Membership Verification", !!(await one("SELECT id FROM audit_logs WHERE action='security13.review' AND target=$1", [id(kind)])));
    const csv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "admin");
    check("[SK-1620] Report School Membership Verification", csv.status === 200 && csv.text.includes("member check"));
  }

  // ---------------------------------------------------------------- Secure file access (8)
  {
    const kind = "secure_file_access";
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} private files`, subject: "Class folder", body: "Enrolled members only", status: "active" });
    let row = await reload(kind);
    check("[SK-1672] Edit Secure File Access", row.title === `${marker} private files`);
    const search = await get(`${PATH}?tab=${kind}&q=${suffix}`, "admin");
    const miss = await get(`${PATH}?tab=${kind}&q=zzznomatch${suffix}`, "admin");
    check("[SK-1674] Search Secure File Access", search.text.includes("private files") && !miss.text.includes("private files"));
    const org = findForm(page.text, ["record_id", "labels"], "Save organization");
    await post(`${PATH}?tab=${kind}`, "admin", org, { record_id: id(kind), labels: `files,${suffix}` });
    row = await reload(kind);
    check("[SK-1675] Organize Secure File Access", (metaOf(row).labels || []).includes("files"));
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1676] Share Secure File Access", (metaOf(row).shared_with || []).includes("u-teacher"));
    const notifyForm = findForm(page.text, ["record_id"], "Notify admins");
    await post(`${PATH}?tab=${kind}`, "admin", notifyForm, { record_id: id(kind) });
    check("[SK-1677] Notify Secure File Access", !!(await one("SELECT id FROM notifications WHERE user_id='u-admin' AND title LIKE $1", [`%private files%`])));
    const review = findForm(page.text, ["record_id", "decision", "review_note"], "Save review");
    await post(`${PATH}?tab=${kind}`, "admin", review, { record_id: id(kind), decision: "approved", review_note: `files checked ${suffix}` });
    row = await reload(kind);
    check("[SK-1678] Review Secure File Access", metaOf(row).review?.status === "approved");
    check("[SK-1679] History Secure File Access", !!(await one("SELECT id FROM audit_logs WHERE action='security13.review' AND target=$1", [id(kind)])));
    const csv = await get(`/api/security/records/export?kind=${kind}&q=${suffix}`, "admin");
    check("[SK-1680] Report Secure File Access", csv.status === 200 && csv.text.includes("private files"));
  }

  // ---------------------------------------------------------------- Session management (2)
  {
    const kind = "session_management";
    let row = await reload(kind);
    check("[SK-1681] Create Session Management", !!row && metaOf(row).kind === "session_management");
    const page = await get(`${PATH}?tab=${kind}`, "admin");
    const editForm = findForm(page.text, ["record_id", "title", "status"], "Save changes");
    await post(`${PATH}?tab=${kind}`, "admin", editForm, { record_id: id(kind), title: `${marker} session policy`, subject: "12 hour sessions", body: "Revoke idle sessions", status: "active" });
    const share = findForm(page.text, ["record_id", "recipient_id"], "Share record");
    await post(`${PATH}?tab=${kind}`, "admin", share, { record_id: id(kind), recipient_id: "u-teacher" });
    row = await reload(kind);
    check("[SK-1686] Share Session Management", (metaOf(row).shared_with || []).includes("u-teacher") && row.title === `${marker} session policy`);
  }

  // ---------------------------------------------------------------- Denial checks
  const forgedPage = await get(`${PATH}?tab=account_recovery`, "teacher");
  const forgedForm = parseForms(forgedPage.text)[0];
  check("teacher page exposes no control form", !forgedForm);
  const forgedCreate = await fetch(BASE + `${PATH}?tab=account_recovery`, {
    method: "POST",
    headers: headers("teacher", { Origin: BASE }),
    body: (() => { const fd = new FormData(); fd.append("kind", "account_recovery"); fd.append("title", `${marker} forged`); fd.append("status", "active"); return fd; })(),
    redirect: "manual",
  });
  const forgedRow = await one("SELECT id FROM records WHERE app='security_control' AND title=$1", [`${marker} forged`]);
  check("teacher cannot create a control record", !forgedRow, String(forgedCreate.status));

  const crossEdit = await fetch(BASE + `${PATH}?tab=account_recovery`, {
    method: "POST",
    headers: headers("other", { Origin: BASE }),
    body: (() => { const fd = new FormData(); fd.append("record_id", id("account_recovery")); fd.append("title", `${marker} cross edit`); fd.append("status", "active"); return fd; })(),
    redirect: "manual",
  });
  const crossRow = await reload("account_recovery");
  check("another school cannot edit a control record", crossRow.title !== `${marker} cross edit` && !crossRow.title.includes("cross edit"), String(crossEdit.status));

  const csvTeacher = await get(`/api/security/records/export?kind=account_recovery`, "teacher");
  check("teacher cannot export security controls", csvTeacher.status === 403, String(csvTeacher.status));
  const csvOther = await get(`/api/security/records/export?kind=account_recovery`, "other");
  check("another school cannot export security controls", csvOther.status === 403, String(csvOther.status));
} finally {
  if (createdIds.length) {
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  const leftover = await one("SELECT count(*)::int AS n FROM records WHERE app='security_control' AND title LIKE $1", [`%${suffix}%`]);
  if (leftover?.n) console.log("WARN leftover records:", leftover.n);
  await pool.end();
}

console.log(`Security wave 13 suite: ${passed} passed, ${failed} failed.`);
if (failed) process.exit(1);
