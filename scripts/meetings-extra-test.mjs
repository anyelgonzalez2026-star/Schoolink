/**
 * Meeting workspace audit: agenda order, coordination responses, decisions,
 * action items and the host-only full record export.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/meetings-extra-test.mjs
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
const marker = `Meeting Workspace ${suffix}`;
const eventId = `e_meeting_ws_${suffix}`;
const tokens = {
  teacher: `mw-teacher-${suffix}`,
  student: `mw-student-${suffix}`,
  student2: `mw-student2-${suffix}`,
  other: `mw-other-${suffix}`,
  admin: `mw-admin-${suffix}`,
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
async function all(sql, ...params) { return (await pool.query(sql, params)).rows; }

const started = new Date().toISOString();
const itemIds = [];
try {
  const teacher = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher'");
  const student = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student'");
  const student2 = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student2'");
  const other = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher2'");
  const admin = await one("SELECT id, name, school_id FROM users WHERE id = 'u-admin'");
  if (!teacher || !student || !student2 || !other || !admin) throw new Error("Meeting workspace fixtures are missing.");
  if (teacher.school_id === other.school_id) throw new Error("Cross-school fixture is not isolated.");

  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", teacher.id], ["student", student.id], ["student2", student2.id], ["other", other.id], ["admin", admin.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  const starts = new Date(Date.now() + 3600000).toISOString();
  const ends = new Date(Date.now() + 5400000).toISOString();
  await pool.query(
    `INSERT INTO events (id,school_id,class_id,title,description,starts_at,ends_at,location,type,audience,created_by,created_at)
     VALUES ($1,$2,'c-bio',$3,'Workspace audit meeting',$4,$5,'Room 12','meeting','class',$6,now())`,
    [eventId, teacher.school_id, marker, starts, ends, teacher.id]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-attendance',$3,$4,$5,NULL,'joined','school',$6,now(),now())`,
    [`rec_ws_attendance_${suffix}`, teacher.school_id, student.id, eventId, student.name,
      JSON.stringify({ meeting_id: eventId, role: "student", joined_at: new Date().toISOString() })]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-note',$3,$4,$5,$6,'active','school','{}',now(),now())`,
    [`rec_ws_note_${suffix}`, teacher.school_id, teacher.id, eventId, teacher.name, `${marker} shared note`]
  );

  const signedOut = await get(`/meetings/${eventId}/workspace`);
  check("signed-out workspace redirects to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.location || "").includes("/sign-in"), String(signedOut.status));

  const hostPage = await get(`/meetings/${eventId}/workspace`, "teacher");
  check("host opens the meeting workspace", hostPage.status === 200 && hostPage.text.includes("Meeting workspace") && hostPage.text.includes("Add agenda item"), String(hostPage.status));
  const agendaForm = findForm(hostPage.text, ["meeting_id", "title", "presenter_id", "body"], "Add agenda item");
  check("agenda form has real fields", !!agendaForm, "missing agenda form");

  const agendaOne = `${marker} opening`;
  const agendaTwo = `${marker} decisions`;
  const createdOne = await post(`/meetings/${eventId}/workspace`, "teacher", agendaForm, {
    meeting_id: eventId, title: agendaOne, presenter_id: teacher.id, body: "Welcome and context",
  });
  const rowOne = await one("SELECT * FROM records WHERE app = 'meeting_agenda' AND title = $1 AND owner_id = 'u-teacher'", agendaOne);
  if (rowOne) itemIds.push(rowOne.id);
  const createdTwo = await post(`/meetings/${eventId}/workspace`, "teacher", agendaForm, {
    meeting_id: eventId, title: agendaTwo, presenter_id: student.id, body: "Choose next steps",
  });
  const rowTwo = await one("SELECT * FROM records WHERE app = 'meeting_agenda' AND title = $1 AND owner_id = 'u-teacher'", agendaTwo);
  if (rowTwo) itemIds.push(rowTwo.id);
  const metaOne = JSON.parse(rowOne?.meta || "{}");
  const metaTwo = JSON.parse(rowTwo?.meta || "{}");
  check("host adds ordered agenda items with presenters", [200, 302, 303, 307].includes(createdOne.status) && [200, 302, 303, 307].includes(createdTwo.status) && metaOne.position === 0 && metaTwo.position === 1 && rowTwo?.subtitle === student.name, `${createdOne.status}/${createdTwo.status}`);

  const studentPage = await get(`/meetings/${eventId}/workspace`, "student");
  check("participant reads the agenda without host forms", studentPage.status === 200 && studentPage.text.includes(agendaOne) && studentPage.text.includes(agendaTwo) && !studentPage.text.includes("Add agenda item"), String(studentPage.status));
  const beforeForge = await one("SELECT count(*)::int n FROM records WHERE app = 'meeting_agenda' AND title = $1", `${marker} forged`);
  const forgedAgenda = await post(`/meetings/${eventId}/workspace`, "student", agendaForm, {
    meeting_id: eventId, title: `${marker} forged`, presenter_id: student.id, body: "forged",
  });
  const afterForge = await one("SELECT count(*)::int n FROM records WHERE app = 'meeting_agenda' AND title = $1", `${marker} forged`);
  check("student cannot add an agenda item", [302, 303, 307, 500].includes(forgedAgenda.status) && beforeForge.n === afterForge.n, String(forgedAgenda.status));

  const movePage = await get(`/meetings/${eventId}/workspace`, "teacher");
  const moveForm = parseForms(movePage.text).find((form) => form.inputs.item_id === rowTwo?.id && form.inputs.direction === "up");
  const moved = await post(`/meetings/${eventId}/workspace`, "teacher", moveForm, { meeting_id: eventId, item_id: rowTwo?.id, direction: "up" });
  const movedOne = await one("SELECT meta FROM records WHERE id = $1", rowOne?.id);
  const movedTwo = await one("SELECT meta FROM records WHERE id = $1", rowTwo?.id);
  check("host reorders agenda items", [200, 302, 303, 307].includes(moved.status) && JSON.parse(movedOne?.meta || "{}").position === 1 && JSON.parse(movedTwo?.meta || "{}").position === 0, String(moved.status));

  const coordinationForm = findForm(hostPage.text, ["meeting_id", "title", "kind", "due_at", "body"], "Add coordination item");
  check("coordination form has real fields", !!coordinationForm, "missing coordination form");
  const coordinationTitle = `${marker} availability`;
  const createdCoordination = await post(`/meetings/${eventId}/workspace`, "teacher", coordinationForm, {
    meeting_id: eventId, title: coordinationTitle, kind: "availability", due_at: "2027-01-15", body: "Can you attend the review?",
  });
  const coordinationRow = await one("SELECT * FROM records WHERE app = 'meeting_coordination' AND title = $1", coordinationTitle);
  if (coordinationRow) itemIds.push(coordinationRow.id);
  check("host creates a coordination item", [200, 302, 303, 307].includes(createdCoordination.status) && coordinationRow?.status === "open" && JSON.parse(coordinationRow?.meta || "{}").kind === "availability", String(createdCoordination.status));

  const studentCoordPage = await get(`/meetings/${eventId}/workspace`, "student");
  const responseForm = parseForms(studentCoordPage.text).find((form) => form.inputs.item_id === coordinationRow?.id && form.inputs.response !== undefined);
  const responded = await post(`/meetings/${eventId}/workspace`, "student", responseForm, {
    meeting_id: eventId, item_id: coordinationRow?.id, response: "available", note: "I can attend after 3pm",
  });
  const responseRow = await one("SELECT * FROM records WHERE app = 'meeting_coordination_response' AND title = $1 AND owner_id = 'u-student'", coordinationRow?.id);
  check("participant response persists once per person", [200, 302, 303, 307].includes(responded.status) && responseRow?.status === "available" && responseRow?.body === "I can attend after 3pm", String(responded.status));
  const responseNotice = await one(
    "SELECT 1 FROM notifications WHERE user_id = 'u-teacher' AND title LIKE $1 AND link = $2 AND created_at >= $3",
    "Meeting response:%", `/meetings/${eventId}/workspace`, started
  );
  check("coordination response notifies the host", !!responseNotice);

  const otherPage = await get(`/meetings/${eventId}/workspace`, "other");
  check("another school cannot open the workspace", otherPage.status === 404, String(otherPage.status));
  const forgedResponse = await post(`/meetings/${eventId}/workspace`, "other", responseForm, {
    meeting_id: eventId, item_id: coordinationRow?.id, response: "available", note: "forged",
  });
  const otherResponse = await one("SELECT count(*)::int n FROM records WHERE app = 'meeting_coordination_response' AND title = $1 AND owner_id = 'u-teacher2'", coordinationRow?.id);
  check("another school cannot respond", [302, 303, 307, 404, 500].includes(forgedResponse.status) && otherResponse.n === 0, String(forgedResponse.status));

  const decisionForm = findForm(hostPage.text, ["meeting_id", "title", "body"], "Record decision");
  check("decision form has real fields", !!decisionForm, "missing decision form");
  const decisionTitle = `${marker} decision`;
  const createdDecision = await post(`/meetings/${eventId}/workspace`, "teacher", decisionForm, {
    meeting_id: eventId, title: decisionTitle, body: "Keep the current lab groups.",
  });
  const decisionRow = await one("SELECT * FROM records WHERE app = 'meeting_decision' AND title = $1", decisionTitle);
  if (decisionRow) itemIds.push(decisionRow.id);
  check("host records a decision", [200, 302, 303, 307].includes(createdDecision.status) && decisionRow?.status === "decided" && decisionRow?.subtitle === teacher.name, String(createdDecision.status));
  const studentDecisionPage = await get(`/meetings/${eventId}/workspace`, "student");
  check("participant reads the decision", studentDecisionPage.text.includes(decisionTitle) && !studentDecisionPage.text.includes("Record decision"));
  const forgedDecision = await post(`/meetings/${eventId}/workspace`, "student", decisionForm, {
    meeting_id: eventId, title: `${marker} forged decision`, body: "forged",
  });
  const forgedDecisionRow = await one("SELECT count(*)::int n FROM records WHERE app = 'meeting_decision' AND title = $1", `${marker} forged decision`);
  check("student cannot record a decision", [302, 303, 307, 500].includes(forgedDecision.status) && forgedDecisionRow.n === 0, String(forgedDecision.status));

  const actionForm = findForm(hostPage.text, ["meeting_id", "title", "assignee_id", "due_at", "body"], "Assign action");
  check("action form has real fields", !!actionForm, "missing action form");
  const actionTitle = `${marker} follow up`;
  const createdAction = await post(`/meetings/${eventId}/workspace`, "teacher", actionForm, {
    meeting_id: eventId, title: actionTitle, assignee_id: student.id, due_at: "2027-01-20", body: "Send the revised plan.",
  });
  const actionRow = await one("SELECT * FROM records WHERE app = 'meeting_action' AND title = $1", actionTitle);
  if (actionRow) itemIds.push(actionRow.id);
  const actionMeta = JSON.parse(actionRow?.meta || "{}");
  check("host assigns an action with a due date", [200, 302, 303, 307].includes(createdAction.status) && actionRow?.status === "open" && actionMeta.assignee_id === student.id && actionMeta.due_at?.startsWith("2027-01-20"), String(createdAction.status));
  const actionNotice = await one(
    "SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title = $1 AND link = $2 AND created_at >= $3",
    `Meeting action: ${actionTitle}`, `/meetings/${eventId}/workspace`, started
  );
  check("action assignment notifies the assignee", !!actionNotice);

  const studentActionPage = await get(`/meetings/${eventId}/workspace`, "student");
  const student2Page = await get(`/meetings/${eventId}/workspace`, "student2");
  check("another participant sees the action without completion control", student2Page.status === 200 && student2Page.text.includes(actionTitle) && !student2Page.text.includes("Mark done"));
  const completeForm = parseForms(studentActionPage.text).find((form) => form.inputs.item_id === actionRow?.id && form.inputs.status === "done");
  const forgedComplete = await post(`/meetings/${eventId}/workspace`, "student2", completeForm, {
    meeting_id: eventId, item_id: actionRow?.id, status: "done",
  });
  const stillOpen = await one("SELECT status FROM records WHERE id = $1", actionRow?.id);
  check("non-assignee cannot complete the action", [302, 303, 307, 500].includes(forgedComplete.status) && stillOpen?.status === "open", String(forgedComplete.status));

  const completed = await post(`/meetings/${eventId}/workspace`, "student", completeForm, {
    meeting_id: eventId, item_id: actionRow?.id, status: "done",
  });
  const completedRow = await one("SELECT status, meta FROM records WHERE id = $1", actionRow?.id);
  const completedMeta = JSON.parse(completedRow?.meta || "{}");
  check("assignee completes the action", [200, 302, 303, 307].includes(completed.status) && completedRow?.status === "done" && completedMeta.done_by === student.id, String(completed.status));
  const doneNotice = await one(
    "SELECT 1 FROM notifications WHERE user_id = 'u-teacher' AND title = $1 AND link = $2 AND created_at >= $3",
    `Meeting action complete: ${actionTitle}`, `/meetings/${eventId}/workspace`, started
  );
  check("action completion notifies the creator", !!doneNotice);

  const hostCsv = await fetch(`${BASE}/api/meetings/${eventId}/record/export`, { headers: headers("teacher") });
  const csvText = await hostCsv.text();
  check("host exports the full meeting record", hostCsv.status === 200 && (hostCsv.headers.get("content-type") || "").includes("text/csv") && (hostCsv.headers.get("cache-control") || "").includes("no-store") && csvText.includes("Agenda") && csvText.includes(agendaOne) && csvText.includes("Coordination response") && csvText.includes(decisionTitle) && csvText.includes(actionTitle) && csvText.includes("Attendance") && csvText.includes(`${marker} shared note`), String(hostCsv.status));
  const studentCsv = await fetch(`${BASE}/api/meetings/${eventId}/record/export`, { headers: headers("student") });
  check("participant cannot export the host record", studentCsv.status === 403, String(studentCsv.status));
  const otherCsv = await fetch(`${BASE}/api/meetings/${eventId}/record/export`, { headers: headers("other") });
  check("another school cannot export the record", otherCsv.status === 404, String(otherCsv.status));
  const signedOutCsv = await fetch(`${BASE}/api/meetings/${eventId}/record/export`);
  check("signed-out record export is denied", signedOutCsv.status === 401, String(signedOutCsv.status));

  const deletePage = await get(`/meetings/${eventId}/workspace`, "teacher");
  const deleteForm = parseForms(deletePage.text).find((form) => form.inputs.item_id === rowOne?.id && form.html.includes("Remove"));
  const deleted = await post(`/meetings/${eventId}/workspace`, "teacher", deleteForm, { meeting_id: eventId, item_id: rowOne?.id });
  const deletedRow = await one("SELECT status FROM records WHERE id = $1", rowOne?.id);
  check("host removes an agenda item", [200, 302, 303, 307].includes(deleted.status) && deletedRow?.status === "archived", String(deleted.status));

  const historyPage = await get(`/meetings/${eventId}/history`, "teacher");
  check("host history shows the coordination record", historyPage.status === 200 && historyPage.text.includes("Coordination record") && historyPage.text.includes(decisionTitle) && historyPage.text.includes(actionTitle) && historyPage.text.includes(agendaTwo), String(historyPage.status));

  const audits = await all("SELECT action FROM audit_logs WHERE target = ANY($1)", [eventId, ...itemIds]);
  const actions = new Set(audits.map((row) => row.action));
  check("workspace writes audit entries", ["meeting.agenda.create", "meeting.agenda.reorder", "meeting.coordination.create", "meeting.coordination.respond", "meeting.decision.create", "meeting.action.create", "meeting.action.complete"].every((action) => actions.has(action)), [...actions].join(","));

  const adminPage = await get(`/meetings/${eventId}/workspace`, "admin");
  check("school administrator can open the workspace", adminPage.status === 200, String(adminPage.status));
} catch (error) {
  failed++;
  console.error("Meeting workspace audit crashed:", error);
} finally {
  await pool.query("DELETE FROM records WHERE app IN ('meeting_agenda','meeting_coordination','meeting_coordination_response','meeting_decision','meeting_action') AND (meta::jsonb ->> 'meeting_id' = $1 OR title = ANY($2))", [eventId, itemIds]);
  await pool.query("DELETE FROM records WHERE app IN ('meeting-attendance','meeting-note') AND title = $1", [eventId]);
  await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND link LIKE $2", [started, `/meetings/${eventId}/workspace%`]);
  await pool.query("DELETE FROM audit_logs WHERE target = $1 OR target = ANY($2)", [eventId, itemIds]);
  await pool.query("DELETE FROM events WHERE id = $1", [eventId]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nMeeting workspace suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
