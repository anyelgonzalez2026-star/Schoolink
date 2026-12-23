/**
 * Analytics and Reporting wave-12 audit. Real forms, real records, CSV and
 * role/school checks. Usage:
 * SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/analytics-wave12-test.mjs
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
const marker = `W12 Analytics ${suffix}`;
const tokens = {
  teacher: `w12a-teacher-${suffix}`,
  teacher3: `w12a-teacher3-${suffix}`,
  other: `w12a-other-${suffix}`,
  admin: `w12a-admin-${suffix}`,
  district: `w12a-district-${suffix}`,
  student: `w12a-student-${suffix}`,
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
      if (name) inputs[name] = "";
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
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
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
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const created = [];
const createdSchedules = [];
let classes = {};

async function findRecord(app, title) {
  return one("SELECT id, title, meta, visibility, status, school_id FROM records WHERE app = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1", app, title);
}

async function cleanup() {
  const ids = [...created, ...createdSchedules].filter(Boolean);
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]).catch(() => {});
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]).catch(() => {});
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
}

try {
  const teacher = await one("SELECT id FROM users WHERE id = 'u-teacher'");
  const cls = await one("SELECT id, name FROM classes WHERE teacher_id = 'u-teacher' AND archived = 0 ORDER BY name LIMIT 1");
  if (!teacher || !cls) throw new Error("Analytics fixtures are missing.");
  classes = cls;
  await cleanup();
  const users = {
    teacher: "u-teacher", teacher3: "u-teacher3", other: "u-teacher2",
    admin: "u-admin", district: "u-district", student: "u-student",
  };
  for (const [role, userId] of Object.entries(users)) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '3 hours')", [tokens[role], userId]);
  }

  const workspace = (topic, extra = "") => `/analytics/workspace?topic=${topic}${extra}`;
  const createTitle = (label) => `${marker} ${label}`;

  async function createTopic(topic, fields, title, role = "teacher") {
    const page = await get(workspace(topic), role);
    const form = findForm(page.text, ["title"], "Create record");
    const res = await post(workspace(topic), role, form, { title, ...fields });
    const record = await findRecord(`analytics_${topic === "dashboard" ? "school_dashboard" : topic === "classroom" ? "classroom_view" : `${topic}_view`}`, title);
    if (record) created.push(record.id);
    return { page, form, res, record };
  }

  /* ------------------------------ Classroom analytics ------------------------------ */
  const classroomTitle = createTitle("Classroom view");
  const classroom = await createTopic("classroom", {
    class_id: cls.id, range: "30", focus: "attendance", metrics: "attendance, grades", notes: `${marker} classroom notes`,
  }, classroomTitle);
  check("SK-1311 Create Classroom Analytics", [200, 302, 303, 307].includes(classroom.res.status) && !!classroom.record && JSON.parse(classroom.record.meta || "{}").class_id === cls.id, `${classroom.res.status}`);

  let detail = await get(workspace("classroom", `&record=${classroom.record.id}`), "teacher");
  let editForm = findForm(detail.text, ["record_id", "title", "class_id"], "Save changes");
  const editRes = await post(workspace("classroom"), "teacher", editForm, {
    record_id: classroom.record.id, title: `${classroomTitle} Edited`, class_id: cls.id, range: "90", focus: "grades", metrics: "average grade", notes: `${marker} revised`,
  });
  const edited = await one("SELECT title, meta, body FROM records WHERE id = $1", classroom.record.id);
  check("SK-1312 Edit Classroom Analytics", [200, 302, 303, 307].includes(editRes.status) && edited?.title === `${classroomTitle} Edited` && JSON.parse(edited.meta || "{}").focus === "grades" && String(edited.body || "").includes("revised"), `${editRes.status}`);

  const searchPage = await get(workspace("classroom", `&q=${encodeURIComponent(marker)}`), "teacher");
  const missPage = await get(workspace("classroom", "&q=zzz-no-analytics-zzz"), "teacher");
  check("SK-1314 Search Classroom Analytics", searchPage.text.includes(`${classroomTitle} Edited`) && !missPage.text.includes(`${classroomTitle} Edited`));

  detail = await get(workspace("classroom", `&record=${classroom.record.id}`), "teacher");
  let shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  const shareRes = await post(workspace("classroom"), "teacher", shareForm, { record_id: classroom.record.id, topic: "classroom", audience: "staff", staff_ids: users.teacher3, message: `${marker} share` });
  const shared = await one("SELECT meta, visibility FROM records WHERE id = $1", classroom.record.id);
  check("SK-1316 Share Classroom Analytics", [200, 302, 303, 307].includes(shareRes.status) && (JSON.parse(shared?.meta || "{}").shared_with || []).includes("u-teacher3") && shared?.visibility === "staff", `${shareRes.status}`);

  detail = await get(workspace("classroom", `&record=${classroom.record.id}`), "teacher");
  const notifyForm = findForm(detail.text, ["record_id", "audience"], "Notify");
  const notifyRes = await post(workspace("classroom"), "teacher", notifyForm, { record_id: classroom.record.id, topic: "classroom", audience: "shared", message: `${marker} classroom notice` });
  const teacher3Note = await one("SELECT id FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1", `%${classroomTitle}%`);
  check("SK-1317 Notify Classroom Analytics", [200, 302, 303, 307].includes(notifyRes.status) && !!teacher3Note, `${notifyRes.status}`);

  detail = await get(workspace("classroom", `&record=${classroom.record.id}`), "admin");
  const reviewForm = findForm(detail.text, ["record_id", "decision", "note"], "Save review");
  const reviewRes = await post(workspace("classroom"), "admin", reviewForm, { record_id: classroom.record.id, topic: "classroom", decision: "approved", note: `${marker} approved` });
  const reviewed = await one("SELECT meta FROM records WHERE id = $1", classroom.record.id);
  check("SK-1318 Review Classroom Analytics", [200, 302, 303, 307].includes(reviewRes.status) && JSON.parse(reviewed?.meta || "{}").review?.status === "approved", `${reviewRes.status}`);

  const historyPage = await get(workspace("classroom", `&record=${classroom.record.id}`), "teacher");
  check("SK-1319 History Classroom Analytics", ["analytics.classroom.create", "analytics.classroom.update", "analytics.classroom.share", "analytics.classroom.review"].every((action) => historyPage.text.includes(action)));

  const classroomCsv = await get("/api/analytics/workspace/export?topic=classroom", "teacher");
  check("SK-1320 Report Classroom Analytics", classroomCsv.status === 200 && classroomCsv.text.includes(`${classroomTitle} Edited`) && /private, no-store/i.test(classroomCsv.headers.get("cache-control") || ""), `${classroomCsv.status}`);

  /* ------------------------------ School dashboards ------------------------------ */
  const dashboardTitle = createTitle("School dashboard");
  const dashboard = await createTopic("dashboard", {
    range: "90", layout: "board", widgets: "enrollment, attendance", audience: "staff", notes: `${marker} dashboard notes`,
  }, dashboardTitle, "admin");
  check("SK-1321 Create School Dashboards", !!dashboard.record && JSON.parse(dashboard.record.meta || "{}").layout === "board");

  detail = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  editForm = findForm(detail.text, ["record_id", "title", "layout"], "Save changes");
  const dashEdit = await post(workspace("dashboard"), "admin", editForm, {
    record_id: dashboard.record.id, title: `${dashboardTitle} Edited`, range: "30", layout: "grid", widgets: "grades", audience: "admins", notes: `${marker} revised dashboard`,
  });
  const dashRow = await one("SELECT title, meta FROM records WHERE id = $1", dashboard.record.id);
  check("SK-1322 Edit School Dashboards", JSON.parse(dashRow?.meta || "{}").layout === "grid" && dashRow?.title === `${dashboardTitle} Edited` && [200, 302, 303, 307].includes(dashEdit.status));

  const dashSearch = await get(workspace("dashboard", `&q=${encodeURIComponent(dashboardTitle)}`), "admin");
  const dashMiss = await get(workspace("dashboard", "&q=zzz-no-dashboard-zzz"), "admin");
  check("SK-1324 Search School Dashboards", dashSearch.text.includes(`${dashboardTitle} Edited`) && !dashMiss.text.includes(`${dashboardTitle} Edited`));

  detail = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  const pinForm = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("dashboard"), "admin", pinForm, { record_id: dashboard.record.id, topic: "dashboard", mode: "pin" });
  const dashPinned = await one("SELECT meta FROM records WHERE id = $1", dashboard.record.id);
  check("SK-1325 Organize School Dashboards", JSON.parse(dashPinned?.meta || "{}").pinned === true);

  detail = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("dashboard"), "admin", shareForm, { record_id: dashboard.record.id, topic: "dashboard", audience: "staff", staff_ids: users.teacher3, message: `${marker} dashboard share` });
  const dashShared = await one("SELECT meta FROM records WHERE id = $1", dashboard.record.id);
  check("SK-1326 Share School Dashboards", (JSON.parse(dashShared?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  const dashNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("dashboard"), "admin", dashNotify, { record_id: dashboard.record.id, topic: "dashboard", audience: "shared", message: `${marker} dashboard notice` });
  check("SK-1327 Notify School Dashboards", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.dashboard.notify'", dashboard.record.id)));

  detail = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  const dashReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("dashboard"), "admin", dashReview, { record_id: dashboard.record.id, topic: "dashboard", decision: "approved", note: `${marker} dashboard approved` });
  check("SK-1328 Review School Dashboards", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", dashboard.record.id))?.meta || "{}").review?.status === "approved");

  const dashHistory = await get(workspace("dashboard", `&record=${dashboard.record.id}`), "admin");
  check("SK-1329 History School Dashboards", ["analytics.dashboard.create", "analytics.dashboard.update", "analytics.dashboard.organize", "analytics.dashboard.share"].every((action) => dashHistory.text.includes(action)));

  const dashCsv = await get("/api/analytics/workspace/export?topic=dashboard", "admin");
  check("SK-1330 Report School Dashboards", dashCsv.status === 200 && dashCsv.text.includes(`${dashboardTitle} Edited`) && /private, no-store/i.test(dashCsv.headers.get("cache-control") || ""));

  /* ------------------------------ District analytics ------------------------------ */
  const districtTitle = createTitle("District view");
  const district = await createTopic("district", {
    metric: "attendance", range: "90", schools: "All district schools", notes: `${marker} district aggregate`,
  }, districtTitle, "district");
  check("SK-1331 Create District Analytics", !!district.record && district.record.school_id === null && JSON.parse(district.record.meta || "{}").district_id === "d-lakeview");

  detail = await get(workspace("district", `&record=${district.record.id}`), "district");
  editForm = findForm(detail.text, ["record_id", "title", "metric"], "Save changes");
  const districtEdit = await post(workspace("district"), "district", editForm, {
    record_id: district.record.id, title: `${districtTitle} Edited`, metric: "grades", range: "30", schools: "", notes: `${marker} revised district`,
  });
  const districtRow = await one("SELECT title, meta FROM records WHERE id = $1", district.record.id);
  check("SK-1332 Edit District Analytics", [200, 302, 303, 307].includes(districtEdit.status) && JSON.parse(districtRow?.meta || "{}").metric === "grades");

  detail = await get(workspace("district", `&record=${district.record.id}`), "district");
  const districtPin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("district"), "district", districtPin, { record_id: district.record.id, topic: "district", mode: "pin" });
  check("SK-1335 Organize District Analytics", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", district.record.id))?.meta || "{}").pinned === true);

  detail = await get(workspace("district", `&record=${district.record.id}`), "district");
  const districtShare = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("district"), "district", districtShare, { record_id: district.record.id, topic: "district", audience: "district", message: `${marker} district share` });
  check("SK-1336 Share District Analytics", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", district.record.id))?.meta || "{}").shared_with || []).includes("u-district"));

  detail = await get(workspace("district", `&record=${district.record.id}`), "district");
  const districtNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("district"), "district", districtNotify, { record_id: district.record.id, topic: "district", audience: "district", message: `${marker} district notice` });
  check("SK-1337 Notify District Analytics", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.district.notify'", district.record.id)));

  detail = await get(workspace("district", `&record=${district.record.id}`), "district");
  const districtReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("district"), "district", districtReview, { record_id: district.record.id, topic: "district", decision: "needs_work", note: `${marker} district review` });
  check("SK-1338 Review District Analytics", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", district.record.id))?.meta || "{}").review?.status === "needs_work");

  const districtHistory = await get(workspace("district", `&record=${district.record.id}`), "district");
  check("SK-1339 History District Analytics", ["analytics.district.create", "analytics.district.update", "analytics.district.share", "analytics.district.review"].every((action) => districtHistory.text.includes(action)));

  /* ------------------------------ Assessment analysis ------------------------------ */
  const assessmentTitle = createTitle("Assessment view");
  const assessment = await createTopic("assessment", {
    class_id: cls.id, range: "30", focus: "Question difficulty", notes: `${marker} assessment notes`,
  }, assessmentTitle);
  check("SK-1351 Create Assessment Analysis", !!assessment.record && JSON.parse(assessment.record.meta || "{}").focus === "Question difficulty");

  detail = await get(workspace("assessment", `&record=${assessment.record.id}`), "teacher");
  editForm = findForm(detail.text, ["record_id", "title", "class_id"], "Save changes");
  await post(workspace("assessment"), "teacher", editForm, { record_id: assessment.record.id, title: `${assessmentTitle} Edited`, class_id: cls.id, range: "90", focus: "Standard mastery", notes: `${marker} revised assessment` });
  check("SK-1352 Edit Assessment Analysis", (await one("SELECT title FROM records WHERE id = $1", assessment.record.id))?.title === `${assessmentTitle} Edited`);

  const assessmentSearch = await get(workspace("assessment", `&q=${encodeURIComponent(assessmentTitle)}`), "teacher");
  const assessmentMiss = await get(workspace("assessment", "&q=zzz-no-assessment-zzz"), "teacher");
  check("SK-1354 Search Assessment Analysis", assessmentSearch.text.includes(`${assessmentTitle} Edited`) && !assessmentMiss.text.includes(`${assessmentTitle} Edited`));

  detail = await get(workspace("assessment", `&record=${assessment.record.id}`), "teacher");
  const assessmentPin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("assessment"), "teacher", assessmentPin, { record_id: assessment.record.id, topic: "assessment", mode: "archive" });
  const assessmentArchived = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", assessment.record.id))?.meta || "{}").archived === true;
  await post(workspace("assessment"), "teacher", assessmentPin, { record_id: assessment.record.id, topic: "assessment", mode: "restore" });
  const assessmentRestored = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", assessment.record.id))?.meta || "{}").archived === false;
  check("SK-1355 Organize Assessment Analysis", assessmentArchived && assessmentRestored);

  detail = await get(workspace("assessment", `&record=${assessment.record.id}`), "teacher");
  shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("assessment"), "teacher", shareForm, { record_id: assessment.record.id, topic: "assessment", audience: "staff", staff_ids: users.teacher3, message: `${marker} assessment share` });
  check("SK-1356 Share Assessment Analysis", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", assessment.record.id))?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("assessment", `&record=${assessment.record.id}`), "teacher");
  const assessmentNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("assessment"), "teacher", assessmentNotify, { record_id: assessment.record.id, topic: "assessment", audience: "shared", message: `${marker} assessment notice` });
  check("SK-1357 Notify Assessment Analysis", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.assessment.notify'", assessment.record.id)));

  detail = await get(workspace("assessment", `&record=${assessment.record.id}`), "admin");
  const assessmentReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("assessment"), "admin", assessmentReview, { record_id: assessment.record.id, topic: "assessment", decision: "approved", note: `${marker} assessment approved` });
  check("SK-1358 Review Assessment Analysis", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", assessment.record.id))?.meta || "{}").review?.status === "approved");

  const assessmentHistory = await get(workspace("assessment", `&record=${assessment.record.id}`), "teacher");
  check("SK-1359 History Assessment Analysis", ["analytics.assessment.create", "analytics.assessment.update", "analytics.assessment.organize", "analytics.assessment.notify"].every((action) => assessmentHistory.text.includes(action)));

  const assessmentCsv = await get("/api/analytics/workspace/export?topic=assessment", "teacher");
  check("SK-1360 Report Assessment Analysis", assessmentCsv.status === 200 && assessmentCsv.text.includes(`${assessmentTitle} Edited`) && /private, no-store/i.test(assessmentCsv.headers.get("cache-control") || ""));

  /* ------------------------------ Engagement reporting ------------------------------ */
  const engagementTitle = createTitle("Engagement view");
  const engagement = await createTopic("engagement", {
    class_id: cls.id, range: "90", channel: "messages", notes: `${marker} engagement notes`,
  }, engagementTitle);
  check("SK-1361 Create Engagement Reporting", !!engagement.record && JSON.parse(engagement.record.meta || "{}").channel === "messages");

  detail = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  editForm = findForm(detail.text, ["record_id", "title", "class_id"], "Save changes");
  await post(workspace("engagement"), "teacher", editForm, { record_id: engagement.record.id, title: `${engagementTitle} Edited`, class_id: cls.id, range: "30", channel: "all", notes: `${marker} revised engagement` });
  const engagementRow = await one("SELECT title, meta FROM records WHERE id = $1", engagement.record.id);
  check("SK-1362 Edit Engagement Reporting", engagementRow?.title === `${engagementTitle} Edited` && JSON.parse(engagementRow.meta || "{}").channel === "all");

  const engagementView = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  check("SK-1363 View Engagement Reporting", engagementView.status === 200 && engagementView.text.includes(`${engagementTitle} Edited`));

  const engagementSearch = await get(workspace("engagement", `&q=${encodeURIComponent(engagementTitle)}`), "teacher");
  const engagementMiss = await get(workspace("engagement", "&q=zzz-no-engagement-zzz"), "teacher");
  check("SK-1364 Search Engagement Reporting", engagementSearch.text.includes(`${engagementTitle} Edited`) && !engagementMiss.text.includes(`${engagementTitle} Edited`));

  detail = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  const engagementPin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("engagement"), "teacher", engagementPin, { record_id: engagement.record.id, topic: "engagement", mode: "favorite" });
  check("SK-1365 Organize Engagement Reporting", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", engagement.record.id))?.meta || "{}").favorite === true);

  detail = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("engagement"), "teacher", shareForm, { record_id: engagement.record.id, topic: "engagement", audience: "staff", staff_ids: users.teacher3, message: `${marker} engagement share` });
  check("SK-1366 Share Engagement Reporting", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", engagement.record.id))?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  const engagementNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("engagement"), "teacher", engagementNotify, { record_id: engagement.record.id, topic: "engagement", audience: "shared", message: `${marker} engagement notice` });
  check("SK-1367 Notify Engagement Reporting", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.engagement.notify'", engagement.record.id)));

  detail = await get(workspace("engagement", `&record=${engagement.record.id}`), "admin");
  const engagementReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("engagement"), "admin", engagementReview, { record_id: engagement.record.id, topic: "engagement", decision: "approved", note: `${marker} engagement approved` });
  check("SK-1368 Review Engagement Reporting", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", engagement.record.id))?.meta || "{}").review?.status === "approved");

  const engagementHistory = await get(workspace("engagement", `&record=${engagement.record.id}`), "teacher");
  check("SK-1369 History Engagement Reporting", ["analytics.engagement.create", "analytics.engagement.update", "analytics.engagement.share", "analytics.engagement.review"].every((action) => engagementHistory.text.includes(action)));

  const engagementCsv = await get("/api/analytics/workspace/export?topic=engagement", "teacher");
  check("SK-1370 Report Engagement Reporting", engagementCsv.status === 200 && engagementCsv.text.includes(`${engagementTitle} Edited`) && /private, no-store/i.test(engagementCsv.headers.get("cache-control") || ""));

  /* ------------------------------ Trend analysis ------------------------------ */
  const trendTitle = createTitle("Trend view");
  const trend = await createTopic("trend", {
    class_id: cls.id, metric: "grades", window: "30", compare_to: "previous_term", notes: `${marker} trend notes`,
  }, trendTitle);
  check("SK-1371 Create Trend Analysis", !!trend.record && JSON.parse(trend.record.meta || "{}").metric === "grades");

  detail = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  editForm = findForm(detail.text, ["record_id", "title", "metric"], "Save changes");
  await post(workspace("trend"), "teacher", editForm, { record_id: trend.record.id, title: `${trendTitle} Edited`, class_id: cls.id, metric: "attendance", window: "90", compare_to: "previous_year", notes: `${marker} revised trend` });
  const trendRow = await one("SELECT title, meta FROM records WHERE id = $1", trend.record.id);
  check("SK-1372 Edit Trend Analysis", trendRow?.title === `${trendTitle} Edited` && JSON.parse(trendRow.meta || "{}").metric === "attendance");

  const trendView = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  check("SK-1373 View Trend Analysis", trendView.status === 200 && trendView.text.includes(`${trendTitle} Edited`));

  const trendSearch = await get(workspace("trend", `&q=${encodeURIComponent(trendTitle)}`), "teacher");
  const trendMiss = await get(workspace("trend", "&q=zzz-no-trend-zzz"), "teacher");
  check("SK-1374 Search Trend Analysis", trendSearch.text.includes(`${trendTitle} Edited`) && !trendMiss.text.includes(`${trendTitle} Edited`));

  detail = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  const trendPin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("trend"), "teacher", trendPin, { record_id: trend.record.id, topic: "trend", mode: "pin" });
  check("SK-1375 Organize Trend Analysis", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", trend.record.id))?.meta || "{}").pinned === true);

  detail = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("trend"), "teacher", shareForm, { record_id: trend.record.id, topic: "trend", audience: "staff", staff_ids: users.teacher3, message: `${marker} trend share` });
  check("SK-1376 Share Trend Analysis", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", trend.record.id))?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  const trendNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("trend"), "teacher", trendNotify, { record_id: trend.record.id, topic: "trend", audience: "shared", message: `${marker} trend notice` });
  check("SK-1377 Notify Trend Analysis", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.trend.notify'", trend.record.id)));

  detail = await get(workspace("trend", `&record=${trend.record.id}`), "admin");
  const trendReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("trend"), "admin", trendReview, { record_id: trend.record.id, topic: "trend", decision: "approved", note: `${marker} trend approved` });
  check("SK-1378 Review Trend Analysis", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", trend.record.id))?.meta || "{}").review?.status === "approved");

  const trendHistory = await get(workspace("trend", `&record=${trend.record.id}`), "teacher");
  check("SK-1379 History Trend Analysis", ["analytics.trend.create", "analytics.trend.update", "analytics.trend.share", "analytics.trend.review"].every((action) => trendHistory.text.includes(action)));

  const trendCsv = await get("/api/analytics/workspace/export?topic=trend", "teacher");
  check("SK-1380 Report Trend Analysis", trendCsv.status === 200 && trendCsv.text.includes(`${trendTitle} Edited`) && /private, no-store/i.test(trendCsv.headers.get("cache-control") || ""));

  /* ------------------------------ Data exports ------------------------------ */
  const exportTitle = createTitle("Export view");
  const exportTopic = await createTopic("export", {
    dataset: "attendance", format: "csv", range: "90", class_id: cls.id, include_students: "on", notes: `${marker} export notes`,
  }, exportTitle);
  check("export fixture created", !!exportTopic.record);

  detail = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  editForm = findForm(detail.text, ["record_id", "title", "dataset"], "Save changes");
  await post(workspace("export"), "teacher", editForm, { record_id: exportTopic.record.id, title: `${exportTitle} Edited`, dataset: "engagement", format: "csv", range: "30", class_id: cls.id, include_students: "on", notes: `${marker} revised export` });
  const exportRow = await one("SELECT title, meta FROM records WHERE id = $1", exportTopic.record.id);
  check("SK-1382 Edit Data Exports", exportRow?.title === `${exportTitle} Edited` && JSON.parse(exportRow.meta || "{}").dataset === "engagement");

  const exportView = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  check("SK-1383 View Data Exports", exportView.status === 200 && exportView.text.includes(`${exportTitle} Edited`));

  const exportSearch = await get(workspace("export", `&q=${encodeURIComponent(exportTitle)}`), "teacher");
  const exportMiss = await get(workspace("export", "&q=zzz-no-export-zzz"), "teacher");
  check("SK-1384 Search Data Exports", exportSearch.text.includes(`${exportTitle} Edited`) && !exportMiss.text.includes(`${exportTitle} Edited`));

  detail = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  const exportPin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("export"), "teacher", exportPin, { record_id: exportTopic.record.id, topic: "export", mode: "pin" });
  check("SK-1385 Organize Data Exports", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", exportTopic.record.id))?.meta || "{}").pinned === true);

  detail = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  shareForm = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("export"), "teacher", shareForm, { record_id: exportTopic.record.id, topic: "export", audience: "staff", staff_ids: users.teacher3, message: `${marker} export share` });
  check("SK-1386 Share Data Exports", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", exportTopic.record.id))?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  const exportNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("export"), "teacher", exportNotify, { record_id: exportTopic.record.id, topic: "export", audience: "shared", message: `${marker} export notice` });
  check("SK-1387 Notify Data Exports", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.export.notify'", exportTopic.record.id)));

  detail = await get(workspace("export", `&record=${exportTopic.record.id}`), "admin");
  const exportReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("export"), "admin", exportReview, { record_id: exportTopic.record.id, topic: "export", decision: "approved", note: `${marker} export approved` });
  check("SK-1388 Review Data Exports", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", exportTopic.record.id))?.meta || "{}").review?.status === "approved");

  const exportHistory = await get(workspace("export", `&record=${exportTopic.record.id}`), "teacher");
  check("SK-1389 History Data Exports", ["analytics.export.create", "analytics.export.update", "analytics.export.share", "analytics.export.review"].every((action) => exportHistory.text.includes(action)));

  /* ------------------------------ Report scheduling ------------------------------ */
  const live = await get("/analytics", "teacher");
  const scheduleForm = findForm(live.text, ["report_type", "frequency"], "Save schedule");
  const schedulePost = await post("/analytics", "teacher", scheduleForm, { report_type: "attendance", frequency: "weekly", note: marker, range: "30" });
  const scheduleRow = await one("SELECT id, title, meta FROM records WHERE app = 'report_schedule' AND body = $1 ORDER BY created_at DESC LIMIT 1", marker);
  if (scheduleRow) createdSchedules.push(scheduleRow.id);
  check("schedule fixture created", [200, 302, 303, 307].includes(schedulePost.status) && !!scheduleRow, `${schedulePost.status}`);

  const scheduleView = await get(workspace("schedule", `&record=${scheduleRow.id}`), "teacher");
  check("SK-1393 View Report Scheduling", scheduleView.status === 200 && scheduleView.text.includes("week") && scheduleView.text.includes("attendance"));

  detail = await get(workspace("schedule", `&record=${scheduleRow.id}`), "teacher");
  const schedulePin = findForm(detail.text, ["record_id", "mode"], "Apply");
  await post(workspace("schedule"), "teacher", schedulePin, { record_id: scheduleRow.id, topic: "schedule", mode: "pin" });
  check("SK-1395 Organize Report Scheduling", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", scheduleRow.id))?.meta || "{}").pinned === true);

  detail = await get(workspace("schedule", `&record=${scheduleRow.id}`), "teacher");
  const scheduleShare = findForm(detail.text, ["record_id", "staff_ids", "audience"], "Share");
  await post(workspace("schedule"), "teacher", scheduleShare, { record_id: scheduleRow.id, topic: "schedule", audience: "staff", staff_ids: users.teacher3, message: `${marker} schedule share` });
  check("SK-1396 Share Report Scheduling", (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", scheduleRow.id))?.meta || "{}").shared_with || []).includes("u-teacher3"));

  detail = await get(workspace("schedule", `&record=${scheduleRow.id}`), "teacher");
  const scheduleNotify = findForm(detail.text, ["record_id", "audience"], "Notify");
  await post(workspace("schedule"), "teacher", scheduleNotify, { record_id: scheduleRow.id, topic: "schedule", audience: "shared", message: `${marker} schedule notice` });
  check("SK-1397 Notify Report Scheduling", !!(await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'analytics.schedule.notify'", scheduleRow.id)));

  detail = await get(workspace("schedule", `&record=${scheduleRow.id}`), "admin");
  const scheduleReview = findForm(detail.text, ["record_id", "decision"], "Save review");
  await post(workspace("schedule"), "admin", scheduleReview, { record_id: scheduleRow.id, topic: "schedule", decision: "approved", note: `${marker} schedule approved` });
  check("SK-1398 Review Report Scheduling", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", scheduleRow.id))?.meta || "{}").review?.status === "approved");

  const scheduleHistory = await get(workspace("schedule", `&record=${scheduleRow.id}`), "teacher");
  check("SK-1399 History Report Scheduling", ["analytics.schedule.create", "analytics.schedule.share", "analytics.schedule.review"].every((action) => scheduleHistory.text.includes(action)));

  /* ------------------------------ Denials and isolation ------------------------------ */
  const studentCreate = await post(workspace("classroom"), "student", findForm((await get(workspace("classroom"), "student")).text, ["title"], "Create record") || findForm((await get(workspace("classroom"), "teacher")).text, ["title"], "Create record"), { title: `${marker} Student view`, class_id: cls.id, range: "30" });
  check("student cannot create analytics records", !(await one("SELECT id FROM records WHERE title = $1", `${marker} Student view`)), `${studentCreate.status}`);

  detail = await get(workspace("classroom", `&record=${classroom.record.id}`), "teacher");
  editForm = findForm(detail.text, ["record_id", "title", "class_id"], "Save changes");
  await post(workspace("classroom"), "other", editForm, { record_id: classroom.record.id, title: `${classroomTitle} Stolen`, class_id: cls.id, range: "30" });
  check("another school cannot edit this analytics record", (await one("SELECT title FROM records WHERE id = $1", classroom.record.id))?.title === `${classroomTitle} Edited`);

  const studentCsv = await get("/api/analytics/workspace/export?topic=classroom", "student");
  check("student analytics CSV is denied", studentCsv.status === 403, `${studentCsv.status}`);

  const otherCsv = await get("/api/analytics/workspace/export?topic=classroom", "other");
  check("another school CSV excludes this school's records", otherCsv.status === 200 && !otherCsv.text.includes(`${classroomTitle} Edited`));

  const districtAsTeacher = await get(workspace("district"), "teacher");
  check("school teacher is redirected away from district analytics", districtAsTeacher.status === 307 || districtAsTeacher.status === 303, `${districtAsTeacher.status}`);

  const otherEdit = await get(workspace("classroom", `&record=${classroom.record.id}`), "other");
  check("another school cannot open this analytics record", !otherEdit.text.includes(`${classroomTitle} Edited`));
} catch (error) {
  failed++;
  console.log(`FAIL  suite crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanup();
  await pool.end();
  console.log(`\nAnalytics workspace wave 12: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}
