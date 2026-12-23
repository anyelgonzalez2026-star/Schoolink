/**
 * Meeting history audit. Uses real persisted attendance, notes, safety entries and HTTP routes.
 * Usage: SMOKE_BASE=http://127.0.0.1:3117 node --env-file=.env.local scripts/meetings-test.mjs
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
const marker = `Meeting History ${suffix}`;
const eventId = `e_meeting_hist_${suffix}`;
const noteId = `rec_meeting_note_${suffix}`;
const chatId = `rec_meeting_chat_${suffix}`;
const attendanceId = `rec_meeting_attendance_${suffix}`;
const settingsId = `rec_meeting_settings_${suffix}`;
const participantId = `rec_meeting_participant_${suffix}`;
const tokens = { teacher: `mh-teacher-${suffix}`, other: `mh-other-${suffix}`, student: `mh-student-${suffix}`, admin: `mh-admin-${suffix}` };
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });
async function one(sql, ...params) {
  return (await pool.query(sql, params)).rows[0];
}

try {
  const teacher = await one("SELECT id, name, school_id FROM users WHERE id = $1", "u-teacher");
  const student = await one("SELECT id, name, school_id FROM users WHERE id = $1", "u-student");
  const other = await one("SELECT id, name, school_id FROM users WHERE id = $1", "u-teacher3");
  const admin = await one("SELECT id, name, school_id FROM users WHERE id = $1 AND role IN ('admin','principal')", "u-admin");
  if (!teacher || !student || !other || !admin) throw new Error("Meeting fixtures are missing.");
  for (const [token, userId] of [[tokens.teacher, teacher.id], [tokens.other, other.id], [tokens.student, student.id], [tokens.admin, admin.id]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '1 hour') ON CONFLICT (token) DO NOTHING", [token, userId]);
  }
  const starts = new Date(Date.now() - 3600000).toISOString();
  const ends = new Date(Date.now() - 1800000).toISOString();
  await pool.query(
    `INSERT INTO events (id,school_id,class_id,title,description,starts_at,ends_at,location,type,audience,created_by,created_at)
     VALUES ($1,$2,'c-bio',$3,'Audit history agenda',$4,$5,'Room 12','meeting','class',$6,now())`,
    [eventId, teacher.school_id, marker, starts, ends, teacher.id]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-attendance',$3,$4,$5,NULL,'joined','school',$6,now(),now())`,
    [attendanceId, teacher.school_id, student.id, eventId, student.name, JSON.stringify({ meeting_id: eventId, role: "student", joined_at: new Date(Date.now() - 3000000).toISOString() })]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-note',$3,$4,$5,$6,'active','school','{}',now(),now())`,
    [noteId, teacher.school_id, teacher.id, eventId, teacher.name, `${marker} decision: keep the lab groups`]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting-chat',$3,$4,$5,$6,'active','school','{}',now(),now())`,
    [chatId, teacher.school_id, student.id, eventId, student.name, `${marker} chat message`]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting_settings',$3,$4,'Host controls',NULL,'active','school',$5,now(),now())`,
    [settingsId, teacher.school_id, teacher.id, eventId, JSON.stringify({ waiting_room: true, mute_on_entry: true, locked: false, chat_enabled: true, captions_enabled: true })]
  );
  await pool.query(
    `INSERT INTO records (id,school_id,app,owner_id,title,subtitle,body,status,visibility,meta,created_at,updated_at)
     VALUES ($1,$2,'meeting_participant',$3,$4,$5,NULL,'waiting','school',$6,now(),now())`,
    [participantId, teacher.school_id, other.id, eventId, other.name, JSON.stringify({ meeting_id: eventId, role: "teacher" })]
  );
  await pool.query(
    "INSERT INTO audit_logs (id,school_id,actor_id,action,target,meta,created_at) VALUES ($1,$2,$3,'meeting.create',$4,$5,now())",
    [`log_meeting_hist_${suffix}`, teacher.school_id, teacher.id, eventId, JSON.stringify({ audit: true })]
  );

  const signedOut = await fetch(`${BASE}/meetings/${eventId}/history`, { redirect: "manual" });
  check("signed-out history redirects to sign in", [302, 303, 307].includes(signedOut.status) && (signedOut.headers.get("location") || "").includes("/sign-in"));

  const hostPage = await fetch(`${BASE}/meetings/${eventId}/history`, { headers: headers("teacher") });
  const hostHtml = await hostPage.text();
  check("host sees meeting history", hostPage.status === 200 && hostHtml.includes("Meeting history") && hostHtml.includes(marker));
  check("history shows attendance, notes and chat counts", hostHtml.includes("Attendance record") && hostHtml.includes("Ava Chen") && hostHtml.includes(`${marker} decision`) && hostHtml.includes("Shared notes"));
  check("history shows waiting and host decisions", hostHtml.includes("Waiting") && hostHtml.includes("meeting · create"));

  const otherPage = await fetch(`${BASE}/meetings/${eventId}/history`, { headers: headers("other"), redirect: "manual" });
  check("non-host teacher cannot read history", otherPage.status === 404, String(otherPage.status));
  const studentPage = await fetch(`${BASE}/meetings/${eventId}/history`, { headers: headers("student"), redirect: "manual" });
  check("participant student cannot read host history", studentPage.status === 404, String(studentPage.status));
  const adminPage = await fetch(`${BASE}/meetings/${eventId}/history`, { headers: headers("admin"), redirect: "manual" });
  check("school administrator can read history", adminPage.status === 200, String(adminPage.status));

  const hostCsv = await fetch(`${BASE}/api/meetings/${eventId}/history/export`, { headers: headers("teacher") });
  const csvText = await hostCsv.text();
  check("host downloads scoped history CSV", hostCsv.status === 200 && (hostCsv.headers.get("content-type") || "").includes("text/csv") && csvText.includes("Ava Chen") && csvText.includes("Participant") && (hostCsv.headers.get("cache-control") || "").includes("no-store"));
  const otherCsv = await fetch(`${BASE}/api/meetings/${eventId}/history/export`, { headers: headers("other") });
  check("non-host CSV is denied", otherCsv.status === 403, String(otherCsv.status));
  const signedOutCsv = await fetch(`${BASE}/api/meetings/${eventId}/history/export`);
  check("signed-out CSV is denied", signedOutCsv.status === 401, String(signedOutCsv.status));

  const missing = await fetch(`${BASE}/meetings/e_missing_${suffix}/history`, { headers: headers("teacher"), redirect: "manual" });
  check("missing meeting history is not found", missing.status === 404, String(missing.status));
} catch (error) {
  failed++;
  console.error("Meetings audit crashed:", error);
} finally {
  await pool.query("DELETE FROM records WHERE title = $1 AND app IN ('meeting-attendance','meeting-note','meeting-chat','meeting_settings','meeting_participant')", [eventId]);
  await pool.query("DELETE FROM audit_logs WHERE target = $1", [eventId]);
  await pool.query("DELETE FROM events WHERE id = $1", [eventId]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}
console.log(`\nMeetings suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
