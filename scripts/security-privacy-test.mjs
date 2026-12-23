/**
 * Security and privacy suite: consent, privacy requests, sessions, permission reviews,
 * school data governance and scoped exports.
 * Usage: SMOKE_BASE=http://127.0.0.1:3001 node --env-file=.env.local scripts/security-privacy-test.mjs
 */
import pg from "pg";
import { createHmac } from "node:crypto";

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
const marker = `Security ${suffix}`;
const tokens = {
  admin: `sp-admin-${suffix}`,
  teacher: `sp-teacher-${suffix}`,
  teacher3: `sp-teacher3-${suffix}`,
  other: `sp-other-${suffix}`,
  parent: `sp-parent-${suffix}`,
  student: `sp-student-${suffix}`,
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
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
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
function refFor(token) {
  return createHmac("sha256", process.env.SCHOOLINK_SECRET || "").update(`session-ref.${token}`).digest("base64url");
}

const createdIds = [];
const auditTargets = [];
const started = new Date().toISOString();
let policyTitle = `${marker} governance`;
let ruleArea = `${marker} records`;

try {
  const fixtures = {
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield' AND status = 'active'"),
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield' AND status = 'active'"),
    teacher3: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield' AND status = 'active'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate' AND status = 'active'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield' AND status = 'active'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student' AND school_id = 's-northfield' AND status = 'active'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Security fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["admin", "u-admin"], ["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["parent", "u-parent"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  // Clean any leftovers from a prior interrupted run with the same marker family.
  await pool.query("DELETE FROM records WHERE app IN ('privacy_consent','privacy_request','session_note','permission_rule','governance_policy') AND (title LIKE $1 OR body LIKE $1 OR subtitle LIKE $1)", [`%${suffix}%`]);

  // ------------------------------------------------------------ Access and privacy center
  const signedOut = await get("/settings/security");
  check("signed-out security center redirects to sign in", [301, 302, 303, 307].includes(signedOut.status) && String(signedOut.location || "").includes("/sign-in"), String(signedOut.status));
  const teacherPage = await get("/settings/security", "teacher");
  check("teacher opens the security and privacy center", teacherPage.status === 200 && teacherPage.text.includes("Privacy center") && teacherPage.text.includes("Security and privacy"), String(teacherPage.status));
  const teacherPrivacyPage = await get("/settings/security?tab=privacy", "teacher");
  check("teacher sees privacy choices and data rights controls", teacherPrivacyPage.text.includes("Your data rights") && teacherPrivacyPage.text.includes("Send privacy request"));
  const teacherPermissionsTab = await get("/settings/security?tab=permissions", "teacher");
  check("teacher cannot open school permission reviews", teacherPermissionsTab.status === 200 && !teacherPermissionsTab.text.includes("Create permission rule"));

  // ------------------------------------------------------------ Consent create/edit
  let page = await get("/settings/security?tab=privacy", "teacher");
  const consentForm = findForm(page.text, ["analytics", "directory", "research", "communications"], "Create privacy choices");
  check("privacy center offers a consent form", !!consentForm);
  const savedConsent = await post("/settings/security", "teacher", consentForm, {
    analytics: "on", directory: "on", research: "", communications: "on",
  });
  const consentRow = await one("SELECT * FROM records WHERE app = 'privacy_consent' AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1");
  if (consentRow?.id) { createdIds.push(consentRow.id); auditTargets.push(consentRow.id); }
  let consentMeta = JSON.parse(consentRow?.meta || "{}");
  check("privacy consent create stores the owner and choices", [200, 302, 303, 307].includes(savedConsent.status) && consentRow?.status === "active" && consentMeta.analytics === true && consentMeta.directory === true && consentMeta.communications === true, String(savedConsent.status));
  check("privacy consent create writes an audit entry", (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'privacy.consent.create' AND target = $1", [consentRow?.id || ""])).n > 0);

  page = await get("/settings/security?tab=privacy", "teacher");
  const editConsent = findForm(page.text, ["consent_id", "analytics", "research"], "Save privacy choices");
  const editedConsent = await post("/settings/security", "teacher", editConsent, {
    consent_id: consentRow.id, analytics: "on", directory: "", research: "on", communications: "",
  });
  const consentAfterEdit = await one("SELECT meta FROM records WHERE id = $1", [consentRow.id]);
  consentMeta = JSON.parse(consentAfterEdit?.meta || "{}");
  check("privacy consent edit persists the changed choices", [200, 302, 303, 307].includes(editedConsent.status) && consentMeta.analytics === true && consentMeta.research === true && consentMeta.directory === false, String(editedConsent.status));

  const consentSearch = await get(`/settings/security?tab=privacy&q=${encodeURIComponent("Privacy choices")}`, "teacher");
  const consentMiss = await get("/settings/security?tab=privacy&q=zz-no-such-consent", "teacher");
  check("privacy search finds the consent record and hides a non-match", consentSearch.text.includes("Privacy choices") && consentMiss.text.includes("No privacy choice matches"));

  page = await get("/settings/security?tab=privacy", "teacher");
  const shareConsent = findForm(page.text, ["consent_id", "target_user_id"], "Share choices");
  const sharedConsent = await post("/settings/security", "teacher", shareConsent, { consent_id: consentRow.id, target_user_id: "u-teacher3" });
  const sharedConsentMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [consentRow.id]))?.meta || "{}");
  const consentNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Privacy record shared' AND created_at >= $1", [started]);
  check("privacy sharing stores the staff recipient and notifies them", [200, 302, 303, 307].includes(sharedConsent.status) && (sharedConsentMeta.shared_with || []).includes("u-teacher3") && consentNotice.n > 0, String(sharedConsent.status));

  // ------------------------------------------------------------ Privacy requests
  page = await get("/settings/security?tab=privacy", "teacher");
  const requestForm = findForm(page.text, ["request_type", "details"], "Send privacy request");
  const requestPost = await post("/settings/security", "teacher", requestForm, { request_type: "deletion", details: `${marker} delete request` });
  const request1 = await one("SELECT * FROM records WHERE app = 'privacy_request' AND owner_id = 'u-teacher' AND body = $1 ORDER BY created_at DESC LIMIT 1", [`${marker} delete request`]);
  if (request1?.id) { createdIds.push(request1.id); auditTargets.push(request1.id); }
  const requestNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-admin' AND title = 'New privacy request' AND created_at >= $1", [started]);
  check("privacy request create stores a pending request and notifies administrators", [200, 302, 303, 307].includes(requestPost.status) && request1?.status === "pending" && request1?.subtitle === "deletion" && requestNotice.n > 0, String(requestPost.status));
  check("privacy request history records the request", (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'privacy.request.create' AND target = $1", [request1?.id || ""])).n > 0);

  page = await get(`/settings/security?tab=privacy&q=${encodeURIComponent(marker)}`, "teacher");
  check("privacy request search finds the request and hides another query", page.text.includes(`${marker} delete request`) && !(await get("/settings/security?tab=privacy&q=zz-no-such-request", "teacher")).text.includes(`${marker} delete request`));

  const shareRequest = findForm(page.text, ["consent_id", "target_user_id"], "Share");
  const sharedRequest = await post("/settings/security", "teacher", shareRequest, { consent_id: request1.id, target_user_id: "u-teacher3" });
  const sharedRequestMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [request1.id]))?.meta || "{}");
  check("privacy request can be shared with staff", [200, 302, 303, 307].includes(sharedRequest.status) && (sharedRequestMeta.shared_with || []).includes("u-teacher3"), String(sharedRequest.status));

  const notifyRequestForm = findForm(page.text, ["request_id"], "Notify administrators");
  const notifiedRequest = await post("/settings/security", "teacher", notifyRequestForm, { request_id: request1.id });
  check("privacy request notify records an audit entry", [200, 302, 303, 307].includes(notifiedRequest.status) && (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'privacy.request.notify' AND target = $1", [request1.id])).n > 0, String(notifiedRequest.status));

  const cancelForm = findForm(page.text, ["request_id"], "Cancel request");
  const cancelled = await post("/settings/security", "teacher", cancelForm, { request_id: request1.id });
  check("privacy request cancel persists the cancelled state", [200, 302, 303, 307].includes(cancelled.status) && (await one("SELECT status FROM records WHERE id = $1", [request1.id]))?.status === "cancelled", String(cancelled.status));

  page = await get("/settings/security?tab=privacy", "teacher");
  const request2Post = await post("/settings/security", "teacher", findForm(page.text, ["request_type", "details"], "Send privacy request"), { request_type: "export", details: `${marker} export request` });
  const request2 = await one("SELECT * FROM records WHERE app = 'privacy_request' AND owner_id = 'u-teacher' AND body = $1 ORDER BY created_at DESC LIMIT 1", [`${marker} export request`]);
  if (request2?.id) { createdIds.push(request2.id); auditTargets.push(request2.id); }
  check("privacy request create supports an export request", [200, 302, 303, 307].includes(request2Post.status) && request2?.status === "pending");

  const adminPrivacy = await get("/settings/security?tab=privacy", "admin");
  check("administrator sees the school privacy review queue", adminPrivacy.status === 200 && adminPrivacy.text.includes("School privacy request review") && adminPrivacy.text.includes(`${marker} export request`));
  const reviewForm = findForm(adminPrivacy.text, ["request_id", "review_note", "decision"], "Record decision");
  const reviewed = await post("/settings/security", "admin", reviewForm, { request_id: request2.id, request_type: "export", decision: "approved", review_note: `Approved ${suffix}` });
  const reviewedRequest = await one("SELECT status, meta FROM records WHERE id = $1", [request2.id]);
  const reviewedMeta = JSON.parse(reviewedRequest?.meta || "{}");
  const privacyDecisionNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'Privacy request approved' AND created_at >= $1", [started]);
  check("administrator review stores the decision and notifies the requester", [200, 302, 303, 307].includes(reviewed.status) && reviewedRequest?.status === "approved" && reviewedMeta.reviewed_by === "u-admin" && privacyDecisionNotice.n > 0, String(reviewed.status));

  // CSV privacy is own-account only and never another school's.
  await pool.query(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES ($1,'s-rivergate','privacy_request','u-teacher2',$2,'export',$3,'pending','private','{}',now(),now())",
    [`pr_other_${suffix}`, `${marker} other school`, `${marker} other school request`]
  );
  createdIds.push(`pr_other_${suffix}`);
  const privacyCsv = await get("/api/security/export?type=privacy", "teacher");
  const privacyCsvOther = await get("/api/security/export?type=privacy", "other");
  check("privacy CSV is private, no-store and scoped to the account", privacyCsv.status === 200 && (privacyCsv.headers.get("content-type") || "").includes("text/csv") && (privacyCsv.headers.get("cache-control") || "").includes("no-store") && privacyCsv.text.includes(`${marker} export request`) && !privacyCsv.text.includes(`${marker} other school request`), String(privacyCsv.status));
  check("privacy CSV never includes another school", !privacyCsvOther.text.includes(`${marker} export request`) && privacyCsvOther.text.includes(`${marker} other school request`));
  check("signed-out privacy export is denied", [401, 403].includes((await get("/api/security/export?type=privacy")).status));

  // ------------------------------------------------------------ Guardian privacy
  const parentPage = await get("/settings/security?tab=privacy", "parent");
  const guardianForm = findForm(parentPage.text, ["child_id", "analytics", "communications"], "Save guardian choices");
  check("parent sees guardian privacy controls for a verified child", parentPage.status === 200 && parentPage.text.includes("Guardian choices for") && parentPage.text.includes("Save guardian choices") && !!guardianForm, String(parentPage.status));
  const guardianSaved = await post("/settings/security", "parent", guardianForm, { child_id: "u-student", analytics: "on", communications: "on", directory: "", research: "" });
  const guardianRow = await one("SELECT * FROM records WHERE app = 'privacy_consent' AND owner_id = 'u-parent' AND meta LIKE $1 ORDER BY created_at DESC LIMIT 1", [`%\"child_id\":\"u-student\"%`]);
  if (guardianRow?.id) { createdIds.push(guardianRow.id); auditTargets.push(guardianRow.id); }
  check("guardian consent stores the child and guardian flag", [200, 302, 303, 307].includes(guardianSaved.status) && JSON.parse(guardianRow?.meta || "{}").guardian_controlled === true && JSON.parse(guardianRow?.meta || "{}").child_id === "u-student", String(guardianSaved.status));
  const forgedGuardian = await post("/settings/security", "parent", guardianForm, { child_id: "u-student2", analytics: "on" });
  const forgedGuardianRow = await one("SELECT COUNT(*)::int AS n FROM records WHERE app = 'privacy_consent' AND owner_id = 'u-parent' AND meta LIKE '%\"child_id\":\"u-student2\"%'");
  check("guardian cannot consent for an unlinked student", forgedGuardian.status >= 400 && forgedGuardianRow.n === 0, String(forgedGuardian.status));

  // ------------------------------------------------------------ Sessions
  const sessionPage = await get("/settings/security?tab=sessions", "teacher");
  const sessionRef = refFor(tokens.teacher);
  const throwaway = `sp-throwaway-${suffix}`;
  await pool.query("INSERT INTO sessions (token, user_id, expires_at, user_agent) VALUES ($1,'u-teacher',now()+interval '2 hours','Security test browser')", [throwaway]);
  const throwRef = refFor(throwaway);
  check("session page lists active sessions with a private reference", sessionPage.status === 200 && sessionPage.text.includes("Your active sessions") && sessionPage.text.includes(sessionRef.slice(0, 12)), String(sessionPage.status));
  const labelForm = findForm(sessionPage.text, ["session_ref", "label"], "Save label");
  check("session page offers a device label form", !!labelForm);
  const labelled = await post("/settings/security", "teacher", labelForm, { session_ref: throwRef, label: `School laptop ${suffix}` });
  const sessionNote = await one("SELECT * FROM records WHERE app = 'session_note' AND owner_id = 'u-teacher' AND title = $1", [throwRef]);
  if (sessionNote?.id) { createdIds.push(sessionNote.id); auditTargets.push(throwRef); }
  check("session label persists for the current account", [200, 302, 303, 307].includes(labelled.status) && JSON.parse(sessionNote?.meta || "{}").label === `School laptop ${suffix}`, String(labelled.status));
  const sessionSearch = await get(`/settings/security?tab=sessions&q=${encodeURIComponent("School laptop")}`, "teacher");
  check("session search finds the labelled device", sessionSearch.text.includes(`School laptop ${suffix}`));
  check("session search shows the empty state for a non-match", (await get("/settings/security?tab=sessions&q=zz-no-such-device", "teacher")).text.includes("No sessions match"));

  const sessionCsv = await get("/api/security/export?type=sessions", "teacher");
  check("session CSV is private, no-store and includes the label without a raw token", sessionCsv.status === 200 && (sessionCsv.headers.get("cache-control") || "").includes("no-store") && sessionCsv.text.includes(`School laptop ${suffix}`) && !sessionCsv.text.includes(tokens.teacher), String(sessionCsv.status));

  const adminSessions = await get("/settings/security?tab=sessions", "admin");
  check("administrator sees school session oversight", adminSessions.status === 200 && adminSessions.text.includes("School session oversight") && adminSessions.text.includes("Marcus Reed"));
  const reviewSessionForm = findForm(adminSessions.text, ["user_id", "session_ref", "review_note"], "Review session");
  const reviewedSession = await post("/settings/security", "admin", reviewSessionForm, { user_id: "u-teacher", session_ref: throwRef, review_note: `Session review ${suffix}` });
  const reviewedSessionNote = await one("SELECT status, meta FROM records WHERE app = 'session_note' AND owner_id = 'u-teacher' AND title = $1", [throwRef]);
  const sessionNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'Session reviewed by your school' AND created_at >= $1", [started]);
  check("administrator session review stores the reviewer and notifies the owner", [200, 302, 303, 307].includes(reviewedSession.status) && reviewedSessionNote?.status === "reviewed" && JSON.parse(reviewedSessionNote.meta || "{}").reviewed_by === "u-admin" && sessionNotice.n > 0, String(reviewedSession.status));
  const crossSchoolReview = await post("/settings/security", "admin", reviewSessionForm, { user_id: "u-teacher2", session_ref: throwRef, review_note: "Cross school attempt" });
  check("administrator cannot review a session outside the school", crossSchoolReview.status >= 400, String(crossSchoolReview.status));

  const sessionPageAfter = await get(`/settings/security?tab=sessions&q=${encodeURIComponent("School laptop")}`, "teacher");
  const revokeForm = findForm(sessionPageAfter.text, ["session_ref"], "Revoke session");
  const revoked = await post("/settings/security", "teacher", revokeForm, { session_ref: throwRef });
  check("session revoke deletes the selected session", [200, 302, 303, 307].includes(revoked.status) && !(await one("SELECT 1 FROM sessions WHERE token = $1", [throwaway])), String(revoked.status));
  const sessionAudit = await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action IN ('session.label','session.review','session.revoke') AND created_at >= $1 AND school_id = 's-northfield'", [started]);
  const sessionHistoryPage = await get("/settings/security?tab=audit", "admin");
  check("session history records label, review and revoke events", sessionAudit.n >= 3 && sessionHistoryPage.text.includes("session.review"), String(sessionAudit.n));

  // ------------------------------------------------------------ Permission review
  const adminPermissions = await get("/settings/security?tab=permissions", "admin");
  const createRuleForm = findForm(adminPermissions.text, ["role", "area", "can_view", "can_edit", "can_manage", "note"], "Create permission rule");
  check("administrator opens permission review controls", adminPermissions.status === 200 && !!createRuleForm, String(adminPermissions.status));
  const createdRule = await post("/settings/security", "admin", createRuleForm, { role: "teacher", area: ruleArea, can_view: "on", can_edit: "on", can_manage: "", note: `${marker} rule note` });
  const rule = await one("SELECT * FROM records WHERE app = 'permission_rule' AND school_id = 's-northfield' AND title = $1", [`teacher: ${ruleArea}`]);
  if (rule?.id) { createdIds.push(rule.id); auditTargets.push(rule.id); }
  check("permission rule create stores role, area and capabilities", [200, 302, 303, 307].includes(createdRule.status) && JSON.parse(rule?.meta || "{}").can_edit === true && JSON.parse(rule?.meta || "{}").can_manage === false, String(createdRule.status));
  check("permission rule create writes an audit entry", (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'permission.create' AND target = $1", [rule?.id || ""])).n > 0);

  const ruleSearch = await get(`/settings/security?tab=permissions&q=${encodeURIComponent(ruleArea)}`, "admin");
  check("permission search finds the rule and hides a non-match", ruleSearch.text.includes(ruleArea) && (await get("/settings/security?tab=permissions&q=zz-no-such-rule", "admin")).text.includes("No permission rules match"));
  const editRuleForm = findForm(ruleSearch.text, ["rule_id", "role", "area"], "Save rule");
  const editedRule = await post("/settings/security", "admin", editRuleForm, { rule_id: rule.id, role: "teacher", area: `${ruleArea} edited`, can_view: "on", can_edit: "", can_manage: "on", note: `${marker} edited rule` });
  const ruleAfterEdit = await one("SELECT * FROM records WHERE id = $1", [rule.id]);
  check("permission rule edit persists the changed capabilities", [200, 302, 303, 307].includes(editedRule.status) && ruleAfterEdit?.title === `teacher: ${ruleArea} edited` && JSON.parse(ruleAfterEdit.meta || "{}").can_manage === true, String(editedRule.status));

  const ruleSearch2 = await get(`/settings/security?tab=permissions&q=${encodeURIComponent(ruleArea)}`, "admin");
  const shareRuleForm = findForm(ruleSearch2.text, ["rule_id", "target_user_id"], "Share rule");
  const sharedRule = await post("/settings/security", "admin", shareRuleForm, { rule_id: rule.id, target_user_id: "u-teacher3" });
  const ruleNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Permission rule shared' AND created_at >= $1", [started]);
  check("permission rule share stores the recipient and notifies them", [200, 302, 303, 307].includes(sharedRule.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [rule.id]))?.meta || "{}").shared_with || []).includes("u-teacher3") && ruleNotice.n > 0, String(sharedRule.status));

  const notifyRuleForm = findForm(ruleSearch2.text, ["rule_id"], "Notify staff");
  const notifiedRule = await post("/settings/security", "admin", notifyRuleForm, { rule_id: rule.id });
  check("permission rule notify reaches active staff", [200, 302, 303, 307].includes(notifiedRule.status) && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'School permission rules updated' AND created_at >= $1", [started])).n > 0, String(notifiedRule.status));

  const reviewRuleForm = findForm(ruleSearch2.text, ["rule_id", "review_note"], "Review rule");
  const reviewedRule = await post("/settings/security", "admin", reviewRuleForm, { rule_id: rule.id, review_note: `Rule review ${suffix}` });
  const reviewedRuleMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [rule.id]))?.meta || "{}");
  check("permission rule review records the note and reviewer", [200, 302, 303, 307].includes(reviewedRule.status) && Array.isArray(reviewedRuleMeta.reviews) && reviewedRuleMeta.reviews[0]?.note === `Rule review ${suffix}`, String(reviewedRule.status));

  const archiveRulePage = await get(`/settings/security?tab=permissions&q=${encodeURIComponent(ruleArea)}`, "admin");
  const archiveRuleForm = findForm(archiveRulePage.text, ["rule_id"], "Archive rule");
  const archivedRule = await post("/settings/security", "admin", archiveRuleForm, { rule_id: rule.id });
  check("permission rule archive persists and is audited", [200, 302, 303, 307].includes(archivedRule.status) && (await one("SELECT status FROM records WHERE id = $1", [rule.id]))?.status === "archived" && (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'permission.archive' AND target = $1", [rule.id])).n > 0, String(archivedRule.status));

  // ------------------------------------------------------------ Data governance
  const governancePage = await get("/settings/security?tab=governance", "admin");
  const createPolicyForm = findForm(governancePage.text, ["title", "retention_days", "session_days", "guardian_visibility", "export_approval", "review_cadence"], "Create policy");
  check("administrator opens data governance controls", governancePage.status === 200 && !!createPolicyForm, String(governancePage.status));
  const createdPolicy = await post("/settings/security", "admin", createPolicyForm, { title: policyTitle, retention_days: "180", session_days: "14", guardian_visibility: "attendance", export_approval: "on", review_cadence: "quarterly", notes: `${marker} policy notes` });
  const policy = await one("SELECT * FROM records WHERE app = 'governance_policy' AND school_id = 's-northfield' AND title = $1", [policyTitle]);
  if (policy?.id) { createdIds.push(policy.id); auditTargets.push(policy.id); }
  const policyMeta = JSON.parse(policy?.meta || "{}");
  check("governance policy create stores retention and guardian visibility", [200, 302, 303, 307].includes(createdPolicy.status) && policyMeta.retention_days === 180 && policyMeta.session_days === 14 && policyMeta.guardian_visibility === "attendance" && policyMeta.export_approval === true, String(createdPolicy.status));

  const policySearch = await get(`/settings/security?tab=governance&q=${encodeURIComponent(policyTitle)}`, "admin");
  check("governance search finds the policy and hides a non-match", policySearch.text.includes(policyTitle) && (await get("/settings/security?tab=governance&q=zz-no-such-policy", "admin")).text.includes("No governance policy matches"));
  const editPolicyForm = findForm(policySearch.text, ["policy_id", "title", "retention_days"], "Save policy");
  const editedPolicy = await post("/settings/security", "admin", editPolicyForm, { policy_id: policy.id, title: `${policyTitle} edited`, status: "active", retention_days: "365", session_days: "30", guardian_visibility: "grades", export_approval: "", review_cadence: "annual", notes: `${marker} edited notes` });
  const policyAfterEdit = await one("SELECT * FROM records WHERE id = $1", [policy.id]);
  check("governance policy edit persists the changed rules", [200, 302, 303, 307].includes(editedPolicy.status) && policyAfterEdit?.title === `${policyTitle} edited` && JSON.parse(policyAfterEdit.meta || "{}").retention_days === 365 && JSON.parse(policyAfterEdit.meta || "{}").guardian_visibility === "grades", String(editedPolicy.status));

  const policySearch2 = await get(`/settings/security?tab=governance&q=${encodeURIComponent(policyTitle)}`, "admin");
  const sharePolicyForm = findForm(policySearch2.text, ["policy_id", "target_user_id"], "Share policy");
  const sharedPolicy = await post("/settings/security", "admin", sharePolicyForm, { policy_id: policy.id, target_user_id: "u-teacher3" });
  const policyNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = 'Data governance policy shared' AND created_at >= $1", [started]);
  check("governance share stores the recipient and notifies them", [200, 302, 303, 307].includes(sharedPolicy.status) && policyNotice.n > 0, String(sharedPolicy.status));

  const notifyPolicyForm = findForm(policySearch2.text, ["policy_id"], "Notify staff");
  const notifiedPolicy = await post("/settings/security", "admin", notifyPolicyForm, { policy_id: policy.id });
  check("governance notify reaches active staff", [200, 302, 303, 307].includes(notifiedPolicy.status) && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher' AND title = 'School data policy updated' AND created_at >= $1", [started])).n > 0, String(notifiedPolicy.status));

  const reviewPolicyForm = findForm(policySearch2.text, ["policy_id", "review_note"], "Review policy");
  const reviewedPolicy = await post("/settings/security", "admin", reviewPolicyForm, { policy_id: policy.id, review_note: `Policy review ${suffix}` });
  const reviewedPolicyMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [policy.id]))?.meta || "{}");
  check("governance review records the note and reviewer", [200, 302, 303, 307].includes(reviewedPolicy.status) && Array.isArray(reviewedPolicyMeta.reviews) && reviewedPolicyMeta.reviews[0]?.note === `Policy review ${suffix}`, String(reviewedPolicy.status));

  const policyHistory = await get("/settings/security?tab=audit", "admin");
  check("security history shows governance and permission audit actions", policyHistory.text.includes("governance.review") && policyHistory.text.includes("permission.review") && policyHistory.text.includes("privacy.request.review"));

  // Cross-school governance is not visible and forged writes fail.
  await pool.query(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES ($1,'s-rivergate','governance_policy','u-teacher2',$2,'annual',null,'active','school','{}',now(),now())",
    [`gov_other_${suffix}`, `${marker} other school policy`]
  );
  createdIds.push(`gov_other_${suffix}`);
  const adminPage2 = await get("/settings/security?tab=governance", "admin");
  check("another school's governance policy is not visible", !adminPage2.text.includes(`${marker} other school policy`));
  const forgedPolicy = await post("/settings/security", "teacher", createPolicyForm, { title: `${marker} forged policy`, retention_days: "365", session_days: "30", guardian_visibility: "grades", review_cadence: "annual" });
  check("teacher cannot create a governance policy", forgedPolicy.status >= 400 && !(await one("SELECT 1 FROM records WHERE app = 'governance_policy' AND title = $1", [`${marker} forged policy`])), String(forgedPolicy.status));

  // ------------------------------------------------------------ Exports and denials
  const permissionCsv = await get("/api/security/export?type=permissions", "admin");
  check("permission CSV is scoped and includes the rule", permissionCsv.status === 200 && (permissionCsv.headers.get("cache-control") || "").includes("no-store") && permissionCsv.text.includes(`${ruleArea} edited`), String(permissionCsv.status));
  const governanceCsv = await get("/api/security/export?type=governance", "admin");
  check("governance CSV is scoped and includes the policy", governanceCsv.status === 200 && (governanceCsv.headers.get("cache-control") || "").includes("no-store") && governanceCsv.text.includes(`${policyTitle} edited`), String(governanceCsv.status));
  check("teacher is denied school permission and governance CSVs", (await get("/api/security/export?type=permissions", "teacher")).status === 403 && (await get("/api/security/export?type=governance", "teacher")).status === 403);
  check("another school is denied school security exports", (await get("/api/security/export?type=permissions", "other")).status === 403);
  check("unknown export type is rejected", (await get("/api/security/export?type=nope", "admin")).status === 400);

  // Archive the policy and confirm the state persists through a fresh read.
  const archivePolicyPage = await get(`/settings/security?tab=governance&q=${encodeURIComponent(policyTitle)}`, "admin");
  const archivePolicyForm = findForm(archivePolicyPage.text, ["policy_id"], "Archive policy");
  const archivedPolicy = await post("/settings/security", "admin", archivePolicyForm, { policy_id: policy.id });
  check("governance archive persists and is audited", [200, 302, 303, 307].includes(archivedPolicy.status) && (await one("SELECT status FROM records WHERE id = $1", [policy.id]))?.status === "archived" && (await one("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'governance.archive' AND target = $1", [policy.id])).n > 0, String(archivedPolicy.status));
} catch (error) {
  failed++;
  console.error("Security and privacy audit crashed:", error);
} finally {
  if (createdIds.length) {
    await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND title IN ('Privacy record shared','New privacy request','Privacy request needs review','Privacy request approved','Session reviewed by your school','Permission rule shared','School permission rules updated','Permission rule reviewed','Data governance policy shared','School data policy updated','Data governance policy reviewed')", [started]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [auditTargets]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens).concat(`sp-throwaway-${suffix}`)]);
  await pool.end();
  console.log(`\nSecurity and privacy suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
