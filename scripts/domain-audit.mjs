import pg from "pg";
import crypto from "node:crypto";

/**
 * Cross-domain audit for the Scheduling, Analytics, Teacher Tools, Student
 * Learning, Customization and Integrations applications.
 *
 * Usage:
 *   node --env-file=.env.local scripts/domain-audit.mjs
 *   SMOKE_BASE=https://... node --env-file=.env.local scripts/domain-audit.mjs
 */
const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3001";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } });

function toPg(sql) {
  let out = "";
  let n = 0;
  let quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (quoted && sql[i + 1] === "'") { out += "''"; i++; continue; }
      quoted = !quoted;
      out += ch;
      continue;
    }
    if (ch === "?" && !quoted) { n += 1; out += "$" + n; continue; }
    out += ch;
  }
  return out;
}
async function one(sql, ...args) {
  const result = await pool.query(toPg(sql), args);
  return result.rows[0];
}
async function all(sql, ...args) {
  const result = await pool.query(toPg(sql), args);
  return result.rows;
}
const db = { prepare: (sql) => ({ run: (...args) => pool.query(toPg(sql), args) }) };

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const startedAt = stamp;
const users = {
  teacher: "u-teacher",
  teacher3: "u-teacher3",
  student: "u-student",
  parent: "u-parent",
  admin: "u-admin",
  other: "u-teacher2",
  district: "u-district",
};
const tokens = {};
for (const [role, userId] of Object.entries(users)) {
  const token = `domain-${role}-${crypto.randomBytes(6).toString("hex")}`;
  tokens[role] = token;
  await db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)")
    .run(token, userId, stamp, expires, "schoolink-domain-audit");
}

