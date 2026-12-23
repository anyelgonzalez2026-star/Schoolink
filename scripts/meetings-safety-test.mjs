/**
 * Meeting controls audit: participant controls, breakout edits, chat moderation,
 * minutes, safety records and scoped CSV reports.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/meetings-safety-test.mjs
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
const marker = `Meeting Controls ${suffix}`;
const eventId = `e_meeting_ctl_${suffix}`;
const chatTeacherId = `rec_chat_t_${suffix}`;
const chatStudentId = `rec_chat_s_${suffix}`;
const tokens = {
  teacher: `mc-teacher-${suffix}`,
  student: `mc-student-${suffix}`,
  student2: `mc-student2-${suffix}`,
  other: `mc-other-${suffix}`,
  admin: `mc-admin-${suffix}`,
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
function findForm(html, required = [], mustContain = "", inputs = {}) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain)) &&
    Object.entries(inputs).every(([key, value]) => form.inputs[key] === value)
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
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) { for (const item of value) fd.append(key, String(item)); }
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, text: await res.text().catch(() => ""), location: res.headers.get("location") };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}
async function all(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows;
}
function csvGet(path, role) {
  return get(path, role);
}

const started = new Date().toISOString();
let breakoutId = "";
let minutesId = "";
let privateMinutesId = "";
let incidentId = "";
try {
  const teacher = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher'");
  const student = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student'");
  const student2 = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student2'");
  const other = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher2'");
  const admin = await one("SELECT id, name, school_id FROM users WHERE id = 'u-admin'");
  if (!teacher || !student || !student2 || !other || !admin) throw new Error("Meeting controls fixtures are missing.");
  if (teacher.school_id === other.school_id) throw new Error("Cross-school fixture is not isolated.");

  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, id] of [["teacher", teacher.id], ["student", student.id], ["student2", student2.id], ["other", other.id], ["admin", admin.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], id]);
  }
  const starts = new Date(Date.now() + 3600000).toISOString();
  const ends = new Date(Date.now() + 5400000).toISOString();
  await pool.query(
    `INSERT INTO events (id,school_id,class_id,title,description,starts_at,ends_at,location,type,audience,created_by,created_at)
     VALUES ($1,$2,'c-bio',$3,'Controls audit meeting',$4,$5,'Room 9','meeting','class',$6,now())`,
    [eventId, teacher.school_id, marker, starts, ends, teacher.id]
  );
  for (const [id, person, role] of [[`rec_att_t_${suffix}`, teacher, "teacher"], [`rec_att_s_${suffix}`, student, "student"], [`rec_att_s2_${suffix}`, student2, "student"]]) {
    await pool.query(
      `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
       VALUES ($1,$2,'meeting-attendance',$3,$4,$5,NULL,'joined','school',$6,now(),now())`,
      [id, teacher.school_id, person.id, eventId, person.name, JSON.stringify({ meeting_id: eventId, role })]
    );
  }
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-chat',$3,$4,$5,$6,'active','school',$7,now(),now())`,
    [chatTeacherId, teacher.school_id, teacher.id, eventId, teacher.name, `${marker} teacher message`, JSON.stringify({ meeting_id: eventId, name: teacher.name })]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-chat',$3,$4,$5,$6,'active','school',$7,now(),now())`,
    [chatStudentId, teacher.school_id, student.id, eventId, student.name, `${marker} student message`, JSON.stringify({ meeting_id: eventId, name: student.name })]
  );

  // Access and page shape.
  const signedOut = await get(`/meetings/${eventId}/controls`);
  check("signed-out controls redirect to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.location || "").includes("/sign-in"), String(signedOut.status));
  const hostPage = await get(`/meetings/${eventId}/controls`, "teacher");
  check("host opens the meeting controls page", hostPage.status === 200 && hostPage.text.includes("Meeting controls") && hostPage.text.includes("Participant controls") && hostPage.text.includes("Meeting safety"), String(hostPage.status));
  check("host sees participant, chat, minutes, breakout and safety forms", !!findForm(hostPage.text, ["meeting_id", "user_id", "muted", "room_role"], "Save control") && !!findForm(hostPage.text, ["meeting_id", "title", "body", "pinned"], "Save minutes") && !!findForm(hostPage.text, ["meeting_id", "title", "details", "severity"], "Record incident"));
  const studentPage = await get(`/meetings/${eventId}/controls`, "student");
  check("participant opens a read-scoped controls page", studentPage.status === 200 && studentPage.text.includes("Participant view") && studentPage.text.includes("Your control state") && !studentPage.text.includes("Save control"), String(studentPage.status));
  const otherPage = await get(`/meetings/${eventId}/controls`, "other");
  check("another school cannot open the controls page", otherPage.status === 404, String(otherPage.status));

  // Participant controls.
  const controlForm = findForm(hostPage.text, ["meeting_id", "user_id", "muted", "hand_raised", "room_role"], "Save control", { user_id: student.id });
  check("host participant control form targets a joined student", !!controlForm);
  const setControl = await post(`/meetings/${eventId}/controls`, "teacher", controlForm, {
    meeting_id: eventId, user_id: student.id, muted: "on", hand_raised: "on", room_role: "cohost", review_note: "Needs a quiet room.",
  });
  let controlRow = await one("SELECT * FROM records WHERE app = 'meeting_control' AND title = $1 AND owner_id = $2", eventId, student.id);
  let controlMeta = JSON.parse(controlRow?.meta || "{}");
  check("participant control create stores muted, hand and co-host state", [200, 302, 303, 307].includes(setControl.status) && controlMeta.muted === true && controlMeta.hand_raised === true && controlMeta.room_role === "cohost", `${setControl.status}`);
  check("participant control review note stores the reviewer", controlMeta.review_note === "Needs a quiet room." && controlMeta.reviewed_by === "u-teacher");
  check("participant control writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.control.update' AND actor_id = 'u-teacher' AND target = $1", eventId)));
  check("muted co-host receives an in-app notification", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-student' AND title = 'Meeting controls updated'")).n > 0);
  const studentAfter = await get(`/meetings/${eventId}/controls`, "student");
  check("participant sees their own control state", studentAfter.text.includes("co-host") && studentAfter.text.includes("muted") && studentAfter.text.includes("hand raised"));
  const refreshHost = await get(`/meetings/${eventId}/controls`, "teacher");
  const editControlForm = findForm(refreshHost.text, ["meeting_id", "user_id", "muted", "room_role"], "Save control", { user_id: student.id });
  await post(`/meetings/${eventId}/controls`, "teacher", editControlForm, {
    meeting_id: eventId, user_id: student.id, room_role: "participant", review_note: "Issue resolved.",
  });
  controlRow = await one("SELECT * FROM records WHERE id = $1", controlRow.id);
  controlMeta = JSON.parse(controlRow?.meta || "{}");
  check("participant control edit updates the same record", controlMeta.muted === false && controlMeta.hand_raised === false && controlMeta.room_role === "participant" && controlMeta.review_note === "Issue resolved.");

  const secondForm = findForm(refreshHost.text, ["meeting_id", "user_id", "hand_raised"], "Save control", { user_id: student2.id });
  await post(`/meetings/${eventId}/controls`, "teacher", secondForm, { meeting_id: eventId, user_id: student2.id, hand_raised: "on", room_role: "participant" });
  const clearForm = findForm(refreshHost.text, ["meeting_id"], "Clear hands");
  await post(`/meetings/${eventId}/controls`, "teacher", clearForm, { meeting_id: eventId });
  const student2Control = await one("SELECT meta FROM records WHERE app = 'meeting_control' AND title = $1 AND owner_id = 'u-student2'", eventId);
  check("host clears raised hands in one organized action", JSON.parse(student2Control?.meta || "{}").hand_raised === false);

  const searchStudent = await get(`/meetings/${eventId}/controls?q=${encodeURIComponent(student.name)}`, "teacher");
  check("participant search targets a matching joined student", searchStudent.status === 200 && searchStudent.text.includes(`name="user_id" value="${student.id}"`) && !searchStudent.text.includes(`name="user_id" value="${student2.id}"`));
  const participantCsv = await csvGet(`/api/meetings/${eventId}/controls/report?type=participants`, "teacher");
  check("participant CSV is private and includes the control row", participantCsv.status === 200 && (participantCsv.headers.get("cache-control") || "").includes("no-store") && participantCsv.text.includes(student.name) && participantCsv.text.includes("participant"));
  const studentCsvStatus = (await csvGet(`/api/meetings/${eventId}/controls/report?type=participants`, "student")).status;
  const anonCsvStatus = (await csvGet(`/api/meetings/${eventId}/controls/report?type=participants`)).status;
  check("participant CSV denies a participant and signed-out request", studentCsvStatus === 403 && anonCsvStatus === 401, `${studentCsvStatus}/${anonCsvStatus}`);

  // Breakout edit, close, review and report.
  const roomPage = await get(`/meetings/${eventId}`, "teacher");
  const createBreakoutForm = findForm(roomPage.text, ["meeting_id", "name"], "Create breakout room");
  const createdBreakout = await post(`/meetings/${eventId}`, "teacher", createBreakoutForm, { meeting_id: eventId, name: `${marker} Room A`, members: student.id });
  const breakoutRow = await one("SELECT * FROM records WHERE app = 'breakout_room' AND title = $1 ORDER BY created_at DESC LIMIT 1", eventId);
  breakoutId = breakoutRow?.id || "";
  check("host creates a breakout space", [200, 302, 303, 307].includes(createdBreakout.status) && breakoutRow?.subtitle === `${marker} Room A`, String(createdBreakout.status));

  const controlsBreakout = await get(`/meetings/${eventId}/controls`, "teacher");
  const breakoutForm = findForm(controlsBreakout.text, ["meeting_id", "breakout_id", "name", "status", "review_note"], "Save room", { breakout_id: breakoutId });
  check("breakout room exposes an edit form", !!breakoutForm);
  const editedBreakout = await post(`/meetings/${eventId}/controls`, "teacher", breakoutForm, {
    meeting_id: eventId, breakout_id: breakoutId, name: `${marker} Room B`, status: "closed", members: [student.id, student2.id], review_note: "Group work complete.",
  });
  const breakoutAfter = await one("SELECT * FROM records WHERE id = $1", breakoutId);
  const breakoutMeta = JSON.parse(breakoutAfter?.meta || "{}");
  check("breakout edit stores name, members, closed state and review", [200, 302, 303, 307].includes(editedBreakout.status) && breakoutAfter?.subtitle === `${marker} Room B` && breakoutAfter?.status === "closed" && breakoutMeta.members.includes(student2.id) && breakoutMeta.review_note === "Group work complete.");
  check("new breakout assignee receives a notification", (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-student2' AND title = $1", `Breakout room: ${marker} Room B`)).n > 0);
  check("breakout edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.breakout.update' AND target = $1", breakoutId)));
  const breakoutSearch = await get(`/meetings/${eventId}/controls?q=${encodeURIComponent("Room B")}`, "teacher");
  check("breakout search finds the edited room", breakoutSearch.text.includes(`value="${breakoutId}"`));
  const breakoutCsv = await csvGet(`/api/meetings/${eventId}/controls/report?type=breakouts`, "teacher");
  check("breakout CSV includes room, members and review", breakoutCsv.status === 200 && breakoutCsv.text.includes("Room B") && breakoutCsv.text.includes(student.name) && breakoutCsv.text.includes("Group work complete."), `${breakoutCsv.status} ${breakoutCsv.text.slice(0, 240)}`);
  check("breakout CSV denies a participant", (await csvGet(`/api/meetings/${eventId}/controls/report?type=breakouts`, "student")).status === 403);

  // Chat moderation.
  check("host sees meeting chat messages", hostPage.text.includes(`${marker} teacher message`) && hostPage.text.includes(`${marker} student message`));
  const studentChatPage = await get(`/meetings/${eventId}/controls`, "student");
  const studentEditForm = findForm(studentChatPage.text, ["meeting_id", "message_id", "body"], "Save edit", { message_id: chatStudentId });
  check("participant can edit only their own message form", !!studentEditForm && !studentChatPage.text.includes(`value="${chatTeacherId}"`));
  const editedChat = await post(`/meetings/${eventId}/controls`, "student", studentEditForm, { meeting_id: eventId, message_id: chatStudentId, body: `${marker} student message edited` });
  const studentMessage = await one("SELECT * FROM records WHERE id = $1", chatStudentId);
  check("participant chat edit persists and records the edit time", [200, 302, 303, 307].includes(editedChat.status) && studentMessage?.body === `${marker} student message edited` && !!JSON.parse(studentMessage?.meta || "{}").edited_at);
  check("chat edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.chat.edit' AND target = $1", chatStudentId)));
  const hostEditTeacherForm = findForm(hostPage.text, ["meeting_id", "message_id", "body"], "Save edit", { message_id: chatTeacherId });
  const forgedChat = await post(`/meetings/${eventId}/controls`, "student", hostEditTeacherForm, { meeting_id: eventId, message_id: chatTeacherId, body: "Student overwrite" });
  const teacherMessage = await one("SELECT body FROM records WHERE id = $1", chatTeacherId);
  check("participant cannot edit another sender's message", [400, 403, 500].includes(forgedChat.status) && teacherMessage?.body === `${marker} teacher message`, String(forgedChat.status));

  const hostChatPage = await get(`/meetings/${eventId}/controls`, "teacher");
  const pinForm = findForm(hostChatPage.text, ["meeting_id", "message_id"], "Pin", { message_id: chatTeacherId });
  await post(`/meetings/${eventId}/controls`, "teacher", pinForm, { meeting_id: eventId, message_id: chatTeacherId });
  const pinnedMessage = await one("SELECT meta FROM records WHERE id = $1", chatTeacherId);
  check("host pins a chat message and notifies the room", JSON.parse(pinnedMessage?.meta || "{}").pinned === true && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-student' AND title = $1", `Pinned in ${marker}`)).n > 0);
  const pinAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.chat.pin' AND target = $1", chatTeacherId);
  check("chat pin writes a moderation audit entry", !!pinAudit);

  const chatPage2 = await get(`/meetings/${eventId}/controls`, "teacher");
  const archiveForm = findForm(chatPage2.text, ["meeting_id", "message_id"], "Archive", { message_id: chatStudentId });
  await post(`/meetings/${eventId}/controls`, "teacher", archiveForm, { meeting_id: eventId, message_id: chatStudentId });
  const archived = await one("SELECT status FROM records WHERE id = $1", chatStudentId);
  const roomAfterArchive = await get(`/meetings/${eventId}`, "teacher");
  check("host archives a chat message and the room stops showing it", archived?.status === "archived" && !roomAfterArchive.text.includes("student message edited"));
  const reviewChatForm = findForm(chatPage2.text, ["meeting_id", "review_note"], "Save chat review");
  await post(`/meetings/${eventId}/controls`, "teacher", reviewChatForm, { meeting_id: eventId, review_note: "Chat reviewed and cleaned." });
  const chatReview = await one("SELECT body FROM records WHERE app = 'meeting_chat_review' AND title = $1", eventId);
  check("host chat review persists", chatReview?.body === "Chat reviewed and cleaned.");
  const chatSearch = await get(`/meetings/${eventId}/controls?q=${encodeURIComponent("teacher message")}`, "teacher");
  check("chat search finds the matching message and hides a non-match", chatSearch.text.includes(`${marker} teacher message`) && !chatSearch.text.includes("student message edited"));
  const chatCsv = await csvGet(`/api/meetings/${eventId}/controls/report?type=chat`, "teacher");
  check("chat CSV includes active, archived and moderation rows", chatCsv.status === 200 && chatCsv.text.includes("teacher message") && chatCsv.text.includes("archived") && chatCsv.text.includes("Chat reviewed and cleaned."));
  check("chat CSV denies a participant", (await csvGet(`/api/meetings/${eventId}/controls/report?type=chat`, "student")).status === 403);

  // Minutes and attendance.
  const minutesPage = await get(`/meetings/${eventId}/controls`, "teacher");
  const createMinutesForm = findForm(minutesPage.text, ["meeting_id", "title", "body", "pinned"], "Save minutes");
  await post(`/meetings/${eventId}/controls`, "teacher", createMinutesForm, { meeting_id: eventId, title: `${marker} Minutes`, body: "Decisions: keep the lab plan.", pinned: "on" });
  const minutesRow = await one("SELECT * FROM records WHERE app = 'meeting_minutes' AND title = $1 ORDER BY created_at DESC LIMIT 1", eventId);
  minutesId = minutesRow?.id || "";
  check("host creates pinned meeting minutes", !!minutesId && minutesRow?.status === "draft" && JSON.parse(minutesRow?.meta || "{}").pinned === true);
  const minutesHostPage = await get(`/meetings/${eventId}/controls`, "teacher");
  const editMinutesForm = findForm(minutesHostPage.text, ["meeting_id", "minutes_id", "title", "body"], "Save changes", { minutes_id: minutesId });
  check("minutes edit form is available to the host", !!editMinutesForm);
  await post(`/meetings/${eventId}/controls`, "teacher", editMinutesForm, { meeting_id: eventId, minutes_id: minutesId, title: `${marker} Minutes v2`, body: "Decisions: revise the lab plan.", pinned: "on" });
  const editedMinutes = await one("SELECT * FROM records WHERE id = $1", minutesId);
  check("minutes edit updates the same record", editedMinutes?.subtitle === `${marker} Minutes v2` && editedMinutes?.body.includes("revise the lab plan"));
  const minutesPage2 = await get(`/meetings/${eventId}/controls`, "teacher");
  const shareMinutesForm = findForm(minutesPage2.text, ["meeting_id", "minutes_id", "target_user_id"], "Share", { minutes_id: minutesId });
  await post(`/meetings/${eventId}/controls`, "teacher", shareMinutesForm, { meeting_id: eventId, minutes_id: minutesId, target_user_id: student.id });
  const sharedMinutes = await one("SELECT * FROM records WHERE id = $1", minutesId);
  check("minutes share stores the recipient and notifies them", sharedMinutes?.status === "shared" && JSON.parse(sharedMinutes?.meta || "{}").shared_with.includes(student.id) && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-student' AND title = $1", `Meeting minutes: ${marker} Minutes v2`)).n > 0);
  const studentMinutes = await get(`/meetings/${eventId}/controls`, "student");
  check("shared minutes are readable by the participant", studentMinutes.text.includes(`${marker} Minutes v2`) && studentMinutes.text.includes("revise the lab plan"));
  const privateForm = await get(`/meetings/${eventId}/controls`, "teacher");
  const createPrivateForm = findForm(privateForm.text, ["meeting_id", "title", "body"], "Save minutes");
  await post(`/meetings/${eventId}/controls`, "teacher", createPrivateForm, { meeting_id: eventId, title: `${marker} Private draft`, body: "Not for participants." });
  const privateDraft = await one("SELECT id FROM records WHERE app = 'meeting_minutes' AND title = $1 AND subtitle = $2", eventId, `${marker} Private draft`);
  privateMinutesId = privateDraft?.id || "";
  const studentMinutes2 = await get(`/meetings/${eventId}/controls`, "student");
  check("a draft minutes record stays hidden from the participant", !studentMinutes2.text.includes(`${marker} Private draft`));
  const minutesPage3 = await get(`/meetings/${eventId}/controls`, "teacher");
  const notifyMinutesForm = findForm(minutesPage3.text, ["meeting_id", "minutes_id"], "Notify attendees", { minutes_id: minutesId });
  await post(`/meetings/${eventId}/controls`, "teacher", notifyMinutesForm, { meeting_id: eventId, minutes_id: minutesId });
  const notifiedMinutes = await one("SELECT meta FROM records WHERE id = $1", minutesId);
  check("minutes notify records delivery and reaches attendees", !!JSON.parse(notifiedMinutes?.meta || "{}").notified_at && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-student2' AND title = $1", `Meeting minutes: ${marker} Minutes v2`)).n > 0);
  const reviewMinutesForm = findForm(minutesPage3.text, ["meeting_id", "minutes_id", "review_note"], "Review", { minutes_id: minutesId });
  await post(`/meetings/${eventId}/controls`, "teacher", reviewMinutesForm, { meeting_id: eventId, minutes_id: minutesId, review_note: "Minutes checked." });
  const reviewedMinutes = await one("SELECT * FROM records WHERE id = $1", minutesId);
  check("minutes review stores status and note", reviewedMinutes?.status === "reviewed" && JSON.parse(reviewedMinutes?.meta || "{}").review_note === "Minutes checked.");
  const minutesPage4 = await get(`/meetings/${eventId}/controls`, "teacher");
  const editReviewedForm = findForm(minutesPage4.text, ["meeting_id", "minutes_id", "title", "body"], "Save changes", { minutes_id: minutesId });
  const blockedMinutes = await post(`/meetings/${eventId}/controls`, "teacher", editReviewedForm, { meeting_id: eventId, minutes_id: minutesId, title: "Hijacked", body: "Changed after review." });
  check("reviewed minutes cannot be edited", [400, 403, 500].includes(blockedMinutes.status) && (await one("SELECT subtitle FROM records WHERE id = $1", minutesId))?.subtitle === `${marker} Minutes v2`, String(blockedMinutes.status));
  const pinMinutesForm = findForm(minutesPage4.text, ["meeting_id", "minutes_id"], "Unpin", { minutes_id: minutesId });
  await post(`/meetings/${eventId}/controls`, "teacher", pinMinutesForm, { meeting_id: eventId, minutes_id: minutesId });
  check("minutes organize unpins the record", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", minutesId))?.meta || "{}").pinned === false);
  const minutesSearch = await get(`/meetings/${eventId}/controls?q=${encodeURIComponent("Minutes v2")}`, "teacher");
  check("minutes search finds the record and hides the other draft", minutesSearch.text.includes(`${marker} Minutes v2`) && !minutesSearch.text.includes(`${marker} Private draft`));
  check("attendance view lists every joined participant", hostPage.text.includes(student.name) && hostPage.text.includes(student2.name) && hostPage.text.includes(teacher.name));
  check("minutes actions write audit history", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.minutes.review' AND target = $1", minutesId)));
  const minutesCsv = await csvGet(`/api/meetings/${eventId}/controls/report?type=minutes`, "teacher");
  check("minutes CSV includes body, status and review", minutesCsv.status === 200 && minutesCsv.text.includes("revise the lab plan") && minutesCsv.text.includes("reviewed") && minutesCsv.text.includes("Minutes checked."));
  check("minutes CSV denies a participant", (await csvGet(`/api/meetings/${eventId}/controls/report?type=minutes`, "student")).status === 403);

  // Safety incidents and settings review.
  const safetyPage = await get(`/meetings/${eventId}/controls`, "teacher");
  const incidentForm = findForm(safetyPage.text, ["meeting_id", "title", "details", "severity", "assigned_to"], "Record incident");
  const createdIncident = await post(`/meetings/${eventId}/controls`, "teacher", incidentForm, {
    meeting_id: eventId, title: `${marker} Unapproved recording`, details: "A participant started an external recording.", severity: "high", assigned_to: student.id,
  });
  const incidentRow = await one("SELECT * FROM records WHERE app = 'meeting_safety_incident' AND meta::jsonb->>'meeting_id' = $1 ORDER BY created_at DESC LIMIT 1", eventId);
  incidentId = incidentRow?.id || "";
  check("host creates a safety incident with severity and assignee", [200, 302, 303, 307].includes(createdIncident.status) && incidentRow?.title === `${marker} Unapproved recording` && JSON.parse(incidentRow?.meta || "{}").severity === "high" && JSON.parse(incidentRow?.meta || "{}").assigned_to === student.id, `${createdIncident.status} ${createdIncident.location || ""} row=${incidentRow?.title || "none"}`);
  const safetyPage2 = await get(`/meetings/${eventId}/controls`, "teacher");
  const editIncidentForm = findForm(safetyPage2.text, ["meeting_id", "incident_id", "title", "details", "severity"], "Save incident", { incident_id: incidentId });
  check("safety incident exposes an edit form", !!editIncidentForm);
  await post(`/meetings/${eventId}/controls`, "teacher", editIncidentForm, {
    meeting_id: eventId, incident_id: incidentId, title: `${marker} Recording resolved`, details: "The recording was deleted after review.", severity: "medium", assigned_to: student2.id,
  });
  const editedIncident = await one("SELECT * FROM records WHERE id = $1", incidentId);
  check("safety edit updates title, details and severity", editedIncident?.title === `${marker} Recording resolved` && editedIncident?.body.includes("deleted after review") && JSON.parse(editedIncident?.meta || "{}").severity === "medium");
  const safetyPage3 = await get(`/meetings/${eventId}/controls`, "teacher");
  const reviewSafetyForm = findForm(safetyPage3.text, ["meeting_id", "incident_id", "review_note"], "Review", { incident_id: incidentId });
  await post(`/meetings/${eventId}/controls`, "teacher", reviewSafetyForm, { meeting_id: eventId, incident_id: incidentId, review_note: "Handled with the family." });
  let safetyAfter = await one("SELECT * FROM records WHERE id = $1", incidentId);
  check("safety review stores the status and note", safetyAfter?.status === "reviewed" && JSON.parse(safetyAfter?.meta || "{}").review_note === "Handled with the family.");
  const shareSafetyForm = findForm(safetyPage3.text, ["meeting_id", "incident_id"], "Share with admins", { incident_id: incidentId });
  await post(`/meetings/${eventId}/controls`, "teacher", shareSafetyForm, { meeting_id: eventId, incident_id: incidentId });
  safetyAfter = await one("SELECT meta FROM records WHERE id = $1", incidentId);
  check("safety share reaches an administrator and stores recipients", JSON.parse(safetyAfter?.meta || "{}").shared_with.includes("u-admin") && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-admin' AND title = $1", `Meeting safety shared: ${marker} Recording resolved`)).n > 0);
  const notifySafetyForm = findForm(safetyPage3.text, ["meeting_id", "incident_id"], "Notify admins", { incident_id: incidentId });
  await post(`/meetings/${eventId}/controls`, "teacher", notifySafetyForm, { meeting_id: eventId, incident_id: incidentId });
  check("safety notify records the notice and notifies admins", !!JSON.parse((await one("SELECT meta FROM records WHERE id = $1", incidentId))?.meta || "{}").notified_at && (await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = 'u-admin' AND title = $1", `Safety notice: ${marker} Recording resolved`)).n > 0);
  const closeSafetyForm = findForm(safetyPage3.text, ["meeting_id", "incident_id", "status"], "Close", { incident_id: incidentId });
  await post(`/meetings/${eventId}/controls`, "teacher", closeSafetyForm, { meeting_id: eventId, incident_id: incidentId, status: "closed" });
  const closedIncident = await one("SELECT * FROM records WHERE id = $1", incidentId);
  check("safety organize closes the incident", closedIncident?.status === "closed");
  const safetyPage4 = await get(`/meetings/${eventId}/controls`, "teacher");
  const editClosedForm = findForm(safetyPage4.text, ["meeting_id", "incident_id", "title", "details"], "Save incident", { incident_id: incidentId });
  const blockedIncident = await post(`/meetings/${eventId}/controls`, "teacher", editClosedForm, { meeting_id: eventId, incident_id: incidentId, title: "Hijacked", details: "Changed after close.", severity: "low" });
  check("a closed safety record cannot be edited", [400, 403, 500].includes(blockedIncident.status) && (await one("SELECT title FROM records WHERE id = $1", incidentId))?.title === `${marker} Recording resolved`, String(blockedIncident.status));
  const settingsReviewForm = findForm(safetyPage4.text, ["meeting_id", "review_note"], "Save settings review");
  await post(`/meetings/${eventId}/controls`, "teacher", settingsReviewForm, { meeting_id: eventId, review_note: "Room controls confirmed for this meeting." });
  const safetyReview = await one("SELECT body FROM records WHERE app = 'meeting_safety_review' AND title = $1", eventId);
  check("safety settings review persists", safetyReview?.body === "Room controls confirmed for this meeting.");
  const safetySearch = await get(`/meetings/${eventId}/controls?q=${encodeURIComponent("Recording resolved")}`, "teacher");
  check("safety search finds the incident and hides a non-match", safetySearch.text.includes(`${marker} Recording resolved`) && !safetySearch.text.includes(`${marker} Unapproved recording`));
  check("safety actions write audit history", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'meeting.safety.review' AND target = $1", incidentId)));
  const safetyCsv = await csvGet(`/api/meetings/${eventId}/controls/report?type=safety`, "teacher");
  check("safety CSV includes title, severity, review and notice", safetyCsv.status === 200 && safetyCsv.text.includes("Recording resolved") && safetyCsv.text.includes("medium") && safetyCsv.text.includes("Handled with the family.") && safetyCsv.text.includes("yes"));
  check("safety CSV denies a participant", (await csvGet(`/api/meetings/${eventId}/controls/report?type=safety`, "student")).status === 403);

  const historyPage = await get(`/meetings/${eventId}/controls`, "teacher");
  check("control history renders the audited changes", historyPage.text.includes("Control history") && historyPage.text.includes("control.update") && historyPage.text.includes("safety.review"));
} catch (error) {
  failed++;
  console.error("Meeting controls audit crashed:", error);
} finally {
  const recordIds = (await pool.query("SELECT id FROM records WHERE title = $1", [eventId])).rows.map((row) => row.id);
  if (recordIds.length) {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [recordIds]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [recordIds]);
  }
  await pool.query("DELETE FROM records WHERE app = 'meeting-chat' AND title = $1", [eventId]);
  await pool.query("DELETE FROM audit_logs WHERE target = $1", [eventId]);
  await pool.query("DELETE FROM events WHERE id = $1", [eventId]);
  await pool.query("DELETE FROM notifications WHERE created_at >= $1 AND (title LIKE '%Meeting controls%' OR title LIKE '%Breakout room:%' OR title LIKE '%Pinned in%' OR title LIKE '%Meeting minutes:%' OR title LIKE '%Meeting safety shared:%' OR title LIKE '%Safety notice:%' OR title LIKE '%Recording resolved%')", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nMeeting controls suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
