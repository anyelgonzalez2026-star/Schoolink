/**
 * Scheduling and calendar audit.
 * Uses real sessions, server-action forms, records, notifications and ICS routes.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/scheduling-audit.mjs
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
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const users = { admin: "u-admin", teacher: "u-teacher", student: "u-student", otherSchool: "u-teacher2" };
const tokens = {};
for (const [role, userId] of Object.entries(users)) {
  const token = `sched-audit-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await pool.query(
    "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5)",
    [token, userId, stamp, expires, "schoolink-scheduling-audit"]
  );
}
const cookie = (role) => `schoolink_session=${tokens[role]}`;
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
function parseForms(html) {
  const forms = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_[a-f0-9]+/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1];
      if (name && !name.startsWith("$ACTION")) inputs[name] = value || "";
    }
    for (const tag of match[1].matchAll(/<textarea\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    for (const tag of match[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    forms.push({ actionId, inputs });
  }
  return forms;
}
function findForm(html, required, predicate = () => true) {
  return parseForms(html).find(
    (form) => required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) && predicate(form)
  );
}
async function post(path, role, form, fields) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value ?? ""));
  const res = await fetch(BASE + path, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE, Cookie: cookie(role) },
  });
  return { status: res.status, location: res.headers.get("location") || "", text: await res.text().catch(() => "") };
}
async function ics(id, role) {
  const res = await fetch(`${BASE}/api/scheduling/${id}/ics`, { headers: { Cookie: cookie(role) } });
  return { status: res.status, type: res.headers.get("content-type") || "", cache: res.headers.get("cache-control") || "", text: await res.text() };
}

const prefix = `AUDIT Sched ${Date.now().toString(36)}`;
const schoolTitle = `${prefix} School`;
const privateTitle = `${prefix} Private`;
const eventIds = [];
const termIds = [];
const startLocal = new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 16);
const endLocal = new Date(Date.now() + 45 * 86400000 + 3600000).toISOString().slice(0, 16);
const privateLocal = new Date(Date.now() + 46 * 86400000).toISOString().slice(0, 16);
const privateEnd = new Date(Date.now() + 46 * 86400000 + 3600000).toISOString().slice(0, 16);
const untilDate = new Date(Date.now() + 73 * 86400000).toISOString().slice(0, 10);
const month = startLocal.slice(0, 7);

try {
  // 1. An administrator creates a whole-school event.
  const adminPage = await get("/scheduling", "admin");
  const createForm = findForm(adminPage.text, ["title", "type", "visibility", "class_id", "starts_at", "ends_at", "recurrence", "recurrence_until", "location", "timezone", "body"]);
  check("admin can open the scheduling form", adminPage.status === 200 && !!createForm);
  const create = await post("/scheduling", "admin", createForm, {
    title: schoolTitle, type: "event", visibility: "school", class_id: "",
    starts_at: startLocal, ends_at: endLocal, recurrence: "none", recurrence_until: "",
    location: "Audit Hall", timezone: "America/New_York", body: "Whole-school calendar audit event.",
  });
  const schoolEvent = (
    await pool.query("SELECT * FROM records WHERE app = 'schedule_event' AND title = $1 AND owner_id = 'u-admin'", [schoolTitle])
  ).rows[0];
  if (schoolEvent) eventIds.push(schoolEvent.id);
  const schoolMeta = JSON.parse(schoolEvent?.meta || "{}");
  check(
    "create a whole-school calendar event",
    [200, 303, 307].includes(create.status) && schoolEvent?.visibility === "school" && schoolMeta.timezone === "America/New_York",
    `status ${create.status}`
  );
  const schoolNotice = (
    await pool.query("SELECT count(*)::int AS n FROM notifications WHERE title = $1", [`New event: ${schoolTitle}`])
  ).rows[0].n;
  check("school event creation notifies the audience", schoolNotice > 0);

  // 2. History and .ics report for the school event.
  const adminDetail = await get(`/scheduling/${schoolEvent.id}`, "admin");
  check("school event history is visible", adminDetail.text.includes(schoolTitle) && adminDetail.text.includes("schedule.event.create") && adminDetail.text.includes("Activity history"));
  const schoolIcs = await ics(schoolEvent.id, "admin");
  check(
    "school event report exports a real .ics",
    schoolIcs.status === 200 && schoolIcs.text.includes(`SUMMARY:${schoolTitle}`) && schoolIcs.type.startsWith("text/calendar") && schoolIcs.cache === "private, no-store"
  );
  const studentFeed = await fetch(`${BASE}/api/calendar/ics`, { headers: { Cookie: cookie("student") } });
  const studentFeedText = await studentFeed.text();
  check("the whole calendar feed includes the scheduled school event", studentFeed.status === 200 && studentFeedText.includes(schoolTitle));

  // 3. A student can view and search the school event.
  const studentSearch = await get(`/scheduling?q=${encodeURIComponent(schoolTitle)}`, "student");
  check("student can view the school event", studentSearch.status === 200 && studentSearch.text.includes(schoolTitle));
  const studentConfirm = await get(`/scheduling?q=${encodeURIComponent(schoolTitle)}&type=event`, "student");
  check("student can search the school calendar by title", studentConfirm.status === 200 && studentConfirm.text.includes(schoolTitle));
  const calendar = await get(`/calendar?month=${month}&view=month`, "student");
  check("school event appears in the student calendar", calendar.status === 200 && calendar.text.includes(schoolTitle));

  // 4. Editing the event persists the new details, recurrence and audit entry.
  const editForm = findForm(adminDetail.text, ["event_id", "title", "type", "visibility", "class_id", "starts_at", "recurrence"], (form) => form.inputs.event_id === schoolEvent.id);
  const edit = await post(`/scheduling/${schoolEvent.id}`, "admin", editForm, {
    event_id: schoolEvent.id, title: `${schoolTitle} Edited`, type: "event", visibility: "school", class_id: "",
    starts_at: startLocal, ends_at: endLocal, recurrence: "weekly", recurrence_until: untilDate,
    location: "Audit Hall 2", timezone: "America/New_York", body: "Updated whole-school calendar audit event.",
  });
  const edited = (await pool.query("SELECT * FROM records WHERE id = $1", [schoolEvent.id])).rows[0];
  const editedMeta = JSON.parse(edited?.meta || "{}");
  check(
    "edit a school calendar event",
    [200, 303, 307].includes(edit.status) && edited?.title === `${schoolTitle} Edited` && editedMeta.recurrence?.frequency === "weekly",
    `status ${edit.status}`
  );
  const editNotice = (
    await pool.query("SELECT count(*)::int AS n FROM notifications WHERE title = $1", [`Schedule updated: ${schoolTitle} Edited`])
  ).rows[0].n;
  check("editing a school event notifies the audience", editNotice > 0);
  const afterEdit = await get(`/scheduling/${schoolEvent.id}`, "admin");
  check("school event history records the edit", afterEdit.text.includes("schedule.event.update"));
  check("recurring school event shows next dates", afterEdit.text.includes("Repeats weekly") && afterEdit.text.includes("Next dates"));

  // 5. Share the event with one class and prove the access boundary.
  const shareForm = findForm(afterEdit.text, ["event_id", "visibility", "class_id"], (form) => form.inputs.event_id === schoolEvent.id && !("title" in form.inputs));
  const share = await post(`/scheduling/${schoolEvent.id}`, "admin", shareForm, {
    event_id: schoolEvent.id, visibility: "class", class_id: "c-bio",
  });
  const shared = (await pool.query("SELECT * FROM records WHERE id = $1", [schoolEvent.id])).rows[0];
  const sharedMeta = JSON.parse(shared?.meta || "{}");
  const shareRow = (
    await pool.query("SELECT id FROM records WHERE app = 'schedule_share' AND title = $1", [schoolEvent.id])
  ).rows[0];
  check(
    "share a calendar event with a class",
    [200, 303, 307].includes(share.status) && shared?.visibility === "class" && sharedMeta.class_id === "c-bio" && !!shareRow,
    `status ${share.status}`
  );
  const shareNotice = (
    await pool.query("SELECT count(*)::int AS n FROM notifications WHERE title = $1", [`Schedule shared: ${schoolTitle} Edited`])
  ).rows[0].n;
  check("calendar sharing notifies the new audience", shareNotice > 0);
  const afterShare = await get(`/scheduling/${schoolEvent.id}`, "admin");
  check("calendar sharing history is visible", afterShare.text.includes("schedule.event.share"));
  const classStudent = await get(`/scheduling/${schoolEvent.id}`, "student");
  check("a student in the shared class can open the event", classStudent.status === 200 && classStudent.text.includes(schoolTitle));
  const otherSchool = await get(`/scheduling/${schoolEvent.id}`, "otherSchool");
  check("another school cannot open the shared event", otherSchool.status === 404);

  // 6. A teacher creates and edits a private personal calendar event.
  const teacherPage = await get("/scheduling", "teacher");
  const privateForm = findForm(teacherPage.text, ["title", "type", "visibility", "class_id", "starts_at", "ends_at", "recurrence", "recurrence_until", "location", "timezone", "body"]);
  const privateCreate = await post("/scheduling", "teacher", privateForm, {
    title: privateTitle, type: "event", visibility: "private", class_id: "",
    starts_at: privateLocal, ends_at: privateEnd, recurrence: "none", recurrence_until: "",
    location: "Private Office", timezone: "America/New_York", body: "Private planning event.",
  });
  const privateEvent = (
    await pool.query("SELECT * FROM records WHERE app = 'schedule_event' AND title = $1 AND owner_id = 'u-teacher'", [privateTitle])
  ).rows[0];
  if (privateEvent) eventIds.push(privateEvent.id);
  check(
    "create a private personal calendar event",
    [200, 303, 307].includes(privateCreate.status) && privateEvent?.visibility === "private",
    `status ${privateCreate.status}`
  );
  const privateView = await get(`/scheduling?q=${encodeURIComponent(privateTitle)}`, "teacher");
  check("owner can view and search the private event", privateView.status === 200 && privateView.text.includes(privateTitle));
  const studentPrivate = await get(`/scheduling/${privateEvent.id}`, "student");
  check("a student cannot open a private personal event", studentPrivate.status === 404);
  const studentPrivateFeed = await fetch(`${BASE}/api/calendar/ics`, { headers: { Cookie: cookie("student") } });
  const studentPrivateFeedText = await studentPrivateFeed.text();
  check("the student calendar feed hides the private event", studentPrivateFeed.status === 200 && !studentPrivateFeedText.includes(privateTitle));
  const teacherPrivateFeed = await fetch(`${BASE}/api/calendar/ics`, { headers: { Cookie: cookie("teacher") } });
  const teacherPrivateFeedText = await teacherPrivateFeed.text();
  check("the owner calendar feed includes the private event", teacherPrivateFeed.status === 200 && teacherPrivateFeedText.includes(privateTitle));
  const privateDetail = await get(`/scheduling/${privateEvent.id}`, "teacher");
  const privateEdit = findForm(privateDetail.text, ["event_id", "title", "type", "visibility", "class_id", "starts_at", "recurrence"], (form) => form.inputs.event_id === privateEvent.id);
  const privateUpdate = await post(`/scheduling/${privateEvent.id}`, "teacher", privateEdit, {
    event_id: privateEvent.id, title: `${privateTitle} Edited`, type: "event", visibility: "private", class_id: "",
    starts_at: privateLocal, ends_at: privateEnd, recurrence: "weekly", recurrence_until: untilDate,
    location: "Private Office 2", timezone: "America/New_York", body: "Private planning event, now weekly.",
  });
  const updatedPrivate = (await pool.query("SELECT * FROM records WHERE id = $1", [privateEvent.id])).rows[0];
  const privateMeta = JSON.parse(updatedPrivate?.meta || "{}");
  check(
    "edit a personal calendar event",
    [200, 303, 307].includes(privateUpdate.status) && updatedPrivate?.title === `${privateTitle} Edited` && privateMeta.recurrence?.frequency === "weekly",
    `status ${privateUpdate.status}`
  );
  const privateAfter = await get(`/scheduling/${privateEvent.id}`, "teacher");
  check("personal event history records create and edit", privateAfter.text.includes("schedule.event.create") && privateAfter.text.includes("schedule.event.update"));
  check("personal recurring event shows next dates", privateAfter.text.includes("Repeats weekly") && privateAfter.text.includes("Next dates"));
  const privateIcs = await ics(privateEvent.id, "teacher");
  check(
    "personal event report exports a private .ics with recurrence",
    privateIcs.status === 200 && privateIcs.text.includes(`SUMMARY:${privateTitle} Edited`) && privateIcs.text.includes("RRULE:FREQ=WEEKLY"),
    `status ${privateIcs.status}`
  );
  const studentPrivateIcs = await ics(privateEvent.id, "student");
  check("private event report is denied to a student", studentPrivateIcs.status === 404);

  // 7. An academic term is created by an administrator and visible to a student.
  const termsPage = await get("/scheduling?tab=terms", "admin");
  const termForm = findForm(termsPage.text, ["title", "start_date", "end_date", "term_type", "body"]);
  const termTitle = `${prefix} Term`;
  const termCreate = await post("/scheduling?tab=terms", "admin", termForm, {
    title: termTitle, start_date: "2027-01-05", end_date: "2027-03-20", term_type: "Semester", body: "Audit academic term.",
  });
  const term = (
    await pool.query("SELECT id FROM records WHERE app = 'academic_term' AND title = $1", [termTitle])
  ).rows[0];
  if (term) termIds.push(term.id);
  check("create an academic term", [200, 303, 307].includes(termCreate.status) && !!term, `status ${termCreate.status}`);
  const studentTerms = await get("/scheduling?tab=terms", "student");
  check("student can view the academic term", studentTerms.status === 200 && studentTerms.text.includes(termTitle) && studentTerms.text.includes("2027-01-05"));

  // 8. A teacher plans around a real assignment deadline.
  const assignment = (
    await pool.query(
      "SELECT id, title FROM assignments WHERE class_id = 'c-bio' AND status = 'published' AND due_at > now() AND due_at < now() + interval '60 days' ORDER BY due_at LIMIT 1"
    )
  ).rows[0];
  if (assignment) {
    const deadlines = await get("/scheduling?tab=deadlines", "teacher");
    const planForm = findForm(deadlines.text, ["assignment_id"], (form) => form.inputs.assignment_id === assignment.id);
    check("deadline planning lists a real assignment", deadlines.status === 200 && deadlines.text.includes(assignment.title) && !!planForm);
    const plan = await post("/scheduling?tab=deadlines", "teacher", planForm, { assignment_id: assignment.id });
    const prep = (
      await pool.query("SELECT id, visibility FROM records WHERE app = 'schedule_event' AND title = $1 AND owner_id = 'u-teacher'", [`Prep: ${assignment.title}`])
    ).rows[0];
    if (prep) eventIds.push(prep.id);
    check("teacher can create a private planning block", [200, 303, 307].includes(plan.status) && prep?.visibility === "private", `status ${plan.status}`);
  } else {
    check("deadline planning lists a real assignment", false, "no upcoming published assignment");
    check("teacher can create a private planning block", false, "no upcoming published assignment");
  }
} finally {
  for (const id of eventIds) {
    await pool.query("DELETE FROM record_responses WHERE record_id = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM records WHERE app = 'schedule_share' AND title = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = $1", [id]).catch(() => {});
  }
  for (const id of termIds) {
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [id]).catch(() => {});
    await pool.query("DELETE FROM records WHERE id = $1", [id]).catch(() => {});
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${prefix}%`]).catch(() => {});
  for (const token of Object.values(tokens)) await pool.query("DELETE FROM sessions WHERE token = $1", [token]).catch(() => {});
  await pool.end();
}

console.log(`\nScheduling suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
