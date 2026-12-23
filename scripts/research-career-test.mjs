/**
 * Research and Career lifecycle audit: search, sharing, review, source editing,
 * career plan sharing, resource management and scoped reports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/research-career-test.mjs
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
const marker = `Research Career Audit ${suffix}`;
const projectTitle = `${marker} Water Study`;
const resourceTitle = `${marker} Career Lab`;
const editedResourceTitle = `${resourceTitle} Edited`;
const planPathway = `${marker} Marine Science`;
const planGoal = `${marker} build a field-science portfolio`;
const sourceTitle = `${marker} Source One`;
const editedSourceTitle = `${marker} Source One Revised`;
const reviewNote = `${marker} clear method; add a stronger conclusion`;
const tokens = {
  student: `rc-student-${suffix}`,
  student2: `rc-student2-${suffix}`,
  teacher: `rc-teacher-${suffix}`,
  counselor: `rc-counselor-${suffix}`,
  parent: `rc-parent-${suffix}`,
  other: `rc-other-${suffix}`,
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
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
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
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

let researchId = "";
let resourceId = "";
let planId = "";
let planBackup = null;
let careerShareId = "";
const started = new Date().toISOString();
try {
  const users = await all("SELECT id, school_id, role FROM users WHERE id = ANY($1)", [[
    "u-student", "u-student2", "u-teacher", "u-counselor", "u-parent", "u-teacher2",
  ]]);
  const byId = new Map(users.map((row) => [row.id, row]));
  for (const id of ["u-student", "u-student2", "u-teacher", "u-counselor", "u-parent", "u-teacher2"]) {
    if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  }
  const link = await one("SELECT 1 FROM parent_links WHERE parent_id = 'u-parent' AND student_id = 'u-student' AND status = 'verified'");
  if (!link) throw new Error("Verified guardian fixture is missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of [
    ["student", "u-student"], ["student2", "u-student2"], ["teacher", "u-teacher"],
    ["counselor", "u-counselor"], ["parent", "u-parent"], ["other", "u-teacher2"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }
  planBackup = await one("SELECT * FROM records WHERE app = 'career' AND owner_id = 'u-student2' AND meta::jsonb ->> 'kind' = 'plan'");

  // Research project lifecycle.
  const researchPage = await get("/research", "student");
  check("student opens Research with the create form", researchPage.status === 200 && researchPage.text.includes("Start a research project"), String(researchPage.status));
  const createForm = findForm(researchPage.text, ["title", "body", "progress"], "Create project");
  check("research create form has real fields", !!createForm, "missing create form");
  const created = await post("/research", "student", createForm, {
    title: projectTitle, subject: "Environmental science", body: `${marker} research notes`, progress: "20",
  });
  const project = await one("SELECT * FROM records WHERE app = 'research' AND title = $1 AND owner_id = 'u-student' ORDER BY created_at DESC LIMIT 1", projectTitle);
  researchId = project?.id || "";
  check("research project persists privately for its owner", [302, 303, 307].includes(created.status) && project?.visibility === "private" && project?.school_id === "s-northfield", `${created.status}`);

  const detail = await get(`/research/${researchId}`, "student");
  const editForm = findForm(detail.text, ["project_id", "title", "status", "visibility"], "Save project");
  check("research detail exposes owner edit controls", detail.status === 200 && !!editForm, String(detail.status));
  const submitted = await post(`/research/${researchId}`, "student", editForm, {
    project_id: researchId, title: projectTitle, subject: "Environmental science", progress: "55",
    body: `${marker} revised research notes`, status: "submitted", visibility: "school",
  });
  const submittedRow = await one("SELECT status, visibility, meta FROM records WHERE id = $1", researchId);
  const submittedMeta = JSON.parse(submittedRow?.meta || "{}");
  check("research owner submits and shares the project", [200, 302, 303, 307].includes(submitted.status) && submittedRow?.status === "submitted" && submittedRow?.visibility === "school" && submittedMeta.progress === 55, `${submitted.status}`);

  const search = await get(`/research?q=${encodeURIComponent(marker)}`, "student");
  const noSearch = await get(`/research?q=${encodeURIComponent(`missing-${suffix}`)}`, "student");
  check("research search finds the project and hides a non-match", search.status === 200 && search.text.includes(projectTitle) && !noSearch.text.includes(projectTitle), String(search.status));

  const teacherDetail = await get(`/research/${researchId}`, "teacher");
  const reviewForm = findForm(teacherDetail.text, ["project_id", "review_note"], "Save review");
  check("shared project opens a staff review form", teacherDetail.status === 200 && !!reviewForm, String(teacherDetail.status));
  const reviewed = await post(`/research/${researchId}`, "teacher", reviewForm, { project_id: researchId, review_note: reviewNote });
  const reviewedRow = await one("SELECT meta FROM records WHERE id = $1", researchId);
  const reviewedMeta = JSON.parse(reviewedRow?.meta || "{}");
  check("staff review persists the note and reviewer", [302, 303, 307].includes(reviewed.status) && reviewedMeta.review_note === reviewNote && reviewedMeta.reviewed_by_name === "Marcus Reed", `${reviewed.status}`);
  check("staff review notifies the student", !!(await one(
    "SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = $1 AND link = $2 AND created_at >= $3",
    `Research review: ${projectTitle}`, `/research/${researchId}`, started
  )));
  check("staff review writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'research.review' AND target = $1", researchId)));

  const sourceForm = findForm((await get(`/research/${researchId}`, "student")).text, ["project_id", "author", "source_title"], "Add source");
  const addedSource = await post(`/research/${researchId}`, "student", sourceForm, {
    project_id: researchId, author: "Audit Author", year: "2026", publisher: "School Press",
    source_title: sourceTitle, url: "https://example.org/source",
  });
  const sourceRow = await one("SELECT meta FROM records WHERE id = $1", researchId);
  const sources = JSON.parse(sourceRow?.meta || "{}").sources || [];
  const sourceId = sources[0]?.id || "";
  check("research source persists in the bibliography", [200, 302, 303, 307].includes(addedSource.status) && sources.length === 1 && sources[0]?.title === sourceTitle, `${addedSource.status}`);

  const sourceEditPage = await get(`/research/${researchId}`, "student");
  const sourceEditForm = findForm(sourceEditPage.text, ["project_id", "source_id", "source_title"], "Save source");
  check("owner sees an inline source editor", !!sourceEditForm, "missing source editor");
  const editedSource = await post(`/research/${researchId}`, "student", sourceEditForm, {
    project_id: researchId, source_id: sourceId, author: "Audit Author Revised", year: "2026",
    publisher: "School Press", source_title: editedSourceTitle, url: "https://example.org/source-revised",
  });
  const editedSources = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", researchId))?.meta || "{}").sources || [];
  check("source edit updates the same bibliography row", [302, 303, 307].includes(editedSource.status) && editedSources.length === 1 && editedSources[0]?.title === editedSourceTitle);

  const teacherSourceDenied = await post(`/research/${researchId}`, "teacher", sourceEditForm, {
    project_id: researchId, source_id: sourceId, author: "Forbidden", source_title: "Forbidden",
  });
  const afterSourceDenied = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", researchId))?.meta || "{}").sources || [];
  check("non-owner cannot edit a research source", [302, 303, 307, 500].includes(teacherSourceDenied.status) && afterSourceDenied[0]?.title === editedSourceTitle, `${teacherSourceDenied.status}`);

  const studentReviewDenied = await post(`/research/${researchId}`, "student", reviewForm, { project_id: researchId, review_note: "forbidden review" });
  const afterReviewDenied = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", researchId))?.meta || "{}");
  check("student cannot review the project", [302, 303, 307, 500].includes(studentReviewDenied.status) && afterReviewDenied.review_note === reviewNote, `${studentReviewDenied.status}`);

  const researchCsv = await get("/api/research/export", "student");
  const parentResearchCsv = await get("/api/research/export", "parent");
  const otherResearchCsv = await get("/api/research/export", "other");
  const anonymousResearchCsv = await fetch(`${BASE}/api/research/export`, { redirect: "manual" });
  check("research CSV is private and scoped", researchCsv.status === 200 && researchCsv.headers.get("cache-control")?.includes("no-store") && researchCsv.text.includes(projectTitle));
  check("research CSV denies guardian and signed-out access", parentResearchCsv.status === 403 && anonymousResearchCsv.status === 401, `${parentResearchCsv.status}/${anonymousResearchCsv.status}`);
  check("another school does not receive the project", otherResearchCsv.status === 200 && !otherResearchCsv.text.includes(projectTitle));

  // Career plan and sharing.
  const careerPage = await get("/career", "student2");
  const planForm = findForm(careerPage.text, ["pathway", "goal", "skills", "steps"], "Save plan");
  check("student opens the career plan form", careerPage.status === 200 && !!planForm, String(careerPage.status));
  const savedPlan = await post("/career", "student2", planForm, {
    pathway: planPathway, goal: planGoal, skills: "data analysis, fieldwork", steps: "1. Meet counselor\n2. Choose an elective",
  });
  const plan = await one("SELECT * FROM records WHERE app = 'career' AND owner_id = 'u-student2' AND meta::jsonb ->> 'kind' = 'plan' ORDER BY updated_at DESC LIMIT 1");
  planId = plan?.id || "";
  const planMeta = JSON.parse(plan?.meta || "{}");
  check("career plan persists privately for its owner", [302, 303, 307, 200].includes(savedPlan.status) && plan?.visibility === "private" && planMeta.pathway === planPathway, `${savedPlan.status}`);

  const sharePage = await get("/career", "student2");
  const shareForm = findForm(sharePage.text, ["target_id"], "Share plan");
  check("saved plan exposes a staff share form", !!shareForm, "missing plan share form");
  const shared = await post("/career", "student2", shareForm, { target_id: "u-counselor" });
  careerShareId = (await one(
    "SELECT id FROM records WHERE app = 'career_share' AND owner_id = 'u-student2' AND meta::jsonb ->> 'plan_id' = $1 AND status = 'active'",
    planId
  ))?.id || "";
  check("career plan share persists for one staff member", [302, 303, 307].includes(shared.status) && !!careerShareId, `${shared.status}`);
  check("career plan share notifies the counselor", !!(await one(
    "SELECT 1 FROM notifications WHERE user_id = 'u-counselor' AND title = $1 AND created_at >= $2",
    "Liam Ortiz shared a career plan", started
  )));

  const counselorCareer = await get("/career", "counselor");
  const otherStudentCareer = await get("/career", "student");
  check("counselor reads the shared plan and goal", counselorCareer.status === 200 && counselorCareer.text.includes(planPathway) && counselorCareer.text.includes(planGoal));
  check("unrelated student cannot read the shared plan", otherStudentCareer.status === 200 && !otherStudentCareer.text.includes(planPathway));

  // Career resource lifecycle.
  const teacherCareer = await get("/career", "teacher");
  const resourceForm = findForm(teacherCareer.text, ["title", "pathway", "description", "url"], "Add resource");
  check("staff opens the career resource form", !!resourceForm, "missing resource form");
  const addedResource = await post("/career", "teacher", resourceForm, {
    title: resourceTitle, pathway: "Science and environment", description: `${marker} resource description`, url: "https://example.org/career",
  });
  const resource = await one("SELECT * FROM records WHERE app = 'career' AND title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", resourceTitle);
  resourceId = resource?.id || "";
  check("staff creates a school career resource", [302, 303, 307, 200].includes(addedResource.status) && resource?.visibility === "school" && resource?.school_id === "s-northfield", `${addedResource.status}`);

  const resourceSearch = await get(`/career?q=${encodeURIComponent(marker)}`, "teacher");
  const resourceNoSearch = await get(`/career?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("career search finds the resource and hides a non-match", resourceSearch.status === 200 && resourceSearch.text.includes(resourceTitle) && !resourceNoSearch.text.includes(resourceTitle));

  const resourcePage = await get(`/career?q=${encodeURIComponent(marker)}`, "teacher");
  const resourceEditForm = findForm(resourcePage.text, ["resource_id", "title", "url"], "Save resource");
  const resourceArchiveForm = findForm(resourcePage.text, ["resource_id"], "Archive resource");
  check("resource owner gets edit and archive controls", !!resourceEditForm && !!resourceArchiveForm);
  const studentEditDenied = await post("/career", "student", resourceEditForm, {
    resource_id: resourceId, title: "Student override", pathway: "Forbidden", description: "Forbidden", url: "",
  });
  const afterStudentEdit = await one("SELECT title, meta FROM records WHERE id = $1", resourceId);
  check("student cannot edit a staff career resource", afterStudentEdit?.title === resourceTitle && ![302, 303, 307].includes(studentEditDenied.status), `${studentEditDenied.status}`);

  const editedResource = await post("/career", "teacher", resourceEditForm, {
    resource_id: resourceId, title: editedResourceTitle, pathway: "Science and environment",
    description: `${marker} edited resource`, url: "https://example.org/career-edited",
  });
  const afterEdit = await one("SELECT title, body, meta FROM records WHERE id = $1", resourceId);
  const afterEditMeta = JSON.parse(afterEdit?.meta || "{}");
  check("career resource edit updates the same row", [302, 303, 307].includes(editedResource.status) && afterEdit?.title === editedResourceTitle && afterEditMeta.url === "https://example.org/career-edited");

  const careerCsv = await get("/api/career/export", "teacher");
  const studentCareerCsv = await get("/api/career/export", "student");
  const otherCareerCsv = await get("/api/career/export", "other");
  check("career CSV is private and scoped", careerCsv.status === 200 && careerCsv.headers.get("cache-control")?.includes("no-store") && careerCsv.text.includes(editedResourceTitle));
  check("career CSV denies students and isolates another school", studentCareerCsv.status === 403 && otherCareerCsv.status === 200 && !otherCareerCsv.text.includes(editedResourceTitle), `${studentCareerCsv.status}/${otherCareerCsv.status}`);

  const studentArchiveDenied = await post("/career", "student", resourceArchiveForm, { resource_id: resourceId });
  const afterStudentArchive = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", resourceId))?.meta || "{}");
  check("student cannot archive a staff career resource", !afterStudentArchive.archived, `${studentArchiveDenied.status}`);
  const archived = await post("/career", "teacher", resourceArchiveForm, { resource_id: resourceId });
  const afterArchive = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", resourceId))?.meta || "{}");
  check("owner archives the career resource", [302, 303, 307].includes(archived.status) && afterArchive.archived === true, `${archived.status}`);
  const afterArchivePage = await get("/career", "teacher");
  check("archived resource leaves the school feed", !afterArchivePage.text.includes(editedResourceTitle));
} catch (error) {
  failed++;
  console.error("Research/Career audit crashed:", error);
} finally {
  if (researchId) {
    await pool.query("DELETE FROM notifications WHERE link = $1 AND created_at >= $2", [`/research/${researchId}`, started]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [researchId, started]);
    await pool.query("DELETE FROM records WHERE id = $1 AND app = 'research'", [researchId]);
  }
  if (careerShareId) {
    await pool.query("DELETE FROM notifications WHERE user_id = 'u-counselor' AND created_at >= $1 AND title = $2", [started, "Liam Ortiz shared a career plan"]);
    await pool.query("DELETE FROM audit_logs WHERE action = 'career.plan.share' AND target = $1 AND created_at >= $2", [planId, started]);
    await pool.query("DELETE FROM records WHERE id = $1 AND app = 'career_share'", [careerShareId]);
  }
  if (planId) {
    if (planBackup) {
      await pool.query(
        "UPDATE records SET title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, updated_at=$8 WHERE id=$1",
        [planBackup.id, planBackup.title, planBackup.subtitle, planBackup.body, planBackup.status, planBackup.visibility, planBackup.meta, planBackup.updated_at]
      );
    } else {
      await pool.query("DELETE FROM records WHERE id = $1 AND app = 'career'", [planId]);
    }
  }
  if (resourceId) {
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [resourceId, started]);
    await pool.query("DELETE FROM records WHERE id = $1 AND app = 'career'", [resourceId]);
  }
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'career.%' AND target = 'u-student2' AND created_at >= $1", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nResearch/Career suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
