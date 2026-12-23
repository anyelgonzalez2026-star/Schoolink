/**
 * Clubs, events and directory lifecycle audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/clubs-events-directory-test.mjs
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
const marker = `Club Event Directory Audit ${suffix}`;
const clubTitle = `${marker} Club`;
const eventTitle = `${marker} Event`;
const eventEditedTitle = `${eventTitle} Edited`;
const tokens = {
  teacher: `ced-teacher-${suffix}`,
  student: `ced-student-${suffix}`,
  student2: `ced-student2-${suffix}`,
  parent: `ced-parent-${suffix}`,
  admin: `ced-admin-${suffix}`,
  other: `ced-other-${suffix}`,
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
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let clubId = "";
let eventId = "";
const started = new Date().toISOString();
try {
  const fixtures = {
    teacher: await one("SELECT id, email FROM users WHERE id = 'u-teacher' AND school_id = 's-northfield'"),
    student: await one("SELECT id, name, email FROM users WHERE id = 'u-student' AND school_id = 's-northfield'"),
    student2: await one("SELECT id, email FROM users WHERE id = 'u-student2' AND school_id = 's-northfield'"),
    parent: await one("SELECT id FROM users WHERE id = 'u-parent' AND school_id = 's-northfield'"),
    admin: await one("SELECT id FROM users WHERE id = 'u-admin' AND school_id = 's-northfield'"),
    other: await one("SELECT id FROM users WHERE id = 'u-teacher2' AND school_id = 's-rivergate'"),
    cls: await one("SELECT id FROM classes WHERE id = 'c-bio' AND teacher_id = 'u-teacher'"),
  };
  if (Object.values(fixtures).some((row) => !row)) throw new Error("Clubs/events/directory fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of Object.entries({ teacher: fixtures.teacher.id, student: fixtures.student.id, student2: fixtures.student2.id, parent: fixtures.parent.id, admin: fixtures.admin.id, other: fixtures.other.id })) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }
  await pool.query("DELETE FROM records WHERE app = 'directory_contact' AND owner_id = $1 AND title = $2", [fixtures.student.id, fixtures.teacher.id]);

  // Clubs: create, search, capacity, join, officer, report and history.
  const clubsPage = await get("/clubs", "teacher");
  check("staff opens Clubs with the create form", clubsPage.status === 200 && clubsPage.text.includes("Create a club"), String(clubsPage.status));
  const createClubForm = findForm(clubsPage.text, ["title", "meeting", "description", "capacity"], "Create club");
  const createdClub = await post("/clubs", "teacher", createClubForm, {
    title: clubTitle, meeting: "Thursdays, Room 12", description: `${marker} description`, capacity: "2",
  });
  const club = await one("SELECT * FROM records WHERE app = 'clubs' AND title = $1 AND school_id = 's-northfield'", clubTitle);
  clubId = club?.id || "";
  check("teacher creates a club with a capacity", [302, 303, 307].includes(createdClub.status) && !!clubId && JSON.parse(club?.meta || "{}").capacity === 2, `${createdClub.status}`);
  const searchClubs = await get(`/clubs?q=${encodeURIComponent(suffix)}`, "teacher");
  const noClubs = await get(`/clubs?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("club search finds a match and excludes a non-match", searchClubs.text.includes(clubTitle) && !noClubs.text.includes(clubTitle));

  const studentClub = await get(`/clubs/${clubId}`, "student");
  const joinForm = findForm(studentClub.text, ["club_id"], "Join club");
  const joined = await post(`/clubs/${clubId}`, "student", joinForm);
  const joinedMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", clubId))?.meta || "{}");
  check("student joins a club and membership persists", [302, 303, 307].includes(joined.status) && joinedMeta.members?.includes(fixtures.student.id), `${joined.status}`);
  const student2Club = await get(`/clubs/${clubId}`, "student2");
  check("capacity blocks a third member", student2Club.text.includes("Membership full") && !findForm(student2Club.text, ["club_id"], "Join club"));

  const teacherClub = await get(`/clubs/${clubId}`, "teacher");
  const officerForm = parseForms(teacherClub.text).find((form) => form.inputs.member_id === fixtures.student.id && form.inputs.position !== undefined);
  const officer = await post(`/clubs/${clubId}`, "teacher", officerForm, { member_id: fixtures.student.id, position: "President" });
  const officerMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", clubId))?.meta || "{}");
  check("advisor sets a club officer", [302, 303, 307].includes(officer.status) && officerMeta.officers?.some((row) => row.id === fixtures.student.id && row.position === "President"), `${officer.status}`);
  const clubHistory = await get(`/clubs/${clubId}`, "teacher");
  check("club history renders join and officer actions", clubHistory.text.includes("join") && clubHistory.text.includes("officer"));
  const clubCsv = await get("/api/clubs/export", "teacher");
  const studentClubCsv = await get("/api/clubs/export", "student");
  check("club report is private and staff-only", clubCsv.status === 200 && clubCsv.headers.get("cache-control")?.includes("no-store") && clubCsv.text.includes(clubTitle) && studentClubCsv.status === 403, `${clubCsv.status}/${studentClubCsv.status}`);
  const beforeOfficer = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", clubId))?.meta || "{}");
  const forgedOfficer = await post(`/clubs/${clubId}`, "student", officerForm, { member_id: fixtures.student.id, position: "President" });
  const afterOfficer = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", clubId))?.meta || "{}");
  check("student cannot change club officers", [302, 303, 307, 500].includes(forgedOfficer.status) && JSON.stringify(afterOfficer.officers || []) === JSON.stringify(beforeOfficer.officers || []), `${forgedOfficer.status}`);

  // Events: create, detail, edit, RSVP, attendance, cancel and report.
  const eventsPage = await get("/events", "teacher");
  const createEventForm = findForm(eventsPage.text, ["title", "class_id", "starts_at", "ends_at", "location", "description"], "Create event");
  const startsAt = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 16);
  const endsAt = new Date(Date.now() + 3 * 86400000 + 3600000).toISOString().slice(0, 16);
  const createdEvent = await post("/events", "teacher", createEventForm, {
    title: eventTitle, class_id: fixtures.cls.id, starts_at: startsAt, ends_at: endsAt, location: "Room 12", description: `${marker} event details`, return_to: "/events",
  });
  const event = await one("SELECT * FROM events WHERE title = $1 AND school_id = 's-northfield' ORDER BY created_at DESC LIMIT 1", eventTitle);
  eventId = event?.id || "";
  check("teacher creates a class event", [302, 303, 307].includes(createdEvent.status) && !!eventId && event.class_id === fixtures.cls.id, `${createdEvent.status}`);
  const eventSearch = await get(`/events?q=${encodeURIComponent(suffix)}`, "teacher");
  const noEventSearch = await get(`/events?q=${encodeURIComponent(`missing-${suffix}`)}`, "teacher");
  check("event search finds a match and hides a non-match", eventSearch.text.includes(eventTitle) && !noEventSearch.text.includes(eventTitle));

  const eventPage = await get(`/events/${eventId}`, "teacher");
  const editForm = findForm(eventPage.text, ["event_id", "title", "starts_at", "ends_at", "location", "description"], "Save event");
  const edited = await post(`/events/${eventId}`, "teacher", editForm, { title: eventEditedTitle, location: "Lab 204" });
  const editedEvent = await one("SELECT title, location FROM events WHERE id = $1", eventId);
  check("host edits the event details", [302, 303, 307].includes(edited.status) && editedEvent?.title === eventEditedTitle && editedEvent?.location === "Lab 204", `${edited.status}`);

  const studentEvent = await get(`/events/${eventId}`, "student");
  const rsvpForm = findForm(studentEvent.text, ["event_id", "status"], "Going");
  const rsvp = await post(`/events/${eventId}`, "student", rsvpForm, { status: "going" });
  const rsvpRow = await one("SELECT status FROM records WHERE app = 'event-rsvp' AND title = $1 AND owner_id = $2", eventId, fixtures.student.id);
  check("student RSVP persists", [302, 303, 307].includes(rsvp.status) && rsvpRow?.status === "going", `${rsvp.status}`);

  const eventAfterRsvp = await get(`/events/${eventId}`, "teacher");
  const attendanceForm = parseForms(eventAfterRsvp.text).find((form) => form.inputs.attendee_id === fixtures.student.id && form.inputs.status === "present");
  const attendance = await post(`/events/${eventId}`, "teacher", attendanceForm, { attendee_id: fixtures.student.id, status: "present" });
  const attendanceRow = await one("SELECT status FROM records WHERE app = 'event-attendance' AND title = $1 AND owner_id = $2", eventId, fixtures.student.id);
  check("host records event attendance", [302, 303, 307].includes(attendance.status) && attendanceRow?.status === "present", `${attendance.status}`);

  const eventCsv = await get(`/api/events/${eventId}/attendance/export`, "teacher");
  const studentEventCsv = await get(`/api/events/${eventId}/attendance/export`, "student");
  const anonEventCsv = await fetch(`${BASE}/api/events/${eventId}/attendance/export`);
  check("attendance report is host-only and private", eventCsv.status === 200 && eventCsv.headers.get("cache-control")?.includes("no-store") && eventCsv.text.includes(fixtures.student.name) && studentEventCsv.status === 403 && anonEventCsv.status === 401, `${eventCsv.status}/${studentEventCsv.status}/${anonEventCsv.status}`);

  const cancelPage = await get(`/events/${eventId}`, "teacher");
  const cancelForm = findForm(cancelPage.text, ["event_id", "reason"], "Cancel event");
  const cancelled = await post(`/events/${eventId}`, "teacher", cancelForm, { reason: `${marker} weather` });
  const cancelMeta = await one("SELECT status FROM records WHERE app = 'event_meta' AND title = $1 AND status = 'cancelled'", eventId);
  const cancelledPage = await get(`/events/${eventId}`, "teacher");
  const eventListCancelled = await get(`/events?q=${encodeURIComponent(eventEditedTitle)}`, "teacher");
  const forgedCancel = await post(`/events/${eventId}`, "student", cancelForm, { reason: "forged" });
  const forgedMeta = await one("SELECT status FROM records WHERE app = 'event_meta' AND title = $1 AND status = 'cancelled'", eventId);
  const otherEvent = await get(`/events/${eventId}`, "other");
  check("host cancels an event with a saved reason", [302, 303, 307].includes(cancelled.status) && !!cancelMeta && cancelledPage.text.includes("Cancelled") && eventListCancelled.text.includes("Cancelled"), `${cancelled.status}`);
  check("student cannot cancel the event and another school sees 404", [302, 303, 307, 500].includes(forgedCancel.status) && !!forgedMeta && otherEvent.status === 404, `${forgedCancel.status}/${otherEvent.status}`);
  check("event history renders attendance and cancellation", cancelledPage.text.includes("attendance") && cancelledPage.text.includes("cancel"));

  // Directory: scoped search, saved contact and privacy report.
  const directory = await get(`/directory?q=Marcus&role=teacher`, "student");
  const noDirectory = await get(`/directory?q=No-Such-Person-${suffix}`, "student");
  check("student directory search finds permitted staff and hides non-matches", directory.status === 200 && directory.text.includes("Marcus Reed") && !noDirectory.text.includes("Marcus Reed"));
  const contactForm = parseForms(directory.text).find((form) => form.inputs.target_id === fixtures.teacher.id);
  const saved = await post("/directory", "student", contactForm, { target_id: fixtures.teacher.id });
  const savedRow = await one("SELECT status FROM records WHERE app = 'directory_contact' AND owner_id = $1 AND title = $2", fixtures.student.id, fixtures.teacher.id);
  check("student saves a directory contact privately", [302, 303, 307].includes(saved.status) && savedRow?.status === "saved", `${saved.status}`);

  const studentDirectoryCsv = await get("/api/directory/export", "student");
  const teacherDirectoryCsv = await get("/api/directory/export", "teacher");
  const anonDirectoryCsv = await fetch(`${BASE}/api/directory/export`);
  check("directory report applies contact privacy", studentDirectoryCsv.status === 200 && studentDirectoryCsv.text.includes("Marcus Reed") && !studentDirectoryCsv.text.includes(fixtures.student2.email) && teacherDirectoryCsv.status === 200 && anonDirectoryCsv.status === 401, `${studentDirectoryCsv.status}/${teacherDirectoryCsv.status}/${anonDirectoryCsv.status}`);
  const otherDirectory = await get(`/directory?q=Marcus`, "other");
  check("another school cannot see the directory person", otherDirectory.status === 200 && !otherDirectory.text.includes("Marcus Reed"));
} catch (error) {
  failed++;
  console.error("Clubs/events/directory audit crashed:", error);
} finally {
  try {
    if (clubId) {
      await pool.query("DELETE FROM records WHERE id = $1 AND app = 'clubs'", [clubId]);
      await pool.query("DELETE FROM notifications WHERE link = ANY($1) AND created_at >= $2", [[`/clubs/${clubId}`], started]);
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [clubId, started]);
    }
    if (eventId) {
      await pool.query("DELETE FROM notifications WHERE link = ANY($1) AND created_at >= $2", [[`/events/${eventId}`], started]);
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [eventId, started]);
      await pool.query("DELETE FROM records WHERE app IN ('event_meta','event-rsvp','event-attendance') AND title = $1", [eventId]);
      await pool.query("DELETE FROM events WHERE id = $1", [eventId]);
    }
    await pool.query("DELETE FROM records WHERE app = 'clubs' AND title = $1 AND school_id = 's-northfield'", [clubTitle]);
    await pool.query("DELETE FROM events WHERE title LIKE $1 AND school_id = 's-northfield'", [`${marker}%`]);
    await pool.query("DELETE FROM records WHERE app = 'directory_contact' AND owner_id = $1 AND title = $2", ["u-student", "u-teacher"]);
    await pool.query("DELETE FROM audit_logs WHERE action LIKE 'directory.contact.%' AND created_at >= $1", [started]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nClubs/events/directory suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
