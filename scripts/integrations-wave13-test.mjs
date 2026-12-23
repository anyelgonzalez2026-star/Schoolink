/**
 * Integrations wave 13 audit: real connector records, scopes, shares, reviews,
 * history, CSV export and role/school denial.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/integrations-wave13-test.mjs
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
const marker = `W13 Int ${suffix}`;
const tokens = {
  admin: `w13i-admin-${suffix}`,
  teacher: `w13i-teacher-${suffix}`,
  teacher3: `w13i-teacher3-${suffix}`,
  other: `w13i-other-${suffix}`,
  student: `w13i-student-${suffix}`,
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
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) { for (const item of value) fd.append(key, String(item)); }
    else fd.append(key, String(value));
  }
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

const TOPICS = [
  { key: "google", title: "Google Integrations", create: true, edit: true, review: true },
  { key: "microsoft", title: "Microsoft-Compatible Exchange", create: true, edit: true, review: true },
  { key: "calendar", title: "Calendar Integrations", create: true, edit: false, review: true },
  { key: "cloud_files", title: "Cloud File Integrations", create: true, edit: true, review: true },
  { key: "design", title: "Design Integrations", create: false, edit: true, review: false },
  { key: "developer", title: "Developer Integrations", create: false, edit: false, review: false },
  { key: "permissions", title: "Integration Permissions", create: true, edit: false, review: false },
];
const VERB_IDS = {
  google: { Create: "SK-1701", Edit: "SK-1702", View: "SK-1703", Search: "SK-1704", Organize: "SK-1705", Share: "SK-1706", Notify: "SK-1707", Review: "SK-1708", History: "SK-1709", Report: "SK-1710" },
  microsoft: { Create: "SK-1711", Edit: "SK-1712", View: "SK-1713", Search: "SK-1714", Organize: "SK-1715", Share: "SK-1716", Notify: "SK-1717", Review: "SK-1718", History: "SK-1719", Report: "SK-1720" },
  calendar: { Create: "SK-1721", View: "SK-1723", Search: "SK-1724", Organize: "SK-1725", Share: "SK-1726", Notify: "SK-1727", Review: "SK-1728", History: "SK-1729", Report: "SK-1730" },
  cloud_files: { Create: "SK-1731", Edit: "SK-1732", View: "SK-1733", Search: "SK-1734", Organize: "SK-1735", Share: "SK-1736", Notify: "SK-1737", Review: "SK-1738", History: "SK-1739", Report: "SK-1740" },
  design: { Edit: "SK-1742", View: "SK-1743", Search: "SK-1744", Organize: "SK-1745", Share: "SK-1746", Notify: "SK-1747", History: "SK-1749", Report: "SK-1750" },
  developer: { Share: "SK-1756", Notify: "SK-1757" },
  permissions: { Create: "SK-1771", Search: "SK-1774", Organize: "SK-1775", Share: "SK-1776", Notify: "SK-1777", Report: "SK-1780" },
};

const createdIds = [];
let admin, teacher, teacher3, other, student;
const started = new Date().toISOString();

async function page(topicKey, extra = "") {
  return get(`/integrations/connectors?topic=${topicKey}${extra}`, "admin");
}
async function rowById(id) {
  return one("SELECT * FROM records WHERE id = $1 AND app = 'integration_connector'", id);
}
function metaOf(row) {
  try { return JSON.parse(row?.meta || "{}"); } catch { return {}; }
}
async function createRecord(topicKey, title, scopes = ["read:calendar", "read:files"]) {
  const list = await page(topicKey);
  const form = findForm(list.text, ["topic", "name", "cadence", "secret_ref"], "Create connector");
  const res = await post(`/integrations/connectors?topic=${topicKey}`, "admin", form, {
    topic: topicKey, name: title, account: "https://bridge.example.test/v1", cadence: "daily",
    secret_ref: `ref:district-vault-${suffix}`, notes: `${marker} connector notes`, scopes,
  });
  const row = await one("SELECT * FROM records WHERE app = 'integration_connector' AND title = $1 AND school_id = $2", title, admin.school_id);
  if (row) createdIds.push(row.id);
  return { row, res };
}

try {
  admin = await one("SELECT id, school_id, name FROM users WHERE id = 'u-admin' AND role IN ('admin','principal')");
  teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id, name FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  if (!admin || !teacher || !teacher3 || !other || !student) throw new Error("Integration fixtures are missing.");
  for (const [role, user] of Object.entries({ admin, teacher, teacher3, other, student })) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], user.id]);
  }
  await pool.query("DELETE FROM notifications WHERE body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE app = 'integration_connector' AND title LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'integration.connector.%' AND created_at >= $1", [started]);

  const list = await page("google");
  check("connector workspace renders for a school administrator", list.status === 200 && list.text.includes("Connector workspaces"), String(list.status));

  for (const topic of TOPICS) {
    const ids = VERB_IDS[topic.key];
    const title = `${marker} ${topic.title}`;
    let row;
    if (topic.create) {
      const created = await createRecord(topic.key, title);
      row = created.row;
      check(`${ids.Create} Create ${topic.title}`,
        !!row && metaOf(row).topic === topic.key && row.status === "draft" && (metaOf(row).scope_keys || []).includes("read:files"),
        created.res.status + "/" + (row ? "saved" : "missing"));
    } else {
      row = await one("SELECT * FROM records WHERE app = 'integration_connector' AND title = $1", title);
      if (!row) {
        row = (await createRecord(topic.key, title, ["read:files"])).row;
      }
    }
    if (!row) throw new Error(`No connector row for ${topic.key}`);
    let current = await page(topic.key, `&record=${row.id}`);

    if (topic.edit) {
      const form = findForm(current.text, ["connector_id", "name", "cadence"], "Save connector");
      const edited = `${title} v2`;
      const res = await post(`/integrations/connectors?topic=${topic.key}&record=${row.id}`, "admin", form, {
        connector_id: row.id, name: edited, account: "https://bridge.example.test/v2", cadence: "weekly",
        secret_ref: `ref:rotated-${suffix}`, notes: `${marker} edited notes`, scopes: ["read:directory"],
      });
      const after = await rowById(row.id);
      check(`${ids.Edit} Edit ${topic.title}`,
        res.status === 303 && after?.title === edited && metaOf(after).cadence === "weekly" && (metaOf(after).scope_keys || []).includes("read:directory"),
        `${res.status}/${after?.title}`);
      row = after;
    }

    current = await page(topic.key, `&record=${row.id}`);
    if (ids.View) {
      check(`${ids.View} View ${topic.title}`,
        current.status === 200 && current.text.includes(row.title) && current.text.includes("Connector workspaces"),
        String(current.status));
    }

    if (ids.Search) {
      const found = await page(topic.key, `&q=${encodeURIComponent(marker)}`);
      const missed = await page(topic.key, `&q=zzz-no-such-connector-${suffix}`);
      check(`${ids.Search} Search ${topic.title}`,
        found.status === 200 && found.text.includes(row.title) && !missed.text.includes(row.title),
        `${found.status}/${missed.status}`);
    }

    if (ids.Organize) {
      const organizeForm = findForm(current.text, ["connector_id", "labels"], "Save organization");
      await post(`/integrations/connectors?topic=${topic.key}&record=${row.id}`, "admin", organizeForm, {
        connector_id: row.id, labels: "district, reviewed", pinned: "on", mode: "update",
      });
      const organized = await rowById(row.id);
      check(`${ids.Organize} Organize ${topic.title}`,
        metaOf(organized).pinned === true && (metaOf(organized).labels || []).includes("district"),
        JSON.stringify(metaOf(organized).labels || []));
    }

    let after;

    const shareForm = findForm(current.text, ["connector_id", "target_user_id"], "Share and notify");
    await post(`/integrations/connectors?topic=${topic.key}&record=${row.id}`, "admin", shareForm, {
      connector_id: row.id, target_user_id: teacher3.id,
    });
    after = await rowById(row.id);
    const shareNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2 ORDER BY created_at DESC LIMIT 1", teacher3.id, `%${marker}%`);
    check(`${ids.Share} Share ${topic.title}`,
      (metaOf(after).shared_with || []).includes(teacher3.id) && !!shareNote,
      JSON.stringify(metaOf(after).shared_with || []));

    const notifyForm = findForm(current.text, ["connector_id"], "Notify staff");
    await post(`/integrations/connectors?topic=${topic.key}&record=${row.id}`, "admin", notifyForm, { connector_id: row.id });
    after = await rowById(row.id);
    const staffNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND body LIKE $2 LIMIT 1", teacher.id, `%${marker}%`);
    check(`${ids.Notify} Notify ${topic.title}`,
      !!metaOf(after).notified_at && !!staffNote, String(metaOf(after).notified_at || "none"));

    if (topic.review) {
      const reviewForm = findForm(current.text, ["connector_id", "review_note", "decision"], "Record review");
      await post(`/integrations/connectors?topic=${topic.key}&record=${row.id}`, "admin", reviewForm, {
        connector_id: row.id, review_note: `${marker} approved for term`, decision: "approved",
      });
      after = await rowById(row.id);
      check(`${ids.Review} Review ${topic.title}`,
        metaOf(after).review?.status === "approved" && metaOf(after).review?.note === `${marker} approved for term`,
        JSON.stringify(metaOf(after).review || {}));
    }

    if (ids.History) {
      const detail = await page(topic.key, `&record=${row.id}`);
      const logged = await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'integration.connector.create' LIMIT 1", row.id);
      check(`${ids.History} History ${topic.title}`,
        detail.status === 200 && detail.text.includes("integration.connector.create") && !!logged,
        `${detail.status}/${logged ? "audit" : "no audit"}`);
    }

    if (ids.Report) {
      const csv = await get(`/api/integrations/connectors/export?topic=${topic.key}`, "admin");
      check(`${ids.Report} Report ${topic.title}`,
        csv.status === 200 && /text\/csv/.test(csv.headers.get("content-type") || "") && csv.text.includes(row.title),
        `${csv.status}/${csv.headers.get("content-type")}`);
    }
  }

  // Denials and integrity.
  const teacherPage = await get("/integrations/connectors?topic=google", "teacher");
  check("teacher cannot open connector workspaces", teacherPage.status === 307 && teacherPage.location === "/dashboard", `${teacherPage.status} ${teacherPage.location}`);
  const otherPage = await get("/integrations/connectors?topic=google", "other");
  check("another school cannot open connector workspaces", otherPage.status === 307, String(otherPage.status));
  const studentPage = await get("/integrations/connectors?topic=google", "student");
  check("student cannot open connector workspaces", studentPage.status === 307, String(studentPage.status));
  const teacherCsv = await get("/api/integrations/connectors/export?topic=google", "teacher");
  check("teacher cannot export connector CSV", teacherCsv.status === 403, String(teacherCsv.status));

  const before = await one("SELECT count(*)::int AS n FROM records WHERE app = 'integration_connector' AND school_id = $1", admin.school_id);
  const teacherForm = await get("/integrations/connectors?topic=google", "admin");
  const forged = findForm(teacherForm.text, ["topic", "name"], "Create connector");
  await post("/integrations/connectors?topic=google", "teacher", forged, { topic: "google", name: `${marker} forged` });
  const afterCount = await one("SELECT count(*)::int AS n FROM records WHERE app = 'integration_connector' AND school_id = $1", admin.school_id);
  check("teacher cannot create a connector", afterCount.n === before.n, `${before.n}/${afterCount.n}`);

  const rawSecret = await post("/integrations/connectors?topic=google", "admin", forged, {
    topic: "google", name: `${marker} secret`, secret_ref: "-----BEGIN PRIVATE KEY-----abc",
  });
  const leaked = await one("SELECT id FROM records WHERE app = 'integration_connector' AND title = $1", `${marker} secret`);
  check("raw secret material is rejected", rawSecret.status === 303 && /error=/.test(rawSecret.location || "") && !leaked, rawSecret.location || String(rawSecret.status));

  const crossId = `intcon_cross_${suffix}`;
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-rivergate','integration_connector','u-teacher2',$2,'','', 'draft','school',$3,now(),now())`,
    [crossId, `Cross school connector ${suffix}`, JSON.stringify({ topic: "google", provider: "google" })]
  );
  const crossRow = { id: crossId };
  const own = createdIds.length ? await rowById(createdIds[0]) : null;
  if (own) {
    const ownPage = await page("google", `&record=${own.id}`);
    const editForm = findForm(ownPage.text, ["connector_id", "name", "cadence"], "Save connector");
    const cross = await post(`/integrations/connectors?topic=google&record=${own.id}`, "admin", editForm, { connector_id: crossRow?.id || "missing", name: `${marker} cross`, cadence: "manual" });
    const untouched = crossRow ? await rowById(crossRow.id) : null;
    check("cross-school connector writes are rejected", cross.status >= 400 && untouched?.title === `Cross school connector ${suffix}`, `${cross.status}/${untouched?.title || "none"}`);
  }
  const stored = createdIds.length ? await all("SELECT meta FROM records WHERE id = ANY($1)", createdIds) : [];
  check("no connector stores a private key", stored.every((entry) => !/-----BEGIN|PRIVATE KEY/.test(entry.meta || "")), String(stored.length));
} finally {
  for (const id of createdIds) {
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [id]);
  }
  await pool.query("DELETE FROM records WHERE app = 'integration_connector' AND title LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE id = $1", [`intcon_cross_${suffix}`]);
  await pool.query("DELETE FROM notifications WHERE body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  console.log(`Integrations wave 13: ${passed} passed, ${failed} failed.`);
  await pool.end();
  if (failed) process.exit(1);
}
