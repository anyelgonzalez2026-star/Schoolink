/**
 * Localization preference audit: language, time zone, date/number format,
 * calendar system, week start and grading scale. Real form, scoped persistence.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/localization-test.mjs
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
const marker = `Localization Audit ${suffix}`;
const tokens = { teacher: `loc-teacher-${suffix}`, student: `loc-student-${suffix}` };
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
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let teacherBackup = null;
let studentBackup = null;
let teacherLocale = "en";
let studentLocale = "en";
const started = new Date().toISOString();
try {
  const teacher = await one("SELECT id, school_id, locale FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'");
  const student = await one("SELECT id, school_id, locale FROM users WHERE id = 'u-student' AND school_id = 's-northfield'");
  if (!teacher || !student) throw new Error("Localization fixtures are missing.");
  teacherLocale = teacher.locale;
  studentLocale = student.locale;
  teacherBackup = await one("SELECT * FROM records WHERE app = 'localization_pref' AND owner_id = $1 ORDER BY updated_at DESC LIMIT 1", teacher.id);
  studentBackup = await one("SELECT * FROM records WHERE app = 'localization_pref' AND owner_id = $1 ORDER BY updated_at DESC LIMIT 1", student.id);
  for (const [role, userId] of [["teacher", teacher.id], ["student", student.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [tokens[role], userId]);
  }

  const signedOut = await fetch(BASE + "/settings?tab=language", { redirect: "manual" });
  check("signed-out settings redirects to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.headers.get("location") || "").includes("/sign-in"));

  const page = await get("/settings?tab=language", "teacher");
  check("teacher opens Language and region", page.status === 200 && page.text.includes("Language and region"), String(page.status));
  const form = findForm(page.text, ["locale", "time_zone", "date_format", "number_format", "calendar_system", "first_day_of_week", "grade_scale"], "Save language and region");
  check("localization form has real fields", !!form, "missing form");

  const saved = await post("/settings?tab=language", "teacher", form, {
    locale: "fr",
    time_zone: "Europe/Paris",
    date_format: "DMY",
    number_format: "eu",
    calendar_system: "buddhist",
    first_day_of_week: "1",
    grade_scale: "percentage",
    notes: marker,
  });
  const row = await one("SELECT * FROM records WHERE app = 'localization_pref' AND owner_id = $1 ORDER BY updated_at DESC LIMIT 1", teacher.id);
  let meta = {};
  try { meta = JSON.parse(row?.meta || "{}"); } catch {}
  check("save persists locale and time zone", [302, 303, 307].includes(saved.status) && meta.locale === "fr" && meta.time_zone === "Europe/Paris" && meta.date_format === "DMY", `${saved.status} ${JSON.stringify(meta)}`);
  check("save persists calendar and grading choices", meta.calendar_system === "buddhist" && meta.first_day_of_week === 1 && meta.grade_scale === "percentage" && meta.number_format === "eu");
  const userRow = await one("SELECT locale FROM users WHERE id = $1", teacher.id);
  check("save updates the account interface language", userRow?.locale === "fr", userRow?.locale);

  const after = await get("/settings?tab=language", "teacher");
  check("saved region values render after saving", after.status === 200 && after.text.includes("Europe/Paris") && after.text.includes("Buddhist") && after.text.includes("Percentage") && after.text.includes("1.234,56"), String(after.status));
  const cleanAfter = after.text.replace(/<!-- -->/g, "");
  const dateExample = cleanAfter.match(/Date example<\/span><span>([^<]*)<\/span>/)?.[1] || "";
  check("date example follows the saved day-month-year order", /^\d{1,2}\s.+?\s\d{4}$/.test(dateExample), dateExample || "missing date example");
  const audit = await one("SELECT 1 FROM audit_logs WHERE action = 'localization.pref.save' AND actor_id = $1 AND created_at >= $2", teacher.id, started);
  check("save writes a localization audit entry", !!audit);

  const invalid = await post("/settings?tab=language", "teacher", form, {
    locale: "fr", time_zone: "Mars/Olympus", date_format: "DMY", number_format: "eu", calendar_system: "buddhist", first_day_of_week: "1", grade_scale: "percentage",
  });
  const afterInvalid = await one("SELECT meta FROM records WHERE id = $1", row.id);
  const invalidMeta = JSON.parse(afterInvalid?.meta || "{}");
  check("invalid time zone is rejected without changing the saved record", [302, 303, 307].includes(invalid.status) && (invalid.location || "").includes("error=") && invalidMeta.time_zone === "Europe/Paris", `${invalid.status} ${invalid.location || ""}`);

  const studentPage = await get("/settings?tab=language", "student");
  const studentForm = findForm(studentPage.text, ["locale", "time_zone", "date_format"], "Save language and region");
  const studentSaved = await post("/settings?tab=language", "student", studentForm, {
    locale: "es", time_zone: "America/Chicago", date_format: "MDY", number_format: "us", calendar_system: "gregorian", first_day_of_week: "0", grade_scale: "A-F",
  });
  const studentRow = await one("SELECT meta FROM records WHERE app = 'localization_pref' AND owner_id = $1 ORDER BY updated_at DESC LIMIT 1", student.id);
  const studentMeta = JSON.parse(studentRow?.meta || "{}");
  const teacherAfterStudent = await one("SELECT meta FROM records WHERE id = $1", row.id);
  const teacherMeta = JSON.parse(teacherAfterStudent?.meta || "{}");
  check("another user saves only their own preferences", [302, 303, 307].includes(studentSaved.status) && studentMeta.time_zone === "America/Chicago" && teacherMeta.time_zone === "Europe/Paris", `${studentSaved.status}`);
} catch (error) {
  failed++;
  console.error("Localization audit crashed:", error);
} finally {
  if (teacherBackup) {
    await pool.query("UPDATE records SET subtitle=$2, body=$3, status=$4, visibility=$5, meta=$6, updated_at=$7 WHERE id=$1", [teacherBackup.id, teacherBackup.subtitle, teacherBackup.body, teacherBackup.status, teacherBackup.visibility, teacherBackup.meta, teacherBackup.updated_at]);
  }
  if (studentBackup) {
    await pool.query("UPDATE records SET subtitle=$2, body=$3, status=$4, visibility=$5, meta=$6, updated_at=$7 WHERE id=$1", [studentBackup.id, studentBackup.subtitle, studentBackup.body, studentBackup.status, studentBackup.visibility, studentBackup.meta, studentBackup.updated_at]);
  }
  if (!teacherBackup) await pool.query("DELETE FROM records WHERE app = 'localization_pref' AND owner_id = 'u-teacher'");
  if (!studentBackup) await pool.query("DELETE FROM records WHERE app = 'localization_pref' AND owner_id = 'u-student'");
  await pool.query("UPDATE users SET locale = $1 WHERE id = 'u-teacher'", [teacherLocale]);
  await pool.query("UPDATE users SET locale = $1 WHERE id = 'u-student'", [studentLocale]);
  await pool.query("DELETE FROM audit_logs WHERE actor_id IN ('u-teacher','u-student') AND action = 'localization.pref.save' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nLocalization suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