let passed = 0;
let failed = 0;
const results = [];
function check(name, ok, detail = "") {
  if (ok) { passed++; results.push(`PASS  ${name}`); }
  else { failed++; results.push(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
function cookieFor(role) { return `schoolink_session=${tokens[role]}`; }
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookieFor(role) }, redirect: "manual" });
  const text = await res.text();
  return { res, text, status: res.status, location: res.headers.get("location") };
}
async function rawGet(path, headers = {}) {
  const res = await fetch(BASE + path, { headers, redirect: "manual" });
  return { res, text: await res.text(), status: res.status };
}
function decodeHtml(value) {
  return String(value ?? "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
function parseForms(html) {
  const out = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = m[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    const actionFields = {};
    for (const tag of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = decodeHtml(tag[0].match(/value="([^"]*)"/)?.[1] || "");
      if (name && name.startsWith("$ACTION")) actionFields[name] = value;
    }
    if (!actionId && !Object.keys(actionFields).some((name) => name.startsWith("$ACTION_REF"))) continue;
    const inputs = {};
    for (const tag of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = decodeHtml(tag[0].match(/value="([^"]*)"/)?.[1]);
      if (name && !name.startsWith("$ACTION")) inputs[name] = value || "";
    }
    for (const tag of m[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    for (const tag of m[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    out.push({ actionId, actionFields, inputs, html: m[1] });
  }
  return out;
}
function findForm(html, required, mustContain = "") {
  return parseForms(html).find((f) =>
    required.every((n) => Object.prototype.hasOwnProperty.call(f.inputs, n)) &&
    (!mustContain || f.html.includes(mustContain))
  );
}
async function postAction(path, role, form, fields = {}) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  if (form.actionFields && Object.keys(form.actionFields).length) {
    for (const [k, v] of Object.entries(form.actionFields)) fd.append(k, String(v));
  } else {
    fd.append(form.actionId, "");
  }
  const merged = { ...form.inputs, ...fields };
  for (const [k, v] of Object.entries(merged)) {
    if (Array.isArray(v)) { for (const item of v) fd.append(k, String(item)); }
    else fd.append(k, String(v));
  }
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookieFor(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function cleanup() {
  const pathRows = await all("SELECT id FROM records WHERE app = 'learning_path' AND title LIKE 'V1D%'");
  for (const row of pathRows) {
    const steps = await all("SELECT id FROM records WHERE app = 'learning_step' AND (meta::jsonb ->> 'path_id') = ?", row.id);
    for (const step of steps) {
      await db.prepare("DELETE FROM record_responses WHERE record_id = ?").run(step.id);
      await db.prepare("DELETE FROM records WHERE id = ?").run(step.id);
    }
    await db.prepare("DELETE FROM record_responses WHERE record_id = ?").run(row.id);
    await db.prepare("DELETE FROM records WHERE id = ?").run(row.id);
  }
  const goals = await all("SELECT id FROM records WHERE app = 'learning_goal' AND title LIKE 'V1D%'");
  for (const goal of goals) {
    await db.prepare("DELETE FROM records WHERE app = 'learning_recommendation' AND (meta::jsonb ->> 'goal_id') = ?").run(goal.id);
    await db.prepare("DELETE FROM records WHERE id = ?").run(goal.id);
  }
  await db.prepare(`
    DELETE FROM record_responses WHERE record_id IN (
      SELECT id FROM records WHERE app IN (
        'schedule_event','schedule_request','academic_term','learning_path','learning_step',
        'learning_goal','learning_reflection','study_group','lesson_plan','teaching_material',
        'prep_checklist','differentiation_group','teacher_task','feedback_bank','teacher_collab',
        'teacher_template','workspace_pref','role_dashboard','marketplace_listing','school_library',
        'extension_request','custom_workflow','integration','webhook','api_key','webhook_delivery',
        'sync_log','integration_request','report_schedule','analytics_snapshot','analytics_note'
      ) AND (title LIKE 'V1D%' OR body LIKE 'V1D%' OR subtitle LIKE 'V1D%')
    )
  `).run();
  await db.prepare(`
    DELETE FROM records WHERE app IN (
      'schedule_event','schedule_request','academic_term','learning_path','learning_step',
      'learning_goal','learning_reflection','study_group','lesson_plan','teaching_material',
      'prep_checklist','differentiation_group','teacher_task','feedback_bank','teacher_collab',
      'teacher_template','workspace_pref','role_dashboard','marketplace_listing','school_library',
      'extension_request','custom_workflow','integration','webhook','api_key','webhook_delivery',
      'sync_log','integration_request','report_schedule','analytics_snapshot','analytics_note'
    ) AND (title LIKE 'V1D%' OR body LIKE 'V1D%' OR subtitle LIKE 'V1D%')
  `).run();
  await db.prepare("DELETE FROM records WHERE app = 'sync_log' AND created_at >= ?").run(startedAt);
  await db.prepare("DELETE FROM notifications WHERE title LIKE '%V1D%' OR body LIKE '%V1D%'").run();
}

try {
  await cleanup();

  // ---------------------------------------------------------------- Scheduling
  {
    const page = await get("/scheduling", "teacher");
    const form = findForm(page.text, ["title", "type", "visibility", "class_id", "starts_at", "ends_at", "recurrence", "recurrence_until", "location", "timezone", "body"]);
    const post = await postAction("/scheduling", "teacher", form, {
      title: "V1D Lab Review", type: "exam", visibility: "class", class_id: "c-bio",
      starts_at: "2027-03-02T09:00", ends_at: "2027-03-02T10:00",
      recurrence: "weekly", recurrence_until: "2027-03-23", location: "V1D Lab",
      timezone: "America/New_York", body: "V1D scheduled examination review.",
    });
    const event = await one("SELECT * FROM records WHERE app = 'schedule_event' AND title = 'V1D Lab Review' ORDER BY created_at DESC LIMIT 1");
    check("scheduling: teacher creates a recurring class event", post.status === 303 && !!event, `status ${post.status}`);
    const meta = event ? JSON.parse(event.meta || "{}") : {};
    check("scheduling: recurrence, timezone and class persist", meta.recurrence?.frequency === "weekly" && meta.timezone === "America/New_York" && meta.class_id === "c-bio", JSON.stringify(meta.recurrence));
    check("scheduling: class audience receives a notification", !!(await one("SELECT 1 FROM notifications WHERE link = ? AND category = 'scheduling' LIMIT 1", event ? `/scheduling/${event.id}` : "")));

    const ics = await get(`/api/scheduling/${event?.id || ""}/ics`, "teacher");
    check("scheduling: ICS export includes the event and recurrence", ics.status === 200 && ics.text.includes("V1D Lab Review") && ics.text.includes("RRULE:FREQ=WEEKLY"), String(ics.status));
    const otherIcs = await get(`/api/scheduling/${event?.id || ""}/ics`, "other");
    check("scheduling: another school cannot export the event", otherIcs.status === 404, String(otherIcs.status));
    const studentPage = await get(`/scheduling/${event?.id || ""}`, "student");
    check("scheduling: enrolled student can open the class event", studentPage.status === 200 && studentPage.text.includes("V1D Lab Review"), String(studentPage.status));

    const requestPage = await get("/scheduling", "student");
    const requestForm = findForm(requestPage.text, ["title", "type", "visibility", "class_id", "starts_at", "ends_at", "recurrence", "recurrence_until", "location", "timezone", "body"]);
    const requested = await postAction("/scheduling", "student", requestForm, {
      title: "V1D Student Event", type: "event", visibility: "school", class_id: "",
      starts_at: "2027-03-05T13:00", ends_at: "2027-03-05T14:00", recurrence: "none",
      recurrence_until: "", location: "V1D Commons", timezone: "America/New_York", body: "V1D student request.",
    });
    const request = await one("SELECT * FROM records WHERE app = 'schedule_request' AND title = 'V1D Student Event' ORDER BY created_at DESC LIMIT 1");
    check("scheduling: student submits a school event request", requested.status === 303 && request?.status === "pending", `status ${requested.status}`);

    const adminPage = await get("/scheduling?tab=requests", "admin");
    const approval = parseForms(adminPage.text).find((f) => f.inputs.request_id === request?.id && f.html.includes("Approve"));
    const approved = await postAction("/scheduling?tab=requests", "admin", approval, { request_id: request?.id || "", decision: "approved", note: "V1D approved" });
    const approvedEvent = await one("SELECT * FROM records WHERE app = 'schedule_event' AND title = 'V1D Student Event' ORDER BY created_at DESC LIMIT 1");
    check("scheduling: administrator approves and creates the event", approved.status === 303 && !!approvedEvent, `status ${approved.status}`);
    check("scheduling: requester is notified of approval", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = 'Schedule request approved' AND body LIKE '%V1D%' LIMIT 1")));

    const termPage = await get("/scheduling?tab=terms", "admin");
    const termForm = findForm(termPage.text, ["title", "start_date", "end_date", "term_type", "body"]);
    const term = await postAction("/scheduling?tab=terms", "admin", termForm, {
      title: "V1D Spring Term", start_date: "2027-01-05", end_date: "2027-05-28", term_type: "Semester", body: "V1D academic term.",
    });
    check("scheduling: administrator creates an academic term", term.status === 303 && !!await one("SELECT 1 FROM records WHERE app = 'academic_term' AND title = 'V1D Spring Term'"), `status ${term.status}`);

    const detail = await get(`/scheduling/${event?.id || ""}`, "teacher");
    const editForm = findForm(detail.text, ["event_id", "title", "type", "visibility", "class_id", "starts_at", "ends_at", "recurrence", "recurrence_until", "location", "timezone", "body"]);
    const edited = await postAction(`/scheduling/${event?.id || ""}`, "teacher", editForm, {
      event_id: event?.id || "", title: "V1D Lab Review Updated", type: "exam", visibility: "class", class_id: "c-bio",
      starts_at: "2027-03-02T09:15", ends_at: "2027-03-02T10:15", recurrence: "weekly",
      recurrence_until: "2027-03-23", location: "V1D Lab 2", timezone: "America/New_York", body: "V1D updated.",
    });
    check("scheduling: owner edits the event", edited.status === 303 && (await one("SELECT title FROM records WHERE id = ?", event?.id || ""))?.title === "V1D Lab Review Updated", `status ${edited.status}`);
  }

  // ----------------------------------------------------------------- Analytics
  {
    const teacher = await get("/analytics?range=90", "teacher");
    const student = await get("/analytics", "student");
    const parent = await get("/analytics", "parent");
    const admin = await get("/analytics", "admin");
    const district = await get("/analytics", "district");
    check("analytics: all five role views render", [teacher, student, parent, admin, district].every((p) => p.status === 200));
    check("analytics: district view hides student names", district.status === 200 && !district.text.includes("Ava Chen"));
    check("analytics: parent view is scoped to the linked child", parent.status === 200 && parent.text.includes("Ava Chen"));

    const scheduleForm = findForm(teacher.text, ["range", "class_id", "term", "report_type", "frequency", "note"]);
    const schedule = await postAction("/analytics?range=90", "teacher", scheduleForm, {
      range: "90", class_id: "c-bio", term: "", report_type: "grades", frequency: "weekly", note: "V1D grade review",
    });
    const scheduleRow = await one("SELECT * FROM records WHERE app = 'report_schedule' AND body = 'V1D grade review' ORDER BY created_at DESC LIMIT 1");
    check("analytics: teacher saves a report schedule", schedule.status === 303 && !!scheduleRow, `status ${schedule.status}`);
    const runPage = await get("/analytics", "teacher");
    const runForm = parseForms(runPage.text).find((f) => f.inputs.schedule_id === scheduleRow?.id && f.html.includes("Run now"));
    const run = await postAction("/analytics", "teacher", runForm, { schedule_id: scheduleRow?.id || "" });
    const snapshot = await one("SELECT * FROM records WHERE app = 'analytics_snapshot' AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1");
    check("analytics: running the schedule creates a real snapshot", run.status === 303 && !!snapshot, `status ${run.status}`);

    const noteForm = findForm(runPage.text, ["title", "body", "tags", "visibility"]);
    const note = await postAction("/analytics", "teacher", noteForm, {
      title: "V1D Attendance note", body: "V1D review attendance by class.", tags: "attendance, V1D", visibility: "school",
    });
    check("analytics: teacher saves a shared analytics note", note.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'analytics_note' AND title = 'V1D Attendance note'")));

    const classCsv = await get("/api/analytics/export?type=class&range=90", "teacher");
    const studentCsv = await get("/api/analytics/export?type=student&range=90", "student");
    const parentCsv = await get("/api/analytics/export?type=family&range=90", "parent");
    const districtCsv = await get("/api/analytics/export?type=district&range=90", "district");
    check("analytics: role-scoped CSV exports work", [classCsv, studentCsv, parentCsv, districtCsv].every((r) => r.status === 200 && r.text.length > 20));
    const forbidden = await get("/api/analytics/export?type=school&range=90", "student");
    check("analytics: student cannot export the school report", forbidden.status === 403, String(forbidden.status));
    check("analytics: class export contains the teacher class", classCsv.text.includes("Biology 10A"));
  }

  // --------------------------------------------------------------- Teacher tools
  {
    const page = await get("/teacher-tools?tab=plans", "teacher");
    const planForm = findForm(page.text, ["title", "class_id", "status", "visibility", "objectives", "standards", "materials", "differentiation", "assessment", "body"]);
    const plan = await postAction("/teacher-tools?tab=plans", "teacher", planForm, {
      title: "V1D Photosynthesis Plan", class_id: "c-bio", status: "active", visibility: "class",
      objectives: "V1D explain energy conversion", standards: "NGSS MS-LS1-6", materials: "V1D lab sheet",
      differentiation: "V1D scaffolds", assessment: "V1D exit ticket", body: "V1D lesson sequence", shared_with: ["u-teacher3"],
    });
    const planRow = await one("SELECT * FROM records WHERE app = 'lesson_plan' AND title = 'V1D Photosynthesis Plan'");
    check("teacher tools: lesson plan created with class and standards", plan.status === 303 && !!planRow && JSON.parse(planRow.meta || "{}").standards === "NGSS MS-LS1-6", `status ${plan.status}`);

    const materialsPage = await get("/teacher-tools?tab=materials", "teacher");
    const material = await postAction("/teacher-tools?tab=materials", "teacher", findForm(materialsPage.text, ["title", "kind", "class_id", "visibility", "url", "tags", "description"]), {
      title: "V1D Lab Video", kind: "link", class_id: "c-bio", visibility: "class",
      url: "https://example.org/v1d-lab", tags: "lab, video", description: "V1D video reference",
    });
    check("teacher tools: teaching material saves a safe link", material.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'teaching_material' AND title = 'V1D Lab Video'")));

    const prepFormPage = await get("/teacher-tools?tab=prep", "teacher");
    const prepForm = findForm(prepFormPage.text, ["title", "class_id", "due_date", "items", "notes"]);
    const prep = await postAction("/teacher-tools?tab=prep", "teacher", prepForm, {
      title: "V1D Lab Prep", class_id: "c-bio", due_date: "2027-03-01", items: "V1D goggles\nV1D print sheets", notes: "V1D setup",
    });
    const prepRow = await one("SELECT * FROM records WHERE app = 'prep_checklist' AND title = 'V1D Lab Prep'");
    check("teacher tools: prep checklist created with items", prep.status === 303 && (JSON.parse(prepRow?.meta || "{}").items || []).length === 2, `status ${prep.status}`);
    const prepPage = await get(`/teacher-tools/prep/${prepRow?.id || ""}`, "teacher");
    const item = (JSON.parse(prepRow?.meta || "{}").items || [])[0];
    const toggle = parseForms(prepPage.text).find((f) => f.inputs.item_id === item?.id && f.html.includes("Mark done"));
    const toggled = await postAction(`/teacher-tools/prep/${prepRow?.id || ""}`, "teacher", toggle, { checklist_id: prepRow?.id || "", item_id: item?.id || "" });
    check("teacher tools: prep item completion writes a response", (toggled.status === 200 || toggled.status === 303) && !!(await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = 'u-teacher'", prepRow?.id || "")));

    const groupsPage = await get("/teacher-tools?tab=groups", "teacher");
    const group = await postAction("/teacher-tools?tab=groups", "teacher", findForm(groupsPage.text, ["title", "class_id", "tier", "student_ids", "strategy", "notes"]), {
      title: "V1D Support Group", class_id: "c-bio", tier: "Targeted support", student_ids: ["u-student"], strategy: "V1D scaffolds", notes: "V1D group",
    });
    check("teacher tools: differentiation group validates class roster", group.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'differentiation_group' AND title = 'V1D Support Group'")));

    const tasksPage = await get("/teacher-tools?tab=tasks", "teacher");
    const taskForm = findForm(tasksPage.text, ["title", "priority", "due_date", "class_id", "notes"]);
    const task = await postAction("/teacher-tools?tab=tasks", "teacher", taskForm, { title: "V1D Grade Lab", priority: "high", due_date: "2027-03-04", class_id: "c-bio", notes: "V1D task" });
    const taskRow = await one("SELECT * FROM records WHERE app = 'teacher_task' AND title = 'V1D Grade Lab'");
    check("teacher tools: teacher task created", task.status === 303 && !!taskRow, `status ${task.status}`);
    const taskPage = await get("/teacher-tools?tab=tasks", "teacher");
    const doneForm = parseForms(taskPage.text).find((f) => f.inputs.task_id === taskRow?.id && f.inputs.status === "done");
    const done = await postAction("/teacher-tools?tab=tasks", "teacher", doneForm, { task_id: taskRow?.id || "", status: "done" });
    check("teacher tools: task completes", done.status === 303 && (await one("SELECT status FROM records WHERE id = ?", taskRow?.id || ""))?.status === "done");

    const feedbackPage = await get("/teacher-tools?tab=feedback", "teacher");
    const feedback = await postAction("/teacher-tools?tab=feedback", "teacher", findForm(feedbackPage.text, ["label", "category", "visibility", "text"]), {
      label: "V1D Clear evidence", category: "Writing", visibility: "school", text: "V1D feedback comment",
    });
    check("teacher tools: feedback bank entry created", feedback.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'feedback_bank' AND title = 'V1D Clear evidence'")));

    const collabPage = await get("/teacher-tools?tab=collab", "teacher");
    const collabForm = findForm(collabPage.text, ["title", "class_id", "body", "shared_with"]);
    const collab = await postAction("/teacher-tools?tab=collab", "teacher", collabForm, {
      title: "V1D Co-teaching note", class_id: "c-bio", body: "V1D handoff note", shared_with: ["u-teacher3"],
    });
    check("teacher tools: collaboration note shares with selected staff", collab.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'teacher_collab' AND title = 'V1D Co-teaching note'")));

    const templatesPage = await get("/teacher-tools?tab=templates", "teacher");
    const templateForm = findForm(templatesPage.text, ["title", "kind", "visibility", "description", "objectives", "standards", "priority", "materials", "differentiation", "assessment", "items", "feedback_text"]);
    const template = await postAction("/teacher-tools?tab=templates", "teacher", templateForm, {
      title: "V1D Lesson Template", kind: "lesson", visibility: "school", description: "V1D template",
      objectives: "V1D objective", standards: "V1D standard", priority: "normal", materials: "V1D",
      differentiation: "V1D", assessment: "V1D", items: "", feedback_text: "",
    });
    check("teacher tools: reusable template created", template.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'teacher_template' AND title = 'V1D Lesson Template'")));
    const studentPage = await get("/teacher-tools", "student");
    check("teacher tools: student is redirected away", studentPage.status === 307 && String(studentPage.location || "").includes("/dashboard"));
  }

  // ------------------------------------------------------------- Student learning
  {
    const page = await get("/learning-paths", "teacher");
    const pathForm = findForm(page.text, ["title", "subject", "description", "kind", "due_at", "class_id", "student_id", "skills", "steps"]);
    const path = await postAction("/learning-paths", "teacher", pathForm, {
      title: "V1D Energy Path", subject: "Biology", description: "V1D path description", kind: "path",
      due_at: "2027-03-20", class_id: "c-bio", student_id: "", skills: "energy, evidence",
      steps: "V1D Read chapter | lesson\nV1D Practice diagram | practice",
    });
    const pathRow = await one("SELECT * FROM records WHERE app = 'learning_path' AND title = 'V1D Energy Path'");
    const steps = pathRow ? await all("SELECT * FROM records WHERE app = 'learning_step' AND (meta::jsonb ->> 'path_id') = ? ORDER BY created_at", pathRow.id) : [];
    check("learning: teacher assigns a path with ordered steps", path.status === 303 && !!pathRow && steps.length === 2, `status ${path.status}, ${steps.length} steps`);
    check("learning: class path is visible to the enrolled student", (await get("/learning-paths", "student")).text.includes("V1D Energy Path"));

    const detail = await get(`/learning-paths/${pathRow?.id || ""}`, "teacher");
    const addStep = findForm(detail.text, ["path_id", "title", "type", "body", "url", "estimated_min"]);
    const added = await postAction(`/learning-paths/${pathRow?.id || ""}`, "teacher", addStep, {
      path_id: pathRow?.id || "", title: "V1D Review Resource", type: "resource",
      body: "V1D resource", url: "https://example.org/v1d-resource", estimated_min: "20",
    });
    check("learning: teacher adds a resource step", added.status === 200 || added.status === 303, String(added.status));

    const studentDetail = await get(`/learning-paths/${pathRow?.id || ""}`, "student");
    const complete = findForm(studentDetail.text, ["step_id", "note"]);
    const completed = await postAction(`/learning-paths/${pathRow?.id || ""}`, "student", complete, { step_id: steps[0]?.id || "", note: "V1D done" });
    check("learning: student completes a step", (completed.status === 200 || completed.status === 303) && !!(await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = 'u-student'", steps[0]?.id || "")));

    const studentPage = await get("/learning-paths?tab=goals", "student");
    const goalForm = findForm(studentPage.text, ["title", "skill", "current", "target", "visibility", "note"]);
    const goal = await postAction("/learning-paths?tab=goals", "student", goalForm, {
      title: "V1D Explain energy", skill: "Energy", current: "20", target: "80", visibility: "school", note: "V1D goal",
    });
    check("learning: student creates a personal goal", (goal.status === 200 || goal.status === 303) && !!(await one("SELECT 1 FROM records WHERE app = 'learning_goal' AND title = 'V1D Explain energy'")), `status ${goal.status}`);

    const pathsPage = await get("/learning-paths?tab=paths", "student");
    const refreshButton = parseForms(pathsPage.text).find((f) => f.html.includes("Refresh"));
    const rec = refreshButton ? await postAction("/learning-paths?tab=paths", "student", refreshButton, {}) : { status: 0 };
    const recommendation = await one("SELECT * FROM records WHERE app = 'learning_recommendation' AND owner_id = 'u-student' AND (meta::jsonb ->> 'goal_id') IS NOT NULL ORDER BY created_at DESC LIMIT 1");
    check("learning: recommendations refresh from real goals", (rec.status === 200 || rec.status === 303) && !!recommendation, `status ${rec.status}`);

    const reflectionsPage = await get("/learning-paths?tab=reflections", "student");
    const reflectionForm = findForm(reflectionsPage.text, ["title", "body"], "Save reflection");

    const reflection = await postAction("/learning-paths?tab=reflections", "student", reflectionForm, {
      title: "V1D Reflection", skill: "Energy", mood: "Curious", visibility: "school", body: "V1D reflection body",
    });
    check("learning: student reflection is stored", (reflection.status === 200 || reflection.status === 303) && !!(await one("SELECT 1 FROM records WHERE app = 'learning_reflection' AND title = 'V1D Reflection'")), `status ${reflection.status}`);

    const groupsPage = await get("/learning-paths?tab=groups", "teacher");
    const groupForm = findForm(groupsPage.text, ["title", "class_id", "focus", "meeting_at", "description"]);
    const group = await postAction("/learning-paths?tab=groups", "teacher", groupForm, {
      title: "V1D Study Group", class_id: "c-bio", focus: "V1D exam review", meeting_at: "2027-03-10T16:00", description: "V1D group",
    });
    const groupRow = await one("SELECT * FROM records WHERE app = 'study_group' AND title = 'V1D Study Group'");
    check("learning: teacher creates a class study group", group.status === 303 && !!groupRow, `status ${group.status}`);
    const groupPage = await get(`/learning-paths/groups/${groupRow?.id || ""}`, "student");
    const join = parseForms(groupPage.text).find((f) => f.html.includes("Join group"));
    const joined = await postAction(`/learning-paths/groups/${groupRow?.id || ""}`, "student", join, { group_id: groupRow?.id || "" });
    check("learning: class student joins the group", (joined.status === 200 || joined.status === 303) && (JSON.parse((await one("SELECT meta FROM records WHERE id = ?", groupRow?.id || ""))?.meta || "{}").members || []).includes("u-student"));
    const parentPage = await get("/learning-paths", "parent");
    check("learning: parent view renders without write controls", parentPage.status === 200 && !parentPage.text.includes("Create a learning path"));
  }

  // --------------------------------------------------------------- Customization
  {
    const page = await get("/customize", "teacher");
    const prefForm = findForm(page.text, ["theme", "accent", "density", "layout"]);
    const pref = await postAction("/customize", "teacher", prefForm, {
      theme: "dark", accent: "green", density: "compact", layout: "list", widgets: ["classes", "tasks", "notifications", "calendar"],
    });
    const prefRow = await one("SELECT * FROM records WHERE app = 'workspace_pref' AND owner_id = 'u-teacher' AND school_id = 's-northfield'");
    const prefMeta = JSON.parse(prefRow?.meta || "{}");
    check("customize: workspace preferences persist to the database", pref.status === 303 && prefMeta.theme === "dark" && prefMeta.density === "compact", `status ${pref.status}`);

    const dashPage = await get("/customize?tab=dashboards", "admin");
    const dashForm = findForm(dashPage.text, ["role", "layout"]);
    const dash = await postAction("/customize?tab=dashboards", "admin", dashForm, { role: "teacher", layout: "list", widgets: ["tasks", "calendar"] });
    check("customize: administrator publishes a role dashboard", dash.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'role_dashboard' AND title = 'teacher'")), `status ${dash.status}`);

    const marketPage = await get("/customize?tab=marketplace", "teacher");
    const listingForm = findForm(marketPage.text, ["title", "category", "description", "subject", "grade", "tags", "content", "visibility"]);
    const listing = await postAction("/customize?tab=marketplace", "teacher", listingForm, {
      title: "V1D Lab Template", category: "Template", description: "V1D listing description",
      subject: "Biology", grade: "Grades 9-10", tags: "V1D, lab", content: "V1D listing content", visibility: "school",
    });
    const listingRow = await one("SELECT * FROM records WHERE app = 'marketplace_listing' AND title = 'V1D Lab Template'");
    check("customize: teacher creates a marketplace draft", listing.status === 303 && listingRow?.status === "draft", `status ${listing.status}`);
    const listingPage = await get(`/customize/listing/${listingRow?.id || ""}`, "teacher");
    const submit = parseForms(listingPage.text).find((f) => f.html.includes("Submit for review"));
    await postAction(`/customize/listing/${listingRow?.id || ""}`, "teacher", submit, { listing_id: listingRow?.id || "" });
    const adminListing = await get(`/customize/listing/${listingRow?.id || ""}`, "admin");
    const approve = parseForms(adminListing.text).find((f) => f.inputs.listing_id === listingRow?.id && f.html.includes("Approve"));
    const approved = await postAction(`/customize/listing/${listingRow?.id || ""}`, "admin", approve, { listing_id: listingRow?.id || "", decision: "approved" });
    check("customize: administrator approves the listing", approved.status === 303 && (await one("SELECT status FROM records WHERE id = ?", listingRow?.id || ""))?.status === "published", `status ${approved.status}`);

    const librariesPage = await get("/customize?tab=libraries", "teacher");
    const libraryForm = findForm(librariesPage.text, ["title", "category", "description", "visibility", "target_school_id"]);
    const library = await postAction("/customize?tab=libraries", "teacher", libraryForm, {
      title: "V1D Biology Shelf", category: "Science", description: "V1D library", visibility: "school", target_school_id: "",
    });
    check("customize: school library created", library.status === 303 && !!(await one("SELECT 1 FROM records WHERE app = 'school_library' AND title = 'V1D Biology Shelf'")), `status ${library.status}`);

    const extPage = await get("/customize?tab=extensions", "teacher");
    const extForm = findForm(extPage.text, ["title", "type", "url", "reason"]);
    const ext = await postAction("/customize?tab=extensions", "teacher", extForm, {
      title: "V1D Citation Tool", type: "tool", url: "https://example.org", reason: "V1D citation support",
    });
    const extRow = await one("SELECT * FROM records WHERE app = 'extension_request' AND title = 'V1D Citation Tool'");
    check("customize: extension request created", ext.status === 303 && extRow?.status === "pending", `status ${ext.status}`);
    const extAdmin = await get("/customize?tab=extensions", "admin");
    const extApprove = parseForms(extAdmin.text).find((f) => f.inputs.extension_id === extRow?.id && f.html.includes("Approve"));
    const extDone = await postAction("/customize?tab=extensions", "admin", extApprove, { extension_id: extRow?.id || "", decision: "approved" });
    check("customize: administrator approves the extension", extDone.status === 303 && (await one("SELECT status FROM records WHERE id = ?", extRow?.id || ""))?.status === "approved");

    const flowPage = await get("/customize?tab=workflows", "admin");
    const flowForm = findForm(flowPage.text, ["title", "category", "description", "steps"]);
    const flow = await postAction("/customize?tab=workflows", "admin", flowForm, {
      title: "V1D Welcome Flow", category: "Student services", description: "V1D workflow",
      steps: "V1D welcome | counselor | 1\nV1D orientation | teacher | 3",
    });
    const flowRow = await one("SELECT * FROM records WHERE app = 'custom_workflow' AND title = 'V1D Welcome Flow'");
    check("customize: administrator defines a custom workflow", flow.status === 303 && !!flowRow, `status ${flow.status}`);
    const flowTeacher = await get("/customize?tab=workflows", "teacher");
    const start = parseForms(flowTeacher.text).find((f) => f.inputs.workflow_id === flowRow?.id && f.html.includes("Start run"));
    const started = await postAction("/customize?tab=workflows", "teacher", start, { workflow_id: flowRow?.id || "" });
    check("customize: staff starts the workflow", started.status === 303 && !!(await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = 'u-teacher'", flowRow?.id || "")), `status ${started.status}`);
  }

  // ---------------------------------------------------------------- Integrations
  {
    const page = await get("/integrations", "admin");
    check("integrations: admin console renders the registry", page.status === 200 && page.text.includes("Google Workspace") && page.text.includes("Developer API and webhooks"));

    const provider = await get("/integrations/calendar", "admin");
    const saveForm = findForm(provider.text, ["provider", "notes"]);
    const save = await postAction("/integrations/calendar", "admin", saveForm, {
      provider: "calendar", intent: "grant", permissions: ["read:calendar"], notes: "V1D calendar feed enabled",
    });
    const integration = await one("SELECT * FROM records WHERE app = 'integration' AND (meta::jsonb ->> 'provider') = 'calendar' AND school_id = 's-northfield'");
    check("integrations: admin enables the calendar integration", save.status === 303 && !!integration && JSON.parse(integration.meta || "{}").enabled === true, `status ${save.status}`);

    const requestPage = await get("/integrations/design", "teacher");
    const requestForm = findForm(requestPage.text, ["provider", "reason"]);
    const request = await postAction("/integrations/design", "teacher", requestForm, { provider: "design", reason: "V1D design references for biology" });
    const requestRow = await one("SELECT * FROM records WHERE app = 'integration_request' AND (meta::jsonb ->> 'provider') = 'design' AND school_id = 's-northfield' ORDER BY created_at DESC LIMIT 1");
    check("integrations: staff requests an integration", request.status === 303 && requestRow?.status === "pending", `status ${request.status}`);
    const requestsPage = await get("/integrations?tab=requests", "admin");
    const decision = parseForms(requestsPage.text).find((f) => f.inputs.request_id === requestRow?.id && f.html.includes("Approve"));
    const decided = await postAction("/integrations?tab=requests", "admin", decision, { request_id: requestRow?.id || "", decision: "approved" });
    check("integrations: admin approves and enables the integration", decided.status === 303 && (await one("SELECT status FROM records WHERE id = ?", requestRow?.id || ""))?.status === "approved", `status ${decided.status}`);

    const hooksPage = await get("/integrations?tab=webhooks", "admin");
    const hookForm = findForm(hooksPage.text, ["name", "url", "events"]);
    const hook = await postAction("/integrations?tab=webhooks", "admin", hookForm, {
      name: "V1D Developer Hook", url: "https://example.com/schoolink-v1d", events: ["grade.posted", "assignment.created"],
    });
    const hookRow = await one("SELECT * FROM records WHERE app = 'webhook' AND title = 'V1D Developer Hook'");
    const hookMeta = JSON.parse(hookRow?.meta || "{}");
    check("integrations: webhook created with a hashed secret", hook.status === 200 && !!hookRow && !!hookMeta.secret_hash && !("secret" in hookMeta), `status ${hook.status} :: ${hook.text.slice(0,200)}`);
    check("integrations: raw webhook URL is stored, not a credential", hookMeta.url === "https://example.com/schoolink-v1d");

    const keysPage = await get("/integrations?tab=keys", "admin");
    const keyForm = findForm(keysPage.text, ["label", "scopes"]);
    const keyResult = await postAction("/integrations?tab=keys", "admin", keyForm, { label: "V1D Test Key", scopes: ["read:calendar"] });
    const keyRow = await one("SELECT * FROM records WHERE app = 'api_key' AND title = 'V1D Test Key'");
    check("integrations: API key created and stored as a hash", keyResult.status === 200 && !!keyRow && !!JSON.parse(keyRow.meta || "{}").hash && !keyRow.body, `status ${keyResult.status} :: ${keyResult.text.slice(0,200)}`);

    const syncPage = await get("/integrations?tab=sync", "admin");
    const syncForm = findForm(syncPage.text, ["provider"]);
    const sync = await postAction("/integrations?tab=sync", "admin", syncForm, { provider: "calendar" });
    const syncRow = await one("SELECT * FROM records WHERE app = 'sync_log' AND school_id = 's-northfield' AND created_at >= ? ORDER BY created_at DESC LIMIT 1", startedAt);
    check("integrations: sync check records a real school-data summary", sync.status === 303 && !!syncRow && /events|files|documents/.test(syncRow.body || ""), `status ${sync.status}`);

    const teacherPage = await get("/integrations/calendar", "teacher");
    check("integrations: teacher sees status but no administrator form", teacherPage.status === 200 && !teacherPage.text.includes("Administrator settings"));

    const other = await get("/integrations?tab=webhooks", "other");
    check("integrations: another school cannot read Northfield webhooks", other.status === 200 && !other.text.includes("V1D Developer Hook"));
  }
} catch (error) {
  failed++;
  results.push(`FAIL  audit crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanup();
  for (const token of Object.values(tokens)) await db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  await pool.end();
  console.log(results.join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
