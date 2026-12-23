/**
 * Video Meetings wave 13 audit: real forms, real records, audit, notifications,
 * CSV scope and role/school denial. Run against local dev or a preview deploy:
 * SMOKE_BASE=https://... node --env-file=.env.local scripts/meetings-wave13-test.mjs
 */
import pg from "pg";
import { WAVE13_EVIDENCE } from "./wave13-evidence.mjs";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
const tagged = new Set();
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `W13 Meet ${suffix}`;

function check(name, ok, detail = "") {
  const tag = name.match(/^\[(SK-\d{4})\]/);
  if (tag) tagged.add(tag[1]);
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}

const tokens = {
  teacher: `w13m-teacher-${suffix}`,
  teacher3: `w13m-teacher3-${suffix}`,
  other: `w13m-other-${suffix}`,
  student: `w13m-student-${suffix}`,
  admin: `w13m-admin-${suffix}`,
  parent: `w13m-parent-${suffix}`,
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
      if (name && inputs[name] === undefined) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, label, required = []) {
  return parseForms(html).find((form) =>
    form.html.includes(label) && required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) for (const item of value) fd.append(key, String(item));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const TOPICS = [
  ["scheduling", "Meeting Scheduling", ["Edit", "View", "Search", "Organize", "Notify", "Review"], false],
  ["virtual", "Virtual Classrooms", ["Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"], true],
  ["participant", "Participant Controls", ["Share"], true],
  ["av", "Audio And Video Settings", ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"], true],
  ["screen", "Screen Sharing", ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"], true],
  ["captions", "Captions And Accessibility", ["Create", "Edit", "View", "Search", "Organize", "Share", "Notify", "Review", "History", "Report"], true],
  ["breakout", "Breakout Spaces", ["View", "Share"], true],
  ["chat", "Meeting Chat", ["Share"], true],
];

const createdIds = [];
let teacher, teacher3, other, student, admin, parent;
const idFor = new Map();
let registryPlanned = [];

try {
  teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  parent = await one("SELECT id, school_id FROM users WHERE id = 'u-parent'");
  admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin'");
  if (!teacher || !teacher3 || !other || !student || !admin) throw new Error("Meeting fixtures are missing.");

  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.student, student.id], [tokens.admin, admin.id], [tokens.parent, parent?.id || student.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  const reg = await all("SELECT id, title, topic, verb FROM registry WHERE category = 'Video Meetings' AND id = ANY($1)", Object.keys(WAVE13_EVIDENCE));
  registryPlanned = reg.map((row) => row.id);
  for (const row of reg) idFor.set(`${row.topic}|${row.verb}`, { id: row.id, title: row.title });

  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1", [`%${marker}%`]);

  const studentPage = await get("/meetings/workspace?topic=scheduling", "student");
  check("student is blocked from the meeting workspace", studentPage.status === 307 && studentPage.location === "/dashboard", `${studentPage.status} ${studentPage.location}`);

  for (const [key, label, verbs, needsShare] of TOPICS) {
    const page = await get(`/meetings/workspace?topic=${key}`, "teacher");
    check(`${label} workspace opens`, page.status === 200 && page.text.includes("Meeting workspace"), String(page.status));
    const createForm = findForm(page.text, "Create record", ["topic", "title", "body"]);
    check(`${label} create form has real fields`, !!createForm);

    const title = `${marker} ${label} plan`;
    const created = await post(`/meetings/workspace?topic=${key}`, "teacher", createForm, {
      title, subtitle: `Room ${suffix}`, body: `${marker} notes for ${label}`,
      scheduled_for: "2026-12-20T10:00", duration_min: 45, provider_state: "in-app room only",
    });
    const row = await one("SELECT * FROM records WHERE title = $1 AND school_id = $2", title, teacher.school_id);
    const rowMeta = JSON.parse(row?.meta || "{}");
    check(`${label} record is persisted`, !!row && row.school_id === teacher.school_id && rowMeta.created_by === teacher.id);
    if (row) createdIds.push(row.id);
    const idTag = idFor.get(`${label}|Create`);
    if (idTag && row) check(`[${idTag.id}] ${idTag.title}`, created.status === 303 && !!row && rowMeta.created_by === teacher.id);

    const detailPath = `/meetings/workspace?topic=${key}&record=${row?.id || ""}`;
    const detail = await get(detailPath, "teacher");
    const viewOk = detail.status === 200 && detail.text.includes(title) && detail.text.includes(`${marker} notes for ${label}`);
    const viewTag = idFor.get(`${label}|View`);
    if (viewTag) check(`[${viewTag.id}] ${viewTag.title}`, viewOk);
    else check(`${label} detail view renders`, viewOk);

    const editForm = findForm(detail.text, "Save changes", ["record_id", "title", "body"]);
    const editedTitle = `${title} v2`;
    const edited = await post(detailPath, "teacher", editForm, { title: editedTitle, body: `${marker} revised notes` });
    const afterEdit = await one("SELECT * FROM records WHERE id = $1", row?.id || "");
    const editOk = edited.status === 303 && afterEdit?.title === editedTitle && String(afterEdit?.body).includes("revised notes");
    const editTag = idFor.get(`${label}|Edit`);
    if (editTag) check(`[${editTag.id}] ${editTag.title}`, editOk);
    else check(`${label} edit persists`, editOk);

    const found = await get(`/meetings/workspace?topic=${key}&q=${encodeURIComponent(editedTitle)}`, "teacher");
    const missed = await get(`/meetings/workspace?topic=${key}&q=zzz-nomatch-${suffix}`, "teacher");
    const searchOk = found.text.includes(editedTitle) && missed.text.includes("No record matches this search");
    const searchTag = idFor.get(`${label}|Search`);
    if (searchTag) check(`[${searchTag.id}] ${searchTag.title}`, searchOk);
    else check(`${label} search filters the list`, searchOk);

    const detail2 = await get(detailPath, "teacher");
    const organizeForm = findForm(detail2.text, "Organize", ["record_id", "labels"]);
    await post(detailPath, "teacher", organizeForm, { pinned: "on", labels: "policy, review" });
    const afterOrganize = await one("SELECT * FROM records WHERE id = $1", row?.id || "");
    const orgMeta = JSON.parse(afterOrganize?.meta || "{}");
    const organizeOk = afterOrganize?.meta && orgMeta.pinned === true && (orgMeta.labels || []).includes("policy");
    const organizeTag = idFor.get(`${label}|Organize`);
    if (organizeTag) check(`[${organizeTag.id}] ${organizeTag.title}`, organizeOk);
    else check(`${label} organize saves pin and labels`, organizeOk);

    const shareForm = findForm(detail2.text, "Share with staff", ["record_id", "share_ids"]);
    const shared = await post(detailPath, "teacher", shareForm, { share_ids: [teacher3.id] });
    const afterShare = await one("SELECT * FROM records WHERE id = $1", row?.id || "");
    const shareMeta = JSON.parse(afterShare?.meta || "{}");
    const shareOk = shared.status === 303 && (shareMeta.shared_with || []).includes(teacher3.id);
    const shareTag = idFor.get(`${label}|Share`);
    if (shareTag) check(`[${shareTag.id}] ${shareTag.title}`, shareOk);

    const forgedShare = await post(detailPath, "other", shareForm, { share_ids: [other.id] });
    const afterForged = await one("SELECT * FROM records WHERE id = $1", row?.id || "");
    check(`${label} other school cannot rewrite the share list`, forgedShare.status === 303 && !JSON.parse(afterForged?.meta || "{}").shared_with?.includes(other.id));

    if (needsShare || idFor.get(`${label}|Notify`)) {
      const notifyForm = findForm(detail2.text, "Notify", ["record_id", "message"]);
      const notified = await post(detailPath, "teacher", notifyForm, { message: `${marker} please read` });
      const notice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title LIKE $2 ORDER BY created_at DESC LIMIT 1", teacher3.id, `Meeting update: ${editedTitle}%`);
      const notifyOk = notified.status === 303 && !!notice && String(notice.body).includes(marker);
      const notifyTag = idFor.get(`${label}|Notify`);
      if (notifyTag) check(`[${notifyTag.id}] ${notifyTag.title}`, notifyOk);
    }

    const adminDetail = await get(detailPath, "admin");
    const reviewForm = findForm(adminDetail.text, "Review", ["record_id", "decision", "note"]);
    const teacherReview = await post(detailPath, "teacher", reviewForm, { decision: "approved", note: `${marker} self review` });
    const beforeReview = await one("SELECT meta FROM records WHERE id = $1", row?.id || "");
    check(`${label} teacher cannot review`, teacherReview.status !== 500 && !JSON.parse(beforeReview?.meta || "{}").review, String(teacherReview.status));
    if (reviewForm) {
      const reviewed = await post(detailPath, "admin", reviewForm, { decision: "approved", note: `${marker} checked` });
      const afterReview = await one("SELECT * FROM records WHERE id = $1", row?.id || "");
      const reviewMeta = JSON.parse(afterReview?.meta || "{}");
      const reviewOk = [302, 303, 307].includes(reviewed.status) && reviewMeta.review?.status === "approved" && String(reviewMeta.review?.note).includes(marker);
      const reviewTag = idFor.get(`${label}|Review`);
      if (reviewTag) check(`[${reviewTag.id}] ${reviewTag.title}`, reviewOk);
    }

    const forgedEdit = await post(detailPath, "other", editForm, { title: `${title} HIJACK`, body: "hijack" });
    const afterForgedEdit = await one("SELECT title FROM records WHERE id = $1", row?.id || "");
    check(`${label} other school cannot edit`, forgedEdit.status === 303 && afterForgedEdit?.title === editedTitle, String(afterForgedEdit?.title));

    const histPath = `/meetings/workspace?topic=${key}&record=${row?.id || ""}`;
    const histPage = await get(histPath, "admin");
    const histOk = histPage.text.includes(`meeting.${key}.update`) && histPage.text.includes(`meeting.${key}.organize`);
    const histTag = idFor.get(`${label}|History`);
    if (histTag) check(`[${histTag.id}] ${histTag.title}`, histOk);

    const csv = await fetch(`${BASE}/api/meetings/workspace/export?topic=${key}`, { headers: { Cookie: cookie("teacher") } });
    const csvText = await csv.text();
    const otherCsv = await fetch(`${BASE}/api/meetings/workspace/export?topic=${key}`, { headers: { Cookie: cookie("other") } });
    const otherCsvText = await otherCsv.text();
    const reportOk = csv.status === 200 && csvText.includes(editedTitle) && csvText.includes("shared_with") && !otherCsvText.includes(editedTitle);
    const reportTag = idFor.get(`${label}|Report`);
    if (reportTag) check(`[${reportTag.id}] ${reportTag.title}`, reportOk);

    const otherView = await get(detailPath, "other");
    check(`${label} other school cannot view`, otherView.status === 200 && !otherView.text.includes(editedTitle));
  }

  const studentCsv = await fetch(`${BASE}/api/meetings/workspace/export?topic=av`, { headers: { Cookie: cookie("student") } });
  check("student cannot export meeting records", studentCsv.status === 403, String(studentCsv.status));
  const parentPage = await get("/meetings/workspace?topic=virtual", "parent");
  check("parent is blocked from the meeting workspace", parentPage.status === 307, String(parentPage.status));

  const covered = [...tagged];
  const missing = registryPlanned.filter((id) => !covered.includes(id));
  check("every planned Video Meetings ID is covered", missing.length === 0, missing.join(","));
  check("no tagged ID is outside this category", covered.every((id) => registryPlanned.includes(id)) && covered.length === registryPlanned.length, `${covered.length}/${registryPlanned.length}`);
} catch (error) {
  failed++;
  console.log(`FAIL  suite error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  const cleanup = [...new Set(createdIds)];
  if (cleanup.length) {
    await pool.query("DELETE FROM notifications WHERE body LIKE $1 OR title LIKE $1", [`%${marker}%`]).catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [cleanup]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [cleanup]).catch(() => {});
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  await pool.end();
  console.log(`Meeting workspace wave 13: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}
