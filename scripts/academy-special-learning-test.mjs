/**
 * Academy and Special Learning lifecycle audit.
 * Uses real server-action forms, PostgreSQL rows, role denial and scoped CSV routes.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/academy-special-learning-test.mjs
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
const marker = `Academy Audit ${suffix}`;
const courseTitle = `${marker} Course`;
const courseEdited = `${marker} Course Edited`;
const lessonOne = `${marker} Lesson One`;
const lessonTwo = `${marker} Lesson Two`;
const supportDetail = `${marker} attention support detail`;
const supportEdited = `${marker} extended-time support detail`;
const tokens = {
  teacher: `academy-teacher-${suffix}`,
  student: `academy-student-${suffix}`,
  parent: `academy-parent-${suffix}`,
  admin: `academy-admin-${suffix}`,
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
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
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
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let courseId = "";
let lessonIds = [];
let supportId = "";
const started = new Date().toISOString();
try {
  const fixtures = await pool.query(
    "SELECT id, school_id, role, name FROM users WHERE id = ANY($1)",
    [["u-teacher", "u-student", "u-parent", "u-admin"]]
  );
  const byId = new Map(fixtures.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-parent", "u-admin"]) {
    if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of [["teacher", "u-teacher"], ["student", "u-student"], ["parent", "u-parent"], ["admin", "u-admin"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }

  // Academy course creation, search and editing.
  const academy = await get("/academy");
  check("teacher opens Academy with the course form", academy.status === 200 && academy.text.includes("Create a course"), String(academy.status));
  const createCourseForm = findForm(academy.text, ["title", "subject", "level", "description"], "Create course");
  check("Academy create form has course fields", !!createCourseForm, "missing create form");
  const created = await post("/academy", "teacher", createCourseForm, {
    title: courseTitle, subject: "Science", level: "High school", description: `${marker} course description`,
  });
  const course = await one("SELECT * FROM courses WHERE title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", courseTitle);
  courseId = course?.id || "";
  check("course creation persists a school course", [302, 303, 307].includes(created.status) && !!course && course.school_id === "s-northfield" && course.published === 1, `${created.status}`);

  const search = await get(`/academy?q=${encodeURIComponent(marker)}`);
  check("course search finds the marker course", search.status === 200 && search.text.includes(courseTitle));
  const noSearch = await get(`/academy?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("course search excludes a non-matching course", noSearch.status === 200 && !noSearch.text.includes(courseTitle));

  const coursePage = await get(`/academy/${courseId}`);
  check("course page renders course and lesson form", coursePage.status === 200 && coursePage.text.includes(courseTitle) && coursePage.text.includes("Add a lesson"));
  const addLessonForm = findForm(coursePage.text, ["course_id", "title", "content", "points"], "Add lesson");
  check("course page has a real lesson form", !!addLessonForm, "missing lesson form");

  for (const [title, content, points] of [[lessonOne, `${marker} one`, 10], [lessonTwo, `${marker} two`, 20]]) {
    await post(`/academy/${courseId}`, "teacher", addLessonForm, { course_id: courseId, title, content, points });
  }
  const lessonRows = await pool.query("SELECT id, title, position FROM lessons WHERE course_id = $1 ORDER BY position", [courseId]);
  lessonIds = lessonRows.rows.map((row) => row.id);
  check("two lessons persist in course order", lessonRows.rows.length === 2 && lessonRows.rows[0].title === lessonOne && lessonRows.rows[1].title === lessonTwo, JSON.stringify(lessonRows.rows));

  const afterLessons = await get(`/academy/${courseId}`);
  const editCourseForm = findForm(afterLessons.text, ["course_id", "title", "description", "subject", "level", "published"], "Save course");
  const editLessonForm = findForm(afterLessons.text, ["lesson_id", "title", "content", "points"], "Save lesson");
  check("owner gets course and lesson edit forms", !!editCourseForm && !!editLessonForm, `course=${!!editCourseForm} lesson=${!!editLessonForm}`);

  const editedCourse = await post(`/academy/${courseId}`, "teacher", editCourseForm, {
    course_id: courseId, title: courseEdited, description: `${marker} edited course`, subject: "Biology", level: "College", published: "1",
  });
  const storedCourse = await one("SELECT title, description, subject, level, published FROM courses WHERE id = $1", courseId);
  check("course edit persists all fields", [302, 303, 307].includes(editedCourse.status) && storedCourse?.title === courseEdited && storedCourse?.subject === "Biology" && storedCourse?.level === "College" && storedCourse?.published === 1, `${editedCourse.status}`);

  const editedLesson = await post(`/academy/${courseId}`, "teacher", editLessonForm, {
    lesson_id: lessonIds[0], title: `${lessonOne} Edited`, content: `${marker} edited lesson`, points: 15,
  });
  const storedLesson = await one("SELECT title, content, points FROM lessons WHERE id = $1", lessonIds[0]);
  check("lesson edit persists title, content and points", [302, 303, 307].includes(editedLesson.status) && storedLesson?.title === `${lessonOne} Edited` && storedLesson?.content === `${marker} edited lesson` && storedLesson?.points === 15, `${editedLesson.status}`);

  const moveForm = findForm(afterLessons.text, ["lesson_id", "direction"], "Move up");
  check("course exposes a real lesson reorder form", !!moveForm);
  const moved = await post(`/academy/${courseId}`, "teacher", moveForm, { lesson_id: lessonIds[1], direction: "up" });
  const reordered = await pool.query("SELECT id, position FROM lessons WHERE course_id = $1 ORDER BY position", [courseId]);
  check("lesson reorder swaps stored positions", [302, 303, 307].includes(moved.status) && reordered.rows[0]?.id === lessonIds[1] && reordered.rows[1]?.id === lessonIds[0], JSON.stringify(reordered.rows));

  const draft = await post(`/academy/${courseId}`, "teacher", editCourseForm, {
    course_id: courseId, title: courseEdited, description: `${marker} edited course`, subject: "Biology", level: "College", published: "0",
  });
  const draftStudent = await get(`/academy/${courseId}`, "student");
  check("draft course is hidden from students", [302, 303, 307].includes(draft.status) && draftStudent.status === 404, String(draftStudent.status));
  const republished = await post(`/academy/${courseId}`, "teacher", editCourseForm, {
    course_id: courseId, title: courseEdited, description: `${marker} edited course`, subject: "Biology", level: "College", published: "1",
  });
  const publishedStudent = await get(`/academy/${courseId}`, "student");
  check("published course opens for an enrolled student", [302, 303, 307].includes(republished.status) && publishedStudent.status === 200, String(publishedStudent.status));

  const historyPage = await get(`/academy/${courseId}`);
  check("course page renders course and lesson history", historyPage.status === 200 && historyPage.text.includes("Course history") && historyPage.text.includes("course · update") && historyPage.text.includes("lesson · update"), String(historyPage.status));

  const teacherCsv = await get("/api/academy/export");
  check("teacher exports the scoped Academy CSV", teacherCsv.status === 200 && teacherCsv.headers.get("cache-control")?.includes("no-store") && teacherCsv.text.includes(courseEdited));
  const adminCsv = await get("/api/academy/export", "admin");
  const studentCsv = await get("/api/academy/export", "student");
  const anonymousCsv = await fetch(`${BASE}/api/academy/export`, { redirect: "manual" });
  check("Academy report is role-scoped", adminCsv.status === 200 && studentCsv.status === 403 && anonymousCsv.status === 401, `${adminCsv.status}/${studentCsv.status}/${anonymousCsv.status}`);

  // Special Learning staff note lifecycle.
  const special = await get("/special-learning");
  const createNote = findForm(special.text, ["student_id", "category", "detail"], "Save private note");
  check("authorized teacher gets the support-note form", special.status === 200 && !!createNote && special.text.includes("Learning supports"), String(special.status));
  const createdNote = await post("/special-learning", "teacher", createNote, {
    student_id: "u-student", category: "Attention and focus", detail: supportDetail,
  });
  const note = await one("SELECT id, body, subtitle, status, school_id FROM records WHERE app = 'special' AND body = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", supportDetail);
  supportId = note?.id || "";
  check("support note persists for the selected student", [302, 303, 307].includes(createdNote.status) && !!note && note.school_id === "s-northfield" && note.status === "active", `${createdNote.status}`);

  const supportSearch = await get(`/special-learning?q=${encodeURIComponent(marker)}`);
  check("support-note search finds the marker detail", supportSearch.status === 200 && supportSearch.text.includes(supportDetail));
  const supportNoMatch = await get(`/special-learning?q=${encodeURIComponent(`no-match-${suffix}`)}`);
  check("support-note search excludes a non-matching note", supportNoMatch.status === 200 && !supportNoMatch.text.includes(supportDetail));

  const supportPage = await get(`/special-learning?q=${encodeURIComponent(marker)}`);
  const editNote = findForm(supportPage.text, ["note_id", "category", "detail"], "Save note");
  const archiveNote = findForm(supportPage.text, ["note_id", "status"], "Archive note");
  check("support note exposes edit and archive forms", !!editNote && !!archiveNote, `edit=${!!editNote} archive=${!!archiveNote}`);

  const editedNote = await post("/special-learning", "teacher", editNote, {
    note_id: supportId, category: "Extended time", detail: supportEdited,
  });
  const storedNote = await one("SELECT body, subtitle, status FROM records WHERE id = $1", supportId);
  check("support note edit persists category and detail", [302, 303, 307].includes(editedNote.status) && storedNote?.body === supportEdited && storedNote?.subtitle === "Extended time", `${editedNote.status}`);

  const archiveResult = await post("/special-learning", "teacher", archiveNote, { note_id: supportId, status: "archived" });
  const archivedNote = await one("SELECT status FROM records WHERE id = $1", supportId);
  check("support note archive persists status", [302, 303, 307].includes(archiveResult.status) && archivedNote?.status === "archived", `${archiveResult.status}/${archivedNote?.status}`);

  const noteHistory = await get("/special-learning");
  check("support note history renders edit and archive actions", noteHistory.status === 200 && noteHistory.text.includes("Support note history") && noteHistory.text.includes("special · note · update") && noteHistory.text.includes("special · note · archive"));
  check("administrator sees a teacher-owned support note", (await get("/special-learning", "admin")).text.includes(supportEdited), "administrator scope missing note");

  const teacherReport = await get("/api/special-learning/export");
  const adminReport = await get("/api/special-learning/export", "admin");
  const studentReport = await get("/api/special-learning/export", "student");
  const parentReport = await get("/api/special-learning/export", "parent");
  const anonymousReport = await fetch(`${BASE}/api/special-learning/export`, { redirect: "manual" });
  check("support report is scoped and private", teacherReport.status === 200 && teacherReport.headers.get("cache-control")?.includes("no-store") && teacherReport.text.includes("Extended time") && adminReport.status === 200 && studentReport.status === 403 && parentReport.status === 403 && anonymousReport.status === 401, `${teacherReport.status}/${adminReport.status}/${studentReport.status}/${parentReport.status}/${anonymousReport.status}`);

  const studentTarget = await get("/special-learning", "student");
  check("student sees supports without staff edit controls", studentTarget.status === 200 && !studentTarget.text.includes("Save note") && !studentTarget.text.includes(supportEdited), String(studentTarget.status));
  const forged = await post("/special-learning", "student", editNote, { note_id: supportId, category: "General", detail: "forged edit" });
  const afterForged = await one("SELECT body FROM records WHERE id = $1", supportId);
  check("student cannot edit a support note", [302, 303, 307, 500].includes(forged.status) && afterForged?.body === supportEdited, `${forged.status}/${afterForged?.body}`);
} catch (error) {
  failed++;
  console.error("Academy/Special Learning audit crashed:", error);
} finally {
  try {
    if (courseId) {
      const lessons = await pool.query("SELECT id FROM lessons WHERE course_id = $1", [courseId]);
      if (lessons.rows.length) {
        await pool.query("DELETE FROM lesson_progress WHERE lesson_id = ANY($1)", [lessons.rows.map((row) => row.id)]);
      }
      await pool.query("DELETE FROM lessons WHERE course_id = $1", [courseId]);
      await pool.query("DELETE FROM audit_logs WHERE (target = $1 OR target = ANY($2)) AND created_at >= $3", [courseId, [...lessonIds, courseId], started]);
      await pool.query("DELETE FROM courses WHERE id = $1", [courseId]);
    }
    if (supportId) {
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [supportId, started]);
      await pool.query("DELETE FROM records WHERE id = $1", [supportId]);
    }
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nAcademy/Special Learning suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
