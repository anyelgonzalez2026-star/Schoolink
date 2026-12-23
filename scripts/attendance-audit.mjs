/**
 * Attendance reporting audit.
 * Creates a disposable class, uses real sessions and server-action forms, and
 * verifies report search, sort, review history, CSV export and authorization.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/attendance-audit.mjs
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

const suffix = Math.random().toString(36).slice(2, 9);
const classId = `c-att-audit-${suffix}`;
const className = `Attendance Audit ${suffix}`;
const reportDates = ["2026-12-01", "2026-12-02", "2026-12-03"];
const saveDate = "2026-12-04";
const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 3600000).toISOString();
const tokens = {};
const users = ["teacher", "student", "parent", "admin", "other", "same"];
for (const role of users) {
  const token = `att-audit-${role}-${Math.random().toString(36).slice(2, 12)}`;
  tokens[role] = token;
}
const cookie = (role) => `schoolink_session=${tokens[role]}`;

async function get(path, role, options = {}) {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { ...(role ? { Cookie: cookie(role) } : {}), ...(options.headers || {}) },
    redirect: "manual",
  });
  return {
    status: res.status,
    type: res.headers.get("content-type") || "",
    disposition: res.headers.get("content-disposition") || "",
    text: await res.text(),
  };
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
    for (const tag of match[1].matchAll(/<select\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name) inputs[name] = "";
    }
    forms.push({ actionId, inputs });
  }
  return forms;
}
async function postAttendance(role, form, fields) {
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value ?? ""));
  const res = await fetch(`${BASE}/attendance`, {
    method: "POST",
    body: fd,
    redirect: "manual",
    headers: { Origin: BASE, Cookie: cookie(role) },
  });
  return { status: res.status, location: res.headers.get("location") || "" };
}

let teacherId = "";
let students = [];
let otherId = "";
let sameId = "";
const reportIds = [];
const notifyTitle = `Absence in ${className} on ${reportDates[1]}`;
try {
  const teacher = (await pool.query("SELECT id, school_id FROM users WHERE id = 'u-teacher'")).rows[0];
  const other = (await pool.query("SELECT id FROM users WHERE id = 'u-teacher2'")).rows[0];
  const same = (await pool.query("SELECT id FROM users WHERE id = 'u-teacher3'")).rows[0];
  if (!teacher || !other || !same) throw new Error("Seed teacher accounts are missing.");
  teacherId = teacher.id;
  otherId = other.id;
  sameId = same.id;
  students = (
    await pool.query(
      "SELECT id, name FROM users WHERE school_id = $1 AND role = 'student' AND status = 'active' ORDER BY name LIMIT 2",
      [teacher.school_id]
    )
  ).rows;
  if (students.length < 2) throw new Error("At least two active students are needed for the attendance audit.");
  const studentIds = [students[0].id, students[1].id];

  for (const role of users) {
    const userId = role === "teacher" ? teacherId : role === "student" ? studentIds[0] : role === "parent" ? "u-parent" : role === "admin" ? "u-admin" : role === "same" ? sameId : otherId;
    await pool.query(
      "INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5)",
      [tokens[role], userId, stamp, expires, "schoolink-attendance-audit"]
    );
  }

  await pool.query(
    `INSERT INTO classes (id, school_id, teacher_id, name, subject, section, room, term, period, join_code, color, archived, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12)`,
    [classId, teacher.school_id, teacherId, className, "Science", "A", "Audit Room", "2026", "1", `ATT-${suffix.toUpperCase()}`, "#2563eb", stamp]
  );
  for (let i = 0; i < students.length; i++) {
    await pool.query(
      "INSERT INTO enrollments (id, class_id, user_id, role, status, created_at) VALUES ($1,$2,$3,'student','enrolled',$4)",
      [`enr-att-${suffix}-${i}`, classId, students[i].id, stamp]
    );
  }

  const high = students[0];
  const low = students[1];
  for (let i = 0; i < reportDates.length; i++) {
    for (const student of students) {
      const status = student.id === high.id ? "present" : "absent";
      await pool.query(
        `INSERT INTO attendance (id, class_id, student_id, date, status, marked_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT(class_id, student_id, date) DO UPDATE SET status = excluded.status, marked_by = excluded.marked_by`,
        [`att-audit-${suffix}-${i}-${student.id}`, classId, student.id, reportDates[i], status, teacherId, stamp]
      );
    }
  }

  const page = await get(`/attendance?classId=${classId}&date=${reportDates[0]}`, "teacher");
  check("teacher opens the class attendance report", page.status === 200 && page.text.includes(className) && page.text.includes(high.name), String(page.status));
  check("report shows the high and low attendance rates", page.text.includes("100%") && page.text.includes("0%"));
  check("report includes a review log and recent history", page.text.includes("Review log") && page.text.includes("Recent days"));

  const search = await get(`/attendance?classId=${classId}&date=${reportDates[0]}&q=${encodeURIComponent(high.name)}`, "teacher");
  check("search filters the report to the matching student", search.status === 200 && search.text.includes(high.name) && !search.text.includes(low.name));

  const descending = await get(`/attendance?classId=${classId}&date=${reportDates[0]}&sort=rate_desc`, "teacher");
  check("rate-descending sort puts the higher rate first", descending.text.indexOf(high.name) >= 0 && descending.text.indexOf(high.name) < descending.text.indexOf(low.name));
  const ascending = await get(`/attendance?classId=${classId}&date=${reportDates[0]}&sort=rate_asc`, "teacher");
  check("rate-ascending sort puts the lower rate first", ascending.text.indexOf(low.name) >= 0 && ascending.text.indexOf(low.name) < ascending.text.indexOf(high.name));

  const csv = await get(`/api/attendance/export?classId=${classId}&sort=rate_desc`, "teacher");
  check("teacher downloads the attendance CSV", csv.status === 200 && csv.type.includes("text/csv") && csv.disposition.includes("attachment"), `${csv.status} ${csv.type}`);
  check("CSV has the expected columns and both students", csv.text.includes("Student,Grade,Present,Late,Absent,Excused,Recorded days,Attendance rate %") && csv.text.includes(high.name) && csv.text.includes(low.name));
  check("CSV follows the requested rate sort", csv.text.indexOf(high.name) < csv.text.indexOf(low.name));
  const filteredCsv = await get(`/api/attendance/export?classId=${classId}&q=${encodeURIComponent(low.name)}`, "teacher");
  check("CSV search excludes the other student", filteredCsv.status === 200 && filteredCsv.text.includes(low.name) && !filteredCsv.text.includes(high.name));

  const otherCsv = await get(`/api/attendance/export?classId=${classId}`, "other");
  const studentCsv = await get(`/api/attendance/export?classId=${classId}`, "student");
  const parentCsv = await get(`/api/attendance/export?classId=${classId}`, "parent");
  const anonymousCsv = await get(`/api/attendance/export?classId=${classId}`, null);
  check("another-school teacher cannot export the report", [403, 404].includes(otherCsv.status), String(otherCsv.status));
  check("student and parent cannot export the staff report", studentCsv.status === 403 && parentCsv.status === 403, `${studentCsv.status}/${parentCsv.status}`);
  check("signed-out visitor cannot export the report", anonymousCsv.status === 401, String(anonymousCsv.status));

  const otherPage = await get(`/attendance?classId=${classId}`, "other");
  check("another-school teacher cannot see the class report", otherPage.status === 200 && !otherPage.text.includes(className));
  const studentPage = await get("/attendance", "student");
  const parentPage = await get("/attendance", "parent");
  check("student and parent are redirected away from attendance", [307, 308].includes(studentPage.status) && [307, 308].includes(parentPage.status), `${studentPage.status}/${parentPage.status}`);

  const savePage = await get(`/attendance?classId=${classId}&date=${saveDate}`, "teacher");
  const form = parseForms(savePage.text).find((candidate) => candidate.inputs.class_id && candidate.inputs.date && candidate.inputs[`status_${high.id}`] !== undefined && candidate.inputs[`status_${low.id}`] !== undefined);
  check("teacher sees the attendance save form", !!form);
  if (form) {
    const save = await postAttendance("teacher", form, {
      class_id: classId,
      date: saveDate,
      [`status_${high.id}`]: "late",
      [`status_${low.id}`]: "excused",
    });
    const saved = await pool.query(
      "SELECT student_id, status FROM attendance WHERE class_id = $1 AND date = $2 ORDER BY student_id",
      [classId, saveDate]
    );
    check("teacher saves the attendance grid", [303, 307].includes(save.status) && saved.rows.length === 2, String(save.status));
    check(
      "saved statuses persist for the selected date",
      saved.rows.some((row) => row.student_id === high.id && row.status === "late") &&
        saved.rows.some((row) => row.student_id === low.id && row.status === "excused")
    );
    const audit = await pool.query(
      "SELECT 1 FROM audit_logs WHERE action = 'attendance.mark' AND target = $1 AND actor_id = $2",
      [classId, teacherId]
    );
    check("saving attendance writes an audit record", audit.rowCount > 0);

    const otherForm = { ...form, inputs: { ...form.inputs } };
    const before = await pool.query("SELECT COUNT(*)::int AS c FROM attendance WHERE class_id = $1 AND date = $2", [classId, "2026-12-05"]);
    const denied = await postAttendance("other", otherForm, {
      class_id: classId,
      date: "2026-12-05",
      [`status_${high.id}`]: "present",
      [`status_${low.id}`]: "present",
    });
    const after = await pool.query("SELECT COUNT(*)::int AS c FROM attendance WHERE class_id = $1 AND date = $2", [classId, "2026-12-05"]);
    check("another-school teacher cannot save attendance", denied.status >= 400 && after.rows[0].c === before.rows[0].c, `${denied.status}`);
  }

  const review = await get(`/attendance?classId=${classId}&date=${saveDate}`, "teacher");
  check("saved attendance appears in the review log", review.text.includes("Review log") && review.text.includes("Marked 2"));

  const createReportForm = parseForms(review.text).find((candidate) => candidate.inputs.report_title !== undefined && candidate.inputs.report_date && candidate.inputs.class_id);
  check("teacher sees the save-view form", !!createReportForm);
  if (createReportForm) {
    const created = await postAttendance("teacher", createReportForm, {
      class_id: classId,
      report_date: reportDates[0],
      q: "",
      sort: "name",
      report_title: "Audit Attendance View",
    });
    const row = (await pool.query("SELECT * FROM records WHERE app = 'attendance_report' AND owner_id = $1 AND title = 'Audit Attendance View' ORDER BY created_at DESC LIMIT 1", [teacherId])).rows[0];
    if (row) reportIds.push(row.id);
    check("teacher creates a saved report view", [303, 307].includes(created.status) && !!row && JSON.parse(row.meta).classId === classId, String(created.status));
  }

  const createdPage = await get(`/attendance?classId=${classId}&date=${reportDates[0]}&savedReport=1`, "teacher");
  const editForm = parseForms(createdPage.text).find((candidate) => candidate.inputs.report_id && candidate.inputs.report_title && Object.prototype.hasOwnProperty.call(candidate.inputs, "visibility"));
  check("owner sees the report edit form", !!editForm);
  if (editForm && reportIds[0]) {
    const edited = await postAttendance("teacher", editForm, { report_id: reportIds[0], report_title: "Shared Attendance View", visibility: "school" });
    const row = (await pool.query("SELECT title, visibility FROM records WHERE id = $1", [reportIds[0]])).rows[0];
    check("owner edits and shares the report view", [303, 307].includes(edited.status) && row?.title === "Shared Attendance View" && row?.visibility === "school", String(edited.status));
  }

  const sameSchool = await get("/attendance", "same");
  const otherSchool = await get("/attendance", "other");
  check("shared report is visible to another teacher in the school", sameSchool.text.includes("Shared Attendance View"));
  check("shared report stays hidden from another school", !otherSchool.text.includes("Shared Attendance View"));

  await pool.query("UPDATE attendance SET status = 'absent' WHERE class_id = $1 AND date = $2 AND student_id = $3", [classId, reportDates[1], high.id]);
  const notifyPage = await get(`/attendance?classId=${classId}&date=${reportDates[1]}`, "teacher");
  const notifyForm = parseForms(notifyPage.text).find((candidate) => candidate.inputs.notify_class && candidate.inputs.notify_date);
  check("teacher sees the guardian notification form", !!notifyForm);
  if (notifyForm) {
    const sent = await postAttendance("teacher", notifyForm, { notify_class: classId, notify_date: reportDates[1] });
    const note = await pool.query("SELECT id FROM notifications WHERE user_id = 'u-parent' AND title = $1", [notifyTitle]);
    check("absence notification reaches the verified guardian", [303, 307].includes(sent.status) && note.rowCount > 0, String(sent.status));
    const audit = await pool.query("SELECT 1 FROM audit_logs WHERE action = 'attendance.notify_absences' AND target = $1", [classId]);
    check("absence notification writes an audit record", audit.rowCount > 0);
    const before = await pool.query("SELECT COUNT(*)::int AS c FROM notifications WHERE title = $1", [notifyTitle]);
    const deniedNotify = await postAttendance("other", notifyForm, { notify_class: classId, notify_date: reportDates[1] });
    const after = await pool.query("SELECT COUNT(*)::int AS c FROM notifications WHERE title = $1", [notifyTitle]);
    check("another school cannot notify guardians", deniedNotify.status >= 400 && after.rows[0].c === before.rows[0].c, String(deniedNotify.status));
  }
} finally {
  await pool.query("DELETE FROM notifications WHERE title = $1", [notifyTitle]).catch(() => {});
  if (reportIds.length) await pool.query("DELETE FROM records WHERE id = ANY($1)", [reportIds]).catch(() => {});
  await pool.query("DELETE FROM attendance WHERE class_id = $1", [classId]).catch(() => {});
  await pool.query("DELETE FROM audit_logs WHERE target = $1", [classId]).catch(() => {});
  await pool.query("DELETE FROM enrollments WHERE class_id = $1", [classId]).catch(() => {});
  await pool.query("DELETE FROM classes WHERE id = $1", [classId]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1::text[])", [Object.values(tokens)]).catch(() => {});
  await pool.end();
}

console.log(`\nAttendance suite: ${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
