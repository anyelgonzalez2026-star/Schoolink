/**
 * Classroom discussions/spaces and assignment templates audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/classroom-assignments-extra-test.mjs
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
const topicTitle = `Discussion Audit ${suffix}`;
const topicEdited = `Discussion Audit Edited ${suffix}`;
const spaceName = `Space Audit ${suffix}`;
const spaceEdited = `Space Audit Edited ${suffix}`;
const templateTitle = `Template Audit ${suffix}`;
const tokens = {
  teacher: `ca-teacher-${suffix}`,
  teacher3: `ca-teacher3-${suffix}`,
  other: `ca-other-${suffix}`,
  admin: `ca-admin-${suffix}`,
  student: `ca-student-${suffix}`,
  parent: `ca-parent-${suffix}`,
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
      if (name && !name.startsWith("$ACTION")) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && !(name in inputs)) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], contains = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!contains || form.html.includes(contains))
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
async function count(sql, ...params) { return Number((await pool.query(sql, params)).rows[0]?.n || 0); }

const started = new Date().toISOString();
let topicId = "";
let spaceId = "";
let templateId = "";
let appliedAssignmentId = "";
try {
  const fixtures = {
    teacher: await one("SELECT id FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    teacher3: await one("SELECT id FROM users WHERE id = 'u-teacher3' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    student: await one("SELECT id FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Classroom assignment fixtures are missing.");
  await pool.query("DELETE FROM records WHERE app IN ('class_discussion_topic','class_discussion_post','class_space','assignment_template') AND (title LIKE $1 OR body LIKE $1)", [`%${suffix}%`]);
  await pool.query("DELETE FROM assignments WHERE title LIKE $1", [`%${suffix}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["admin", "u-admin"], ["student", "u-student"], ["parent", "u-parent"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }

  // ---------------------------------------------------------- Discussion
  const list = await get("/classroom/c-bio/discussion", "teacher");
  check("class teacher opens discussion management", list.status === 200 && list.text.includes("Class discussion") && list.text.includes("Start a discussion"), String(list.status));
  const createForm = findForm(list.text, ["class_id", "title", "body"], "Create draft");
  check("discussion create form has real fields", !!createForm);
  await post("/classroom/c-bio/discussion", "teacher", createForm, {
    class_id: "c-bio", title: topicTitle, category: "Lab reflection", body: `What controls transport across the membrane? ${suffix}`,
  });
  const created = await one("SELECT * FROM records WHERE app = 'class_discussion_topic' AND school_id = 's-northfield' AND title = $1 ORDER BY created_at DESC LIMIT 1", topicTitle);
  topicId = created?.id || "";
  check("discussion create stores a private draft for the class", !!created && created.status === "draft" && JSON.parse(created.meta || "{}").class_id === "c-bio", created?.status);
  check("discussion create records the author", created?.owner_id === "u-teacher");

  const detail = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "teacher");
  check("discussion view renders the saved prompt", detail.status === 200 && detail.text.includes(topicTitle) && detail.text.includes("What controls transport"));
  const draftStudent = await get("/classroom/c-bio/discussion", "student");
  check("student cannot see a draft discussion", draftStudent.status === 200 && !draftStudent.text.includes(topicTitle), String(draftStudent.status));
  const draftOtherClass = await get("/classroom/c-chem/discussion", "teacher3");
  check("another class teacher cannot open this class discussion", draftOtherClass.status === 404, String(draftOtherClass.status));

  const editForm = findForm(detail.text, ["topic_id", "title", "body"], "Save changes");
  await post("/classroom/c-bio/discussion", "teacher", editForm, {
    class_id: "c-bio", topic_id: topicId, title: topicEdited, category: "Lab reflection", body: `Edited prompt for the discussion audit ${suffix}.`,
  });
  const edited = await one("SELECT * FROM records WHERE id = $1", topicId);
  check("discussion edit persists title and prompt", edited?.title === topicEdited && edited?.body?.includes("Edited prompt"));

  const search = await get(`/classroom/c-bio/discussion?q=${encodeURIComponent("Edited")}`, "teacher");
  check("discussion search finds the edited thread", search.status === 200 && search.text.includes(topicEdited));
  const noMatch = await get("/classroom/c-bio/discussion?q=zz-no-discussion", "teacher");
  check("discussion search hides a non-match", !noMatch.text.includes(topicEdited));

  const pinForm = findForm(detail.text, ["topic_id"], "organize_action");
  await post("/classroom/c-bio/discussion", "teacher", pinForm, { class_id: "c-bio", topic_id: topicId, organize_action: "pin" });
  let topicMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", topicId))?.meta || "{}");
  check("discussion organize pins the thread", topicMeta.pinned === true);

  const lockPage = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "teacher");
  const lockForm = findForm(lockPage.text, ["topic_id"], "organize_action");
  await post("/classroom/c-bio/discussion", "teacher", lockForm, { class_id: "c-bio", topic_id: topicId, organize_action: "lock" });
  topicMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", topicId))?.meta || "{}");
  check("discussion organize locks replies", topicMeta.locked === true);
  const lockedPage = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "teacher");
  const studentLocked = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "student");
  check("locked discussion hides the reply form from students", !studentLocked.text.includes("Post reply"));
  const unlockForm = findForm(lockedPage.text, ["topic_id"], "organize_action");
  await post("/classroom/c-bio/discussion", "teacher", unlockForm, { class_id: "c-bio", topic_id: topicId, organize_action: "lock" });
  topicMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", topicId))?.meta || "{}");
  check("discussion unlock reopens replies", topicMeta.locked === false);

  const familiesShare = findForm(lockedPage.text, ["topic_id", "audience"], "Save audience");
  await post("/classroom/c-bio/discussion", "teacher", familiesShare, { class_id: "c-bio", topic_id: topicId, audience: "families" });
  let visibility = (await one("SELECT visibility FROM records WHERE id = $1", topicId))?.visibility;
  check("discussion share saves the chosen audience", visibility === "families", visibility);
  await post("/classroom/c-bio/discussion", "teacher", familiesShare, { class_id: "c-bio", topic_id: topicId, audience: "class" });

  const reviewForm = findForm(lockedPage.text, ["topic_id", "review_note"], "Publish");
  await post("/classroom/c-bio/discussion", "teacher", reviewForm, { class_id: "c-bio", topic_id: topicId, decision: "publish", review_note: `Reviewed ${suffix}` });
  const reviewed = await one("SELECT status, meta FROM records WHERE id = $1", topicId);
  check("discussion review publishes and stores the note", reviewed?.status === "published" && JSON.parse(reviewed.meta || "{}").review_note === `Reviewed ${suffix}`, reviewed?.status);

  const published = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "student");
  check("student sees a published discussion", published.status === 200 && published.text.includes(topicEdited) && published.text.includes("Edited prompt"));
  check("student cannot see staff discussion controls", !published.text.includes("Start a discussion") && !published.text.includes("Notify audience"));
  const parentView = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "parent");
  check("verified parent reads the published discussion", parentView.status === 200 && parentView.text.includes(topicEdited), String(parentView.status));
  const otherSchool = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "other");
  check("another school cannot read the discussion", otherSchool.status === 404, String(otherSchool.status));

  const replyForm = findForm(published.text, ["topic_id", "body"], "Post reply");
  check("published discussion exposes a reply form", !!replyForm);
  await post("/classroom/c-bio/discussion", "student", replyForm, { class_id: "c-bio", topic_id: topicId, body: `Student reply ${suffix}` });
  const reply = await one("SELECT * FROM records WHERE app = 'class_discussion_post' AND owner_id = 'u-student' AND body = $1", `Student reply ${suffix}`);
  check("student reply persists against the topic", !!reply && JSON.parse(reply.meta || "{}").topic_id === topicId);

  const washed = await get(`/classroom/c-bio/discussion?topic=${topicId}`, "teacher");
  const notifyForm = findForm(washed.text, ["topic_id"], "Notify audience");
  await post("/classroom/c-bio/discussion", "teacher", notifyForm, { class_id: "c-bio", topic_id: topicId });
  check("discussion notify reaches the student", !!(await one("SELECT id FROM notifications WHERE user_id = 'u-student' AND title = $1 AND created_at >= $2", `Class discussion: ${topicEdited}`, started)));
  check("discussion notify reaches the verified parent", !!(await one("SELECT id FROM notifications WHERE user_id = 'u-parent' AND title = $1 AND created_at >= $2", `Class discussion: ${topicEdited}`, started)));

  const discussionCsv = await get("/api/classroom/c-bio/discussion/export", "teacher");
  check("staff discussion CSV exports the scoped topic and replies", discussionCsv.status === 200 && (discussionCsv.headers.get("content-type") || "").includes("text/csv") && discussionCsv.text.includes(topicEdited) && discussionCsv.text.includes("Replies"), String(discussionCsv.status));
  check("discussion CSV is private", (discussionCsv.headers.get("cache-control") || "").includes("no-store"));
  const discussionCsvStudent = await get("/api/classroom/c-bio/discussion/export", "student");
  check("student cannot export discussions", discussionCsvStudent.status === 403, String(discussionCsvStudent.status));
  const discussionCsvOther = await get("/api/classroom/c-bio/discussion/export", "other");
  check("another school cannot export discussions", discussionCsvOther.status === 404, String(discussionCsvOther.status));
  check("discussion actions write audit history", (await count("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action LIKE 'class_discussion.%' AND target = $1", topicId)) >= 5);

  // ---------------------------------------------------------- Spaces
  const spaces = await get("/classroom/c-bio/spaces", "teacher");
  check("class teacher opens class spaces", spaces.status === 200 && spaces.text.includes("Class spaces") && spaces.text.includes("Create a space"), String(spaces.status));
  const spaceForm = findForm(spaces.text, ["class_id", "name", "kind", "location", "capacity", "notes"], "Create draft");
  await post("/classroom/c-bio/spaces", "teacher", spaceForm, {
    class_id: "c-bio", name: spaceName, kind: "Lab", location: "Room 204", capacity: "24", notes: `Wipe benches after use ${suffix}`,
  });
  const space = await one("SELECT * FROM records WHERE app = 'class_space' AND title = $1 ORDER BY created_at DESC LIMIT 1", spaceName);
  spaceId = space?.id || "";
  const spaceMeta = JSON.parse(space?.meta || "{}");
  check("space create stores a draft with location and seats", !!space && space.status === "draft" && spaceMeta.class_id === "c-bio" && spaceMeta.capacity === 24, space?.status);
  const spaceDetail = await get(`/classroom/c-bio/spaces?space=${spaceId}`, "teacher");
  check("space view renders the saved guidance", spaceDetail.status === 200 && spaceDetail.text.includes(spaceName) && spaceDetail.text.includes("Wipe benches"));
  const spaceDraftStudent = await get("/classroom/c-bio/spaces", "student");
  check("student cannot see a draft space", !spaceDraftStudent.text.includes(spaceName));

  const spaceEdit = findForm(spaceDetail.text, ["space_id", "name", "location", "capacity", "notes"], "Save changes");
  await post("/classroom/c-bio/spaces", "teacher", spaceEdit, {
    class_id: "c-bio", space_id: spaceId, name: spaceEdited, kind: "Lab", location: "Room 210", capacity: "18", notes: `Edited guidance ${suffix}`,
  });
  const spaceEditedRow = await one("SELECT title, meta FROM records WHERE id = $1", spaceId);
  check("space edit persists name, location and seats", spaceEditedRow?.title === spaceEdited && JSON.parse(spaceEditedRow.meta || "{}").location === "Room 210" && JSON.parse(spaceEditedRow.meta || "{}").capacity === 18);

  const spaceSearch = await get(`/classroom/c-bio/spaces?q=${encodeURIComponent("Edited")}`, "teacher");
  check("space search finds the edited space", spaceSearch.text.includes(spaceEdited));
  const spaceNoMatch = await get("/classroom/c-bio/spaces?q=zz-no-space", "teacher");
  check("space search hides a non-match", !spaceNoMatch.text.includes(spaceEdited));

  const spaceShare = findForm(spaceDetail.text, ["space_id", "audience"], "Save audience");
  await post("/classroom/c-bio/spaces", "teacher", spaceShare, { class_id: "c-bio", space_id: spaceId, audience: "class" });
  const spaceReview = findForm(spaceDetail.text, ["space_id", "review_note"], "Publish");
  await post("/classroom/c-bio/spaces", "teacher", spaceReview, { class_id: "c-bio", space_id: spaceId, decision: "publish", review_note: `Ready ${suffix}` });
  const publishedSpace = await one("SELECT status, meta FROM records WHERE id = $1", spaceId);
  check("space review publishes with a readiness note", publishedSpace?.status === "published" && JSON.parse(publishedSpace.meta || "{}").review_note === `Ready ${suffix}`);

  const studentSpaces = await get("/classroom/c-bio/spaces", "student");
  check("student sees the published space and location", studentSpaces.text.includes(spaceEdited) && studentSpaces.text.includes("Room 210"));
  const parentSpaces = await get("/classroom/c-bio/spaces", "parent");
  check("verified parent reads the published space", parentSpaces.status === 200 && parentSpaces.text.includes(spaceEdited), String(parentSpaces.status));
  const spaceOtherSchool = await get("/classroom/c-bio/spaces", "other");
  check("another school cannot read class spaces", spaceOtherSchool.status === 404, String(spaceOtherSchool.status));

  const spaceAfter = await get(`/classroom/c-bio/spaces?space=${spaceId}`, "teacher");
  const notifySpace = findForm(spaceAfter.text, ["space_id"], "Notify audience");
  await post("/classroom/c-bio/spaces", "teacher", notifySpace, { class_id: "c-bio", space_id: spaceId });
  check("space notify reaches the student", !!(await one("SELECT id FROM notifications WHERE user_id = 'u-student' AND title = $1 AND created_at >= $2", `Class space: ${spaceEdited}`, started)));

  const archiveForm = findForm(spaceAfter.text, ["space_id"], "Archive space");
  await post("/classroom/c-bio/spaces", "teacher", archiveForm, { class_id: "c-bio", space_id: spaceId });
  check("space archive hides it from students", !(await get("/classroom/c-bio/spaces", "student")).text.includes(spaceEdited));
  const archivedPage = await get(`/classroom/c-bio/spaces?space=${spaceId}`, "teacher");
  const restoreForm = findForm(archivedPage.text, ["space_id"], "Restore space");
  await post("/classroom/c-bio/spaces", "teacher", restoreForm, { class_id: "c-bio", space_id: spaceId });
  check("space restore brings it back", (await get("/classroom/c-bio/spaces", "student")).text.includes(spaceEdited));

  const spaceCsv = await get("/api/classroom/c-bio/spaces/export", "teacher");
  check("staff space CSV exports the space and seats", spaceCsv.status === 200 && spaceCsv.text.includes(spaceEdited) && spaceCsv.text.includes("Room 210"), String(spaceCsv.status));
  const spaceCsvStudent = await get("/api/classroom/c-bio/spaces/export", "student");
  check("student cannot export spaces", spaceCsvStudent.status === 403, String(spaceCsvStudent.status));
  check("space actions write audit history", (await count("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action LIKE 'class_space.%' AND target = $1", spaceId)) >= 4);

  // ---------------------------------------------------------- Assignment templates
  const templates = await get("/assignments/templates", "teacher");
  check("teacher opens assignment templates", templates.status === 200 && templates.text.includes("Teaching templates") && templates.text.includes("Create a template"), String(templates.status));
  const templateCreate = findForm(templates.text, ["title", "instructions", "type", "points", "rubric"], "Create draft");
  await post("/assignments/templates", "teacher", templateCreate, {
    title: templateTitle, type: "lab", points: "60", instructions: `Write a lab report ${suffix}`, rubric: "Question | 20\nEvidence | 20\nWriting | 20", assignment_id: "",
  });
  const template = await one("SELECT * FROM records WHERE app = 'assignment_template' AND title = $1 ORDER BY created_at DESC LIMIT 1", templateTitle);
  templateId = template?.id || "";
  check("template create stores a private draft", !!template && template.status === "draft" && template.visibility === "private" && template.owner_id === "u-teacher", template?.status);

  const templateDetail = await get(`/assignments/templates?template=${templateId}`, "teacher");
  check("template view renders instructions and rubric", templateDetail.status === 200 && templateDetail.text.includes(templateTitle) && templateDetail.text.includes("Evidence | 20"));
  const templateEdit = findForm(templateDetail.text, ["template_id", "title", "instructions", "points", "rubric"], "Save changes");
  await post("/assignments/templates", "teacher", templateEdit, {
    template_id: templateId, title: `${templateTitle} edited`, type: "lab", points: "75", instructions: `Edited template instructions ${suffix}`, rubric: "Question | 30\nEvidence | 30\nWriting | 15",
  });
  const editedTemplate = await one("SELECT title, meta FROM records WHERE id = $1", templateId);
  const editedTemplateMeta = JSON.parse(editedTemplate?.meta || "{}");
  check("template edit persists text, points and rubric", editedTemplate?.title === `${templateTitle} edited` && editedTemplateMeta.points === 75 && editedTemplateMeta.rubric.includes("Question | 30"));

  const templateSearch = await get(`/assignments/templates?q=${encodeURIComponent("Edited template")}`, "teacher");
  check("template search finds the edited template", templateSearch.text.includes(`${templateTitle} edited`));
  const templateNoMatch = await get("/assignments/templates?q=zz-no-template", "teacher");
  check("template search hides a non-match", !templateNoMatch.text.includes(`${templateTitle} edited`));

  const duplicateForm = findForm(templateDetail.text, ["template_id"], "Duplicate template");
  await post("/assignments/templates", "teacher", duplicateForm, { template_id: templateId });
  const duplicate = await one("SELECT * FROM records WHERE app = 'assignment_template' AND title = $1 AND owner_id = 'u-teacher'", `${templateTitle} edited copy`);
  check("template duplicate creates a private owner copy", !!duplicate && duplicate.status === "draft" && duplicate.visibility === "private");

  const shareForm = findForm(templateDetail.text, ["template_id", "staff_ids"], "Save sharing");
  await post("/assignments/templates", "teacher", shareForm, { template_id: templateId, staff_ids: "u-teacher3" });
  const sharedTemplate = await one("SELECT visibility, meta FROM records WHERE id = $1", templateId);
  check("template share stores the selected staff", sharedTemplate?.visibility === "staff" && (JSON.parse(sharedTemplate.meta || "{}").shared_with || []).includes("u-teacher3"));
  const sharedView = await get(`/assignments/templates?template=${templateId}`, "teacher3");
  check("shared teacher reads the template", sharedView.status === 200 && sharedView.text.includes(`${templateTitle} edited`), String(sharedView.status));
  const templateStudentDenied = await get("/assignments/templates", "student");
  check("student cannot open assignment templates", [302, 303, 307].includes(templateStudentDenied.status), String(templateStudentDenied.status));

  const reviewTemplate = findForm(templateDetail.text, ["template_id", "review_note"], "Publish");
  await post("/assignments/templates", "teacher", reviewTemplate, { template_id: templateId, decision: "publish", review_note: `Ready ${suffix}` });
  const publishedTemplate = await one("SELECT status, meta FROM records WHERE id = $1", templateId);
  check("template review publishes with a note", publishedTemplate?.status === "published" && JSON.parse(publishedTemplate.meta || "{}").review_note === `Ready ${suffix}`);

  const publishedTemplatePage = await get(`/assignments/templates?template=${templateId}`, "teacher");
  const notifyTemplate = findForm(publishedTemplatePage.text, ["template_id"], "Notify shared staff");
  await post("/assignments/templates", "teacher", notifyTemplate, { template_id: templateId });
  check("template notify reaches shared staff", !!(await one("SELECT id FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE $1 AND created_at >= $2", `Assignment template:%${suffix}%`, started)));

  const applyPage = await get(`/assignments/templates?template=${templateId}`, "teacher");
  const applyForm = findForm(applyPage.text, ["template_id", "class_id", "due_at"], "Create assignment and notify class");
  await post("/assignments/templates", "teacher", applyForm, { template_id: templateId, class_id: "c-bio", due_at: "2026-12-20T17:00" });
  const applied = await one("SELECT * FROM assignments WHERE school_id = 's-northfield' AND class_id = 'c-bio' AND title = $1", `${templateTitle} edited`);
  appliedAssignmentId = applied?.id || "";
  check("template apply creates a published class assignment", !!applied && applied.status === "published" && Number(applied.points) === 75);
  check("template apply notifies the class", !!(await one("SELECT id FROM notifications WHERE user_id = 'u-student' AND title = $1 AND created_at >= $2", `New assignment: ${templateTitle} edited`, started)));

  const templateCsv = await get("/api/assignments/templates/export", "teacher");
  check("staff template CSV exports the scoped templates", templateCsv.status === 200 && templateCsv.text.includes(`${templateTitle} edited`) && templateCsv.text.includes("Points"), String(templateCsv.status));
  const templateCsvStudent = await get("/api/assignments/templates/export", "student");
  check("student cannot export templates", templateCsvStudent.status === 403, String(templateCsvStudent.status));
  const templateCsvAnon = await fetch(`${BASE}/api/assignments/templates/export`);
  check("signed-out template export is denied", [401, 403].includes(templateCsvAnon.status), String(templateCsvAnon.status));
  check("template actions write audit history", (await count("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action LIKE 'assignment.template.%' AND created_at >= $1", started)) >= 5);
} catch (error) {
  failed++;
  console.error("Classroom/assignment extra audit crashed:", error);
} finally {
  await pool.query("DELETE FROM records WHERE app IN ('class_discussion_topic','class_discussion_post','class_space','assignment_template') AND (title LIKE $1 OR body LIKE $1 OR meta LIKE $1)", [`%${suffix}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${suffix}%`]);
  if (templateId) await pool.query("DELETE FROM records WHERE app = 'assignment_template' AND title LIKE $1", [`%${suffix}%`]);
  if (appliedAssignmentId) await pool.query("DELETE FROM assignments WHERE id = $1", [appliedAssignmentId]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND (action LIKE 'class_discussion.%' OR action LIKE 'class_space.%' OR action LIKE 'assignment.template.%')", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nClassroom/assignment extra suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
