/**
 * Accessibility workspace audit. Uses real forms, private records and role checks.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/accessibility-test.mjs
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
const marker = `Accessibility Audit ${suffix}`;
const tokens = { teacher: `a11y-teacher-${suffix}`, student: `a11y-student-${suffix}`, student2: `a11y-student2-${suffix}`, parent: `a11y-parent-${suffix}` };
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
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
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
  return (await pool.query(sql, params)).rows[0];
}

let teacher;
let student;
let student2;
let parent;
let accommodationId = "";
const started = new Date().toISOString();
const backups = {};

try {
  teacher = await one("SELECT * FROM users WHERE id = $1", "u-teacher");
  student = await one("SELECT * FROM users WHERE id = $1", "u-student");
  student2 = await one("SELECT * FROM users WHERE id = $1", "u-student2");
  parent = await one("SELECT * FROM users WHERE id = $1", "u-parent");
  if (!teacher || !student || !student2 || !parent) throw new Error("Accessibility fixtures are missing.");
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.student, student.id], [tokens.student2, student2.id], [tokens.parent, parent.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [token, userId]);
  }
  for (const [key, app] of [["profile", "accessibility_profile"], ["language", "language_pref"], ["reading", "reading_plan"], ["focus", "focus_setting"]]) {
    backups[key] = await one("SELECT * FROM records WHERE app = $1 AND owner_id = $2 AND school_id = $3 ORDER BY updated_at DESC LIMIT 1", app, teacher.id, teacher.school_id);
  }

  const signedOut = await fetch(BASE + "/accessibility", { redirect: "manual" });
  check("signed-out accessibility page redirects to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.headers.get("location") || "").includes("/sign-in"));

  const page = await get("/accessibility", "teacher");
  check("accessibility page renders real controls", page.status === 200 && page.text.includes("Page landmark and label audit") && page.text.includes("Keyboard reference"));
  check("skip link and main landmark are present", page.text.includes('class="skip-link"') && page.text.includes('id="main-content"'));

  const profilePage = await get("/accessibility?tab=profile", "teacher");
  const profileForm = findForm(profilePage.text, ["text_size", "line_spacing", "locale", "notes"], "Save account profile");
  const profilePost = await post("/accessibility?tab=profile", "teacher", profileForm, {
    text_size: "130", line_spacing: "1.9", locale: "es", notes: `${marker} profile notes`,
    wide_font: "on", contrast: "on", reduced_motion: "on", focus_mode: "on", reading_ruler: "on",
    tts_preferred: "on", captions_preferred: "on",
  });
  const profileRecord = await one("SELECT id, meta FROM records WHERE app = 'accessibility_profile' AND owner_id = $1 AND school_id = $2 ORDER BY updated_at DESC LIMIT 1", teacher.id, teacher.school_id);
  const profileMeta = JSON.parse(profileRecord?.meta || "{}");
  const userAfterProfile = await one("SELECT text_size, locale, reduced_motion FROM users WHERE id = $1", teacher.id);
  check("profile saves display and reading preferences", [302, 303, 307].includes(profilePost.status) && profileMeta.text_size === 130 && profileMeta.line_spacing === 1.9 && profileMeta.contrast === true && profileMeta.reduced_motion === true && profileMeta.locale === "es", JSON.stringify(profileMeta));
  check("profile updates account accessibility fields", userAfterProfile?.text_size === 130 && userAfterProfile?.locale === "es" && userAfterProfile?.reduced_motion === 1, JSON.stringify(userAfterProfile));
  const profileAfter = await get("/accessibility?tab=profile", "teacher");
  check("saved profile renders after saving", profileAfter.text.includes('value="130"') && profileAfter.text.includes(`${marker} profile notes`));

  const languagePage = await get("/accessibility?tab=language", "teacher");
  const languageForm = findForm(languagePage.text, ["locale", "reading_language", "notes"], "Save language preference");
  const languagePost = await post("/accessibility?tab=language", "teacher", languageForm, {
    locale: "fr", reading_language: "es", notes: `${marker} language`, translation_support: "on", captions_requested: "on", plain_language: "on",
  });
  const languageRecord = await one("SELECT id, meta FROM records WHERE app = 'language_pref' AND owner_id = $1 AND school_id = $2 ORDER BY updated_at DESC LIMIT 1", teacher.id, teacher.school_id);
  const languageMeta = JSON.parse(languageRecord?.meta || "{}");
  check("language preference saves locale and reading language", [302, 303, 307].includes(languagePost.status) && languageMeta.locale === "fr" && languageMeta.readingLanguage === "es" && languageMeta.captionsRequested === true, JSON.stringify(languageMeta));

  const readingForm = findForm(languagePage.text, ["daily_minutes", "format", "goal", "notes"], "Save reading plan");
  const readingPost = await post("/accessibility?tab=language", "teacher", readingForm, {
    daily_minutes: "30", format: "audio", goal: `${marker} reading goal`, notes: `${marker} reading notes`, active: "on",
  });
  const readingRecord = await one("SELECT id, meta FROM records WHERE app = 'reading_plan' AND owner_id = $1 AND school_id = $2 ORDER BY updated_at DESC LIMIT 1", teacher.id, teacher.school_id);
  const readingMeta = JSON.parse(readingRecord?.meta || "{}");
  check("reading plan saves minutes and format", [302, 303, 307].includes(readingPost.status) && readingMeta.dailyMinutes === 30 && readingMeta.format === "audio" && readingMeta.active === true, JSON.stringify(readingMeta));

  const focusPage = await get("/accessibility?tab=focus", "teacher");
  const focusForm = findForm(focusPage.text, ["focus_minutes", "break_minutes", "notes"], "Save focus settings");
  const focusPost = await post("/accessibility?tab=focus", "teacher", focusForm, {
    focus_minutes: "40", break_minutes: "10", notes: `${marker} focus`, quiet_notifications: "on", hide_sidebar: "on",
  });
  const focusRecord = await one("SELECT id, meta FROM records WHERE app = 'focus_setting' AND owner_id = $1 AND school_id = $2 ORDER BY updated_at DESC LIMIT 1", teacher.id, teacher.school_id);
  const focusMeta = JSON.parse(focusRecord?.meta || "{}");
  check("focus settings save lengths and options", [302, 303, 307].includes(focusPost.status) && focusMeta.focusMinutes === 40 && focusMeta.breakMinutes === 10 && focusMeta.hideSidebar === true, JSON.stringify(focusMeta));

  const accommodationPage = await get("/accessibility?tab=accommodations", "teacher");
  const accommodationForm = findForm(accommodationPage.text, ["student_id", "type", "details", "status"], "Save accommodation");
  check("authorized teacher sees the accommodation form", accommodationPage.status === 200 && !!accommodationForm && accommodationPage.text.includes("Add an accommodation"));
  const accommodationPost = await post("/accessibility?tab=accommodations", "teacher", accommodationForm, {
    student_id: student.id, type: "extended_time", extra_minutes: "20", details: `${marker} extra time`,
    start_date: new Date().toISOString().slice(0, 10), end_date: "", status: "active", quiz_id: "",
  });
  const accommodation = await one("SELECT id, status, meta, body FROM records WHERE app = 'accommodation' AND body = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1", `${marker} extra time`, teacher.school_id);
  accommodationId = accommodation?.id || "";
  const accommodationMeta = JSON.parse(accommodation?.meta || "{}");
  const accommodationAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'accessibility.accommodation.save' AND target = $1", accommodationId);
  check("accommodation saves for the authorized student", [302, 303, 307].includes(accommodationPost.status) && accommodation?.status === "active" && accommodationMeta.student_id === student.id && accommodationMeta.extra_minutes === 20 && !!accommodationAudit, JSON.stringify(accommodationMeta));
  const studentNotice = await one("SELECT 1 FROM notifications WHERE user_id = $1 AND title = 'Your support plan was updated' AND created_at >= $2", student.id, started);
  check("accommodation notifies the student", !!studentNotice);

  const studentPage = await get("/accessibility?tab=accommodations", "student");
  check("student sees own accommodation", studentPage.status === 200 && studentPage.text.includes(`${marker} extra time`) && studentPage.text.includes("I have read this support"));
  const student2Page = await get("/accessibility?tab=accommodations", "student2");
  check("other student cannot see the accommodation", student2Page.status === 200 && !student2Page.text.includes(`${marker} extra time`));

  const parentPage = await get("/accessibility?tab=accommodations", "parent");
  const ackForm = findForm(parentPage.text, ["accommodation_id"], "I have read this support");
  check("verified parent sees the accommodation and acknowledgement", parentPage.status === 200 && parentPage.text.includes(`${marker} extra time`) && !!ackForm);
  const ackPost = await post("/accessibility?tab=accommodations", "parent", ackForm, { accommodation_id: accommodationId, return_to: "accessibility" });
  const ack = await one("SELECT 1 FROM record_responses WHERE record_id = $1 AND user_id = $2", accommodationId, parent.id);
  check("parent acknowledgement persists", [302, 303, 307].includes(ackPost.status) && !!ack);

  const statusPage = await get("/accessibility?tab=accommodations", "teacher");
  const statusForm = parseForms(statusPage.text).find((form) => form.inputs.accommodation_id === accommodationId && form.html.includes("Update"));
  const statusPost = await post("/accessibility?tab=accommodations", "teacher", statusForm, { accommodation_id: accommodationId, status: "ended" });
  const ended = await one("SELECT status FROM records WHERE id = $1", accommodationId);
  check("authorized staff can end an accommodation", [302, 303, 307].includes(statusPost.status) && ended?.status === "ended");

  const countBefore = Number((await one("SELECT COUNT(*)::int AS n FROM records WHERE app = 'accommodation' AND body = $1", `${marker} forbidden`)).n);
  const forbidden = await post("/accessibility?tab=accommodations", "student", accommodationForm, {
    student_id: student.id, type: "extended_time", extra_minutes: "10", details: `${marker} forbidden`, start_date: "2026-12-12", status: "active", quiz_id: "",
  });
  const countAfter = Number((await one("SELECT COUNT(*)::int AS n FROM records WHERE app = 'accommodation' AND body = $1", `${marker} forbidden`)).n);
  check("student cannot create an accommodation", [302, 303, 307, 500].includes(forbidden.status) && countAfter === countBefore, `${forbidden.status}`);

  const focusAfter = await get("/accessibility?tab=focus", "teacher");
  check("accessibility changes appear in staff audit history", focusAfter.text.includes("accessibility.profile.save") || focusAfter.text.includes("accessibility.accommodation.save"));
} catch (error) {
  failed++;
  console.error("Accessibility audit crashed:", error);
} finally {
  if (accommodationId) {
    await pool.query("DELETE FROM record_responses WHERE record_id = $1", [accommodationId]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [accommodationId]);
    await pool.query("DELETE FROM records WHERE id = $1", [accommodationId]);
  }
  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND title = 'Your support plan was updated' AND created_at >= $2", [student?.id || "", started]);
  for (const [key, app] of [["profile", "accessibility_profile"], ["language", "language_pref"], ["reading", "reading_plan"], ["focus", "focus_setting"]]) {
    const before = backups[key];
    if (before) {
      await pool.query(
        "UPDATE records SET title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, updated_at=$8 WHERE id=$1",
        [before.id, before.title, before.subtitle, before.body, before.status, before.visibility, before.meta, before.updated_at]
      );
    } else if (teacher) {
      await pool.query("DELETE FROM records WHERE app=$1 AND owner_id=$2 AND school_id=$3", [app, teacher.id, teacher.school_id]);
    }
  }
  if (teacher) {
    await pool.query("UPDATE users SET text_size=$2, locale=$3, reduced_motion=$4 WHERE id=$1", [teacher.id, teacher.text_size, teacher.locale, teacher.reduced_motion]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nAccessibility suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
