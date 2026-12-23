/**
 * Analytics saved views, report schedule edit/search/CSV and district search/CSV.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/analytics-reports-districts-test.mjs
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
const marker = `Analytics Report Audit ${suffix}`;
const viewTitle = `${marker} view`;
const scheduleTitle = `attendance report · weekly`;
const tokens = {
  teacher: `ar-teacher-${suffix}`, admin: `ar-admin-${suffix}`,
  district: `ar-district-${suffix}`, other: `ar-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });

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
  return { status: res.status, text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let viewId = "";
const scheduleIds = [];
const started = new Date().toISOString();
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    district: await one("SELECT id, district_id FROM users WHERE id = 'u-district'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    cls: await one("SELECT id FROM classes WHERE id = 'c-bio' AND school_id = 's-northfield' AND teacher_id = 'u-teacher'"),
    districtRow: await one("SELECT id FROM districts WHERE id = 'd-lakeview'"),
    school: await one("SELECT id FROM schools WHERE id = 's-northfield' AND district_id = 'd-lakeview'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Analytics/report fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", fixtures.teacher.id], ["admin", fixtures.admin.id], ["district", fixtures.district.id], ["other", fixtures.other.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }

  // Analytics saved view lifecycle.
  const analytics = await get("/analytics", "teacher");
  check("teacher opens Analytics with saved views", analytics.status === 200 && analytics.text.includes("Saved views"), String(analytics.status));
  const viewForm = findForm(analytics.text, ["title", "range", "class_id", "term"], "Save current filters");
  check("saved view form has real filter fields", !!viewForm);
  const viewCreated = await post("/analytics", "teacher", viewForm, { title: viewTitle, range: "30", class_id: "c-bio", term: "" });
  const view = await one("SELECT * FROM records WHERE app = 'analytics_view' AND title = $1 AND owner_id = 'u-teacher'", viewTitle);
  viewId = view?.id || "";
  const viewMeta = JSON.parse(view?.meta || "{}");
  check("saved view persists owner filters", [302, 303, 307].includes(viewCreated.status) && viewMeta.filters?.range === "30" && viewMeta.filters?.class_id === "c-bio", `${viewCreated.status}`);
  const analyticsAfter = await get("/analytics?range=30&class=c-bio", "teacher");
  check("saved view renders and applies its filters", analyticsAfter.status === 200 && analyticsAfter.text.includes(viewTitle) && analyticsAfter.text.includes("range=30") && analyticsAfter.text.includes("class=c-bio"), String(analyticsAfter.status));
  const otherDelete = await post("/analytics", "other", findForm(analyticsAfter.text, ["view_id"], "Remove"), { view_id: viewId });
  check("another school cannot remove the saved view", [302, 303, 307, 500].includes(otherDelete.status) && !!(await one("SELECT 1 FROM records WHERE id = $1", viewId)), `${otherDelete.status}`);

  // Report schedule create, edit, search, export.
  const reports = await get("/reports", "teacher");
  check("teacher opens Reports with schedules", reports.status === 200 && reports.text.includes("Report schedules"), String(reports.status));
  const createSchedule = findForm(reports.text, ["report_type", "frequency", "note", "range"], "Save schedule");
  const scheduleCreated = await post("/reports", "teacher", createSchedule, { report_type: "attendance", frequency: "weekly", note: marker, range: "90", term: "", class_id: "c-bio" });
  const schedule = await one("SELECT * FROM records WHERE app = 'report_schedule' AND owner_id = 'u-teacher' AND body = $1", marker);
  if (schedule?.id) scheduleIds.push(schedule.id);
  check("report schedule creates a scoped record", [302, 303, 307].includes(scheduleCreated.status) && !!schedule?.id, `${scheduleCreated.status}`);

  const reportSearch = await get(`/reports?q=${encodeURIComponent(marker)}`, "teacher");
  const reportNoMatch = await get(`/reports?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("schedule search finds the schedule and hides a non-match", reportSearch.status === 200 && reportSearch.text.includes(marker) && !reportNoMatch.text.includes(marker), String(reportSearch.status));
  const editSchedule = findForm(reportSearch.text, ["schedule_id", "report_type", "frequency", "note"], "Save changes");
  check("owner sees the schedule edit form", !!editSchedule);
  const edited = await post("/reports", "teacher", editSchedule, { schedule_id: schedule.id, report_type: "grades", frequency: "monthly", note: `${marker} monthly grades` });
  const editedMeta = JSON.parse((await one("SELECT meta, body FROM records WHERE id = $1", schedule.id))?.meta || "{}");
  check("schedule edit persists type, frequency and note", [302, 303, 307].includes(edited.status) && editedMeta.report_type === "grades" && editedMeta.frequency === "monthly" && editedMeta.note === `${marker} monthly grades`, `${edited.status}`);
  check("schedule edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'report.schedule.update' AND target = $1", schedule.id)));

  const scheduleCsv = await get("/api/reports/schedules/export", "teacher");
  check("schedule CSV is private and scoped", scheduleCsv.status === 200 && scheduleCsv.headers.get("cache-control")?.includes("no-store") && scheduleCsv.text.includes(`${marker} monthly grades`), String(scheduleCsv.status));
  const otherCsv = await get("/api/reports/schedules/export", "other");
  const anonymousCsv = await fetch(`${BASE}/api/reports/schedules/export`, { redirect: "manual" });
  check("another school gets no Northfield schedules and signed-out is denied", otherCsv.status === 200 && !otherCsv.text.includes(marker) && anonymousCsv.status === 401, `${otherCsv.status}/${anonymousCsv.status}`);

  // District search and aggregate export.
  const districtPage = await get("/districts", "district");
  check("district administrator opens the district", districtPage.status === 200 && districtPage.text.includes("Northfield Academy"), String(districtPage.status));
  const districtMatch = await get("/districts?q=Northfield", "district");
  const districtMiss = await get("/districts?q=NoSuchSchool", "district");
  check("district search finds Northfield and hides a non-match", districtMatch.status === 200 && districtMatch.text.includes("Northfield Academy") && !districtMiss.text.includes("<strong>Northfield Academy</strong>"), `${districtMatch.status}/${districtMiss.status}`);
  const districtCsv = await get("/api/districts/export", "district");
  check("district CSV exports aggregate school rows", districtCsv.status === 200 && districtCsv.headers.get("cache-control")?.includes("no-store") && districtCsv.text.includes("Northfield Academy") && districtCsv.text.includes("Students"), String(districtCsv.status));
  const teacherDistrictCsv = await get("/api/districts/export", "teacher");
  const anonymousDistrict = await fetch(`${BASE}/api/districts/export`, { redirect: "manual" });
  check("teacher and signed-out district exports are denied", teacherDistrictCsv.status === 403 && anonymousDistrict.status === 401, `${teacherDistrictCsv.status}/${anonymousDistrict.status}`);
} catch (error) {
  failed++;
  console.error("Analytics/report/district audit crashed:", error);
} finally {
  await pool.query("DELETE FROM records WHERE app = 'analytics_view' AND title = $1", [viewTitle]);
  if (scheduleIds.length) await pool.query("DELETE FROM records WHERE app = 'report_schedule' AND id = ANY($1)", [scheduleIds]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND (target = $2 OR target = ANY($3))", [started, viewId, scheduleIds]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAnalytics/report/district suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
