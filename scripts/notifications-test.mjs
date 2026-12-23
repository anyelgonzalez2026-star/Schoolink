/**
 * Notification infrastructure audit. Uses real forms, real notification rows,
 * two independent Supabase Realtime clients, reminders, preferences and CSV.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/notifications-test.mjs
 */
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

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
const marker = `Notification Audit ${suffix}`;
const tokens = { teacher: `notif-teacher-${suffix}`, student: `notif-student-${suffix}`, other: `notif-other-${suffix}`, admin: `notif-admin-${suffix}` };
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
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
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
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}
async function waitFor(predicate, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return predicate();
}
function dueLocal(minutesAgo = 2) {
  return new Date(Date.now() - minutesAgo * 60000).toISOString();
}

const cleanupIds = [];
let realtimeClients = [];
let prefsBackup = null;
let teacherId = "";
try {
  const teacher = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher");
  teacherId = teacher?.id || "";
  const student = await one("SELECT id, school_id FROM users WHERE id = $1", "u-student");
  const other = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher2");
  const admin = await one("SELECT id, school_id FROM users WHERE id = $1 AND role IN ('admin','principal')", "u-admin");
  if (!teacher || !student || !other || !admin) throw new Error("Notification fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`${marker}%`]);
  await pool.query(
    `DELETE FROM records WHERE app = 'notification_delivery' AND (
       meta::jsonb ->> 'reminder_id' IN (SELECT id FROM records WHERE app = 'notification_reminder' AND title LIKE $1)
       OR meta::jsonb ->> 'alert_id' IN (SELECT id FROM records WHERE app = 'notification_alert' AND title LIKE $1)
     )`, [`${marker}%`]
  );
  await pool.query("DELETE FROM records WHERE app = 'notification_reminder' AND title LIKE $1", [`${marker}%`]);
  await pool.query("DELETE FROM records WHERE app = 'notification_alert' AND title LIKE $1", [`${marker}%`]);
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.student, student.id], [tokens.other, other.id], [tokens.admin, admin.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  // Direct fixture rows let us test read/archive/restore/delete and grouping independently.
  const fixtureId = `notif_fixture_${suffix}`;
  const priorityId = `notif_priority_${suffix}`;
  const urgentId = `notif_urgent_${suffix}`;
  cleanupIds.push(fixtureId, priorityId, urgentId);
  await pool.query(
    `INSERT INTO notifications (id,user_id,category,title,body,link,priority,created_at) VALUES
     ($1,$2,'assignments',$3,'Fixture body','/assignments','normal',now()),
     ($4,$2,'security',$5,'Priority body','/notifications','high',now()),
     ($6,$2,'security',$7,'Urgent body','/notifications','urgent',now())`,
    [fixtureId, teacher.id, `${marker} Fixture`, priorityId, `${marker} Priority`, urgentId, `${marker} Urgent`]
  );

  const page = await get("/notifications", "teacher");
  check("inbox renders real notifications", page.status === 200 && page.text.includes(`${marker} Fixture`), String(page.status));
  check("priority filter keeps matching priority", (await get(`/notifications?priority=high`, "teacher")).text.includes(`${marker} Priority`));
  const nonMatching = await get(`/notifications?priority=high`, "teacher");
  check("priority filter hides other priority", !nonMatching.text.includes(`${marker} Fixture`));
  const grouped = await get(`/notifications?group=priority`, "teacher");
  check("grouped inbox shows priority sections", grouped.text.includes("High") && grouped.text.includes(`${marker} Priority`));
  const categoryFilter = await get(`/notifications?category=security`, "teacher");
  check("inbox category filter includes real app categories", categoryFilter.text.includes(`${marker} Priority`) && !categoryFilter.text.includes(`${marker} Fixture`) && categoryFilter.text.includes("games"));
  const urgentPage = await get("/notifications", "teacher");
  const urgentForms = parseForms(urgentPage.text).filter((form) => form.inputs.id === urgentId);
  check("urgent alerts have no snooze, archive, or done control", urgentPage.text.includes(`${marker} Urgent`) && urgentPage.text.includes("Required") && !urgentForms.some((form) => form.html.includes("Snooze") || form.html.includes("Archive") || form.html.includes("Done")));
  const searched = await get(`/notifications?q=${encodeURIComponent(`${marker} Fixture`)}`, "teacher");
  check("inbox search finds a notification", searched.text.includes(`${marker} Fixture`));
  const crossUser = await get("/notifications", "student");
  check("another user cannot see this inbox", crossUser.status === 200 && !crossUser.text.includes(`${marker} Fixture`));

  // Mark read then unread through the real forms.
  await pool.query("UPDATE notifications SET read_at = NULL WHERE id = $1", [fixtureId]);
  const readPage = await get("/notifications", "teacher");
  const openForm = parseForms(readPage.text).find((form) => form.inputs.id === fixtureId && form.html.includes("Open"));
  const openPost = await post("/notifications", "teacher", openForm, { id: fixtureId, link: "/assignments" });
  const readRow = await one("SELECT read_at FROM notifications WHERE id = $1", fixtureId);
  check("mark read sets the read state", [302, 303, 307].includes(openPost.status) && !!readRow?.read_at, `${openPost.status} ${readRow?.read_at || ""}`);
  await pool.query("UPDATE notifications SET read_at = now() WHERE id = $1", [fixtureId]);
  const unreadPage = await get("/notifications", "teacher");
  const unreadForm = parseForms(unreadPage.text).find((form) => form.inputs.id === fixtureId && form.html.includes("Mark unread"));
  const unreadPost = await post("/notifications", "teacher", unreadForm, { id: fixtureId });
  const unreadRow = await one("SELECT read_at FROM notifications WHERE id = $1", fixtureId);
  check("mark unread clears read state", [200, 302, 303, 307].includes(unreadPost.status) && unreadRow?.read_at === null, `${unreadPost.status} ${unreadRow?.read_at || ""}`);

  // Done marks the action complete and archives the notification.
  const doneForm = parseForms(urgentPage.text).find((form) => form.inputs.id === priorityId && form.html.includes("Done"));
  const donePost = await post("/notifications", "teacher", doneForm, { id: priorityId, return_to: "/notifications" });
  const doneRow = await one("SELECT archived_at FROM notifications WHERE id = $1", priorityId);
  const doneAction = await one("SELECT status FROM records WHERE app = 'notification_action' AND owner_id = $1 AND title = $2", teacher.id, priorityId);
  check("done marks the notification action complete", [200, 302, 303, 307].includes(donePost.status) && !!doneRow?.archived_at && doneAction?.status === "done", `${donePost.status}`);
  const forgedUrgentDone = await post("/notifications", "teacher", doneForm, { id: urgentId, return_to: "/notifications" });
  const urgentAfterDone = await one("SELECT archived_at FROM notifications WHERE id = $1", urgentId);
  check("urgent alert cannot be archived by the done action", [302, 303, 307].includes(forgedUrgentDone.status) && urgentAfterDone?.archived_at === null, `${forgedUrgentDone.status} ${urgentAfterDone?.archived_at || ""}`);

  // Archive and restore.
  const archiveForm = findForm(readPage.text, ["id"], "Archive");
  const archivePost = await post("/notifications", "teacher", archiveForm, { id: fixtureId });
  const archived = await one("SELECT archived_at FROM notifications WHERE id = $1", fixtureId);
  check("archive moves the notification to archive", [200, 302, 303, 307].includes(archivePost.status) && !!archived?.archived_at, `${archivePost.status} ${archived?.archived_at || ""}`);
  const archivePage = await get("/notifications?tab=archived", "teacher");
  const restoreForm = findForm(archivePage.text, ["id"], "Restore");
  const restorePost = await post("/notifications", "teacher", restoreForm, { id: fixtureId });
  const restored = await one("SELECT archived_at FROM notifications WHERE id = $1", fixtureId);
  check("restore returns an archived notification", [200, 302, 303, 307].includes(restorePost.status) && restored?.archived_at === null, `${restorePost.status} ${restored?.archived_at || ""}`);

  // Delete requires archive first, so archive again and remove.
  await pool.query("UPDATE notifications SET archived_at = now() WHERE id = $1", [fixtureId]);
  const deletePage = await get("/notifications?tab=archived", "teacher");
  const deleteForm = findForm(deletePage.text, ["id"], "Delete");
  const deletePost = await post("/notifications", "teacher", deleteForm, { id: fixtureId });
  check("delete removes an archived notification", [200, 302, 303, 307].includes(deletePost.status) && !(await one("SELECT 1 FROM notifications WHERE id = $1", fixtureId)), String(deletePost.status));

  // Notification CSV authorization.
  const ownCsv = await fetch(`${BASE}/notifications/export?scope=me`, { headers: headers("teacher") });
  check("own notification CSV is scoped and no-store", ownCsv.status === 200 && (await ownCsv.text()).includes(`${marker} Priority`) && (ownCsv.headers.get("cache-control") || "").includes("no-store"));
  const studentSchoolCsv = await fetch(`${BASE}/notifications/export?scope=school`, { headers: headers("student") });
  check("student cannot export the school notification report", studentSchoolCsv.status === 403, String(studentSchoolCsv.status));
  const schoolCsv = await fetch(`${BASE}/notifications/export?scope=school`, { headers: headers("admin") });
  check("administrator can export the school notification report", schoolCsv.status === 200, String(schoolCsv.status));

  // Quiet-hour values and signed-out protection.
  const latest = await fetch(`${BASE}/api/notifications/latest`, { headers: headers("teacher") });
  const latestJson = await latest.json();
  check("latest endpoint returns own notifications and quiet-hour fields", latest.status === 200 && Array.isArray(latestJson.notifications) && typeof latestJson.quiet_start === "string" && typeof latestJson.quiet_end === "string");
  prefsBackup = await one("SELECT * FROM notification_prefs WHERE user_id = $1", teacher.id);
  const prefsPage = await get("/notifications?tab=preferences", "teacher");
  const prefsForm = findForm(prefsPage.text, ["quiet_start", "quiet_end", "categories"], "Save preferences");
  const prefsPost = await post("/notifications?tab=preferences", "teacher", prefsForm, {
    browser: "on", quiet_start: "22:15", quiet_end: "06:45", digest: "weekly", categories: "security",
  });
  const savedPrefs = await one("SELECT quiet_start, quiet_end, digest, categories FROM notification_prefs WHERE user_id = $1", teacher.id);
  const gradeAlertId = `notif_grade_${suffix}`;
  cleanupIds.push(gradeAlertId);
  await pool.query("INSERT INTO notifications (id,user_id,category,title,body,link,priority,created_at) VALUES ($1,$2,'grades',$3,'Grade body','/assignments','normal',now())", [gradeAlertId, teacher.id, `${marker} Grade Alert`]);
  const quietLatest = await (await fetch(`${BASE}/api/notifications/latest`, { headers: headers("teacher") })).json();
  check("quiet hours and category preferences save", [302, 303, 307].includes(prefsPost.status) && savedPrefs?.quiet_start === "22:15" && savedPrefs?.quiet_end === "06:45" && savedPrefs?.digest === "weekly" && JSON.parse(savedPrefs?.categories || "[]").includes("security") && quietLatest?.quiet_start === "22:15", JSON.stringify(savedPrefs));
  check("category preference suppresses unselected browser alerts", !quietLatest.notifications.some((n) => n.id === gradeAlertId) && quietLatest.notifications.some((n) => n.id === urgentId));
  const savedPrefsPage = await get("/notifications?tab=preferences", "teacher");
  check("saved preferences render after saving", savedPrefsPage.text.includes('value="22:15"') && savedPrefsPage.text.includes('value="security"'));
  const latestSignedOut = await fetch(`${BASE}/api/notifications/latest`);
  check("signed-out latest request is denied", latestSignedOut.status === 401, String(latestSignedOut.status));
  const streamSignedOut = await fetch(`${BASE}/api/notifications/stream`);
  check("signed-out Realtime stream is denied", streamSignedOut.status === 401, String(streamSignedOut.status));
  const stream = await fetch(`${BASE}/api/notifications/stream`, { headers: headers("teacher") });
  const streamJson = await stream.json();
  check("authenticated Realtime stream returns an unguessable topic", stream.status === 200 && typeof streamJson.topic === "string" && streamJson.topic.startsWith("notifications-") && !streamJson.topic.includes(teacher.id), String(stream.status));

  // Subscribe two independent Realtime clients to the same user's topic.
  let realtimeEvents = 0;
  if (stream.status === 200 && streamJson.url && streamJson.anonKey) {
    for (let i = 0; i < 2; i++) {
      const client = createClient(streamJson.url, streamJson.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
      const channel = client.channel(streamJson.topic, { config: { broadcast: { self: false } } });
      channel.on("broadcast", { event: "notification" }, () => { realtimeEvents++; });
      await new Promise((resolve) => {
        channel.subscribe((status) => { if (status === "SUBSCRIBED") resolve(true); });
        setTimeout(resolve, 5000);
      });
      realtimeClients.push({ client, channel });
    }
  }
  check("two independent Realtime clients subscribed", realtimeClients.length === 2);

  // Create a real reminder through the form, run it, and verify recurrence.
  const remindersPage = await get("/notifications?tab=reminders", "teacher");
  const createForm = findForm(remindersPage.text, ["title", "body", "due_at", "audience", "category", "priority", "recurrence"], "Schedule reminder");
  const studentReminders = await get("/notifications?tab=reminders", "student");
  check("student cannot open the reminder composer", studentReminders.status === 200 && studentReminders.text.includes("Staff reminders") && !studentReminders.text.includes("Schedule reminder"));
  const studentCreate = await post("/notifications?tab=reminders", "student", createForm, {
    title: `${marker} Student Forbidden`, body: "This must not be created.", due_at: dueLocal(), audience: "class",
    class_id: "c-bio", role: "", link: "", category: "announcements", priority: "normal", recurrence: "none",
  });
  check("student cannot create a class reminder", [302, 303, 307].includes(studentCreate.status) && !(await one("SELECT 1 FROM records WHERE title = $1", `${marker} Student Forbidden`)), `${studentCreate.status}`);
  const reminderTitle = `${marker} Daily`;
  const created = await post("/notifications?tab=reminders", "teacher", createForm, {
    title: reminderTitle, body: "Recurring audit reminder.", due_at: dueLocal(), audience: "self",
    class_id: "", role: "", link: "/notifications", category: "announcements", priority: "normal", recurrence: "daily",
  });
  const reminder = await one("SELECT * FROM records WHERE app = 'notification_reminder' AND title = $1 AND school_id = $2", reminderTitle, teacher.school_id);
  check("recurring reminder is created from the real form", [302, 303, 307].includes(created.status) && !!reminder && JSON.parse(reminder.meta).recurrence === "daily", `${created.status} ${reminder?.id || ""}`);
  const reminderId = reminder?.id || "";
  const reminderPage = await get("/notifications?tab=reminders", "teacher");
  const runForm = parseForms(reminderPage.text).find((form) => form.inputs.reminder_id === reminderId && form.html.includes(">Run<"));
  const studentRun = await post("/notifications?tab=reminders", "student", runForm, { reminder_id: reminderId });
  const afterStudentRun = await one("SELECT meta FROM records WHERE id = $1", reminderId);
  check("student cannot run a class reminder", [302, 303, 307].includes(studentRun.status) && Number(JSON.parse(afterStudentRun?.meta || "{}").sent_count || 0) === 0, `${studentRun.status}`);
  const run = await post("/notifications?tab=reminders", "teacher", runForm, { reminder_id: reminderId });
  const afterRun = await one("SELECT status, meta FROM records WHERE id = $1", reminderId);
  const afterMeta = JSON.parse(afterRun?.meta || "{}");
  const runAudit = await one("SELECT 1 FROM audit_logs WHERE action = 'notification.reminder.run' AND target = $1", reminderId);
  check("running a reminder sends an inbox notification and audit", [302, 303, 307].includes(run.status) && await one("SELECT 1 FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, reminderTitle) && !!runAudit);
  check("recurring reminder returns to the schedule with a future due date", afterRun?.status === "scheduled" && !!afterMeta.due_at && new Date(afterMeta.due_at).getTime() > Date.now() && afterMeta.sent_count === 1, JSON.stringify({ status: afterRun?.status, due: afterMeta.due_at, count: afterMeta.sent_count }));
  const afterRunPage = await get("/notifications?tab=reminders", "teacher");
  check("reminder history renders sent count", afterRunPage.text.includes(reminderTitle) && afterRunPage.text.includes("sent 1 time"));
  check("two Realtime clients receive the notification event", await waitFor(() => realtimeEvents >= 2), String(realtimeEvents));
  const beforeDuplicate = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, reminderTitle);
  const secondRun = await post("/notifications?tab=reminders", "teacher", runForm, { reminder_id: reminderId });
  const afterDuplicate = await one("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, reminderTitle);
  check("repeat run before the next due time does not duplicate", [302, 303, 307].includes(secondRun.status) && Number(beforeDuplicate.n) === Number(afterDuplicate.n), `${beforeDuplicate.n} -> ${afterDuplicate.n}`);

  // Retry a failed reminder.
  const failedId = `rem_failed_${suffix}`;
  const failedTitle = `${marker} Failed`;
  cleanupIds.push(failedId);
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'notification_reminder',$3,$4,'announcements','Retry body','failed','private',$5,now(),now())`,
    [failedId, teacher.school_id, teacher.id, failedTitle, JSON.stringify({ due_at: new Date().toISOString(), audience: "self", category: "announcements", recurrence: "none", sent_count: 0, error: "No eligible recipients" })]
  );
  const failedPage = await get("/notifications?tab=reminders", "teacher");
  const retryForm = parseForms(failedPage.text).find((form) => form.inputs.reminder_id === failedId && form.html.includes("Retry"));
  const retry = await post("/notifications?tab=reminders", "teacher", retryForm, { reminder_id: failedId });
  const retried = await one("SELECT status, meta FROM records WHERE id = $1", failedId);
  const retriedDue = JSON.parse(retried?.meta || "{}").due_at;
  const retriedFuture = retriedDue ? Math.abs(Date.now() - new Date(retriedDue).getTime()) < 5 * 60000 : false;
  check("failed reminder can be retried with a new due time", [302, 303, 307].includes(retry.status) && retried?.status === "scheduled" && retriedFuture, `${retried?.status} ${retriedDue || ""}`);
  const reminderSearch = await get(`/notifications?tab=reminders&rq=${encodeURIComponent(marker)}`, "teacher");
  check("reminder search finds the matching reminder", reminderSearch.text.includes(reminderTitle) && reminderSearch.text.includes(failedTitle));
  const reminderCsv = await fetch(`${BASE}/api/notifications/reminders/export?q=${encodeURIComponent(marker)}`, { headers: headers("teacher") });
  check("reminder CSV is filtered and no-store", reminderCsv.status === 200 && (await reminderCsv.text()).includes(reminderTitle) && (reminderCsv.headers.get("cache-control") || "").includes("no-store"));

  const monitoring = await get("/notifications?tab=monitoring", "admin");
  check("administrator sees delivery monitoring and school report", monitoring.status === 200 && monitoring.text.includes("Channel delivery") && monitoring.text.includes("School CSV"));
  const teacherMonitoring = await get("/notifications?tab=monitoring", "teacher");
  check("teacher monitoring is limited to own records", teacherMonitoring.status === 200 && !teacherMonitoring.text.includes("School CSV"));

  // Verified parents only: an unverified guardian in the same school receives nothing.
  const unverifiedId = `u-unverified-${suffix}`;
  await pool.query(
    "INSERT INTO users (id,email,name,role,school_id,status) VALUES ($1,$2,$3,'parent',$4,'active') ON CONFLICT (id) DO NOTHING",
    [unverifiedId, `${unverifiedId}@example.test`, "Unverified Guardian", teacher.school_id]
  );
  await pool.query(
    "INSERT INTO parent_links (id,parent_id,student_id,status) VALUES ($1,$2,'u-student','pending') ON CONFLICT (id) DO NOTHING",
    [`pl-unverified-${suffix}`, unverifiedId]
  );
  const adminAlertPage = await get("/notifications?tab=alerts", "admin");
  const alertForm = findForm(adminAlertPage.text, ["title", "body", "audience"]);
  const alertTitle = `${marker} Verified Parents`;
  const alertSend = await post("/notifications?tab=alerts", "admin", alertForm, {
    title: alertTitle, body: "Only verified guardians should receive this.", audience: "parents",
    class_id: "", role: "", link: "/notifications", mandatory: "on",
  });
  const verifiedNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND title = $1", alertTitle);
  const unverifiedNotice = await one("SELECT 1 FROM notifications WHERE user_id = $1 AND title = $2", unverifiedId, alertTitle);
  check("parent audience reaches verified guardians only", [302, 303, 307].includes(alertSend.status) && !!verifiedNotice && !unverifiedNotice, `${alertSend.status}`);

  // Role authorization: a student cannot use the admin school export or alert form.
  const alertPage = await get("/notifications?tab=alerts", "student");
  check("student cannot open the emergency alert composer", alertPage.status === 200 && !alertPage.text.includes("Send an emergency alert"));
} catch (error) {
  failed++;
  console.error("Notification audit crashed:", error);
} finally {
  for (const { client, channel } of realtimeClients) {
    try { await client.removeChannel(channel); } catch {}
  }
  realtimeClients = [];
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`${marker}%`]);
  await pool.query(
    `DELETE FROM records WHERE app = 'notification_delivery' AND (
       meta::jsonb ->> 'reminder_id' IN (SELECT id FROM records WHERE app = 'notification_reminder' AND title LIKE $1)
       OR meta::jsonb ->> 'alert_id' IN (SELECT id FROM records WHERE app = 'notification_alert' AND title LIKE $1)
     )`, [`${marker}%`]
  );
  await pool.query("DELETE FROM records WHERE app = 'notification_reminder' AND title LIKE $1", [`${marker}%`]);
  await pool.query("DELETE FROM records WHERE app = 'notification_alert' AND title LIKE $1", [`${marker}%`]);
  await pool.query("DELETE FROM parent_links WHERE parent_id LIKE $1", [`u-unverified-${suffix}`]);
  await pool.query("DELETE FROM users WHERE id LIKE $1", [`u-unverified-${suffix}`]);
  if (cleanupIds.length) await pool.query("DELETE FROM records WHERE id = ANY($1)", [cleanupIds]);
  if (prefsBackup) {
    await pool.query(
      "UPDATE notification_prefs SET email=$2, push=$3, browser=$4, quiet_start=$5, quiet_end=$6, digest=$7, categories=$8 WHERE user_id=$1",
      [prefsBackup.user_id, prefsBackup.email, prefsBackup.push, prefsBackup.browser, prefsBackup.quiet_start, prefsBackup.quiet_end, prefsBackup.digest, prefsBackup.categories]
    );
  } else {
    if (teacherId) await pool.query("DELETE FROM notification_prefs WHERE user_id = $1", [teacherId]);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nNotification suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
