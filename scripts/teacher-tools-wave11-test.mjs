/**
 * Teacher Tools wave 11 audit: lesson planning, teaching materials, classroom
 * preparation, differentiated instruction, teacher workspace, feedback tools,
 * teacher collaboration, workload organization and teacher reporting.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/teacher-tools-wave11-test.mjs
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
const marker = `TTW11 ${suffix}`;
const tokens = { teacher: `tt11-t-${suffix}`, teacher3: `tt11-t3-${suffix}`, student: `tt11-s-${suffix}`, other: `tt11-o-${suffix}`, admin: `tt11-a-${suffix}` };
const cookie = (who) => `schoolink_session=${tokens[who]}`;
const headers = (who) => ({ Cookie: cookie(who) });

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
    out.push({ actionId, inputs, html: match[1], text: match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ") });
  }
  return out;
}
function formWith(html, fields, contains = "", recordId = "") {
  return parseForms(html).find((form) =>
    fields.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!contains || form.text.includes(contains)) &&
    (!recordId || form.inputs.record_id === recordId || form.inputs.id === recordId ||
      form.inputs.lesson_id === recordId || form.inputs.material_id === recordId ||
      form.inputs.checklist_id === recordId || form.inputs.group_id === recordId ||
      form.inputs.feedback_id === recordId || form.inputs.task_id === recordId ||
      form.inputs.note_id === recordId)
  );
}
async function get(path, who) {
  const res = await fetch(BASE + path, { headers: headers(who), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, who, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(who), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}
async function rows(sql, ...params) {
  return (await pool.query(sql, params)).rows;
}
function idFrom(location, prefix) {
  const match = String(location || "").match(new RegExp(`${prefix}[a-z0-9]+`));
  return match ? match[0] : "";
}
async function findRecord(app, title) {
  return one("SELECT id, meta, status, visibility FROM records WHERE app = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1", app, title);
}

const createdIds = [];
let teacher, teacher3, student, other, admin;
const results = {};

try {
  teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin'");
  if (!teacher || !teacher3 || !student || !other || !admin) throw new Error("Teacher Tools fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1", [`${marker}%`]);
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.student, student.id], [tokens.other, other.id], [tokens.admin, admin.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  /* ------------------------------- Lesson plans ------------------------------- */
  let page = await get("/teacher-tools?tab=plans", "teacher");
  check("plans tab renders for a teacher", page.status === 200 && page.text.includes("Create a lesson plan"), String(page.status));
  const planTitle = `${marker} Photosynthesis plan`;
  let form = formWith(page.text, ["title", "objectives"], "Create lesson plan");
  let posted = await post("/teacher-tools?tab=plans", "teacher", form, {
    title: planTitle, class_id: "c-bio", status: "draft", visibility: "class",
    objectives: `${marker} Explain energy conversion`, standards: "NGSS MS-LS1-6",
    materials: "Lab sheets\nGoggles", differentiation: "Guided notes", assessment: "Exit ticket",
    body: "Warm up\nInvestigation\nDebrief", shared_with: teacher3.id,
  });
  const plan = await findRecord("lesson_plan", planTitle);
  if (plan) createdIds.push(plan.id);

  check("SK-0403 View Lesson Planning", !!plan && posted.status >= 300 && (await get(`/teacher-tools/plans/${plan.id}`, "teacher")).text.includes(`${marker} Explain energy conversion`), `${posted.status} ${plan?.id || ""}`);

  const planId = plan?.id || "";
  const detail = await get(`/teacher-tools/plans/${planId}`, "teacher");
  const editForm = formWith(detail.text, ["lesson_id", "objectives"], "Save new version");
  const edited = await post(`/teacher-tools/plans/${planId}`, "teacher", editForm, {
    lesson_id: planId, title: planTitle, class_id: "c-bio", status: "active", visibility: "class",
    objectives: `${marker} Explain energy conversion with evidence`, standards: "NGSS MS-LS1-6",
    materials: "Lab sheets", differentiation: "Guided notes", assessment: "Exit ticket", body: "Updated sequence",
    shared_with: teacher3.id,
  });
  const planAfter = await findRecord("lesson_plan", planTitle);
  check("SK-0402 Edit Lesson Planning", [200, 302, 303, 307].includes(edited.status) && planAfter?.status === "active" && JSON.parse(planAfter?.meta || "{}").version === 2 && String(planAfter?.meta).includes("with evidence"), `${edited.status} v${JSON.parse(planAfter?.meta || "{}").version}`);

  const searched = await get(`/teacher-tools?tab=plans&q=${encodeURIComponent(marker)}`, "teacher");
  const noMatch = await get("/teacher-tools?tab=plans&q=zzz-no-such-plan-zzz", "teacher");
  check("SK-0404 Search Lesson Planning", searched.text.includes(planTitle) && !noMatch.text.includes(planTitle));

  let list = await get("/teacher-tools?tab=plans", "teacher");
  let shareForm = formWith(list.text, ["app", "record_id", "audience", "staff_ids"], "Share record", planId);
  let sharePost = await post("/teacher-tools?tab=plans", "teacher", shareForm, { app: "lesson_plan", record_id: planId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} please review` });
  const planShared = await findRecord("lesson_plan", planTitle);
  check("SK-0406 Share Lesson Planning", [200, 302, 303, 307].includes(sharePost.status) && (JSON.parse(planShared?.meta || "{}").shared_with || []).includes(teacher3.id) && (await get(`/teacher-tools/plans/${planId}`, "teacher3")).status === 200, `${sharePost.status}`);

  list = await get("/teacher-tools?tab=plans", "teacher");
  const notifyForm = formWith(list.text, ["app", "record_id", "message"], "Send notice", planId);
  const notifyPost = await post("/teacher-tools?tab=plans", "teacher", notifyForm, { app: "lesson_plan", record_id: planId, message: `${marker} updated plan` });
  const planNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2 ORDER BY created_at DESC LIMIT 1", teacher3.id, `%${marker}%`);
  check("SK-0407 Notify Lesson Planning", [200, 302, 303, 307].includes(notifyPost.status) && !!planNotice, `${notifyPost.status}`);

  const reviewPage = await get("/teacher-tools?tab=plans", "teacher3");
  const reviewForm = formWith(reviewPage.text, ["app", "record_id", "decision"], "Record review", planId);
  const reviewPost = await post("/teacher-tools?tab=plans", "teacher3", reviewForm, { app: "lesson_plan", record_id: planId, decision: "approved", note: `${marker} approved with evidence` });
  const planReviewed = await findRecord("lesson_plan", planTitle);
  const planReviewMeta = JSON.parse(planReviewed?.meta || "{}").review || {};
  check("SK-0408 Review Lesson Planning", [200, 302, 303, 307].includes(reviewPost.status) && planReviewMeta.status === "approved" && planReviewMeta.reviewer_name && String(planReviewMeta.note).includes(marker), `${reviewPost.status} ${planReviewMeta.status || ""}`);

  const historyPage = await get("/teacher-tools?tab=plans", "teacher");
  const historyRows = await rows("SELECT action FROM audit_logs WHERE target = $1 ORDER BY created_at DESC", planId);
  check("SK-0409 History Lesson Planning", historyRows.some((row) => row.action === "lesson_plan.review") && historyRows.some((row) => row.action === "lesson_plan.share") && historyPage.text.includes("lesson plan.review"), historyRows.map((r) => r.action).join(","));

  const planCsv = await get("/api/teacher-tools/wave11/export?app=lesson_plan", "teacher");
  check("SK-0410 Report Lesson Planning", planCsv.status === 200 && planCsv.text.includes(planTitle) && /private, no-store/i.test(planCsv.headers.get("cache-control") || "") && /text\/csv/.test(planCsv.headers.get("content-type") || ""), `${planCsv.status}`);

  /* ----------------------------- Teaching materials ---------------------------- */
  page = await get("/teacher-tools?tab=materials", "teacher");
  const materialTitle = `${marker} Lab safety video`;
  form = formWith(page.text, ["title", "kind", "url"], "Add material");
  posted = await post("/teacher-tools?tab=materials", "teacher", form, {
    title: materialTitle, kind: "link", class_id: "c-bio", visibility: "private",
    url: "https://example.org/lab-safety", tags: "lab, safety", description: `${marker} Before the lab`,
  });
  const material = await findRecord("teaching_material", materialTitle);
  if (material) createdIds.push(material.id);
  const materialId = material?.id || "";
  let materialDetail = await get(`/teacher-tools/materials/${materialId}`, "teacher");
  check("SK-0413 View Teaching Materials", materialDetail.status === 200 && materialDetail.text.includes(materialTitle) && materialDetail.text.includes(`${marker} Before the lab`), `${materialDetail.status}`);

  const materialEdit = formWith(materialDetail.text, ["material_id", "title"], "Save");
  const materialPost = await post(`/teacher-tools/materials/${materialId}`, "teacher", materialEdit, {
    material_id: materialId, title: `${materialTitle} revised`, kind: "link", class_id: "c-bio",
    visibility: "private", url: "https://example.org/lab-safety-v2", tags: "lab, safety, revised",
    description: `${marker} Revised description`,
  });
  const materialAfter = await one("SELECT title, meta FROM records WHERE id = $1", materialId);
  check("SK-0412 Edit Teaching Materials", [200, 302, 303, 307].includes(materialPost.status) && materialAfter?.title === `${materialTitle} revised` && String(materialAfter?.meta).includes("lab-safety-v2"), `${materialPost.status} ${materialAfter?.title || ""}`);

  const materialSearch = await get(`/teacher-tools?tab=materials&q=${encodeURIComponent("revised")}`, "teacher");
  const materialMiss = await get("/teacher-tools?tab=materials&q=zzz-no-material-zzz", "teacher");
  check("SK-0414 Search Teaching Materials", materialSearch.text.includes(`${materialTitle} revised`) && !materialMiss.text.includes(`${materialTitle} revised`));

  let materialList = await get("/teacher-tools?tab=materials", "teacher");
  let recordForm = formWith(materialList.text, ["app", "record_id", "audience", "staff_ids"], "Share record", materialId);
  let recordPost = await post("/teacher-tools?tab=materials", "teacher", recordForm, { app: "teaching_material", record_id: materialId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} material share` });
  const materialShared = await one("SELECT meta FROM records WHERE id = $1", materialId);
  check("SK-0416 Share Teaching Materials", [200, 302, 303, 307].includes(recordPost.status) && (JSON.parse(materialShared?.meta || "{}").shared_with || []).includes(teacher3.id), `${recordPost.status}`);

  materialList = await get("/teacher-tools?tab=materials", "teacher");
  recordForm = formWith(materialList.text, ["app", "record_id", "message"], "Send notice", materialId);
  recordPost = await post("/teacher-tools?tab=materials", "teacher", recordForm, { app: "teaching_material", record_id: materialId, message: `${marker} material notice` });
  const materialNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`);
  check("SK-0417 Notify Teaching Materials", [200, 302, 303, 307].includes(recordPost.status) && !!materialNotice, `${recordPost.status}`);

  materialList = await get("/teacher-tools?tab=materials", "teacher3");
  recordForm = formWith(materialList.text, ["app", "record_id", "decision"], "Record review", materialId);
  recordPost = await post("/teacher-tools?tab=materials", "teacher3", recordForm, { app: "teaching_material", record_id: materialId, decision: "approved", note: `${marker} material approved` });
  const materialReviewed = await one("SELECT meta FROM records WHERE id = $1", materialId);
  check("SK-0418 Review Teaching Materials", [200, 302, 303, 307].includes(recordPost.status) && (JSON.parse(materialReviewed?.meta || "{}").review || {}).status === "approved", `${recordPost.status}`);

  const materialHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", materialId);
  check("SK-0419 History Teaching Materials", materialHistory.some((row) => row.action === "teaching_material.update") && materialHistory.some((row) => row.action === "teaching_material.review") && materialHistory.some((row) => row.action === "teaching_material.share"), materialHistory.map((r) => r.action).join(","));

  const materialCsv = await get("/api/teacher-tools/wave11/export?app=teaching_material", "teacher");
  check("SK-0420 Report Teaching Materials", materialCsv.status === 200 && materialCsv.text.includes("Lab safety video") && /private, no-store/i.test(materialCsv.headers.get("cache-control") || ""), `${materialCsv.status}`);

  /* ----------------------------- Classroom preparation ----------------------------- */
  page = await get("/teacher-tools?tab=prep", "teacher");
  const prepTitle = `${marker} Lab prep`;
  form = formWith(page.text, ["title", "items"], "Create checklist");
  posted = await post("/teacher-tools?tab=prep", "teacher", form, {
    title: prepTitle, class_id: "c-bio", due_date: "2026-12-20", items: `Print ${marker} sheets\nSet out goggles\nCheck sinks`, notes: `${marker} prep notes`, shared_with: teacher3.id,
  });
  const prep = await findRecord("prep_checklist", prepTitle);
  if (prep) createdIds.push(prep.id);
  const prepId = prep?.id || "";
  const prepDetail = await get(`/teacher-tools/prep/${prepId}`, "teacher");
  check("SK-0423 View Classroom Preparation", prepDetail.status === 200 && prepDetail.text.includes(prepTitle) && prepDetail.text.includes(`Print ${marker} sheets`), `${prepDetail.status}`);

  const prepSearch = await get(`/teacher-tools?tab=prep&q=${encodeURIComponent(marker)}`, "teacher");
  const prepMiss = await get("/teacher-tools?tab=prep&q=zzz-no-prep-zzz", "teacher");
  check("SK-0424 Search Classroom Preparation", prepSearch.text.includes(prepTitle) && !prepMiss.text.includes(prepTitle));

  let prepList = await get("/teacher-tools?tab=prep", "teacher");
  let prepForm = formWith(prepList.text, ["app", "record_id", "mode"], "Apply", prepId);
  let prepPost = await post("/teacher-tools?tab=prep", "teacher", prepForm, { app: "prep_checklist", record_id: prepId, mode: "labels", labels: "lab, ready" });
  let prepAfter = await one("SELECT meta FROM records WHERE id = $1", prepId);
  const prepPinned = await post("/teacher-tools?tab=prep", "teacher", formWith((await get("/teacher-tools?tab=prep", "teacher")).text, ["app", "record_id", "mode"], "Apply", prepId), { app: "prep_checklist", record_id: prepId, mode: "pin" });
  prepAfter = await one("SELECT meta FROM records WHERE id = $1", prepId);
  check("SK-0425 Organize Classroom Preparation", [200, 302, 303, 307].includes(prepPost.status) && [200, 302, 303, 307].includes(prepPinned.status) && JSON.stringify(JSON.parse(prepAfter?.meta || "{}").labels) === JSON.stringify(["lab", "ready"]) && JSON.parse(prepAfter?.meta || "{}").pinned === true, `${prepPost.status} ${prepAfter?.meta || ""}`);

  prepList = await get("/teacher-tools?tab=prep", "teacher");
  prepForm = formWith(prepList.text, ["app", "record_id", "audience", "staff_ids"], "Share record", prepId);
  prepPost = await post("/teacher-tools?tab=prep", "teacher", prepForm, { app: "prep_checklist", record_id: prepId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} prep share` });
  check("SK-0426 Share Classroom Preparation", [200, 302, 303, 307].includes(prepPost.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", prepId))?.meta || "{}").shared_with || []).includes(teacher3.id), `${prepPost.status}`);

  prepList = await get("/teacher-tools?tab=prep", "teacher");
  prepForm = formWith(prepList.text, ["app", "record_id", "message"], "Send notice", prepId);
  prepPost = await post("/teacher-tools?tab=prep", "teacher", prepForm, { app: "prep_checklist", record_id: prepId, message: `${marker} prep notice` });
  check("SK-0427 Notify Classroom Preparation", [200, 302, 303, 307].includes(prepPost.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)), `${prepPost.status}`);

  prepList = await get("/teacher-tools?tab=prep", "teacher3");
  prepForm = formWith(prepList.text, ["app", "record_id", "decision"], "Record review", prepId);
  prepPost = await post("/teacher-tools?tab=prep", "teacher3", prepForm, { app: "prep_checklist", record_id: prepId, decision: "changes_requested", note: `${marker} add safety check` });
  check("SK-0428 Review Classroom Preparation", [200, 302, 303, 307].includes(prepPost.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", prepId))?.meta || "{}").review || {}).status === "changes_requested", `${prepPost.status}`);

  const prepHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", prepId);
  check("SK-0429 History Classroom Preparation", ["prep_checklist.organize", "prep_checklist.share", "prep_checklist.notify", "prep_checklist.review"].every((action) => prepHistory.some((row) => row.action === action)), prepHistory.map((r) => r.action).join(","));

  const prepCsv = await get("/api/teacher-tools/wave11/export?app=prep_checklist", "teacher");
  check("SK-0430 Report Classroom Preparation", prepCsv.status === 200 && prepCsv.text.includes(prepTitle) && prepCsv.text.includes("lab ready") && /private, no-store/i.test(prepCsv.headers.get("cache-control") || ""), `${prepCsv.status}`);

  /* --------------------------- Differentiated instruction --------------------------- */
  page = await get("/teacher-tools?tab=groups", "teacher");
  const groupTitle = `${marker} Guided reading`;
  form = formWith(page.text, ["title", "class_id", "student_ids"], "Create group");
  posted = await post("/teacher-tools?tab=groups", "teacher", form, {
    title: groupTitle, class_id: "c-bio", tier: "Targeted support", student_ids: student.id, strategy: `${marker} scaffolded text`, notes: `${marker} group notes`,
  });
  const group = await findRecord("differentiation_group", groupTitle);
  if (group) createdIds.push(group.id);
  const groupId = group?.id || "";
  const groupDetail = await get(`/teacher-tools/groups/${groupId}`, "teacher");
  check("SK-0433 View Differentiated Instruction", groupDetail.status === 200 && groupDetail.text.includes(groupTitle) && groupDetail.text.includes("scaffolded text"), `${groupDetail.status}`);

  const groupEdit = formWith(groupDetail.text, ["group_id", "title"], "Save");
  const groupPost = await post(`/teacher-tools/groups/${groupId}`, "teacher", groupEdit, {
    group_id: groupId, title: groupTitle, class_id: "c-bio", tier: "Intensive support", strategy: `${marker} revised scaffold`, notes: `${marker} revised notes`, student_ids: student.id,
  });
  const groupAfter = await one("SELECT title, subtitle, meta FROM records WHERE id = $1", groupId);
  check("SK-0432 Edit Differentiated Instruction", [200, 302, 303, 307].includes(groupPost.status) && groupAfter?.subtitle === "Intensive support" && String(groupAfter?.meta).includes("revised scaffold"), `${groupPost.status} ${groupAfter?.subtitle || ""}`);

  const groupSearch = await get(`/teacher-tools?tab=groups&q=${encodeURIComponent("revised scaffold")}`, "teacher");
  const groupMiss = await get("/teacher-tools?tab=groups&q=zzz-no-group-zzz", "teacher");
  check("SK-0434 Search Differentiated Instruction", groupSearch.text.includes(groupTitle) && !groupMiss.text.includes(groupTitle));

  let groupList = await get("/teacher-tools?tab=groups", "teacher");
  let groupForm = formWith(groupList.text, ["app", "record_id", "mode"], "Apply", groupId);
  let groupWorkflow = await post("/teacher-tools?tab=groups", "teacher", groupForm, { app: "differentiation_group", record_id: groupId, mode: "labels", labels: "reading, tier2" });
  groupForm = formWith((await get("/teacher-tools?tab=groups", "teacher")).text, ["app", "record_id", "mode"], "Apply", groupId);
  await post("/teacher-tools?tab=groups", "teacher", groupForm, { app: "differentiation_group", record_id: groupId, mode: "pin" });
  check("SK-0435 Organize Differentiated Instruction", [200, 302, 303, 307].includes(groupWorkflow.status) && JSON.stringify(JSON.parse((await one("SELECT meta FROM records WHERE id = $1", groupId))?.meta || "{}").labels) === JSON.stringify(["reading", "tier2"]) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", groupId))?.meta || "{}").pinned === true);

  groupList = await get("/teacher-tools?tab=groups", "teacher");
  groupForm = formWith(groupList.text, ["app", "record_id", "audience", "staff_ids"], "Share record", groupId);
  groupWorkflow = await post("/teacher-tools?tab=groups", "teacher", groupForm, { app: "differentiation_group", record_id: groupId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} group share` });
  check("SK-0436 Share Differentiated Instruction", [200, 302, 303, 307].includes(groupWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", groupId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  groupList = await get("/teacher-tools?tab=groups", "teacher");
  groupForm = formWith(groupList.text, ["app", "record_id", "message"], "Send notice", groupId);
  groupWorkflow = await post("/teacher-tools?tab=groups", "teacher", groupForm, { app: "differentiation_group", record_id: groupId, message: `${marker} group notice` });
  check("SK-0437 Notify Differentiated Instruction", [200, 302, 303, 307].includes(groupWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  groupList = await get("/teacher-tools?tab=groups", "teacher3");
  groupForm = formWith(groupList.text, ["app", "record_id", "decision"], "Record review", groupId);
  groupWorkflow = await post("/teacher-tools?tab=groups", "teacher3", groupForm, { app: "differentiation_group", record_id: groupId, decision: "approved", note: `${marker} group approved` });
  check("SK-0438 Review Differentiated Instruction", [200, 302, 303, 307].includes(groupWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", groupId))?.meta || "{}").review || {}).status === "approved");

  const groupHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", groupId);
  check("SK-0439 History Differentiated Instruction", ["differentiation_group.update", "differentiation_group.organize", "differentiation_group.share", "differentiation_group.review"].every((action) => groupHistory.some((row) => row.action === action)), groupHistory.map((r) => r.action).join(","));

  const groupCsv = await get("/api/teacher-tools/wave11/export?app=differentiation_group", "teacher");
  check("SK-0440 Report Differentiated Instruction", groupCsv.status === 200 && groupCsv.text.includes(groupTitle) && groupCsv.text.includes("reading tier2") && /private, no-store/i.test(groupCsv.headers.get("cache-control") || ""));

  /* ------------------------------- Teacher workspace ------------------------------- */
  page = await get("/teacher-tools?tab=workspace", "teacher");
  const workspaceTitle = `${marker} Monday desk`;
  form = formWith(page.text, ["title", "layout", "widgets"], "Create workspace");
  posted = await post("/teacher-tools?tab=workspace", "teacher", form, {
    title: workspaceTitle, layout: "grid", widgets: "lesson_plans", quick_links: `Plan book | https://example.org/plan\n${marker} | /teacher-tools?tab=prep`, notes: `${marker} workspace notes`, visibility: "private",
  });
  const workspace = await findRecord("teacher_workspace", workspaceTitle);
  if (workspace) createdIds.push(workspace.id);
  const workspaceId = workspace?.id || "";
  const workspacePage = await get("/teacher-tools?tab=workspace", "teacher");
  const workspaceMeta = JSON.parse((await one("SELECT meta, visibility, owner_id FROM records WHERE id = $1", workspaceId))?.meta || "{}");
  check(
    "SK-0441 Create Teacher Workspace",
    [200, 302, 303, 307].includes(posted.status) && !!workspace && workspaceMeta.layout === "grid" && (workspaceMeta.quick_links || []).length >= 2 && String(workspaceMeta.notes || "").includes("workspace notes") && workspace.visibility === "private",
    `${posted.status} ${workspace ? "saved" : "missing"}`
  );
  check("SK-0443 View Teacher Workspace", workspacePage.status === 200 && workspacePage.text.includes(workspaceTitle) && workspacePage.text.includes("Plan book"), `${workspacePage.status}`);

  const workspaceEdit = formWith(workspacePage.text, ["record_id", "layout", "quick_links"], "Save workspace", workspaceId);
  const workspacePost = await post("/teacher-tools?tab=workspace", "teacher", workspaceEdit, {
    record_id: workspaceId, title: workspaceTitle, layout: "board", widgets: "lesson_plans", quick_links: "Plan book | https://example.org/plan", notes: `${marker} revised workspace`, visibility: "private",
  });
  const workspaceAfter = await one("SELECT title, meta FROM records WHERE id = $1", workspaceId);
  check("SK-0442 Edit Teacher Workspace", [200, 302, 303, 307].includes(workspacePost.status) && JSON.parse(workspaceAfter?.meta || "{}").layout === "board" && String(workspaceAfter?.meta).includes("revised workspace"), `${workspacePost.status} ${JSON.parse(workspaceAfter?.meta || "{}").layout}`);

  const workspaceSearch = await get(`/teacher-tools?tab=workspace&q=${encodeURIComponent(marker)}`, "teacher");
  const workspaceMiss = await get("/teacher-tools?tab=workspace&q=zzz-no-workspace-zzz", "teacher");
  check("SK-0444 Search Teacher Workspace", workspaceSearch.text.includes(workspaceTitle) && !workspaceMiss.text.includes(workspaceTitle));

  let wsPage = await get("/teacher-tools?tab=workspace", "teacher");
  let wsForm = formWith(wsPage.text, ["app", "record_id", "mode"], "Apply", workspaceId);
  await post("/teacher-tools?tab=workspace", "teacher", wsForm, { app: "teacher_workspace", record_id: workspaceId, mode: "pin" });
  check("SK-0445 Organize Teacher Workspace", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", workspaceId))?.meta || "{}").pinned === true);

  wsPage = await get("/teacher-tools?tab=workspace", "teacher");
  wsForm = formWith(wsPage.text, ["app", "record_id", "audience", "staff_ids"], "Share record", workspaceId);
  let wsWorkflow = await post("/teacher-tools?tab=workspace", "teacher", wsForm, { app: "teacher_workspace", record_id: workspaceId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} workspace share` });
  check("SK-0446 Share Teacher Workspace", [200, 302, 303, 307].includes(wsWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", workspaceId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  wsPage = await get("/teacher-tools?tab=workspace", "teacher");
  wsForm = formWith(wsPage.text, ["app", "record_id", "message"], "Send notice", workspaceId);
  wsWorkflow = await post("/teacher-tools?tab=workspace", "teacher", wsForm, { app: "teacher_workspace", record_id: workspaceId, message: `${marker} workspace notice` });
  check("SK-0447 Notify Teacher Workspace", [200, 302, 303, 307].includes(wsWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  wsPage = await get("/teacher-tools?tab=workspace", "teacher3");
  wsForm = formWith(wsPage.text, ["app", "record_id", "decision"], "Record review", workspaceId);
  wsWorkflow = await post("/teacher-tools?tab=workspace", "teacher3", wsForm, { app: "teacher_workspace", record_id: workspaceId, decision: "approved", note: `${marker} workspace approved` });
  check("SK-0448 Review Teacher Workspace", [200, 302, 303, 307].includes(wsWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", workspaceId))?.meta || "{}").review || {}).status === "approved");

  const wsHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", workspaceId);
  check("SK-0449 History Teacher Workspace", ["teacher_workspace.create", "teacher_workspace.update", "teacher_workspace.share", "teacher_workspace.review"].every((action) => wsHistory.some((row) => row.action === action)), wsHistory.map((r) => r.action).join(","));

  const wsCsv = await get("/api/teacher-tools/wave11/export?app=teacher_workspace", "teacher");
  check("SK-0450 Report Teacher Workspace", wsCsv.status === 200 && wsCsv.text.includes(workspaceTitle) && /private, no-store/i.test(wsCsv.headers.get("cache-control") || ""));

  /* --------------------------------- Feedback tools --------------------------------- */
  page = await get("/teacher-tools?tab=feedback", "teacher");
  const feedbackTitle = `${marker} Strong evidence`;
  form = formWith(page.text, ["label", "text"], "Save feedback");
  posted = await post("/teacher-tools?tab=feedback", "teacher", form, { label: feedbackTitle, category: "Writing", visibility: "school", text: `${marker} You used two sources.` });
  const feedback = await findRecord("feedback_bank", feedbackTitle);
  if (feedback) createdIds.push(feedback.id);
  const feedbackId = feedback?.id || "";
  let feedbackPage = await get("/teacher-tools?tab=feedback", "teacher");
  check("SK-0453 View Feedback Tools", feedbackPage.status === 200 && feedbackPage.text.includes(feedbackTitle) && feedbackPage.text.includes("You used two sources"), `${feedbackPage.status}`);

  const feedbackEdit = formWith(feedbackPage.text, ["feedback_id", "label", "text"], "Save feedback", feedbackId);
  const feedbackPost = await post("/teacher-tools?tab=feedback", "teacher", feedbackEdit, { feedback_id: feedbackId, label: `${feedbackTitle} revised`, category: "Writing", visibility: "school", text: `${marker} Revised actionable feedback.` });
  const feedbackAfter = await one("SELECT title, body FROM records WHERE id = $1", feedbackId);
  check("SK-0452 Edit Feedback Tools", [200, 302, 303, 307].includes(feedbackPost.status) && feedbackAfter?.title === `${feedbackTitle} revised` && String(feedbackAfter?.body).includes("Revised actionable"), `${feedbackPost.status}`);

  const feedbackSearch = await get(`/teacher-tools?tab=feedback&q=${encodeURIComponent("Revised actionable")}`, "teacher");
  const feedbackMiss = await get("/teacher-tools?tab=feedback&q=zzz-no-feedback-zzz", "teacher");
  check("SK-0454 Search Feedback Tools", feedbackSearch.text.includes(feedbackTitle) && !feedbackMiss.text.includes(feedbackTitle));

  feedbackPage = await get("/teacher-tools?tab=feedback", "teacher");
  await post("/teacher-tools?tab=feedback", "teacher", formWith(feedbackPage.text, ["app", "record_id", "mode"], "Apply", feedbackId), { app: "feedback_bank", record_id: feedbackId, mode: "labels", labels: "writing, evidence" });
  check("SK-0455 Organize Feedback Tools", JSON.stringify(JSON.parse((await one("SELECT meta FROM records WHERE id = $1", feedbackId))?.meta || "{}").labels) === JSON.stringify(["writing", "evidence"]));

  feedbackPage = await get("/teacher-tools?tab=feedback", "teacher");
  let fbWorkflow = await post("/teacher-tools?tab=feedback", "teacher", formWith(feedbackPage.text, ["app", "record_id", "audience", "staff_ids"], "Share record", feedbackId), { app: "feedback_bank", record_id: feedbackId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} feedback share` });
  check("SK-0456 Share Feedback Tools", [200, 302, 303, 307].includes(fbWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", feedbackId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  feedbackPage = await get("/teacher-tools?tab=feedback", "teacher");
  fbWorkflow = await post("/teacher-tools?tab=feedback", "teacher", formWith(feedbackPage.text, ["app", "record_id", "message"], "Send notice", feedbackId), { app: "feedback_bank", record_id: feedbackId, message: `${marker} feedback notice` });
  check("SK-0457 Notify Feedback Tools", [200, 302, 303, 307].includes(fbWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  feedbackPage = await get("/teacher-tools?tab=feedback", "teacher3");
  fbWorkflow = await post("/teacher-tools?tab=feedback", "teacher3", formWith(feedbackPage.text, ["app", "record_id", "decision"], "Record review", feedbackId), { app: "feedback_bank", record_id: feedbackId, decision: "approved", note: `${marker} feedback approved` });
  check("SK-0458 Review Feedback Tools", [200, 302, 303, 307].includes(fbWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", feedbackId))?.meta || "{}").review || {}).status === "approved");

  const fbHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", feedbackId);
  check("SK-0459 History Feedback Tools", ["feedback_bank.update", "feedback_bank.organize", "feedback_bank.share", "feedback_bank.review"].every((action) => fbHistory.some((row) => row.action === action)), fbHistory.map((r) => r.action).join(","));

  const fbCsv = await get("/api/teacher-tools/wave11/export?app=feedback_bank", "teacher");
  check("SK-0460 Report Feedback Tools", fbCsv.status === 200 && fbCsv.text.includes("Strong evidence") && /private, no-store/i.test(fbCsv.headers.get("cache-control") || ""));

  /* ------------------------------- Teacher collaboration ------------------------------- */
  page = await get("/teacher-tools?tab=collab", "teacher");
  const collabTitle = `${marker} Co-teaching note`;
  form = formWith(page.text, ["title", "body", "shared_with"], "Share note");
  posted = await post("/teacher-tools?tab=collab", "teacher", form, { title: collabTitle, class_id: "c-bio", body: `${marker} Thursday handoff plan`, shared_with: teacher3.id });
  const collab = await findRecord("teacher_collab", collabTitle);
  if (collab) createdIds.push(collab.id);
  const collabId = collab?.id || "";
  const collabDetail = await get(`/teacher-tools/collab/${collabId}`, "teacher");
  check("SK-0463 View Teacher Collaboration", collabDetail.status === 200 && collabDetail.text.includes(collabTitle) && collabDetail.text.includes("Thursday handoff plan"), `${collabDetail.status}`);

  let collabList = await get("/teacher-tools?tab=collab", "teacher");
  const collabEdit = formWith(collabList.text, ["note_id", "title", "body"], "Save note", collabId);
  const collabPost = await post("/teacher-tools?tab=collab", "teacher", collabEdit, { note_id: collabId, title: `${collabTitle} updated`, class_id: "c-bio", body: `${marker} Updated handoff detail` });
  const collabAfter = await one("SELECT title, body FROM records WHERE id = $1", collabId);
  check("SK-0462 Edit Teacher Collaboration", [200, 302, 303, 307].includes(collabPost.status) && collabAfter?.title === `${collabTitle} updated` && String(collabAfter?.body).includes("Updated handoff"), `${collabPost.status}`);

  const collabSearch = await get(`/teacher-tools?tab=collab&q=${encodeURIComponent("Updated handoff detail")}`, "teacher");
  const collabMiss = await get("/teacher-tools?tab=collab&q=zzz-no-collab-zzz", "teacher");
  check("SK-0464 Search Teacher Collaboration", collabSearch.text.includes(collabTitle) && !collabMiss.text.includes(collabTitle));

  collabList = await get("/teacher-tools?tab=collab", "teacher");
  await post("/teacher-tools?tab=collab", "teacher", formWith(collabList.text, ["app", "record_id", "mode"], "Apply", collabId), { app: "teacher_collab", record_id: collabId, mode: "pin" });
  check("SK-0465 Organize Teacher Collaboration", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collabId))?.meta || "{}").pinned === true);

  collabList = await get("/teacher-tools?tab=collab", "teacher");
  let colWorkflow = await post("/teacher-tools?tab=collab", "teacher", formWith(collabList.text, ["app", "record_id", "audience", "staff_ids"], "Share record", collabId), { app: "teacher_collab", record_id: collabId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} collab share` });
  check("SK-0466 Share Teacher Collaboration", [200, 302, 303, 307].includes(colWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collabId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  collabList = await get("/teacher-tools?tab=collab", "teacher");
  colWorkflow = await post("/teacher-tools?tab=collab", "teacher", formWith(collabList.text, ["app", "record_id", "message"], "Send notice", collabId), { app: "teacher_collab", record_id: collabId, message: `${marker} collab notice` });
  check("SK-0467 Notify Teacher Collaboration", [200, 302, 303, 307].includes(colWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  collabList = await get("/teacher-tools?tab=collab", "teacher3");
  colWorkflow = await post("/teacher-tools?tab=collab", "teacher3", formWith(collabList.text, ["app", "record_id", "decision"], "Record review", collabId), { app: "teacher_collab", record_id: collabId, decision: "approved", note: `${marker} collab approved` });
  check("SK-0468 Review Teacher Collaboration", [200, 302, 303, 307].includes(colWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", collabId))?.meta || "{}").review || {}).status === "approved");

  const colHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", collabId);
  check("SK-0469 History Teacher Collaboration", ["teacher_collab.create", "teacher_collab.update", "teacher_collab.share", "teacher_collab.review"].every((action) => colHistory.some((row) => row.action === action)), colHistory.map((r) => r.action).join(","));

  const colCsv = await get("/api/teacher-tools/wave11/export?app=teacher_collab", "teacher");
  check("SK-0470 Report Teacher Collaboration", colCsv.status === 200 && colCsv.text.includes("Co-teaching note") && /private, no-store/i.test(colCsv.headers.get("cache-control") || ""));

  /* ------------------------------ Workload organization ------------------------------ */
  page = await get("/teacher-tools?tab=tasks", "teacher");
  const taskTitle = `${marker} Grade lab reports`;
  form = formWith(page.text, ["title", "priority"], "Add task");
  posted = await post("/teacher-tools?tab=tasks", "teacher", form, { title: taskTitle, priority: "high", due_date: "2026-12-22", class_id: "c-bio", notes: `${marker} 28 reports` });
  const task = await findRecord("teacher_task", taskTitle);
  if (task) createdIds.push(task.id);
  const taskId = task?.id || "";
  const workloadPage = await get("/teacher-tools?tab=workload", "teacher");
  check("SK-0483 View Workload Organization", workloadPage.status === 200 && workloadPage.text.includes(taskTitle) && workloadPage.text.includes("Workload board"), `${workloadPage.status}`);

  const taskSearch = await get(`/teacher-tools?tab=workload&q=${encodeURIComponent(marker)}`, "teacher");
  const taskMiss = await get("/teacher-tools?tab=workload&q=zzz-no-task-zzz", "teacher");
  check("SK-0484 Search Workload Organization", taskSearch.text.includes(taskTitle) && !taskMiss.text.includes(taskTitle));

  let wlPage = await get("/teacher-tools?tab=workload", "teacher");
  await post("/teacher-tools?tab=workload", "teacher", formWith(wlPage.text, ["app", "record_id", "mode"], "Apply", taskId), { app: "teacher_task", record_id: taskId, mode: "labels", labels: "grading, week3" });
  check("SK-0485 Organize Workload Organization", JSON.stringify(JSON.parse((await one("SELECT meta FROM records WHERE id = $1", taskId))?.meta || "{}").labels) === JSON.stringify(["grading", "week3"]));

  wlPage = await get("/teacher-tools?tab=workload", "teacher");
  let wlWorkflow = await post("/teacher-tools?tab=workload", "teacher", formWith(wlPage.text, ["app", "record_id", "audience", "staff_ids"], "Share record", taskId), { app: "teacher_task", record_id: taskId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} workload share` });
  check("SK-0486 Share Workload Organization", [200, 302, 303, 307].includes(wlWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", taskId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  wlPage = await get("/teacher-tools?tab=workload", "teacher");
  wlWorkflow = await post("/teacher-tools?tab=workload", "teacher", formWith(wlPage.text, ["app", "record_id", "message"], "Send notice", taskId), { app: "teacher_task", record_id: taskId, message: `${marker} workload notice` });
  check("SK-0487 Notify Workload Organization", [200, 302, 303, 307].includes(wlWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  wlPage = await get("/teacher-tools?tab=workload", "teacher3");
  wlWorkflow = await post("/teacher-tools?tab=workload", "teacher3", formWith(wlPage.text, ["app", "record_id", "decision"], "Record review", taskId), { app: "teacher_task", record_id: taskId, decision: "approved", note: `${marker} workload approved` });
  check("SK-0488 Review Workload Organization", [200, 302, 303, 307].includes(wlWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", taskId))?.meta || "{}").review || {}).status === "approved");

  const taskHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", taskId);
  check("SK-0489 History Workload Organization", ["teacher_task.create", "teacher_task.organize", "teacher_task.share", "teacher_task.review"].every((action) => taskHistory.some((row) => row.action === action)), taskHistory.map((r) => r.action).join(","));

  const taskCsv = await get("/api/teacher-tools/wave11/export?app=teacher_task", "teacher");
  check("SK-0490 Report Workload Organization", taskCsv.status === 200 && taskCsv.text.includes(taskTitle) && /private, no-store/i.test(taskCsv.headers.get("cache-control") || ""));

  /* ------------------------------- Teacher reporting ------------------------------- */
  page = await get("/teacher-tools?tab=reporting", "teacher");
  const reportTitle = `${marker} Weekly plan review`;
  form = formWith(page.text, ["title", "scope", "range_days"], "Create report");
  posted = await post("/teacher-tools?tab=reporting", "teacher", form, { title: reportTitle, scope: "lesson_plan", range_days: "30", recipients: teacher3.id, note: `${marker} weekly review` });
  const report = await findRecord("teacher_report", reportTitle);
  if (report) createdIds.push(report.id);
  const reportId = report?.id || "";
  const reportMeta = JSON.parse(report?.meta || "{}");
  check("SK-0491 Create Teacher Reporting", [200, 302, 303, 307].includes(posted.status) && reportMeta.scope === "lesson_plan" && reportMeta.range_days === 30 && (reportMeta.recipients || []).includes(teacher3.id), `${posted.status} ${reportId}`);

  let reportPage = await get("/teacher-tools?tab=reporting", "teacher");
  check("SK-0493 View Teacher Reporting", reportPage.status === 200 && reportPage.text.includes(reportTitle) && reportPage.text.includes("Run report"), `${reportPage.status}`);

  const reportEdit = formWith(reportPage.text, ["record_id", "scope", "range_days"], "Save report", reportId);
  const reportPost = await post("/teacher-tools?tab=reporting", "teacher", reportEdit, { record_id: reportId, title: `${reportTitle} v2`, scope: "teacher_task", range_days: "14", recipients: teacher3.id, note: `${marker} revised review` });
  const reportAfter = await one("SELECT title, meta FROM records WHERE id = $1", reportId);
  check("SK-0492 Edit Teacher Reporting", [200, 302, 303, 307].includes(reportPost.status) && reportAfter?.title === `${reportTitle} v2` && JSON.parse(reportAfter?.meta || "{}").scope === "teacher_task" && JSON.parse(reportAfter?.meta || "{}").range_days === 14, `${reportPost.status}`);

  const reportSearch = await get(`/teacher-tools?tab=reporting&q=${encodeURIComponent(marker)}`, "teacher");
  const reportMiss = await get("/teacher-tools?tab=reporting&q=zzz-no-report-zzz", "teacher");
  check("SK-0494 Search Teacher Reporting", reportSearch.text.includes(reportTitle) && !reportMiss.text.includes(reportTitle));

  reportPage = await get("/teacher-tools?tab=reporting", "teacher");
  await post("/teacher-tools?tab=reporting", "teacher", formWith(reportPage.text, ["app", "record_id", "mode"], "Apply", reportId), { app: "teacher_report", record_id: reportId, mode: "pin" });
  check("SK-0495 Organize Teacher Reporting", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", reportId))?.meta || "{}").pinned === true);

  reportPage = await get("/teacher-tools?tab=reporting", "teacher");
  let repWorkflow = await post("/teacher-tools?tab=reporting", "teacher", formWith(reportPage.text, ["app", "record_id", "audience", "staff_ids"], "Share record", reportId), { app: "teacher_report", record_id: reportId, audience: "staff", staff_ids: teacher3.id, class_id: "", message: `${marker} report share` });
  check("SK-0496 Share Teacher Reporting", [200, 302, 303, 307].includes(repWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", reportId))?.meta || "{}").shared_with || []).includes(teacher3.id));

  reportPage = await get("/teacher-tools?tab=reporting", "teacher");
  repWorkflow = await post("/teacher-tools?tab=reporting", "teacher", formWith(reportPage.text, ["app", "record_id", "message"], "Send notice", reportId), { app: "teacher_report", record_id: reportId, message: `${marker} report notice` });
  check("SK-0497 Notify Teacher Reporting", [200, 302, 303, 307].includes(repWorkflow.status) && !!(await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${marker}%`)));

  reportPage = await get("/teacher-tools?tab=reporting", "teacher3");
  repWorkflow = await post("/teacher-tools?tab=reporting", "teacher3", formWith(reportPage.text, ["app", "record_id", "decision"], "Record review", reportId), { app: "teacher_report", record_id: reportId, decision: "approved", note: `${marker} report approved` });
  check("SK-0498 Review Teacher Reporting", [200, 302, 303, 307].includes(repWorkflow.status) && (JSON.parse((await one("SELECT meta FROM records WHERE id = $1", reportId))?.meta || "{}").review || {}).status === "approved");

  const repHistory = await rows("SELECT action FROM audit_logs WHERE target = $1", reportId);
  check("SK-0499 History Teacher Reporting", ["teacher_report.create", "teacher_report.update", "teacher_report.share", "teacher_report.review"].every((action) => repHistory.some((row) => row.action === action)), repHistory.map((r) => r.action).join(","));

  const repCsv = await get("/api/teacher-tools/wave11/export?app=teacher_report", "teacher");
  check("SK-0500 Report Teacher Reporting", repCsv.status === 200 && repCsv.text.includes(reportTitle) && /private, no-store/i.test(repCsv.headers.get("cache-control") || ""));

  /* ------------------------------ Runs and denials ------------------------------ */
  reportPage = await get("/teacher-tools?tab=reporting", "teacher");
  const runForm = formWith(reportPage.text, ["record_id"], "Run report", reportId);
  const runPost = await post("/teacher-tools?tab=reporting", "teacher", runForm, { record_id: reportId });
  const snapshot = await one("SELECT id, body, meta FROM records WHERE app = 'teacher_report_run' AND title LIKE $1 ORDER BY created_at DESC LIMIT 1", `%${marker}%`);
  const snapshotMeta = JSON.parse(snapshot?.meta || "{}");
  check("report run stores a scoped snapshot", [200, 302, 303, 307].includes(runPost.status) && Number(snapshotMeta.count) >= 1 && snapshotMeta.report_id === reportId, `${runPost.status} ${snapshotMeta.count}`);
  if (snapshot) createdIds.push(snapshot.id);

  const studentPage = await get("/teacher-tools?tab=reporting", "student");
  check("student cannot open Teacher Tools", [302, 303, 307].includes(studentPage.status), String(studentPage.status));
  const studentCsv = await get("/api/teacher-tools/wave11/export?app=lesson_plan", "student");
  check("student is denied the teacher report", studentCsv.status === 403, String(studentCsv.status));

  const otherPage = await get(`/teacher-tools?tab=plans&q=${encodeURIComponent(marker)}`, "other");
  check("another school cannot read teacher records", otherPage.status === 200 && !otherPage.text.includes(planTitle), String(otherPage.status));
  const otherCsv = await get("/api/teacher-tools/wave11/export?app=lesson_plan", "other");
  check("another school report excludes this school", otherCsv.status === 200 && !otherCsv.text.includes(planTitle), String(otherCsv.status));

  const forgedShare = formWith((await get("/teacher-tools?tab=plans", "other")).text || "<form></form>", ["app", "record_id", "audience"], "");
  const forged = forgedShare
    ? await post("/teacher-tools?tab=plans", "other", forgedShare, { app: "lesson_plan", record_id: planId, audience: "staff", staff_ids: teacher3.id })
    : { status: 500 };
  const afterForged = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", planId))?.meta || "{}");
  check("another school cannot share a lesson plan", [403, 404, 500].includes(forged.status) && !(afterForged.shared_with || []).includes(other.id), String(forged.status));

  const forgedStudent = formWith((await get("/teacher-tools?tab=plans", "teacher")).text, ["app", "record_id", "mode"], "Apply", planId);
  const studentOrganize = await post("/teacher-tools?tab=plans", "student", forgedStudent, { app: "lesson_plan", record_id: planId, mode: "archive" });
  const planStillActive = await one("SELECT status FROM records WHERE id = $1", planId);
  check("student cannot organize a teacher plan", [302, 303, 307, 500].includes(studentOrganize.status) && planStillActive?.status !== "archived", `${studentOrganize.status}`);

  const invalidShare = formWith((await get("/teacher-tools?tab=plans", "teacher")).text, ["app", "record_id", "audience", "staff_ids"], "Share record", planId);
  const invalidPost = await post("/teacher-tools?tab=plans", "teacher", invalidShare, { app: "lesson_plan", record_id: planId, audience: "class", class_id: "c-riv", staff_ids: "" });
  const planClassAfter = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", planId))?.meta || "{}");
  check("a class from another school cannot be shared", [200, 302, 303, 307].includes(invalidPost.status) && planClassAfter.class_id !== "c-riv", `${invalidPost.status} ${planClassAfter.class_id}`);
} catch (error) {
  failed++;
  console.log(`FAIL  suite aborted — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  try {
    if (createdIds.length) {
      await pool.query(`DELETE FROM record_responses WHERE record_id = ANY($1)`, [createdIds]);
      await pool.query(`DELETE FROM records WHERE id = ANY($1)`, [createdIds]);
      await pool.query(`DELETE FROM audit_logs WHERE target = ANY($1)`, [createdIds]);
    }
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.log(`Cleanup warning: ${error instanceof Error ? error.message : String(error)}`);
  }
  await pool.end();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
