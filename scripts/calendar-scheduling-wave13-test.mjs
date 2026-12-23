/**
 * Scheduling and calendars wave 13 suite. Real forms, records, audit and CSV.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/calendar-scheduling-wave13-test.mjs
 */
import pg from "pg";
import { WAVE13_EVIDENCE } from "./wave13-evidence.mjs";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) { console.error("DATABASE_URL is not set."); process.exit(2); }
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W13 Sched ${suffix}`;
const tokens = { teacher: `w13s-t-${suffix}`, teacher3: `w13s-t3-${suffix}`, other: `w13s-o-${suffix}`, student: `w13s-s-${suffix}`, admin: `w13s-a-${suffix}`, parent: `w13s-p-${suffix}` };
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const PATH = "/calendar/scheduling";
const TOPIC_KEYS = ["personal", "class", "school", "academic", "events", "meetings", "deadlines", "timezone", "recurring", "sharing"];
const TOPIC_APP = {
  personal: "sched_personal", class: "sched_class", school: "sched_school", academic: "sched_academic",
  events: "sched_events", meetings: "sched_meetings", deadlines: "sched_deadlines", timezone: "sched_timezone",
  recurring: "sched_recurring", sharing: "sched_sharing",
};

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
      if (name && inputs[name] === undefined) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], label = "") {
  return parseForms(html).find((form) => required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) && (!label || form.html.includes(label)));
}
function findForRecord(html, recordId, label) {
  return parseForms(html).find((form) => form.html.includes(`value="${recordId}"`) && form.html.includes(label));
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const records = new Map();
const createdIds = [];
const started = new Date().toISOString();
let teacher, teacher3, other, student, admin, parent;

try {
  teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin'");
  parent = await one("SELECT id, school_id FROM users WHERE id = 'u-parent'");
  if (!teacher || !teacher3 || !other || !student || !admin || !parent) throw new Error("Scheduling fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id], [tokens.student, student.id], [tokens.admin, admin.id], [tokens.parent, parent.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM records WHERE title LIKE $1 AND app LIKE 'sched_%'", [`%${marker}%`]);

  // Setup: one real record per topic through the page form.
  for (const key of TOPIC_KEYS) {
    const actor = key === "school" || key === "academic" ? "admin" : "teacher";
    const page = await get(`${PATH}?topic=${key}`, actor);
    const form = findForm(page.text, ["topic", "title"], "Save scheduling record");
    check(`setup ${key} page and form`, page.status === 200 && !!form, `${page.status}`);
    const fields = {
      title: `${marker} ${key}`, notes: `Planning notes for ${key} ${suffix}`, date: "2026-12-20",
      start_time: "09:00", end_time: "10:00", timezone: "Europe/London", repeat: key === "recurring" ? "weekly" : "none",
      location: `Room ${key}`, audience: "private",
    };
    if (key === "class") fields.class_id = "c-bio";
    const res = await post(`${PATH}?topic=${key}`, actor, form, fields);
    const row = await one("SELECT * FROM records WHERE app = $1 AND title = $2 AND school_id = $3", TOPIC_APP[key], `${marker} ${key}`, teacher.school_id);
    check(`setup ${key} record persisted`, (res.status === 303 || res.status === 200) && !!row, `${res.status} ${row?.id || ""}`);
    if (row) { records.set(key, row); createdIds.push(row.id); }
  }

  const { rows: planned } = await pool.query("SELECT id, title, verb, topic FROM registry WHERE category = 'Scheduling and Calendars' AND id = ANY($1) ORDER BY id", [Object.keys(WAVE13_EVIDENCE)]);
  const topicKeyFor = (topic) => {
    const map = { "Personal Calendars": "personal", "Class Schedules": "class", "School Calendars": "school", "Academic Calendars": "academic", "Event Management": "events", "Meeting Coordination": "meetings", "Deadline Planning": "deadlines", "Time Zone Handling": "timezone", "Recurring Schedules": "recurring", "Calendar Sharing": "sharing" };
    return map[topic];
  };

  for (const feature of planned) {
    const key = topicKeyFor(feature.topic);
    const record = records.get(key);
    if (!record) { check(`[${feature.id}] ${feature.title}`, false, "missing topic record"); continue; }
    const actor = key === "school" || key === "academic" ? "admin" : "teacher";
    if (feature.verb === "Review") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, "admin");
      const form = findForRecord(page.text, record.id, "Save review");
      await post(`${PATH}?topic=${key}`, "admin", form, { review_status: "approved", review_note: `${marker} approved ${feature.id}` });
      const row = await one("SELECT meta, status FROM records WHERE id = $1", record.id);
      const meta = JSON.parse(row?.meta || "{}");
      check(`[${feature.id}] ${feature.title}`, meta.review?.status === "approved" && String(meta.review?.note || "").includes(feature.id), row?.status);
    } else if (feature.verb === "Edit") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, actor);
      const form = findForRecord(page.text, record.id, "Save edit");
      const title = `${marker} ${key} edited`;
      await post(`${PATH}?topic=${key}`, actor, form, {
        title, notes: `${marker} notes ${feature.id}`, date: "2026-12-21", start_time: "11:00", end_time: "12:00",
        timezone: "Europe/London", repeat: key === "recurring" ? "monthly" : "none", location: `Lab ${feature.id}`,
        ...(key === "class" ? { class_id: "c-bio" } : {}),
      });
      const row = await one("SELECT title, meta FROM records WHERE id = $1", record.id);
      const meta = JSON.parse(row?.meta || "{}");
      record.title = title;
      check(`[${feature.id}] ${feature.title}`, row?.title === title && meta.start_time === "11:00" && meta.location === `Lab ${feature.id}`, row?.title);
    } else if (feature.verb === "View") {
      const page = await get(`${PATH}?topic=${key}`, actor);
      check(`[${feature.id}] ${feature.title}`, page.status === 200 && page.text.includes(record.title) && page.text.includes("Scheduling workspace"), String(page.status));
    } else if (feature.verb === "Search") {
      const hit = await get(`${PATH}?topic=${key}&q=${encodeURIComponent(record.title)}`, actor);
      const miss = await get(`${PATH}?topic=${key}&q=nomatch-${suffix}-${feature.id}`, actor);
      check(`[${feature.id}] ${feature.title}`, hit.status === 200 && hit.text.includes(record.title) && !miss.text.includes(record.title), `${hit.status}`);
    } else if (feature.verb === "Organize") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, actor);
      const form = findForRecord(page.text, record.id, "Save organization");
      await post(`${PATH}?topic=${key}`, actor, form, { pinned: "on", labels: `${feature.id.toLowerCase()}, focus` });
      const row = await one("SELECT meta FROM records WHERE id = $1", record.id);
      const meta = JSON.parse(row?.meta || "{}");
      check(`[${feature.id}] ${feature.title}`, meta.pinned === true && Array.isArray(meta.labels) && meta.labels.includes(feature.id.toLowerCase()), JSON.stringify(meta.labels));
    } else if (feature.verb === "Share") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, actor);
      const form = findForRecord(page.text, record.id, "Share");
      await post(`${PATH}?topic=${key}`, actor, form, { staff_ids: teacher3.id });
      const row = await one("SELECT meta FROM records WHERE id = $1", record.id);
      const meta = JSON.parse(row?.meta || "{}");
      check(`[${feature.id}] ${feature.title}`, Array.isArray(meta.shared_with) && meta.shared_with.includes(teacher3.id), JSON.stringify(meta.shared_with));
    } else if (feature.verb === "Notify") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, actor);
      const form = findForRecord(page.text, record.id, "Send notification");
      const target = await one("SELECT title FROM records WHERE id = $1", record.id);
      await post(`${PATH}?topic=${key}`, actor, form, { audience: "shared" });
      const notice = await one("SELECT id, title, link FROM notifications WHERE user_id = $1 AND title = $2 AND created_at >= $3", teacher3.id, `Schedule: ${target.title}`, started);
      check(`[${feature.id}] ${feature.title}`, !!notice && String(notice.link || "").includes(record.id));
    } else if (feature.verb === "History") {
      const page = await get(`${PATH}?topic=${key}&record=${record.id}`, actor);
      const audit = await one("SELECT id FROM audit_logs WHERE target = $1 AND action LIKE 'calendar.sched.%' AND created_at >= $2", record.id, started);
      check(`[${feature.id}] ${feature.title}`, page.status === 200 && page.text.includes(record.id) && !!audit, `${page.status}`);
    } else if (feature.verb === "Report") {
      const res = await fetch(`${BASE}/api/calendar/scheduling/export?topic=${key}`, { headers: { Cookie: cookie(actor) } });
      const text = await res.text();
      const outsider = await fetch(`${BASE}/api/calendar/scheduling/export?topic=${key}`, { headers: { Cookie: cookie("other") } });
      const outside = await outsider.text();
      check(`[${feature.id}] ${feature.title}`, res.status === 200 && text.includes(record.id) && !outside.includes(record.id), `${res.status}/${outsider.status}`);
    } else {
      check(`[${feature.id}] ${feature.title}`, false, `unhandled verb ${feature.verb}`);
    }
  }

  const page = await get(`${PATH}?topic=class`, "teacher");
  const studentPage = await get(`${PATH}?topic=class`, "student");
  check("student cannot open the scheduling workspace", studentPage.status === 307 && studentPage.location === "/dashboard", `${studentPage.status}`);
  const outsiderPage = await get(`${PATH}?topic=class`, "other");
  check("another school does not see class schedules", outsiderPage.status === 200 && !outsiderPage.text.includes(recordTitle(records.get("class"))), String(outsiderPage.status));
  const studentCsv = await fetch(`${BASE}/api/calendar/scheduling/export?topic=personal`, { headers: { Cookie: cookie("student") } });
  check("student export is denied", studentCsv.status === 403, String(studentCsv.status));
  const classRecord = records.get("class");
  const forgedForm = findForRecord((await get(`${PATH}?topic=class`, "teacher")).text, classRecord.id, "Save edit");
  const before = (await one("SELECT title FROM records WHERE id = $1", classRecord.id))?.title;
  const forged = await post(`${PATH}?topic=class`, "teacher3", forgedForm, { title: `${marker} forged` });
  const after = (await one("SELECT title FROM records WHERE id = $1", classRecord.id))?.title;
  check("shared staff cannot edit another owner's schedule", before === after, `${forged.status} ${forged.location || ""}`);
  const invalidTz = await get(`${PATH}?topic=timezone&record=${records.get("timezone").id}`, "teacher");
  const tzForm = findForRecord(invalidTz.text, records.get("timezone").id, "Save edit");
  await post(`${PATH}?topic=timezone`, "teacher", tzForm, { title: "Bad time zone", timezone: "Not/AZone" });
  const tzRecord = await one("SELECT title, meta FROM records WHERE id = $1", records.get("timezone").id);
  check("invalid time zone is rejected", tzRecord.title !== "Bad time zone" && JSON.parse(tzRecord.meta).timezone === "Europe/London", tzRecord.title);
  check("page renders the scheduling credit", page.text.includes("Made By Anyel Gonzalez"));
} finally {
  if (createdIds.length) {
    await pool.query("DELETE FROM notifications WHERE link LIKE ANY($1)", [createdIds.map((id) => `%${id}%`)]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) OR (target = ANY($2) AND created_at >= $3)", [createdIds, TOPIC_KEYS.map((key) => TOPIC_APP[key]), started]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
  }
  await pool.query("DELETE FROM records WHERE title LIKE $1 AND app LIKE 'sched_%'", [`%${marker}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}

function recordTitle(row) { return row?.title || "__none__"; }

console.log(`\nScheduling and calendars suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
