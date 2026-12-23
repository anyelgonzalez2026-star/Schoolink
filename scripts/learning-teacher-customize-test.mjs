/**
 * Learning Path copy/reorder, Teacher Tools duplication and Customize reset/export audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/learning-teacher-customize-test.mjs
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
const marker = `Learning Tools Audit ${suffix}`;
const pathTitle = `${marker} Path`;
const planTitle = `${marker} Plan`;
const materialTitle = `${marker} Material`;
const tokens = {
  teacher: `ltc-teacher-${suffix}`,
  student: `ltc-student-${suffix}`,
  admin: `ltc-admin-${suffix}`,
  other: `ltc-other-${suffix}`,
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
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

const pathId = `lp_audit_${suffix}`;
const stepOneId = `ls_audit_a_${suffix}`;
const stepTwoId = `ls_audit_b_${suffix}`;
const planId = `lesson_audit_${suffix}`;
const materialId = `material_audit_${suffix}`;
const prefId = `pref_audit_${suffix}`;
const started = new Date().toISOString();
let prefBackup = null;
let copyPathId = "";
let copyPlanId = "";
let copyMaterialId = "";

try {
  const users = await pool.query("SELECT id, school_id, role FROM users WHERE id = ANY($1)", [[
    "u-teacher", "u-student", "u-teacher3", "u-admin",
  ]]);
  const byId = new Map(users.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-teacher3", "u-admin"]) if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  for (const [role, userId] of [["teacher", "u-teacher"], ["student", "u-student"], ["other", "u-teacher3"], ["admin", "u-admin"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }

  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','learning_path','u-teacher',$2,'Science',$3,'active','private',$4,now(),now())`,
    [pathId, pathTitle, `${marker} path body`, JSON.stringify({ subject: "Science", kind: "path", skills: ["Observation"], class_id: "c-bio" })]
  );
  for (const [id, title, position] of [[stepOneId, `${marker} Step One`, 1], [stepTwoId, `${marker} Step Two`, 2]]) {
    await pool.query(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES ($1,'s-northfield','learning_step','u-teacher',$2,'lesson',$3,'active','private',$4,now(),now())`,
      [id, title, `${title} instructions`, JSON.stringify({ path_id: pathId, position, type: "lesson", estimated_min: 10 })]
    );
  }
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','lesson_plan','u-teacher',$2,'Objectives',$3,'active','private',$4,now(),now())`,
    [planId, planTitle, `${marker} plan body`, JSON.stringify({ class_id: "c-bio", shared_with: [], objectives: `${marker} objective`, version: 3 })]
  );
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','teaching_material','u-teacher',$2,'link',$3,'active','private',$4,now(),now())`,
    [materialId, materialTitle, `${marker} material body`, JSON.stringify({ class_id: "c-bio", kind: "link", url: "https://example.org/audit", tags: ["audit"] })]
  );

  // Learning path copy and reorder.
  const detail = await get(`/learning-paths/${pathId}`, "teacher");
  const duplicateForm = findForm(detail.text, ["path_id"], "Duplicate path");
  check("learning path detail exposes a duplicate action", detail.status === 200 && !!duplicateForm, `${detail.status}`);
  const copied = await post(`/learning-paths/${pathId}`, "teacher", duplicateForm);
  const copy = await one("SELECT * FROM records WHERE app = 'learning_path' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${pathTitle} (copy)`);
  copyPathId = copy?.id || "";
  const copySteps = copyPathId ? await all("SELECT * FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = $1 ORDER BY (meta::jsonb ->> 'position')::int", copyPathId) : [];
  check("duplicate path creates a private owner copy", [302, 303, 307].includes(copied.status) && !!copyPathId && copy.visibility === "private" && copy.status === "active", `${copied.status}`);
  check("duplicate path copies ordered steps", copySteps.length === 2 && copySteps[0]?.title === `${marker} Step One` && Number(JSON.parse(copySteps[0].meta).position) === 1);

  const copyDetail = await get(`/learning-paths/${copyPathId}`, "teacher");
  const moveDown = findForm(copyDetail.text, ["step_id", "direction"], "Move down");
  check("copy exposes real move controls", copyDetail.status === 200 && !!moveDown, `${copyDetail.status}`);
  const moved = await post(`/learning-paths/${copyPathId}`, "teacher", moveDown);
  const movedSteps = await all("SELECT id, meta FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = $1 ORDER BY (meta::jsonb ->> 'position')::int", copyPathId);
  check("move down swaps the first two positions", [302, 303, 307].includes(moved.status) && movedSteps[0]?.id === copySteps[1]?.id && movedSteps[1]?.id === copySteps[0]?.id);

  const studentCopy = await post(`/learning-paths/${pathId}`, "student", duplicateForm);
  const studentCopies = await one("SELECT count(*)::int AS n FROM records WHERE app = 'learning_path' AND owner_id = 'u-student' AND title LIKE $1", `${marker}%`);
  check("student cannot duplicate a private teacher path", [302, 303, 307, 500].includes(studentCopy.status) && studentCopies.n === 0, `${studentCopy.status}`);
  const otherDetail = await get(`/learning-paths/${pathId}`, "other");
  check("another teacher cannot open a private path", otherDetail.status === 404, String(otherDetail.status));

  // Teacher Tools copies.
  const planPage = await get(`/teacher-tools/plans/${planId}`, "teacher");
  const planDuplicate = findForm(planPage.text, ["lesson_id"], "Duplicate plan");
  check("lesson plan detail exposes a duplicate action", planPage.status === 200 && !!planDuplicate, `${planPage.status}`);
  const planCopied = await post(`/teacher-tools/plans/${planId}`, "teacher", planDuplicate);
  const planCopy = await one("SELECT * FROM records WHERE app = 'lesson_plan' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${planTitle} (copy)`);
  copyPlanId = planCopy?.id || "";
  const planMeta = JSON.parse(planCopy?.meta || "{}");
  check("duplicate lesson plan creates a private draft", [302, 303, 307].includes(planCopied.status) && planCopy?.status === "draft" && planCopy?.visibility === "private" && planMeta.version === 1 && planMeta.class_id === null && planMeta.copied_from === planId, `${planCopied.status}`);

  const materialPage = await get(`/teacher-tools/materials/${materialId}`, "teacher");
  const materialDuplicate = findForm(materialPage.text, ["material_id"], "Duplicate material");
  check("teaching material exposes a duplicate action", materialPage.status === 200 && !!materialDuplicate, `${materialPage.status}`);
  const materialCopied = await post(`/teacher-tools/materials/${materialId}`, "teacher", materialDuplicate);
  const materialCopy = await one("SELECT * FROM records WHERE app = 'teaching_material' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", `${materialTitle} (copy)`);
  copyMaterialId = materialCopy?.id || "";
  const materialMeta = JSON.parse(materialCopy?.meta || "{}");
  check("duplicate material creates a private owner copy", [302, 303, 307].includes(materialCopied.status) && materialCopy?.visibility === "private" && materialMeta.class_id === null && materialMeta.copied_from === materialId, `${materialCopied.status}`);

  const otherPlan = await get(`/teacher-tools/plans/${planId}`, "other");
  check("another teacher cannot open a private lesson plan", otherPlan.status === 404, String(otherPlan.status));
  const studentTools = await get("/teacher-tools", "student");
  check("student cannot open Teacher Tools", [302, 303, 307, 404].includes(studentTools.status), String(studentTools.status));

  // Customize reset and scoped export.
  prefBackup = await one("SELECT * FROM records WHERE app = 'workspace_pref' AND owner_id = 'u-teacher' AND school_id = 's-northfield' ORDER BY updated_at DESC LIMIT 1");
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','workspace_pref','u-teacher','Workspace preferences','Audit',null,'active','private',$2,now(),now()+interval '1 minute')`,
    [prefId, JSON.stringify({ theme: "dark", accent: "red", widgets: ["classes"] })]
  );
  const customize = await get("/customize?tab=appearance", "teacher");
  const resetForm = findForm(customize.text, [], "Reset appearance");
  check("Customize appearance exposes a reset action", customize.status === 200 && !!resetForm, `${customize.status}`);
  const reset = await post("/customize?tab=appearance", "teacher", resetForm);
  const resetPref = await one("SELECT meta FROM records WHERE id = $1", prefId);
  check("reset clears the saved workspace preferences", [302, 303, 307].includes(reset.status) && JSON.parse(resetPref?.meta || "{}").theme === undefined, `${reset.status} ${resetPref?.meta || "none"}`);

  const exported = await get("/api/customize/export", "teacher");
  const exportJson = (() => { try { return JSON.parse(exported.text); } catch { return {}; } })();
  check("workspace setup export is private and scoped", exported.status === 200 && exported.headers.get("cache-control")?.includes("no-store") && exportJson.format === "schoolink-workspace-setup" && exportJson.account?.id === "u-teacher", `${exported.status}`);
  const anon = await fetch(`${BASE}/api/customize/export`, { redirect: "manual" });
  check("signed-out setup export is denied", anon.status === 401, String(anon.status));
  const otherExport = await get("/api/customize/export", "other");
  const otherJson = (() => { try { return JSON.parse(otherExport.text); } catch { return {}; } })();
  check("another account cannot export the teacher setup", otherExport.status === 200 && otherJson.account?.id === "u-teacher3" && otherJson.account?.id !== "u-teacher");
  const exportAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'customize.export' AND actor_id = 'u-teacher' AND created_at >= $1", started);
  check("setup export writes an audit entry", !!exportAudit);
} catch (error) {
  failed++;
  console.error("Learning/teacher/customize audit crashed:", error);
} finally {
  try {
    const pathIds = (await all("SELECT id FROM records WHERE app = 'learning_path' AND title LIKE $1", `${marker}%`)).map((row) => row.id);
    if (pathIds.length) {
      const stepIds = (await all("SELECT id FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ANY($1)", [pathIds])).map((row) => row.id);
      if (stepIds.length) {
        await pool.query("DELETE FROM record_responses WHERE record_id = ANY($1)", [stepIds]);
        await pool.query("DELETE FROM records WHERE id = ANY($1)", [stepIds]);
      }
      await pool.query("DELETE FROM records WHERE id = ANY($1)", [pathIds]);
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [[...pathIds, ...stepIds]]);
    }
    const recordIds = (await all("SELECT id FROM records WHERE app IN ('lesson_plan','teaching_material') AND title LIKE $1", `${marker}%`)).map((row) => row.id);
    if (recordIds.length) {
      await pool.query("DELETE FROM records WHERE id = ANY($1)", [recordIds]);
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [recordIds]);
    }
    await pool.query("DELETE FROM records WHERE id = $1", [prefId]);
    if (prefBackup) {
      await pool.query(
        "UPDATE records SET title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, updated_at=$8 WHERE id=$1",
        [prefBackup.id, prefBackup.title, prefBackup.subtitle, prefBackup.body, prefBackup.status, prefBackup.visibility, prefBackup.meta, prefBackup.updated_at]
      );
    }
    await pool.query("DELETE FROM audit_logs WHERE action LIKE 'customize.%' AND actor_id = 'u-teacher' AND created_at >= $1", [started]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nLearning/teacher/customize suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
