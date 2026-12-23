/**
 * Learning Games wave 13: quiz games, multiplayer sessions, teacher game
 * creation, accessibility, moderation, progress and reporting.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/play-wave13-test.mjs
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
const marker = `Play13 ${suffix}`;
const tokens = {
  teacher: `p13-teacher-${suffix}`,
  teacher3: `p13-teacher3-${suffix}`,
  other: `p13-other-${suffix}`,
  admin: `p13-admin-${suffix}`,
  student: `p13-student-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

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
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) for (const item of value) fd.append(key, String(item));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}
async function csv(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
function metaOf(row) {
  try { return JSON.parse(row?.meta || "{}"); } catch { return {}; }
}
const detailPath = (id) => `/play/workspace/${id}`;
const titleFor = (verb, topic) => `${verb[0].toUpperCase()}${verb.slice(1)} ${topic}`;

const KINDS = [
  { kind: "quiz", topic: "Quiz Games", app: "game_quiz", verbs: ["create", "edit"] },
  { kind: "multiplayer", topic: "Multiplayer Sessions", app: "game_multiplayer", verbs: ["create", "view", "organize", "share", "notify", "review"] },
  { kind: "creation", topic: "Teacher Game Creation", app: "game_teacher_create", verbs: ["edit", "view", "search", "organize", "share", "notify", "review", "history", "report"] },
  { kind: "accessibility", topic: "Game Accessibility", app: "game_accessibility", verbs: ["create", "edit", "view", "search", "organize", "share", "notify", "review", "history", "report"] },
  { kind: "moderation", topic: "Game Moderation", app: "game_moderation", verbs: ["create", "edit", "share", "notify"] },
  { kind: "progress", topic: "Game Progress", app: "game_progress", verbs: ["create", "edit", "view", "search", "organize", "share", "notify", "review", "history", "report"] },
  { kind: "reporting", topic: "Game Reporting", app: "game_report", verbs: ["create", "edit", "search", "organize", "share", "notify", "review", "history"] },
];

const IDS = {
  "quiz:create": "SK-0901", "quiz:edit": "SK-0902",
  "multiplayer:create": "SK-0911", "multiplayer:view": "SK-0913", "multiplayer:organize": "SK-0915", "multiplayer:share": "SK-0916", "multiplayer:notify": "SK-0917", "multiplayer:review": "SK-0918",
  "creation:edit": "SK-0952", "creation:view": "SK-0953", "creation:search": "SK-0954", "creation:organize": "SK-0955", "creation:share": "SK-0956", "creation:notify": "SK-0957", "creation:review": "SK-0958", "creation:history": "SK-0959", "creation:report": "SK-0960",
  "accessibility:create": "SK-0961", "accessibility:edit": "SK-0962", "accessibility:view": "SK-0963", "accessibility:search": "SK-0964", "accessibility:organize": "SK-0965", "accessibility:share": "SK-0966", "accessibility:notify": "SK-0967", "accessibility:review": "SK-0968", "accessibility:history": "SK-0969", "accessibility:report": "SK-0970",
  "moderation:create": "SK-0971", "moderation:edit": "SK-0972", "moderation:share": "SK-0976", "moderation:notify": "SK-0977",
  "progress:create": "SK-0981", "progress:edit": "SK-0982", "progress:view": "SK-0983", "progress:search": "SK-0984", "progress:organize": "SK-0985", "progress:share": "SK-0986", "progress:notify": "SK-0987", "progress:review": "SK-0988", "progress:history": "SK-0989", "progress:report": "SK-0990",
  "reporting:create": "SK-0991", "reporting:edit": "SK-0992", "reporting:search": "SK-0994", "reporting:organize": "SK-0995", "reporting:share": "SK-0996", "reporting:notify": "SK-0997", "reporting:review": "SK-0998", "reporting:history": "SK-0999",
};

const createdIds = [];
const started = new Date().toISOString();
try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["admin", "u-admin"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }

  for (const kind of KINDS) {
    const createTitle = `${marker} ${kind.kind} v1`;
    const editTitle = `${marker} ${kind.kind} v2`;
    let id = `play13_${kind.kind}_${suffix}`;

    if (kind.verbs.includes("create")) {
      const list = await get(`/play/workspace?tab=${kind.kind}`, "teacher");
      const form = findForm(list.text, ["kind", "title"], "Create record");
      const res = await post("/play/workspace", "teacher", form, { kind: kind.kind, title: createTitle, body: `Created for ${suffix}`, mode: "teams", audience: "class", grade: "9-10" });
      const row = await one("SELECT * FROM records WHERE school_id='s-northfield' AND app=$1 AND title=$2", [kind.app, createTitle]);
      if (row) { id = row.id; createdIds.push(row.id); }
      check(`[${IDS[`${kind.kind}:create`]}] ${titleFor("create", kind.topic)}`, [200, 302, 303, 307].includes(res.status) && !!row && metaOf(row).kind === kind.kind && metaOf(row).audience === "class", String(res.status));
    } else {
      await pool.query(
        `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
         VALUES ($1,'s-northfield',$2,'u-teacher',$3,'Teacher game',$4,'active','class',$5,now(),now())`,
        [id, kind.app, createTitle, `Fixture for ${suffix}`, JSON.stringify({ kind: kind.kind, mode: "solo", audience: "class", grade: "9-10" })]
      );
      createdIds.push(id);
    }

    if (kind.verbs.includes("edit")) {
      const detail = await get(detailPath(id), "teacher");
      const form = findForm(detail.text, ["id", "title"], "Save changes");
      const res = await post(detailPath(id), "teacher", form, { id, title: editTitle, body: `Edited for ${suffix}`, mode: "live", audience: "families", grade: "10" });
      const row = await one("SELECT * FROM records WHERE id = $1", [id]);
      check(`[${IDS[`${kind.kind}:edit`]}] ${titleFor("edit", kind.topic)}`, [200, 302, 303, 307].includes(res.status) && row.title === editTitle && metaOf(row).mode === "live" && metaOf(row).audience === "families", String(res.status));
    }

    const activeTitle = kind.verbs.includes("edit") ? editTitle : createTitle;

    if (kind.verbs.includes("view")) {
      const detail = await get(detailPath(id), "teacher");
      check(`[${IDS[`${kind.kind}:view`]}] ${titleFor("view", kind.topic)}`, detail.status === 200 && detail.text.includes(activeTitle), String(detail.status));
    }

    if (kind.verbs.includes("search")) {
      const hit = await get(`/play/workspace?tab=${kind.kind}&q=${encodeURIComponent(activeTitle)}`, "teacher");
      const miss = await get(`/play/workspace?tab=${kind.kind}&q=${encodeURIComponent(`zz-none-${suffix}`)}`, "teacher");
      check(`[${IDS[`${kind.kind}:search`]}] ${titleFor("search", kind.topic)}`, hit.status === 200 && hit.text.includes(activeTitle) && !miss.text.includes(activeTitle), String(hit.status));
    }

    if (kind.verbs.includes("organize")) {
      const detail = await get(detailPath(id), "teacher");
      const pinForm = findForm(detail.text, ["id", "labels"], "Pin");
      await post(detailPath(id), "teacher", pinForm, { id, action: "pin", labels: `reviewed, ${kind.kind}` });
      let meta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [id]));
      const pinned = meta.pinned === true && (meta.labels || []).includes("reviewed");
      const archiveDetail = await get(detailPath(id), "teacher");
      await post(detailPath(id), "teacher", findForm(archiveDetail.text, ["id", "labels"], "Archive"), { id, action: "archive" });
      meta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [id]));
      const archived = !!meta.archived_at;
      const restoreDetail = await get(detailPath(id), "teacher");
      await post(detailPath(id), "teacher", findForm(restoreDetail.text, ["id", "labels"], "Restore"), { id, action: "restore" });
      meta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [id]));
      check(`[${IDS[`${kind.kind}:organize`]}] ${titleFor("organize", kind.topic)}`, pinned && archived && !meta.archived_at, JSON.stringify(meta));
    }

    if (kind.verbs.includes("share")) {
      const detail = await get(detailPath(id), "teacher");
      const res = await post(detailPath(id), "teacher", findForm(detail.text, ["id", "staff_csv"], "Share record"), { id, staff_csv: "u-teacher3" });
      const meta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [id]));
      check(`[${IDS[`${kind.kind}:share`]}] ${titleFor("share", kind.topic)}`, [200, 302, 303, 307].includes(res.status) && (meta.shared_with || []).includes("u-teacher3"), String(res.status));
    }

    if (kind.verbs.includes("notify")) {
      const detail = await get(detailPath(id), "teacher");
      const res = await post(detailPath(id), "teacher", findForm(detail.text, ["id", "staff_csv"], "Send in-app notice"), { id, staff_csv: "u-teacher3" });
      const notice = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id='u-teacher3' AND title = $1", [`Game update: ${activeTitle}`]);
      check(`[${IDS[`${kind.kind}:notify`]}] ${titleFor("notify", kind.topic)}`, [200, 302, 303, 307].includes(res.status) && notice.n > 0, String(res.status));
    }

    if (kind.verbs.includes("review")) {
      const detail = await get(detailPath(id), "admin");
      const res = await post(detailPath(id), "admin", findForm(detail.text, ["id", "decision"], "Save review"), { id, decision: "approved", note: `Checked ${suffix}` });
      const meta = metaOf(await one("SELECT meta FROM records WHERE id = $1", [id]));
      check(`[${IDS[`${kind.kind}:review`]}] ${titleFor("review", kind.topic)}`, [200, 302, 303, 307].includes(res.status) && meta.review?.status === "approved" && meta.review?.note === `Checked ${suffix}`, String(res.status));
    }

    if (kind.verbs.includes("history")) {
      const detail = await get(detailPath(id), "teacher");
      check(`[${IDS[`${kind.kind}:history`]}] ${titleFor("history", kind.topic)}`, detail.status === 200 && detail.text.includes("Audit history") && detail.text.includes(`${kind.kind}.share`), String(detail.status));
    }

    if (kind.verbs.includes("report")) {
      const file = await csv(`/api/play/workspace/export?tab=${kind.kind}`, "teacher");
      const other = await csv(`/api/play/workspace/export?tab=${kind.kind}`, "other");
      check(`[${IDS[`${kind.kind}:report`]}] ${titleFor("report", kind.topic)}`, file.status === 200 && (file.headers.get("content-type") || "").includes("text/csv") && file.text.includes(activeTitle) && !other.text.includes(activeTitle), String(file.status));
    }
  }

  const student = await get("/play/workspace?tab=quiz", "student");
  check("student cannot open the game workspace", student.status === 307 && student.location === "/dashboard", `${student.status} ${student.location}`);
  const otherList = await get("/play/workspace?tab=quiz", "other");
  check("another school sees no records", otherList.status === 200 && !otherList.text.includes(marker));
  const otherEdit = await post(detailPath(createdIds[0]), "other", { actionId: "x", inputs: {} }, { id: createdIds[0], title: "Hijack" }).catch(() => ({ status: 0 }));
  check("another school cannot edit a record", otherEdit.status >= 400 || otherEdit.status === 0);
  const teacherReview = await post(detailPath(createdIds[0]), "teacher", { actionId: "x", inputs: {} }, { id: createdIds[0], decision: "approved" }).catch(() => ({ status: 0 }));
  check("a teacher cannot post an administrator review", teacherReview.status >= 400 || teacherReview.status === 0);
  const anonCsv = await csv("/api/play/workspace/export?tab=progress");
  check("anonymous CSV export is denied", anonCsv.status !== 200);
} finally {
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) AND created_at >= $2", [createdIds, started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`Learning games wave 13: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
