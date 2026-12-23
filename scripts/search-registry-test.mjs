/**
 * Global Search and Feature Registry audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/search-registry-test.mjs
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
const marker = `Search Registry Audit ${suffix}`;
const savedName = `${marker} saved`;
const northDocTitle = `${marker} Northfield doc`;
const riverDocTitle = `${marker} Rivergate doc`;
const northFileName = `${marker} Northfield file.pdf`;
const riverFileName = `${marker} Rivergate file.pdf`;
const tokens = {
  teacher: `sr-teacher-${suffix}`,
  teacher3: `sr-teacher3-${suffix}`,
  other: `sr-other-${suffix}`,
  admin: `sr-admin-${suffix}`,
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
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

const started = new Date().toISOString();
let savedId = "";
let northDocId = "";
let riverDocId = "";
let northFileId = "";
let riverFileId = "";
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    teacher3: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
  };
  if (!fixtures.teacher || !fixtures.teacher3 || !fixtures.other || !fixtures.admin) throw new Error("Search/registry fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["admin", "u-admin"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  await pool.query("DELETE FROM records WHERE app = 'saved_search' AND owner_id = 'u-teacher' AND title = $1", [savedName]);

  northDocId = `doc_srch_${suffix}_n`;
  riverDocId = `doc_srch_${suffix}_r`;
  await pool.query(
    "INSERT INTO docs (id, school_id, owner_id, title, content, visibility, created_at, updated_at) VALUES ($1,'s-northfield','u-teacher',$2,$3,'private',now(),now())",
    [northDocId, northDocTitle, `${marker} northfield content`]
  );
  await pool.query(
    "INSERT INTO docs (id, school_id, owner_id, title, content, visibility, created_at, updated_at) VALUES ($1,'s-rivergate','u-teacher2',$2,$3,'private',now(),now())",
    [riverDocId, riverDocTitle, `${marker} rivergate content`]
  );
  northFileId = `file_srch_${suffix}_n`;
  riverFileId = `file_srch_${suffix}_r`;
  await pool.query(
    "INSERT INTO files (id, school_id, owner_id, name, size, visibility, storage_bucket, created_at) VALUES ($1,'s-northfield','u-teacher',$2,1024,'private','school-files',now())",
    [northFileId, northFileName]
  );
  await pool.query(
    "INSERT INTO files (id, school_id, owner_id, name, size, visibility, storage_bucket, created_at) VALUES ($1,'s-rivergate','u-teacher2',$2,2048,'private','school-files',now())",
    [riverFileId, riverFileName]
  );

  // Search filters and result scoping.
  const searchPage = await get(`/search?q=${encodeURIComponent(marker)}&category=docs`, "teacher");
  check("teacher opens filtered search with the save form", searchPage.status === 200 && searchPage.text.includes(northDocTitle) && !!findForm(searchPage.text, ["name", "q", "category"], "Save search"), String(searchPage.status));
  check("filtered search hides another school's private doc", !searchPage.text.includes(riverDocTitle));
  const libraryPage = await get(`/search?q=${encodeURIComponent(marker)}&category=library`, "teacher");
  check("category filter excludes docs from the library view", libraryPage.status === 200 && !libraryPage.text.includes(`/docs/${northDocId}`), String(libraryPage.status));
  const allPage = await get(`/search?q=${encodeURIComponent(marker)}`, "teacher");
  check("unfiltered search returns the accessible doc", allPage.status === 200 && allPage.text.includes(northDocTitle), String(allPage.status));
  const drivePage = await get(`/search?q=${encodeURIComponent(marker)}&category=drive`, "teacher");
  check("file search returns the accessible file and hides another school", drivePage.status === 200 && drivePage.text.includes(northFileName) && !drivePage.text.includes(riverFileName), String(drivePage.status));
  check("file category excludes document results", !drivePage.text.includes(`/docs/${northDocId}`));

  // Saved search lifecycle.
  const saveForm = findForm(searchPage.text, ["name", "q", "category"], "Save search");
  const created = await post("/search", "teacher", saveForm, { name: savedName, q: marker, category: "docs" });
  const savedRow = await one("SELECT * FROM records WHERE app = 'saved_search' AND owner_id = 'u-teacher' AND title = $1 ORDER BY created_at DESC LIMIT 1", savedName);
  savedId = savedRow?.id || "";
  let savedMeta = {};
  try { savedMeta = JSON.parse(savedRow?.meta || "{}"); } catch {}
  check("saved search persists privately with query and category", [200, 302, 303, 307].includes(created.status) && !!savedRow && savedRow.visibility === "private" && savedMeta.q === marker && savedMeta.category === "docs", `${created.status}`);
  const savedList = await get(`/search?q=${encodeURIComponent(marker)}&category=docs`, "teacher");
  check("saved search renders an apply link and preserves the filter", savedList.status === 200 && savedList.text.includes(savedName) && savedList.text.includes("category=docs"));
  const otherList = await get(`/search?q=${encodeURIComponent(marker)}&category=docs`, "teacher3");
  check("saved search stays private to its owner", !otherList.text.includes(savedName));
  const deleteForm = findForm(savedList.text, ["saved_search_id"], "Delete saved search");
  const forgedDelete = await post("/search", "teacher3", deleteForm, { saved_search_id: savedId });
  const stillSaved = await one("SELECT id FROM records WHERE id = $1 AND app = 'saved_search'", savedId);
  check("another teacher cannot delete the saved search", [302, 303, 307, 500].includes(forgedDelete.status) && !!stillSaved, `${forgedDelete.status}`);
  const deleted = await post("/search", "teacher", deleteForm, { saved_search_id: savedId });
  const gone = await one("SELECT id FROM records WHERE id = $1 AND app = 'saved_search'", savedId);
  check("owner deletes the saved search", [200, 302, 303, 307].includes(deleted.status) && !gone, `${deleted.status}`);
  check("saved-search create and delete write audit rows", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'search.saved.create' AND target = $1", savedId)) && !!(await one("SELECT 1 FROM audit_logs WHERE action = 'search.saved.delete' AND target = $1", savedId)));

  // Scoped export.
  const exportNorth = await get(`/api/search/export?q=${encodeURIComponent(marker)}&category=docs`, "teacher");
  check("search export is private CSV and includes the accessible doc", exportNorth.status === 200 && (exportNorth.headers.get("content-type") || "").includes("text/csv") && exportNorth.text.includes(northDocTitle) && !exportNorth.text.includes(riverDocTitle), String(exportNorth.status));
  const exportRiver = await get(`/api/search/export?q=${encodeURIComponent(marker)}&category=docs`, "other");
  check("search export is scoped to the other school", exportRiver.status === 200 && exportRiver.text.includes(riverDocTitle) && !exportRiver.text.includes(northDocTitle), String(exportRiver.status));
  const exportLibrary = await get(`/api/search/export?q=${encodeURIComponent(marker)}&category=library`, "teacher");
  check("search export respects the category filter", exportLibrary.status === 200 && !exportLibrary.text.includes(northDocTitle), String(exportLibrary.status));
  const exportDrive = await get(`/api/search/export?q=${encodeURIComponent(marker)}&category=drive`, "teacher");
  check("file search export includes the accessible file only", exportDrive.status === 200 && exportDrive.text.includes(northFileName) && !exportDrive.text.includes(riverFileName), String(exportDrive.status));
  const exportDriveOther = await get(`/api/search/export?q=${encodeURIComponent(marker)}&category=drive`, "other");
  check("file search export is scoped to the other school", exportDriveOther.status === 200 && exportDriveOther.text.includes(riverFileName) && !exportDriveOther.text.includes(northFileName), String(exportDriveOther.status));
  const exportSignedOut = await fetch(`${BASE}/api/search/export?q=${encodeURIComponent(marker)}`);
  check("signed-out search export is denied", [401, 403].includes(exportSignedOut.status), String(exportSignedOut.status));

  // Registry filters, detail guidance and scoped export.
  const beforeStatus = await one("SELECT status FROM registry WHERE id = 'SK-0322'");
  const registry = await get(`/registry?q=SK-0322&category=Assignments%20and%20Homework&status=Tested&role=teaching&entry=SK-0322`, "admin");
  check("admin opens a filtered registry detail", registry.status === 200 && registry.text.includes("SK-0322") && registry.text.includes("A test was executed"), String(registry.status));
  check("registry detail explains the status and links to the workspace", registry.text.includes("Open related workspace") && registry.text.includes("Practice Activities"));
  check("registry links preserve role and status filters", registry.text.includes("role=teaching") && registry.text.includes("status=Tested"));
  const districtGames = await get("/registry?role=district&category=Learning%20Games", "admin");
  check("role focus excludes unrelated categories", districtGames.status === 200 && districtGames.text.includes("No registry entries match"), String(districtGames.status));
  const teachingGames = await get("/registry?role=teaching&category=Learning%20Games", "admin");
  check("role focus includes relevant categories", teachingGames.status === 200 && teachingGames.text.includes("Quiz Games"), String(teachingGames.status));
  const registryExport = await get("/api/search/registry-export?category=Student%20Learning&status=Tested&role=teaching", "admin");
  check("registry export is scoped and includes status meaning", registryExport.status === 200 && registryExport.text.includes("SK-0322") && registryExport.text.includes("Status meaning") && !registryExport.text.includes("SK-0001"), String(registryExport.status));
  const districtExport = await get("/api/search/registry-export?role=district&category=Learning%20Games", "admin");
  check("registry export applies the role focus", districtExport.status === 200 && !districtExport.text.includes("Quiz Games"), String(districtExport.status));
  const registryTeacher = await get("/api/search/registry-export?category=Assignments%20and%20Homework", "teacher");
  check("registry export denies a teacher", [401, 403].includes(registryTeacher.status), String(registryTeacher.status));
  const registrySignedOut = await fetch(`${BASE}/api/search/registry-export?category=Assignments%20and%20Homework`);
  check("signed-out registry export is denied", [401, 403].includes(registrySignedOut.status), String(registrySignedOut.status));
  const afterStatus = await one("SELECT status FROM registry WHERE id = 'SK-0322'");
  check("viewing registry detail does not change stored status", beforeStatus?.status === afterStatus?.status);
} catch (error) {
  failed++;
  console.error("Search/Registry audit crashed:", error);
} finally {
  await pool.query("DELETE FROM records WHERE app = 'saved_search' AND owner_id = 'u-teacher' AND title = $1", [savedName]);
  if (northDocId) await pool.query("DELETE FROM docs WHERE id = $1", [northDocId]);
  if (riverDocId) await pool.query("DELETE FROM docs WHERE id = $1", [riverDocId]);
  if (northFileId) await pool.query("DELETE FROM files WHERE id = $1", [northFileId]);
  if (riverFileId) await pool.query("DELETE FROM files WHERE id = $1", [riverFileId]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND actor_id = 'u-teacher' AND action LIKE 'search.saved.%'", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nSearch/Registry suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
