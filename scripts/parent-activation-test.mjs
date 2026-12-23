/**
 * Parent activation, identity verification and guardian-child privacy.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/parent-activation-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `ACT13 ${suffix}`;
const email = `act13-${suffix}@example.test`;
const emailExpired = `act13-expired-${suffix}@example.test`;
const expiredMarker = `${marker} expired`;
const tokens = {
  admin: `act13-admin-${suffix}`, teacher: `act13-teacher-${suffix}`,
  parent: `act13-parent-${suffix}`, other: `act13-other-${suffix}`,
};
const fixtureParentToken = tokens.parent;
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const PAGE = "/connect/families/communication";

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name && !name.startsWith("$ACTION")) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && inputs[name] === undefined) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, fields = [], label = "") {
  return parseForms(html).find((form) =>
    fields.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!label || form.html.includes(label))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? { Cookie: cookie(role) } : {}, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { ...(role ? { Cookie: cookie(role) } : {}), Origin: BASE },
    body: fd, redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), cookie: res.headers.get("set-cookie") || "", text: await res.text().catch(() => "") };
}
async function signInWith(email, password) {
  const page = await fetch(BASE + "/sign-in", { redirect: "manual" });
  const html = await page.text();
  const action = html.match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
  if (!action) throw new Error("Sign-in server action was not rendered.");
  const fd = new FormData();
  fd.append(action, "");
  fd.append("email", email);
  fd.append("password", password);
  fd.append("next", "/dashboard");
  const res = await fetch(BASE + "/sign-in", {
    method: "POST",
    headers: { Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  const setCookie = res.headers.get("set-cookie") || "";
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    cookie: setCookie,
    token: setCookie.match(/schoolink_session=([^;]+)/)?.[1] || "",
  };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;
const meta = (row) => { try { return JSON.parse(row?.meta || "{}"); } catch { return {}; } };
const tokenFrom = (location) => {
  try { return new URL(location, BASE).searchParams.get("activation") || ""; } catch { return ""; }
};
const createdRecords = [];
const createdUsers = [];
const createdAuthIds = [];
const started = new Date().toISOString();
let activatedParentId = "";

async function deleteAuthUser(id) {
  if (!id) return;
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return;
  await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE", headers: { apikey: key, Authorization: `Bearer ${key}` },
  }).catch(() => {});
}

try {
  const admin = await one("SELECT id FROM users WHERE id = 'u-admin' AND role IN ('admin','principal')");
  const teacher = await one("SELECT id FROM users WHERE id = 'u-teacher'");
  const other = await one("SELECT id FROM users WHERE id = 'u-teacher2'");
  const parent = await one("SELECT id FROM users WHERE id = 'u-parent'");
  if (!admin || !teacher || !other || !parent) throw new Error("Activation fixtures are missing.");
  for (const [token, userId] of [
    [tokens.admin, admin.id], [tokens.teacher, teacher.id], [tokens.parent, parent.id], [tokens.other, other.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  // 1. Administrator creates a pending parent account and gets one activation link.
  const home = await get(`${PAGE}?tab=parent_account`, "admin");
  const createForm = findForm(home.text, ["name", "email", "student_id"], "Create parent account");
  const created = await post(`${PAGE}?tab=parent_account`, "admin", createForm, {
    name: `${marker} Guardian`, email, student_id: "u-student", notes: `${marker} notes`,
  });
  const token = tokenFrom(created.location);
  const parentRow = await one("SELECT * FROM users WHERE lower(email) = $1", email);
  if (parentRow) { createdUsers.push(parentRow.id); activatedParentId = parentRow.id; }
  const account = parentRow ? await one("SELECT * FROM records WHERE app = 'family_parent_account' AND meta::jsonb->>'parent_user_id' = $1", parentRow.id) : null;
  if (account) createdRecords.push(account.id);
  const activation = parentRow ? await one("SELECT * FROM records WHERE app = 'parent_activation' AND meta::jsonb->>'parent_user_id' = $1", parentRow.id) : null;
  if (activation) createdRecords.push(activation.id);
  check("administrator creates a pending parent account", parentRow?.status === "pending" && parentRow?.role === "parent" && !!account, parentRow?.status);
  check("creation returns a one-time activation link", !!token && token.length >= 20, token ? "short" : "missing");
  check("activation link is stored as a hash, never raw", !!activation && meta(activation).token_hash && !JSON.stringify(meta(activation)).includes(token), activation ? "bad meta" : "missing record");
  check("pending child link stays unverified", (await one("SELECT status FROM parent_links WHERE parent_id = $1 AND student_id = 'u-student'", parentRow?.id || ""))?.status === "pending");

  const shown = await get(`${PAGE}?tab=parent_account&record=${account?.id || ""}&activation=${encodeURIComponent(token)}`, "admin");
  check("workspace shows the activation link once to the administrator", shown.text.includes("/activate-parent?token=") && shown.text.includes("expires in seven days"), String(shown.status));

  // 2. Valid page, invalid and expired tokens.
  const validPage = await get(`/activate-parent?token=${encodeURIComponent(token)}`);
  check("valid token renders the activation form", validPage.status === 200 && validPage.text.includes(email) && validPage.text.includes("Activate account"), String(validPage.status));
  const invalidPage = await get(`/activate-parent?token=${"x".repeat(48)}`);
  check("invalid token is rejected on the page", invalidPage.status === 200 && invalidPage.text.includes("not valid") && !invalidPage.text.includes("name=\"password\""));
  const missingPage = await get("/activate-parent");
  check("missing token shows an honest error", missingPage.status === 200 && missingPage.text.includes("Activation link missing"));
  const badPost = await post(`/activate-parent?token=${"x".repeat(48)}`, "", { actionId: (parseForms(validPage.text)[0] || {}).actionId || "", inputs: {} }, { token: "x".repeat(48), name: marker, password: "CorrectHorse9", confirm_password: "CorrectHorse9" });
  check("forged token cannot activate the account", [302, 303, 307].includes(badPost.status) && String(badPost.location || "").includes("/activate-parent") && (await one("SELECT status FROM users WHERE id = $1", parentRow?.id || ""))?.status === "pending", `${badPost.status}`);

  // Expired second account.
  const home2 = await get(`${PAGE}?tab=parent_account`, "admin");
  const created2 = await post(`${PAGE}?tab=parent_account`, "admin", findForm(home2.text, ["name", "email", "student_id"], "Create parent account"), {
    name: `${expiredMarker} Guardian`, email: emailExpired, student_id: "u-student", notes: `${expiredMarker} notes`,
  });
  const token2 = tokenFrom(created2.location);
  const parentRow2 = await one("SELECT * FROM users WHERE lower(email) = $1", emailExpired);
  if (parentRow2) createdUsers.push(parentRow2.id);
  const activation2 = parentRow2 ? await one("SELECT * FROM records WHERE app = 'parent_activation' AND meta::jsonb->>'parent_user_id' = $1", parentRow2.id) : null;
  if (activation2) createdRecords.push(activation2.id);
  if (activation2) {
    await pool.query("UPDATE records SET meta = jsonb_set(meta::jsonb, '{expires_at}', to_jsonb($1::text))::text WHERE id = $2", [new Date(Date.now() - 3600_000).toISOString(), activation2.id]);
  }
  const expiredPage = await get(`/activate-parent?token=${encodeURIComponent(token2)}`);
  check("expired token is rejected on the page", expiredPage.status === 200 && expiredPage.text.includes("expired") && !expiredPage.text.includes("name=\"password\""));
  const expiredPost = await post(`/activate-parent?token=${encodeURIComponent(token2)}`, "", { actionId: parseForms(validPage.text)[0]?.actionId || "", inputs: {} }, { token: token2, name: marker, password: "CorrectHorse9", confirm_password: "CorrectHorse9" });
  const expiredRow = await one("SELECT status, auth_user_id FROM users WHERE id = $1", parentRow2?.id || "");
  check("expired token cannot create an identity", expiredRow?.status === "pending" && expiredRow?.auth_user_id === null && [302, 303, 307].includes(expiredPost.status), `${expiredRow?.status}/${expiredRow?.auth_user_id ? "linked" : "unlinked"}`);

  // 3. Real activation through the public form.
  const form = findForm(validPage.text, ["token", "name", "password", "confirm_password"], "Activate account");
  const activated = await post("/activate-parent", "", form, {
    token, name: `${marker} Guardian Active`, password: "CorrectHorse9", confirm_password: "CorrectHorse9",
  });
  const after = await one("SELECT * FROM users WHERE id = $1", parentRow?.id || "");
  if (after?.auth_user_id) createdAuthIds.push(after.auth_user_id);
  const actAfter = await one("SELECT * FROM records WHERE id = $1", activation?.id || "");
  check("activation creates a Supabase Auth identity and an active parent", activated.status === 303 && (activated.location || "").includes("/dashboard") && after?.status === "active" && !!after?.auth_user_id && !!after?.verified_at, `${activated.status} ${activated.location || ""}`);
  check("activation opens an HttpOnly guardian session", /schoolink_session=/.test(activated.cookie) && /HttpOnly/i.test(activated.cookie), activated.cookie.slice(0, 80));
  check("activation is audited and the token becomes used", actAfter?.status === "used" && !!meta(actAfter).used_at && !!await one("SELECT 1 FROM audit_logs WHERE action = 'parent_activation.complete' AND target = $1", parentRow?.id || ""));
  check("child link is still pending after identity activation", (await one("SELECT status FROM parent_links WHERE parent_id = $1 AND student_id = 'u-student'", parentRow?.id || ""))?.status === "pending");

  // 4. Duplicate activation is refused.
  const second = await post("/activate-parent", "", form, {
    token, name: marker, password: "CorrectHorse9", confirm_password: "CorrectHorse9",
  });
  const still = await one("SELECT auth_user_id, status FROM users WHERE id = $1", parentRow?.id || "");
  check("duplicate activation is refused without changing the account", [302, 303, 307].includes(second.status) && String(second.location || "").includes("already+used") && still?.auth_user_id === after?.auth_user_id && still?.status === "active", `${second.status} ${second.location || ""}`);

  // 5. Guardian sign-in through Supabase Auth with the password chosen during activation.
  const wrongSignIn = await signInWith(email, "WrongPassword9");
  check("activated guardian cannot sign in with a wrong password", wrongSignIn.status === 303 && wrongSignIn.location.includes("/sign-in?error=") && !wrongSignIn.token, `${wrongSignIn.status} ${wrongSignIn.location}`);
  const guardianSignIn = await signInWith(email, "CorrectHorse9");
  check("activated guardian signs in with the new password", guardianSignIn.status === 303 && guardianSignIn.location === "/dashboard" && !!guardianSignIn.token && /HttpOnly/i.test(guardianSignIn.cookie), `${guardianSignIn.status} ${guardianSignIn.location}`);
  if (guardianSignIn.token) tokens.parent = guardianSignIn.token;

  // 6. Guardian-child privacy before and after school verification through the real admin form.
  const beforeVerify = await get("/classroom/c-bio", "parent");
  check("unverified guardian cannot open the child class", beforeVerify.status === 404, String(beforeVerify.status));
  const pendingLink = await one("SELECT id FROM parent_links WHERE parent_id = $1 AND student_id = 'u-student' AND status = 'pending'", parentRow?.id || "");
  const requestsPage = await get("/admin?tab=requests", "admin");
  const approveForm = parseForms(requestsPage.text).find((candidate) => candidate.inputs.link_id === pendingLink?.id && candidate.html.includes("Approve"));
  const approved = await post("/admin?tab=requests", "admin", approveForm, { link_id: pendingLink?.id || "" });
  const approvedLink = await one("SELECT status, verified_by FROM parent_links WHERE id = $1", pendingLink?.id || "");
  check("administrator verifies the guardian-child link through the real form", [200, 303, 307].includes(approved.status) && approvedLink?.status === "verified" && approvedLink?.verified_by === "u-admin", `${approved.status} ${approvedLink?.status || "missing"}`);
  check("verified link notifies the guardian", !!(await one("SELECT 1 FROM notifications WHERE user_id = $1 AND title = 'Family link verified'", parentRow?.id || "")));
  const afterVerify = await get("/classroom/c-bio", "parent");
  const ownChild = await get("/dashboard", "parent");
  check("verified guardian opens the child class", afterVerify.status === 200 && afterVerify.text.includes("Biology 10A"), String(afterVerify.status));
  check("activated guardian reaches the family dashboard", ownChild.status === 200 && ownChild.text.includes("Made By Anyel Gonzalez"), String(ownChild.status));
  const foreignClass = await get("/classroom/c-chem", "parent");
  check("verified guardian is denied another class", foreignClass.status === 404, String(foreignClass.status));

  // 7. Unauthorized access.
  const teacherCreate = await get(`${PAGE}?tab=parent_account`, "teacher");
  check("teacher cannot see the parent activation form", teacherCreate.status === 200 && !teacherCreate.text.includes("Create parent account"));
  const foreignHome = await get(`${PAGE}?tab=parent_account&record=${account?.id || ""}`, "other");
  check("another school cannot read the parent account", foreignHome.status === 200 && !foreignHome.text.includes(email), String(foreignHome.status));
  const foreignActivation = await get(`/activate-parent?token=${encodeURIComponent(token)}`);
  check("activation page stays public only through the token", foreignActivation.status === 200 && foreignActivation.text.includes("already used"), "token replay page");

  // 8. Email correction, early link approval and reissue keep activation usable.
  const email3a = `act13-reissue-${suffix}@example.test`;
  const email3b = `act13-edited-${suffix}@example.test`;
  const home3 = await get(`${PAGE}?tab=parent_account`, "admin");
  const created3 = await post(`${PAGE}?tab=parent_account`, "admin", findForm(home3.text, ["name", "email", "student_id"], "Create parent account"), {
    name: `${marker} Reissue Guardian`, email: email3a, student_id: "u-student", notes: `${marker} reissue notes`,
  });
  const token3 = tokenFrom(created3.location);
  const parentRow3 = await one("SELECT * FROM users WHERE lower(email) = $1", email3a);
  if (parentRow3) createdUsers.push(parentRow3.id);
  const account3 = parentRow3 ? await one("SELECT * FROM records WHERE app = 'family_parent_account' AND meta::jsonb->>'parent_user_id' = $1", parentRow3.id) : null;
  if (account3) createdRecords.push(account3.id);
  check("administrator creates a second pending parent for reissue", !!token3 && parentRow3?.status === "pending" && !!account3);

  const detail3 = await get(`${PAGE}?tab=parent_account&record=${account3?.id || ""}`, "admin");
  const editForm3 = findForm(detail3.text, ["record_id", "name", "email"], "Save parent account");
  const edited3 = await post(`${PAGE}?tab=parent_account&record=${account3?.id || ""}`, "admin", editForm3, {
    email: email3b, name: `${marker} Reissue Guardian Edited`,
  });
  const parentRow3Edited = await one("SELECT email FROM users WHERE id = $1", parentRow3?.id || "");
  check("email correction updates the parent account", [302, 303, 307].includes(edited3.status) && parentRow3Edited?.email === email3b, `${edited3.status}`);
  const page3AfterEdit = await get(`/activate-parent?token=${encodeURIComponent(token3)}`);
  check("email correction keeps the activation link valid with the new email", page3AfterEdit.status === 200 && page3AfterEdit.text.includes(email3b) && page3AfterEdit.text.includes('name="password"'), String(page3AfterEdit.status));

  const pendingLink3 = await one("SELECT id FROM parent_links WHERE parent_id = $1 AND student_id = 'u-student' AND status = 'pending'", parentRow3?.id || "");
  const requests3 = await get("/admin?tab=requests", "admin");
  const approveForm3 = parseForms(requests3.text).find((candidate) => candidate.inputs.link_id === pendingLink3?.id && candidate.html.includes("Approve"));
  const approved3 = await post("/admin?tab=requests", "admin", approveForm3, { link_id: pendingLink3?.id || "" });
  const approvedLink3 = await one("SELECT status FROM parent_links WHERE id = $1", pendingLink3?.id || "");
  check("early guardian link approval verifies the child link", [200, 303, 307].includes(approved3.status) && approvedLink3?.status === "verified", `${approved3.status} ${approvedLink3?.status || "missing"}`);
  const page3AfterApprove = await get(`/activate-parent?token=${encodeURIComponent(token3)}`);
  check("early guardian link approval does not lock the activation link", page3AfterApprove.status === 200 && page3AfterApprove.text.includes(email3b) && page3AfterApprove.text.includes('name="password"'), String(page3AfterApprove.status));

  const detail3b = await get(`${PAGE}?tab=parent_account&record=${account3?.id || ""}`, "admin");
  const reissueForm = findForm(detail3b.text, ["record_id"], "Reissue activation link");
  const reissued = await post(`${PAGE}?tab=parent_account&record=${account3?.id || ""}`, "admin", reissueForm);
  const tokenNew = tokenFrom(reissued.location);
  const oldActivation = parentRow3 ? await one("SELECT status FROM records WHERE app = 'parent_activation' AND meta::jsonb->>'parent_user_id' = $1 ORDER BY created_at ASC LIMIT 1", parentRow3.id) : null;
  if (parentRow3) {
    const activationNew = await one("SELECT id FROM records WHERE app = 'parent_activation' AND meta::jsonb->>'parent_user_id' = $1 ORDER BY created_at DESC LIMIT 1", parentRow3.id);
    if (activationNew && !createdRecords.includes(activationNew.id)) createdRecords.push(activationNew.id);
  }
  check("administrator can reissue an activation link", [302, 303, 307].includes(reissued.status) && !!tokenNew && tokenNew !== token3 && oldActivation?.status === "revoked", `${reissued.status} ${oldActivation?.status || "missing"}`);
  const oldPage3 = await get(`/activate-parent?token=${encodeURIComponent(token3)}`);
  check("reissued activation revokes the previous link", oldPage3.status === 200 && oldPage3.text.includes("replaced by a newer one") && !oldPage3.text.includes('name="password"'));
  const newPage3 = await get(`/activate-parent?token=${encodeURIComponent(tokenNew)}`);
  check("new activation link works after early approval", newPage3.status === 200 && newPage3.text.includes(email3b) && newPage3.text.includes('name="password"'));
  const form3 = findForm(newPage3.text, ["token", "name", "password", "confirm_password"], "Activate account");
  const activated3 = await post("/activate-parent", "", form3, {
    token: tokenNew, name: `${marker} Reissue Guardian Edited`, password: "CorrectHorse9", confirm_password: "CorrectHorse9",
  });
  const after3 = await one("SELECT status, auth_user_id FROM users WHERE id = $1", parentRow3?.id || "");
  if (after3?.auth_user_id) createdAuthIds.push(after3.auth_user_id);
  const linked3 = await one("SELECT status FROM parent_links WHERE id = $1", pendingLink3?.id || "");
  check("guardian activates after early approval and keeps the verified link", activated3.status === 303 && String(activated3.location || "").includes("/dashboard") && after3?.status === "active" && !!after3?.auth_user_id && linked3?.status === "verified", `${activated3.status} ${after3?.status || "missing"}`);
  check("early approval activation is audited and notifies the guardian", !!await one("SELECT 1 FROM audit_logs WHERE action = 'parent_activation.complete' AND target = $1", parentRow3?.id || "") && !!await one("SELECT 1 FROM notifications WHERE user_id = $1 AND title = 'Your family account is active'", parentRow3?.id || ""));

  console.log(`\nParent activation suite: ${passed} passed, ${failed} failed.`);
} catch (error) {
  failed++;
  console.error("Suite crashed:", error);
  console.log(`\nParent activation suite: ${passed} passed, ${failed} failed.`);
} finally {
  try {
    for (const id of createdAuthIds) await deleteAuthUser(id);
    if (createdUsers.length) {
      await pool.query("DELETE FROM parent_links WHERE parent_id = ANY($1)", [createdUsers]);
      await pool.query("DELETE FROM sessions WHERE user_id = ANY($1)", [createdUsers]);
      await pool.query("DELETE FROM notifications WHERE user_id = ANY($1)", [createdUsers]);
      await pool.query("DELETE FROM users WHERE id = ANY($1)", [createdUsers]);
    }
    if (createdRecords.length) {
      await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdRecords]);
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdRecords]);
    }
    await pool.query("DELETE FROM records WHERE app = 'parent_activation' AND title LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM audit_logs WHERE action = 'parent_activation.complete' AND created_at >= $1", [started]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [[...Object.values(tokens), fixtureParentToken]]);
    await pool.query("DELETE FROM records WHERE meta::text LIKE $1", [`%${marker}%`]);
  } catch (cleanup) {
    console.error("Cleanup error:", cleanup.message);
  }
  await pool.end();
}
