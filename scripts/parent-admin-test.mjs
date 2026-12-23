/**
 * Parent communication and school administration audit.
 * Covers communication records, family engagement, message preferences,
 * parent accounts, verified family links and school profile reports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/parent-admin-test.mjs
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
const recordTitle = `PA7 call ${suffix}`;
const recordEdited = `PA7 call edited ${suffix}`;
const engagementTitle = `PA7 workshop ${suffix}`;
const engagementEdited = `PA7 workshop edited ${suffix}`;
const tokens = {
  teacher: `pa7-teacher-${suffix}`,
  teacher3: `pa7-teacher3-${suffix}`,
  admin: `pa7-admin-${suffix}`,
  parent: `pa7-parent-${suffix}`,
  other: `pa7-other-${suffix}`,
  student: `pa7-student-${suffix}`,
  anon: `pa7-anon-${suffix}`,
};
const linkId = `pl_pa7_${suffix}`;

function cookie(role) { return `schoolink_session=${tokens[role]}`; }
function headers(role, extra = {}) { return { Cookie: cookie(role), ...extra }; }
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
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
      if (name && !name.startsWith("$ACTION")) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "", notContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain)) &&
    (!notContain || !form.html.includes(notContain))
  );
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

const originalSchool = await one("SELECT city, country FROM schools WHERE id = 's-northfield'");
const started = new Date().toISOString();
try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of [
    ["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["admin", "u-admin"],
    ["parent", "u-parent"], ["other", "u-teacher2"], ["student", "u-student"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }
  await pool.query("DELETE FROM parent_links WHERE id = $1", [linkId]);
  await pool.query("DELETE FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student2'");
  await pool.query(
    "DELETE FROM records WHERE app = 'message_preference' AND school_id = 's-northfield' AND meta::jsonb->>'student_id' = 'u-student' AND (meta::jsonb->>'notes' LIKE 'Call after 3pm %' OR meta::jsonb->>'notes' LIKE 'Updated note %')"
  );
  await pool.query(
    "INSERT INTO parent_links (id, parent_id, student_id, status, created_at) VALUES ($1,'u-parent','u-student2','pending',now())",
    [linkId]
  );

  // Communication records.
  const recordsPage = await get("/connect/families?tab=records", "teacher");
  check("teacher opens the family communication hub", recordsPage.status === 200 && recordsPage.text.includes("Family communication hub"), String(recordsPage.status));
  const createRecordForm = findForm(recordsPage.text, ["student_id", "title", "body", "type", "channel"], "Create record");
  check("communication record form has real fields", !!createRecordForm);
  const createRecordPost = await post("/connect/families?tab=records", "teacher", createRecordForm, {
    student_id: "u-student", guardian_id: "u-parent", type: "call", channel: "phone", direction: "outgoing",
    occurred_at: "2026-12-10", follow_up_at: "2026-12-17", title: recordTitle, body: `Discussed the science project ${suffix}.`, shared_with_family: "on",
  });
  const recordRow = await one("SELECT * FROM records WHERE app = 'comm_record' AND school_id = 's-northfield' AND title = $1", recordTitle);
  const recordMeta = JSON.parse(recordRow?.meta || "{}");
  check("communication record persists as a logged school record", [200, 302, 303, 307].includes(createRecordPost.status) && recordRow?.status === "logged", `${createRecordPost.status}`);
  check("communication record stores student, guardian, channel and follow-up", recordMeta.student_id === "u-student" && recordMeta.guardian_id === "u-parent" && recordMeta.channel === "phone" && recordMeta.follow_up_at === "2026-12-17" && recordMeta.shared_with_family === true);

  const recordDetail = await get(`/connect/families?tab=records&record=${recordRow.id}`, "teacher");
  check("owner views the communication detail", recordDetail.status === 200 && recordDetail.text.includes(recordTitle) && recordDetail.text.includes("Elena Chen"), String(recordDetail.status));
  const editRecordForm = findForm(recordDetail.text, ["record_id", "title", "body"], "Save changes");
  await post("/connect/families?tab=records", "teacher", editRecordForm, {
    record_id: recordRow.id, student_id: "u-student", guardian_id: "u-parent", type: "meeting", channel: "in_person", direction: "outgoing",
    occurred_at: "2026-12-11", follow_up_at: "", title: recordEdited, body: `Revised summary ${suffix}.`, shared_with_family: "on",
  });
  const editedRow = await one("SELECT * FROM records WHERE id = $1", [recordRow.id]);
  check("communication edit updates the subject, type and summary", editedRow?.title === recordEdited && editedRow?.subtitle === "meeting" && editedRow?.body.includes("Revised summary"), editedRow?.title);

  const recordSearch = await get(`/connect/families?tab=records&q=${encodeURIComponent(suffix)}`, "teacher");
  check("communication search finds the record", recordSearch.status === 200 && recordSearch.text.includes(recordEdited));
  const recordEmpty = await get("/connect/families?tab=records&q=zz-no-such-family-record", "teacher");
  check("communication search excludes a non-match", !recordEmpty.text.includes(recordEdited));

  const pinRecordForm = findForm(recordDetail.text, ["record_id"], "Pin");
  await post("/connect/families?tab=records", "teacher", pinRecordForm, { record_id: recordRow.id });
  check("communication organize pins the record", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [recordRow.id])).meta || "{}").pinned === true);

  const shareRecordForm = findForm(recordDetail.text, ["record_id", "target_user_id"], "Share");
  await post("/connect/families?tab=records", "teacher", shareRecordForm, { record_id: recordRow.id, target_user_id: "u-teacher3" });
  const sharedMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [recordRow.id])).meta || "{}");
  const shareNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", ["Shared communication record"]);
  check("communication share stores the staff recipient", (sharedMeta.shared_with || []).includes("u-teacher3"));
  check("communication share notifies the staff recipient", shareNotice.n > 0);
  const sharedView = await get(`/connect/families?tab=records&record=${recordRow.id}`, "teacher3");
  check("shared staff member can read the record", sharedView.status === 200 && sharedView.text.includes(recordEdited));
  const otherView = await get(`/connect/families?tab=records&record=${recordRow.id}`, "other");
  check("another school cannot read the record", !otherView.text.includes(recordEdited));

  const notifyRecordForm = findForm(recordDetail.text, ["record_id"], "Notify guardians");
  await post("/connect/families?tab=records", "teacher", notifyRecordForm, { record_id: recordRow.id });
  const parentNotice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-parent' AND title = $1", [`Family communication: ${recordEdited}`]);
  check("communication notify creates a guardian notification", parentNotice.n > 0);
  check("communication notify records the delivery time", !!JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [recordRow.id])).meta || "{}").notified_at);

  const parentRecords = await get("/connect/families?tab=records", "parent");
  check("verified guardian sees the shared record", parentRecords.status === 200 && parentRecords.text.includes(recordEdited) && parentRecords.text.includes("Your family records"));
  check("guardian has no staff authoring form", !parentRecords.text.includes("New communication record"));
  const parentPreferences = await get("/connect/families?tab=preferences", "parent");
  check("guardian can open the preferences tab read-only", parentPreferences.status === 200 && !parentPreferences.text.includes("Create record"));

  const adminRecordView = await get(`/connect/families?tab=records&record=${recordRow.id}`, "admin");
  const reviewRecordForm = findForm(adminRecordView.text, ["record_id", "review_note"], "Mark reviewed");
  await post("/connect/families?tab=records", "admin", reviewRecordForm, { record_id: recordRow.id, review_note: "Checked and complete." });
  const reviewedRow = await one("SELECT * FROM records WHERE id = $1", [recordRow.id]);
  check("administrator review moves the record to reviewed", reviewedRow?.status === "reviewed" && JSON.parse(reviewedRow.meta || "{}").reviewed_by === "u-admin");

  const recordHistory = await get(`/connect/families?tab=records&record=${recordRow.id}`, "teacher");
  check("communication history shows create, edit, share, notify and review",
    recordHistory.text.includes("comm_record.create") && recordHistory.text.includes("comm_record.edit") &&
    recordHistory.text.includes("comm_record.share") && recordHistory.text.includes("comm_record.notify") && recordHistory.text.includes("comm_record.review"));

  const recordCsv = await csv(`/api/connect/families/export?type=records&q=${encodeURIComponent(suffix)}`, "teacher");
  check("communication CSV is private and includes the record", recordCsv.status === 200 && (recordCsv.headers.get("content-type") || "").includes("text/csv") && (recordCsv.headers.get("cache-control") || "").includes("no-store") && recordCsv.text.includes(recordEdited));
  const otherCsv = await csv(`/api/connect/families/export?type=records&q=${encodeURIComponent(suffix)}`, "other");
  check("communication CSV is school-scoped", otherCsv.status === 200 && !otherCsv.text.includes(recordEdited));
  check("guardian CSV export is denied", (await csv("/api/connect/families/export?type=records", "parent")).status === 403);
  check("student CSV export is denied", (await csv("/api/connect/families/export?type=records", "student")).status === 403);
  check("signed-out family CSV is denied", (await csv("/api/connect/families/export?type=records")).status === 401);

  // Family engagement.
  const engagementPage = await get("/connect/families?tab=engagement", "teacher");
  const createEngagementForm = findForm(engagementPage.text, ["student_id", "title", "body", "type", "event_date", "hours"], "Create record");
  check("engagement form has real fields", !!createEngagementForm);
  await post("/connect/families?tab=engagement", "teacher", createEngagementForm, {
    student_id: "u-student", guardian_id: "u-parent", type: "workshop", event_date: "2026-12-12", hours: "2.5",
    title: engagementTitle, body: `Family science evening ${suffix}.`, outcome: "Family asked for a follow-up", shared_with_family: "on",
  });
  const engagementRow = await one("SELECT * FROM records WHERE app = 'family_engagement' AND school_id = 's-northfield' AND title = $1", engagementTitle);
  const engagementMeta = JSON.parse(engagementRow?.meta || "{}");
  check("engagement record persists with date, hours and outcome", engagementRow?.status === "planned" && engagementMeta.event_date === "2026-12-12" && Number(engagementMeta.hours) === 2.5 && engagementMeta.outcome.includes("follow-up"));

  const engagementDetail = await get(`/connect/families?tab=engagement&record=${engagementRow.id}`, "teacher");
  check("owner views the engagement detail", engagementDetail.status === 200 && engagementDetail.text.includes(engagementTitle) && engagementDetail.text.includes("Record actions"));
  await post("/connect/families?tab=engagement", "teacher", findForm(engagementDetail.text, ["record_id", "title", "body"], "Save changes"), {
    record_id: engagementRow.id, student_id: "u-student", guardian_id: "u-parent", type: "support", event_date: "2026-12-13", hours: "3",
    title: engagementEdited, body: `Updated engagement ${suffix}.`, outcome: "Resolved", shared_with_family: "on",
  });
  const engagementEditedRow = await one("SELECT * FROM records WHERE id = $1", [engagementRow.id]);
  check("engagement edit updates the title and activity type", engagementEditedRow?.title === engagementEdited && engagementEditedRow?.subtitle === "support");

  const engagementSearch = await get(`/connect/families?tab=engagement&q=${encodeURIComponent(suffix)}`, "teacher");
  check("engagement search finds the edited record", engagementSearch.text.includes(engagementEdited));
  await post("/connect/families?tab=engagement", "teacher", findForm(engagementDetail.text, ["record_id"], "Pin"), { record_id: engagementRow.id });
  check("engagement organize pins the record", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [engagementRow.id])).meta || "{}").pinned === true);
  await post("/connect/families?tab=engagement", "teacher", findForm(engagementDetail.text, ["record_id", "target_user_id"], "Share"), { record_id: engagementRow.id, target_user_id: "u-teacher3" });
  check("engagement share adds the staff recipient", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [engagementRow.id])).meta || "{}").shared_with || []).includes("u-teacher3"));
  await post("/connect/families?tab=engagement", "teacher", findForm(engagementDetail.text, ["record_id"], "Notify guardians"), { record_id: engagementRow.id });
  check("engagement notify creates a guardian notification", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-parent' AND title = $1", [`Family engagement: ${engagementEdited}`])).n > 0);
  const adminEngagement = await get(`/connect/families?tab=engagement&record=${engagementRow.id}`, "admin");
  await post("/connect/families?tab=engagement", "admin", findForm(adminEngagement.text, ["record_id", "review_note"], "Mark reviewed"), { record_id: engagementRow.id, review_note: "Verified." });
  check("engagement review is stored", (await one("SELECT status FROM records WHERE id = $1", [engagementRow.id])).status === "reviewed");
  const engagementHistory = await get(`/connect/families?tab=engagement&record=${engagementRow.id}`, "teacher");
  check("engagement history shows the recorded actions", engagementHistory.text.includes("family_engagement.create") && engagementHistory.text.includes("family_engagement.review"));
  const engagementCsv = await csv(`/api/connect/families/export?type=engagement&q=${encodeURIComponent(suffix)}`, "teacher");
  check("engagement CSV includes the scoped record", engagementCsv.status === 200 && engagementCsv.text.includes(engagementEdited));

  // Message preferences.
  const preferencesPage = await get("/connect/families?tab=preferences", "teacher");
  const createPreferenceForm = findForm(preferencesPage.text, ["student_id", "channel", "frequency", "language", "quiet_hours", "notes"], "Create record");
  check("message preference form has real fields", !!createPreferenceForm);
  await post("/connect/families?tab=preferences", "teacher", createPreferenceForm, {
    student_id: "u-student", guardian_id: "u-parent", channel: "in_app", frequency: "daily", language: "Spanish", quiet_hours: "20:00-07:00", notes: `Call after 3pm ${suffix}`, shared_with_family: "on",
  });
  const preferenceRow = await one("SELECT * FROM records WHERE app = 'message_preference' AND school_id = 's-northfield' AND meta::jsonb->>'notes' = $1", [`Call after 3pm ${suffix}`]);
  const preferenceMeta = JSON.parse(preferenceRow?.meta || "{}");
  check("message preference persists with channel, frequency and language", preferenceRow?.status === "active" && preferenceMeta.preferred_channel === "in_app" && preferenceMeta.frequency === "daily" && preferenceMeta.language === "Spanish" && preferenceMeta.quiet_hours === "20:00-07:00");

  const preferenceDetail = await get(`/connect/families?tab=preferences&record=${preferenceRow.id}`, "teacher");
  check("owner views the message preference detail", preferenceDetail.status === 200 && preferenceDetail.text.includes(preferenceRow.title) && preferenceDetail.text.includes("Spanish"));
  await post("/connect/families?tab=preferences", "teacher", findForm(preferenceDetail.text, ["record_id", "student_id", "channel", "frequency"], "Save changes"), {
    record_id: preferenceRow.id, student_id: "u-student", guardian_id: "u-parent", channel: "phone", frequency: "weekly", language: "English", quiet_hours: "21:00-06:00", notes: `Updated note ${suffix}`, shared_with_family: "on",
  });
  const preferenceEdited = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [preferenceRow.id])).meta || "{}");
  check("message preference edit updates the same record", preferenceEdited.preferred_channel === "phone" && preferenceEdited.frequency === "weekly" && preferenceEdited.language === "English");

  const preferenceSearch = await get(`/connect/families?tab=preferences&q=${encodeURIComponent(suffix)}`, "teacher");
  check("message preference search finds the record", preferenceSearch.text.includes(preferenceRow.title));
  const preferenceAfterEdit = await get(`/connect/families?tab=preferences&record=${preferenceRow.id}`, "teacher");
  await post("/connect/families?tab=preferences", "teacher", findForm(preferenceAfterEdit.text, ["record_id"], "Pin"), { record_id: preferenceRow.id });
  check("message preference organize pins the record", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [preferenceRow.id])).meta || "{}").pinned === true);
  await post("/connect/families?tab=preferences", "teacher", findForm(preferenceAfterEdit.text, ["record_id", "target_user_id"], "Share"), { record_id: preferenceRow.id, target_user_id: "u-teacher3" });
  check("message preference share adds the staff recipient", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", [preferenceRow.id])).meta || "{}").shared_with || []).includes("u-teacher3"));
  await post("/connect/families?tab=preferences", "teacher", findForm(preferenceAfterEdit.text, ["record_id"], "Notify guardians"), { record_id: preferenceRow.id });
  check("message preference notify reaches the verified guardian", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-parent' AND title = $1", [`Message preferences: ${preferenceRow.title}`])).n > 0);
  const adminPreference = await get(`/connect/families?tab=preferences&record=${preferenceRow.id}`, "admin");
  await post("/connect/families?tab=preferences", "admin", findForm(adminPreference.text, ["record_id", "review_note"], "Mark reviewed"), { record_id: preferenceRow.id, review_note: "Confirmed with family." });
  check("message preference review moves it to confirmed", (await one("SELECT status FROM records WHERE id = $1", [preferenceRow.id])).status === "confirmed");
  const preferenceHistory = await get(`/connect/families?tab=preferences&record=${preferenceRow.id}`, "teacher");
  check("message preference history shows create, edit, share and review", preferenceHistory.text.includes("message_preference.create") && preferenceHistory.text.includes("message_preference.edit") && preferenceHistory.text.includes("message_preference.share") && preferenceHistory.text.includes("message_preference.review"));
  const preferenceCsv = await csv(`/api/connect/families/export?type=preferences&q=${encodeURIComponent(suffix)}`, "teacher");
  check("message preference CSV includes the scoped preference", preferenceCsv.status === 200 && (preferenceCsv.text.includes("Spanish") || preferenceCsv.text.includes("English")) && preferenceCsv.text.includes("21:00-06:00"));

  // Family links and parent accounts.
  const requests = await get("/admin?tab=requests", "admin");
  check("administrator opens family link requests", requests.status === 200 && requests.text.includes("Elena Chen"), String(requests.status));
  const approveForm = findForm(requests.text, ["link_id"], "Approve");
  await post("/admin?tab=requests", "admin", approveForm, { link_id: linkId });
  const approvedLink = await one("SELECT status, verified_by FROM parent_links WHERE id = $1", [linkId]);
  check("family link approval persists and records the reviewer", approvedLink?.status === "verified" && approvedLink?.verified_by === "u-admin");
  check("family link approval notifies the guardian", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-parent' AND title = 'Family link verified'")).n > 0);
  const linkAudit = await get("/admin?tab=audit&a_action=parent_link", "admin");
  check("family link history shows the approval audit entry", linkAudit.status === 200 && linkAudit.text.includes("parent_link.approve"));

  const members = await get("/admin?tab=members", "admin");
  check("administrator views parent accounts", members.status === 200 && members.text.includes("Elena Chen") && members.text.includes("Parent accounts CSV"));
  const parentSearch = await get("/admin?tab=members&q=parent%40schoolink.app", "admin");
  check("parent account search finds the verified parent", parentSearch.status === 200 && parentSearch.text.includes("Elena Chen"));

  const parentsCsv = await csv("/api/admin/parent/export?type=parents", "admin");
  check("parent account CSV is private and scoped", parentsCsv.status === 200 && (parentsCsv.headers.get("content-type") || "").includes("text/csv") && (parentsCsv.headers.get("cache-control") || "").includes("no-store") && parentsCsv.text.includes("parent@schoolink.app"));
  check("parent account CSV denies a teacher", (await csv("/api/admin/parent/export?type=parents", "teacher")).status === 403);
  check("parent account CSV denies signed-out access", (await csv("/api/admin/parent/export?type=parents")).status === 401);
  const linksCsv = await csv("/api/admin/parent/export?type=links", "admin");
  check("family link report includes the verified link", linksCsv.status === 200 && linksCsv.text.includes("Elena Chen") && linksCsv.text.includes("verified"));
  check("family link report denies a teacher", (await csv("/api/admin/parent/export?type=links", "teacher")).status === 403);

  // School profile.
  const settings = await get("/admin?tab=settings", "admin");
  check("administrator views the school profile", settings.status === 200 && settings.text.includes("School profile report") && settings.text.includes("School settings"));
  const locationForm = findForm(settings.text, ["city", "country"], "Save school location");
  await post("/admin?tab=settings", "admin", locationForm, { city: `Lakeview ${suffix}`, country: "United States" });
  const savedSchool = await one("SELECT city FROM schools WHERE id = 's-northfield'");
  check("school profile edit persists the new location", savedSchool?.city === `Lakeview ${suffix}`);
  const settingsAfter = await get("/admin?tab=settings", "admin");
  check("school profile history shows the location change", settingsAfter.text.includes("school.location.update"));
  await post("/admin?tab=settings", "admin", findForm(settingsAfter.text, ["city", "country"], "Save school location"), { city: originalSchool?.city || "", country: originalSchool?.country || "" });
  const profileCsv = await csv("/api/admin/parent/export?type=profile", "admin");
  check("school profile report includes the school and counts", profileCsv.status === 200 && profileCsv.text.includes("School name") && profileCsv.text.includes("Verified family links"));
  check("school profile report denies a teacher", (await csv("/api/admin/parent/export?type=profile", "teacher")).status === 403);
} catch (error) {
  failed++;
  console.error("Parent/admin audit crashed:", error);
} finally {
  const ids = (await pool.query("SELECT id FROM records WHERE app IN ('comm_record','family_engagement','message_preference') AND title LIKE $1", [`%${suffix}%`])).rows.map((row) => row.id);
  if (ids.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
  if (ids.length) await pool.query("DELETE FROM notifications WHERE link LIKE ANY($1)", [ids.map((id) => `%${id}%`)]);
  await pool.query("DELETE FROM audit_logs WHERE target = $1", [linkId]);
  await pool.query("DELETE FROM notifications WHERE user_id = 'u-parent' AND title = 'Family link verified' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM parent_links WHERE id = $1", [linkId]);
  await pool.query("DELETE FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student2'");
  await pool.query(
    "DELETE FROM records WHERE app = 'message_preference' AND school_id = 's-northfield' AND meta::jsonb->>'student_id' = 'u-student' AND (meta::jsonb->>'notes' LIKE 'Call after 3pm %' OR meta::jsonb->>'notes' LIKE 'Updated note %')"
  );
  await pool.query("UPDATE schools SET city = $1, country = $2 WHERE id = 's-northfield'", [originalSchool?.city || null, originalSchool?.country || null]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND actor_id = 'u-admin' AND action IN ('school.location.update','admin.family_report')", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nParent/admin suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
