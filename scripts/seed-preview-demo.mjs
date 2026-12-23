/**
 * Creates or refreshes the preview-only Schoolink demo school and student.
 *
 * Security:
 * - The password is generated in memory and printed once. It is never stored in source.
 * - The Supabase Auth identity and users row are marked preview_only.
 * - The app accepts this account only on the preview host or local test hosts.
 * - All demo rows are fictional and school-isolated under school id s-preview-demo.
 *
 * Usage: node --env-file=.env.local scripts/seed-preview-demo.mjs
 */
import pg from "pg";
import { randomBytes } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!DATABASE_URL || !SUPABASE_URL || !SERVICE_KEY) {
  console.error("DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(2);
}

const SCHOOL_ID = "s-preview-demo";
const DISTRICT_ID = "d-preview-demo";
const STUDENT_ID = "u-preview-demo-student";
const TEACHER_ID = "u-preview-demo-teacher";
const PEER1_ID = "u-preview-demo-peer-1";
const PEER2_ID = "u-preview-demo-peer-2";
const STUDENT_EMAIL = "demo.student@preview.schoolink.test";
const STUDENT_NAME = "Jamie Parker";
const PREVIEW_URL = "https://schoolink-6chugc-preview.freebuff.site";

const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl: { rejectUnauthorized: false } });

function authHeaders(extra = {}) {
  return {
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function authAdmin(path, init = {}) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1${path}`, {
    ...init,
    headers: authHeaders(init.headers || {}),
    cache: "no-store",
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok) {
    const detail = body && typeof body === "object" ? (body.msg || body.message || body.error_description || body.error) : text;
    throw new Error(`Supabase Auth ${res.status}: ${String(detail || "request failed").slice(0, 240)}`);
  }
  return body;
}

async function findAuthUserByEmail(email) {
  for (let page = 1; page <= 20; page++) {
    const body = await authAdmin(`/admin/users?page=${page}&per_page=1000`, { method: "GET" });
    const users = Array.isArray(body) ? body : body?.users || [];
    const match = users.find((u) => String(u.email || "").toLowerCase() === email);
    if (match) return match;
    if (users.length < 1000) break;
  }
  return null;
}

async function ensureStorageBuckets() {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new Error(`Storage bucket list failed (${res.status})`);
  const buckets = await res.json();
  const existing = new Set((Array.isArray(buckets) ? buckets : []).map((b) => b.id || b.name));
  for (const id of ["private-files", "classroom-assignments", "shared-resources"]) {
    if (existing.has(id)) continue;
    const create = await fetch(`${SUPABASE_URL}/storage/v1/bucket`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ id, name: id, public: false }),
      cache: "no-store",
    });
    if (!create.ok && create.status !== 409) {
      throw new Error(`Could not create storage bucket ${id} (${create.status})`);
    }
  }
}

async function putStorageObject(bucket, key, content, contentType = "text/plain; charset=utf-8") {
  const body = Buffer.from(content, "utf8");
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${key.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=0, no-store",
      "x-upsert": "true",
    },
    body: new Uint8Array(body),
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Storage upload failed for ${bucket}/${key} (${res.status}): ${detail.slice(0, 200)}`);
  }
  return body.length;
}

const DAY = 86400000;
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const dateOnly = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().slice(0, 10);
const html = (title, paragraphs) => `<h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join("")}`;

const demoUserIds = [STUDENT_ID, TEACHER_ID, PEER1_ID, PEER2_ID];

let createdAuthUserId = null;
let authUserId = null;
let newPassword = null;
let client = null;

try {
  // 1. Supabase Auth identity (email + password, confirmed email).
  let authUser = await findAuthUserByEmail(STUDENT_EMAIL);
  if (!authUser) {
    newPassword = `SkDemo!${randomBytes(8).toString("base64url")}9`;
    authUser = await authAdmin("/admin/users", {
      method: "POST",
      body: JSON.stringify({
        email: STUDENT_EMAIL,
        password: newPassword,
        email_confirm: true,
        user_metadata: { name: STUDENT_NAME, role: "student", school_id: SCHOOL_ID, preview_only: true, demo_account: true },
        app_metadata: { preview_only: true, demo_account: true, schoolink_user_id: STUDENT_ID },
      }),
    });
    createdAuthUserId = authUser?.id || null;
    if (!createdAuthUserId) throw new Error("Supabase Auth did not return a user id.");
  }
  authUserId = authUser.id;
  const updatedAuth = await authAdmin(`/admin/users/${encodeURIComponent(authUserId)}`, {
    method: "PUT",
    body: JSON.stringify({
      user_metadata: { ...(authUser.user_metadata || {}), name: STUDENT_NAME, role: "student", school_id: SCHOOL_ID, preview_only: true, demo_account: true },
      app_metadata: { ...(authUser.app_metadata || {}), preview_only: true, demo_account: true, schoolink_user_id: STUDENT_ID },
    }),
  });
  if (updatedAuth?.app_metadata?.preview_only !== true) {
    throw new Error("Supabase Auth did not store app_metadata.preview_only=true.");
  }
  if (!updatedAuth?.email_confirmed_at) {
    throw new Error("The demo student Supabase Auth email is not confirmed.");
  }

  await ensureStorageBuckets();

  // 2. Seed database in one transaction.
  client = await pool.connect();
  await client.query("BEGIN");
  const q = async (sql, params = []) => (await client.query(sql, params)).rows;
  const insert = async (table, row) => {
    const cols = Object.keys(row);
    const params = cols.map((c) => row[c]);
    const placeholders = cols.map((_, i) => `$${i + 1}`).join(",");
    await client.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${placeholders})`, params);
  };

  // Clean only rows that belong to the preview demo school or demo users.
  await q("DELETE FROM sessions WHERE user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM record_responses WHERE user_id = ANY($1) OR record_id LIKE 'demo-%'", [demoUserIds]);
  await q("DELETE FROM notifications WHERE user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM notification_prefs WHERE user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM parent_links WHERE parent_id = ANY($1) OR student_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM verification_requests WHERE user_id = ANY($1) OR school_id = $2", [demoUserIds, SCHOOL_ID]);
  await q("DELETE FROM invites WHERE school_id = $1", [SCHOOL_ID]);
  await q("DELETE FROM live_presence WHERE school_id = $1 OR user_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM attendance WHERE class_id LIKE 'demo-%' OR student_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM submissions WHERE assignment_id LIKE 'demo-%' OR student_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM enrollments WHERE class_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM assignments WHERE school_id = $1", [SCHOOL_ID]);
  await q("DELETE FROM classes WHERE school_id = $1", [SCHOOL_ID]);
  await q("DELETE FROM file_stars WHERE user_id = ANY($1) OR file_id LIKE 'demo-%'", [demoUserIds]);
  await q("DELETE FROM file_shares WHERE user_id = ANY($1) OR file_id LIKE 'demo-%'", [demoUserIds]);
  await q("DELETE FROM file_versions WHERE author_id = ANY($1) OR file_id LIKE 'demo-%'", [demoUserIds]);
  await q("DELETE FROM files WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM folders WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM doc_revisions WHERE doc_id LIKE 'demo-%' OR author_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM docs WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM slides WHERE deck_id LIKE 'demo-%'");
  await q("DELETE FROM decks WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM card_reviews WHERE user_id = ANY($1) OR card_id LIKE 'demo-%'", [demoUserIds]);
  await q("DELETE FROM cards WHERE set_id LIKE 'demo-%'");
  await q("DELETE FROM study_sets WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM play_answers WHERE room_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM play_players WHERE room_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM play_rooms WHERE id LIKE 'demo-%' OR host_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM questions WHERE quiz_id LIKE 'demo-%'");
  await q("DELETE FROM attempts WHERE quiz_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM quizzes WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM lesson_progress WHERE lesson_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM lessons WHERE course_id LIKE 'demo-%'");
  await q("DELETE FROM courses WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM loans WHERE book_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM reading_progress WHERE book_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM books WHERE school_id = $1", [SCHOOL_ID]);
  await q("DELETE FROM messages WHERE thread_id LIKE 'demo-%' OR sender_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM thread_members WHERE thread_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM threads WHERE school_id = $1 OR created_by = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM events WHERE school_id = $1", [SCHOOL_ID]);
  await q("DELETE FROM records WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM agent_steps WHERE run_id LIKE 'demo-%'");
  await q("DELETE FROM agent_runs WHERE agent_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM agent_memory WHERE agent_id LIKE 'demo-%' OR user_id = ANY($1)", [demoUserIds]);
  await q("DELETE FROM agents WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM marketplace_items WHERE school_id = $1 OR owner_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM audit_logs WHERE school_id = $1 OR actor_id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM users WHERE school_id = $1 OR id = ANY($2)", [SCHOOL_ID, demoUserIds]);
  await q("DELETE FROM schools WHERE id = $1", [SCHOOL_ID]);
  await q("DELETE FROM districts WHERE id = $1", [DISTRICT_ID]);

  // School, district and users.
  await insert("districts", { id: DISTRICT_ID, name: "Schoolink Preview Demo District (Fictional)" });
  await insert("schools", {
    id: SCHOOL_ID, district_id: DISTRICT_ID, name: "Schoolink Demo High School (Preview Testing)",
    city: "Lakeside (Fictional)", country: "United States", timezone: "America/New_York", grade_scale: "A-F",
    invite_code: "DEMO-PREVIEW-ONLY", storage_limit_mb: 10240, primary_color: "#0e7490", verified: 1,
    created_at: iso(-30 * DAY),
  });
  await insert("users", {
    id: STUDENT_ID, auth_user_id: authUserId, email: STUDENT_EMAIL, password_hash: "supabase-auth",
    name: STUDENT_NAME, role: "student", school_id: SCHOOL_ID, district_id: DISTRICT_ID, grade_level: "Grade 10",
    status: "active", avatar_color: "#0e7490", bio: "Preview testing student account. All data is fictional.",
    locale: "en", theme: "light", text_size: 100, reduced_motion: 0, preview_only: true,
    created_at: iso(-25 * DAY), verified_at: iso(-25 * DAY),
  });
  await insert("users", {
    id: TEACHER_ID, auth_user_id: null, email: "demo.teacher@preview.schoolink.test", password_hash: "",
    name: "Morgan Ellis", role: "teacher", school_id: SCHOOL_ID, district_id: DISTRICT_ID,
    subjects: "Biology, Mathematics, English", grades_taught: "Grades 10-11", status: "active",
    avatar_color: "#7c3aed", bio: "Fictional demo teacher fixture. This profile has no sign-in identity.",
    locale: "en", theme: "light", text_size: 100, reduced_motion: 0, preview_only: true,
    created_at: iso(-25 * DAY), verified_at: iso(-25 * DAY),
  });
  for (const [id, name, email, color] of [
    [PEER1_ID, "Riley Morgan", "demo.peer1@preview.schoolink.test", "#b45309"],
    [PEER2_ID, "Casey Rivera", "demo.peer2@preview.schoolink.test", "#15803d"],
  ]) {
    await insert("users", {
      id, auth_user_id: null, email, password_hash: "", name, role: "student", school_id: SCHOOL_ID,
      district_id: DISTRICT_ID, grade_level: "Grade 10", status: "active", avatar_color: color,
      bio: "Fictional classmate fixture. No sign-in identity.", locale: "en", theme: "light",
      text_size: 100, reduced_motion: 0, preview_only: true, created_at: iso(-25 * DAY), verified_at: iso(-25 * DAY),
    });
  }

  // Classes and enrollments.
  const classes = [
    ["demo-c-bio", "Honors Biology", "Biology", "10A", "Lab 204", "Fall 2026", "Period 2", "DEMO-BIO-10", "#0e7490"],
    ["demo-c-alg", "Algebra II", "Mathematics", "10B", "Room 118", "Fall 2026", "Period 4", "DEMO-ALG-20", "#7c3aed"],
    ["demo-c-lit", "World Literature", "English", "10A", "Room 210", "Fall 2026", "Period 6", "DEMO-LIT-30", "#b45309"],
  ];
  for (const [id, name, subject, section, room, term, period, joinCode, color] of classes) {
    await insert("classes", {
      id, school_id: SCHOOL_ID, teacher_id: TEACHER_ID, name, subject, section, room, term, period,
      join_code: joinCode, color, archived: 0, created_at: iso(-20 * DAY),
    });
  }
  for (const [classId] of classes) {
    for (const [userId, role] of [[STUDENT_ID, "student"], [PEER1_ID, "student"], [PEER2_ID, "student"]]) {
      await insert("enrollments", {
        id: `demo-enr-${classId}-${userId}`, class_id: classId, user_id: userId, role, status: "enrolled",
        created_at: iso(-18 * DAY),
      });
    }
  }

  // Assignments and submissions.
  await insert("assignments", { id: "demo-a-bio-lab", class_id: "demo-c-bio", school_id: SCHOOL_ID, title: "Osmosis Lab Report", type: "lab", points: 50, due_at: iso(-3 * DAY), status: "published", allow_late: 1, created_by: TEACHER_ID, created_at: iso(-14 * DAY), instructions: "Design and explain a controlled osmosis experiment using potato cells. Include a hypothesis, data table, graph and conclusion.", rubric: "Hypothesis 10 · Data and graph 15 · Explanation 20 · Conclusion 5" });
  await insert("assignments", { id: "demo-a-bio-quiz", class_id: "demo-c-bio", school_id: SCHOOL_ID, title: "Cell Transport Quiz", type: "quiz", points: 30, due_at: iso(2 * DAY), status: "published", allow_late: 0, created_by: TEACHER_ID, created_at: iso(-4 * DAY), instructions: "Review passive transport, active transport, diffusion, osmosis and the role of the cell membrane. This is a fictional practice quiz.", rubric: null });
  await insert("assignments", { id: "demo-a-alg-hw", class_id: "demo-c-alg", school_id: SCHOOL_ID, title: "Quadratic Functions Practice", type: "homework", points: 20, due_at: iso(-1 * DAY), status: "published", allow_late: 1, created_by: TEACHER_ID, created_at: iso(-9 * DAY), instructions: "Complete problems 1-12 on graphing parabolas and identifying the vertex.", rubric: null });
  await insert("assignments", { id: "demo-a-alg-test", class_id: "demo-c-alg", school_id: SCHOOL_ID, title: "Quadratics Unit Test", type: "test", points: 100, due_at: iso(5 * DAY), status: "published", allow_late: 0, created_by: TEACHER_ID, created_at: iso(-2 * DAY), instructions: "Covers factoring, the quadratic formula, completing the square and graphing.", rubric: "Show all work for full credit." });
  await insert("assignments", { id: "demo-a-lit-essay", class_id: "demo-c-lit", school_id: SCHOOL_ID, title: "Close Reading Essay: Symbolism", type: "essay", points: 40, due_at: iso(-2 * DAY), status: "published", allow_late: 1, created_by: TEACHER_ID, created_at: iso(-13 * DAY), instructions: "Write a 500-word close reading of one symbol in a short story from the unit.", rubric: "Claim 10 · Evidence 15 · Analysis 15" });
  await insert("assignments", { id: "demo-a-lit-poem", class_id: "demo-c-lit", school_id: SCHOOL_ID, title: "Poetry Response Journal", type: "homework", points: 20, due_at: iso(3 * DAY), status: "published", allow_late: 1, created_by: TEACHER_ID, created_at: iso(-3 * DAY), instructions: "Respond to the poem in your journal and explain how imagery shapes its mood.", rubric: null });

  await insert("submissions", { id: "demo-sub-bio-lab", assignment_id: "demo-a-bio-lab", student_id: STUDENT_ID, content: "My hypothesis was that potato cells placed in distilled water would gain mass. Our data table shows a 4.2% average mass increase.", status: "graded", submitted_at: iso(-4 * DAY), grade: 44, feedback: "Clear hypothesis and accurate data table. Add a line graph and explain water potential in the conclusion.", graded_by: TEACHER_ID, graded_at: iso(-2 * DAY), file_ids: null });
  await insert("submissions", { id: "demo-sub-alg-hw", assignment_id: "demo-a-alg-hw", student_id: STUDENT_ID, content: "Vertex form notes and answers for problems 1-12. I checked problem 9 twice.", status: "submitted", submitted_at: iso(-12 * 3600000), grade: null, feedback: null, graded_by: null, graded_at: null, file_ids: null });
  await insert("submissions", { id: "demo-sub-lit-essay", assignment_id: "demo-a-lit-essay", student_id: STUDENT_ID, content: "In the story, the harbor light stands for guidance through uncertainty. Three scenes show the light changing color as the narrator changes.", status: "graded", submitted_at: iso(-3 * DAY), grade: 36, feedback: "Strong evidence. Connect the final scene back to your claim about uncertainty.", graded_by: TEACHER_ID, graded_at: iso(-1 * DAY), file_ids: null });

  // Attendance for the last 10 school days per class.
  let dayOffset = 1;
  for (const [classId] of classes) {
    let added = 0;
    let offset = 1;
    while (added < 8 && offset < 20) {
      const d = new Date(Date.now() - offset * DAY);
      const dow = d.getUTCDay();
      offset++;
      if (dow === 0 || dow === 6) continue;
      for (const [userId, index] of [[STUDENT_ID, 0], [PEER1_ID, 1], [PEER2_ID, 2]]) {
        let status = "present";
        if (userId === STUDENT_ID && added === 2 && classId === "demo-c-bio") status = "late";
        if (userId === STUDENT_ID && added === 5 && classId === "demo-c-lit") status = "excused";
        if (userId !== STUDENT_ID && (added + index) % 11 === 0) status = "absent";
        await insert("attendance", {
          id: `demo-att-${classId}-${userId}-${dateOnly(-(offset - 1) * DAY)}`, class_id: classId, student_id: userId,
          date: dateOnly(-(offset - 1) * DAY), status, note: status === "late" ? "Arrived 5 minutes late (fictional note)" : status === "excused" ? "Fictional family appointment" : null,
          marked_by: TEACHER_ID, created_at: iso(-(offset - 1) * DAY),
        });
      }
      added++;
    }
    dayOffset++;
  }

  // Events for Calendar and Events.
  await insert("events", { id: "demo-e-science", school_id: SCHOOL_ID, class_id: null, title: "Demo High Science Showcase", description: "Fictional student project showcase in the main gym. Families welcome.", starts_at: iso(2 * DAY), ends_at: iso(2 * DAY + 2 * 3600000), location: "Demo High Gym", type: "event", audience: "school", created_by: TEACHER_ID, created_at: iso(-6 * DAY) });
  await insert("events", { id: "demo-e-bio-lab", school_id: SCHOOL_ID, class_id: "demo-c-bio", title: "Honors Biology: Membrane Models Lab", description: "Hands-on lab building models of a cell membrane.", starts_at: iso(1 * DAY), ends_at: iso(1 * DAY + 70 * 60000), location: "Lab 204", type: "class", audience: "class", created_by: TEACHER_ID, created_at: iso(-4 * DAY) });
  await insert("events", { id: "demo-e-alg-review", school_id: SCHOOL_ID, class_id: "demo-c-alg", title: "Algebra II Review Session", description: "Optional review before the quadratics unit test.", starts_at: iso(3 * DAY), ends_at: iso(3 * DAY + 45 * 60000), location: "Room 118", type: "class", audience: "class", created_by: TEACHER_ID, created_at: iso(-2 * DAY) });
  await insert("events", { id: "demo-e-lit-circle", school_id: SCHOOL_ID, class_id: "demo-c-lit", title: "World Literature Book Circle", description: "Small-group discussion of this week's fictional short story.", starts_at: iso(4 * DAY), ends_at: iso(4 * DAY + 50 * 60000), location: "Room 210", type: "class", audience: "class", created_by: TEACHER_ID, created_at: iso(-2 * DAY) });
  await insert("events", { id: "demo-e-career", school_id: SCHOOL_ID, class_id: null, title: "Fictional Career Exploration Day", description: "Guest speakers describe fictional careers in science, design and technology.", starts_at: iso(8 * DAY), ends_at: iso(8 * DAY + 3 * 3600000), location: "Auditorium", type: "event", audience: "school", created_by: TEACHER_ID, created_at: iso(-1 * DAY) });

  // Notifications and preferences.
  const notifications = [
    ["demo-n-1", "grades", "New grade posted: Osmosis Lab Report", "You earned 44/50 (88%) on Osmosis Lab Report.", "/assignments/demo-a-bio-lab", "normal", iso(-2 * DAY), iso(-1 * DAY)],
    ["demo-n-2", "assignments", "Assignment due soon: Cell Transport Quiz", "Cell Transport Quiz is due in two days.", "/assignments/demo-a-bio-quiz", "high", iso(-6 * 3600000), null],
    ["demo-n-3", "messages", "New message from Morgan Ellis", "Check your reply about the lab report conclusion.", "/connect/demo-thread-teacher", "normal", iso(-4 * 3600000), null],
    ["demo-n-4", "school", "School event: Demo High Science Showcase", "The fictional Science Showcase starts in two days.", "/events/demo-e-science", "normal", iso(-1 * DAY), null],
    ["demo-n-5", "school", "Study set shared: Literary Devices", "Morgan Ellis shared a study set with your school.", "/study/demo-ss-lit", "normal", iso(-2 * DAY), null],
    ["demo-n-6", "assignments", "Work submitted: Quadratic Functions Practice", "Your practice work was submitted and waits for review.", "/assignments/demo-a-alg-hw", "normal", iso(-12 * 3600000), iso(-10 * 3600000)],
  ];
  for (const [id, category, title, body, link, priority, cAt, readAt] of notifications) {
    await insert("notifications", { id, user_id: STUDENT_ID, category, title, body, link, priority, read_at: readAt, archived_at: null, created_at: cAt });
  }
  await insert("notification_prefs", { user_id: STUDENT_ID, email: 0, push: 0, browser: 1, quiet_start: "21:00", quiet_end: "07:00", digest: "daily", categories: null });

  // Study sets, cards, reviews and tools.
  const sets = [
    ["demo-ss-bio", STUDENT_ID, "Cell Structure & Transport", "Biology", "Fictional class review set for cell organelles and membrane transport.", "private"],
    ["demo-ss-alg", STUDENT_ID, "Quadratic Functions", "Mathematics", "Vertex form, factoring and the quadratic formula.", "private"],
    ["demo-ss-lit", TEACHER_ID, "Literary Devices", "English", "Class set shared by Mr. Ellis.", "school"],
  ];
  for (const [id, ownerId, title, subject, description, visibility] of sets) {
    await insert("study_sets", { id, school_id: SCHOOL_ID, owner_id: ownerId, title, subject, description, visibility, created_at: iso(-10 * DAY) });
  }
  const cards = [
    ["demo-card-bio-1", "demo-ss-bio", 1, "Which organelle releases energy from food?", "Mitochondrion"],
    ["demo-card-bio-2", "demo-ss-bio", 2, "What does the cell membrane control?", "Which substances enter and leave the cell."],
    ["demo-card-bio-3", "demo-ss-bio", 3, "Define diffusion.", "Movement of particles from higher to lower concentration."],
    ["demo-card-bio-4", "demo-ss-bio", 4, "What is osmosis?", "Diffusion of water across a selectively permeable membrane."],
    ["demo-card-bio-5", "demo-ss-bio", 5, "Difference between passive and active transport?", "Active transport uses energy; passive transport does not."],
    ["demo-card-alg-1", "demo-ss-alg", 1, "What is the quadratic formula?", "x = (-b ± √(b² - 4ac)) / 2a"],
    ["demo-card-alg-2", "demo-ss-alg", 2, "What is the vertex form of a quadratic?", "f(x) = a(x - h)² + k, with vertex (h, k)"],
    ["demo-card-alg-3", "demo-ss-alg", 3, "What does the discriminant tell you?", "The number and type of real roots."],
    ["demo-card-alg-4", "demo-ss-alg", 4, "When does a parabola open downward?", "When a < 0."],
    ["demo-card-lit-1", "demo-ss-lit", 1, "Define simile.", "A comparison using like or as."],
    ["demo-card-lit-2", "demo-ss-lit", 2, "Define metaphor.", "A direct comparison that says one thing is another."],
    ["demo-card-lit-3", "demo-ss-lit", 3, "What is imagery?", "Descriptive language that appeals to the senses."],
    ["demo-card-lit-4", "demo-ss-lit", 4, "What is symbolism?", "Using an object or action to represent a deeper idea."],
  ];
  for (const [id, setId, position, front, back] of cards) {
    await insert("cards", { id, set_id: setId, front, back, position, ease: 2.5, interval_days: 0, reps: 0, lapses: 0, due_at: iso(-3600000), created_at: iso(-10 * DAY) });
  }
  for (let i = 0; i < 4; i++) {
    await insert("card_reviews", { id: `demo-cr-${i + 1}`, card_id: cards[i][0], user_id: STUDENT_ID, rating: i % 2 === 0 ? 4 : 5, created_at: iso(-(i + 1) * 3600000) });
  }
  await insert("records", { id: "demo-rec-study-goal", school_id: SCHOOL_ID, app: "study_goal", owner_id: STUDENT_ID, title: "Review 20 biology cards", subtitle: "Cell Structure & Transport", body: null, status: "active", visibility: "private", meta: JSON.stringify({ target_reviews: 20, target_cards: 15, due_date: iso(5 * DAY), note: "Before the cell transport quiz" }), created_at: iso(-2 * DAY), updated_at: iso(-2 * DAY) });
  await insert("records", { id: "demo-rec-study-session", school_id: SCHOOL_ID, app: "study_session", owner_id: STUDENT_ID, title: "Cell biology review session", subtitle: "25 minutes", body: null, status: "active", visibility: "private", meta: JSON.stringify({ set_id: "demo-ss-bio", set_title: "Cell Structure & Transport", scheduled_at: iso(2 * DAY), minutes: 25, note: "Focus on active transport cards" }), created_at: iso(-1 * DAY), updated_at: iso(-1 * DAY) });

  // Docs.
  const docs = [
    ["demo-doc-1", STUDENT_ID, "Osmosis Lab Report Draft", html("Osmosis Lab Report Draft", ["Fictional draft for the Honors Biology lab.", "Hypothesis: potato cells in distilled water will gain mass.", "Next step: add the line graph and explain water potential."]), "private", null, iso(-4 * DAY), iso(-1 * DAY)],
    ["demo-doc-2", STUDENT_ID, "Cell Transport Study Guide", html("Cell Transport Study Guide", ["Passive transport moves substances without energy input.", "Active transport uses energy to move substances against a gradient.", "Osmosis is the diffusion of water across a membrane."]), "class", "demo-c-bio", iso(-3 * DAY), iso(-8 * 3600000)],
    ["demo-doc-3", TEACHER_ID, "Unit 3: Cell Membrane Notes", html("Unit 3: Cell Membrane Notes", ["The membrane is a phospholipid bilayer.", "Transport proteins help larger or charged particles cross.", "Review questions are at the end of the unit."]), "class", "demo-c-bio", iso(-8 * DAY), iso(-2 * DAY)],
    ["demo-doc-4", TEACHER_ID, "Demo High Writing Center Guide", html("Demo High Writing Center Guide", ["Start with a clear claim.", "Use evidence from the text.", "Explain how the evidence supports the claim."]), "school", null, iso(-12 * DAY), iso(-6 * DAY)],
  ];
  for (const [id, ownerId, title, content, visibility, classId, cAt, uAt] of docs) {
    await insert("docs", { id, school_id: SCHOOL_ID, owner_id: ownerId, title, content, visibility, class_id: classId, created_at: cAt, updated_at: uAt });
  }
  await insert("doc_revisions", { id: "demo-rev-1", doc_id: "demo-doc-1", title: "Osmosis Lab Report Draft", content: html("Osmosis Lab Report Draft", ["First draft with hypothesis and data table."]), author_id: STUDENT_ID, created_at: iso(-3 * DAY) });
  await insert("doc_revisions", { id: "demo-rev-2", doc_id: "demo-doc-1", title: "Osmosis Lab Report Draft", content: docs[0][3], author_id: STUDENT_ID, created_at: iso(-1 * DAY) });
  await insert("records", { id: "demo-rec-doc-comment", school_id: SCHOOL_ID, app: "doc_comment", owner_id: TEACHER_ID, title: "demo-doc-1", subtitle: STUDENT_NAME, body: "Add one sentence about why the potato gained mass. (Fictional feedback.)", status: "active", visibility: "private", meta: JSON.stringify({ doc_id: "demo-doc-1", quoted: "Our data table shows a 4.2% average mass increase." }), created_at: iso(-1 * DAY), updated_at: iso(-1 * DAY) });

  // Slides decks.
  await insert("decks", { id: "demo-deck-1", school_id: SCHOOL_ID, owner_id: STUDENT_ID, title: "Cell Organelles Review", theme: "ocean", visibility: "private", class_id: null, created_at: iso(-5 * DAY), updated_at: iso(-2 * DAY) });
  await insert("decks", { id: "demo-deck-2", school_id: SCHOOL_ID, owner_id: TEACHER_ID, title: "Cell Transport Lesson", theme: "forest", visibility: "class", class_id: "demo-c-bio", created_at: iso(-7 * DAY), updated_at: iso(-1 * DAY) });
  await insert("decks", { id: "demo-deck-3", school_id: SCHOOL_ID, owner_id: TEACHER_ID, title: "Welcome to Demo High", theme: "sunrise", visibility: "school", class_id: null, created_at: iso(-15 * DAY), updated_at: iso(-10 * DAY) });
  const slideRows = [
    ["demo-slide-1", "demo-deck-1", 1, "Cell Organelles Review", "Fictional study presentation", "Welcome", "title-body"],
    ["demo-slide-2", "demo-deck-1", 2, "Energy and Control", "Mitochondria release energy. The nucleus stores DNA.", "Point to the diagram when presenting.", "title-body"],
    ["demo-slide-3", "demo-deck-1", 3, "Protein Builders", "Ribosomes build proteins.", null, "title-body"],
    ["demo-slide-4", "demo-deck-1", 4, "Quick Check", "Which organelle controls what enters the cell?", "Answer: cell membrane.", "title-body"],
    ["demo-slide-5", "demo-deck-2", 1, "Cell Transport Lesson", "Honors Biology · Unit 3", "Fictional lesson slides", "title-body"],
    ["demo-slide-6", "demo-deck-2", 2, "Passive Transport", "Diffusion and osmosis need no energy input.", null, "title-body"],
    ["demo-slide-7", "demo-deck-2", 3, "Active Transport", "Protein pumps use energy to move substances against a gradient.", null, "title-body"],
    ["demo-slide-8", "demo-deck-2", 4, "Exit Question", "Explain one difference between diffusion and active transport.", "Collect student answers.", "title-body"],
    ["demo-slide-9", "demo-deck-3", 1, "Welcome to Demo High", "A fictional preview testing school", null, "title-body"],
    ["demo-slide-10", "demo-deck-3", 2, "Our Values", "Curiosity, kindness and careful thinking.", null, "title-body"],
    ["demo-slide-11", "demo-deck-3", 3, "Explore Schoolink", "Try Classroom, Study, Drive, Docs, Slides and Calendar.", null, "title-body"],
  ];
  for (const [id, deckId, position, title, body, notes, layout] of slideRows) {
    await insert("slides", { id, deck_id: deckId, position, title, body, notes, layout, bg: null, created_at: iso(-5 * DAY) });
  }

  // Drive folders, files and real private storage objects.
  await insert("folders", { id: "demo-folder-bio", school_id: SCHOOL_ID, owner_id: STUDENT_ID, name: "Biology 10A", parent_id: null, visibility: "private", created_at: iso(-10 * DAY) });
  await insert("folders", { id: "demo-folder-personal", school_id: SCHOOL_ID, owner_id: STUDENT_ID, name: "Personal Writing", parent_id: null, visibility: "private", created_at: iso(-10 * DAY) });
  const fileDefs = [
    {
      id: "demo-file-notes", ownerId: STUDENT_ID, folderId: "demo-folder-bio", name: "Cell-Transport-Notes.txt",
      mime: "text/plain", visibility: "private", classId: null, bucket: "private-files", starred: 1,
      key: `${SCHOOL_ID}/demo-file-notes-Cell-Transport-Notes.txt`,
      content: "Cell Transport Notes (Fictional study notes)\n\nPassive transport: diffusion and osmosis.\nActive transport: uses energy and transport proteins.\nKey idea: the cell membrane is selectively permeable.\n",
    },
    {
      id: "demo-file-reading", ownerId: STUDENT_ID, folderId: "demo-folder-personal", name: "Reading-Log-October.txt",
      mime: "text/plain", visibility: "private", classId: null, bucket: "private-files", starred: 0,
      key: `${SCHOOL_ID}/demo-file-reading-Reading-Log-October.txt`,
      content: "Reading Log - October (Fictional)\n\nWeek 1: The Lantern of Marlow Bay, chapters 1-4.\nFavorite line: The fog made every streetlamp look like a small moon.\nQuestion: Why does the author repeat the image of light?\n",
    },
    {
      id: "demo-file-lab-guide", ownerId: TEACHER_ID, folderId: null, name: "Lab-Safety-Guide.txt",
      mime: "text/plain", visibility: "class", classId: "demo-c-bio", bucket: "classroom-assignments", starred: 0,
      key: `${SCHOOL_ID}/demo-c-bio/demo-file-lab-guide-Lab-Safety-Guide.txt`,
      content: "Honors Biology Lab Safety Guide (Fictional)\n\n1. Wear goggles when using glassware or liquids.\n2. Keep food and drinks out of the lab.\n3. Report spills to the teacher right away.\n",
    },
    {
      id: "demo-file-handbook", ownerId: TEACHER_ID, folderId: null, name: "Demo-High-Student-Handbook.txt",
      mime: "text/plain", visibility: "school", classId: null, bucket: "shared-resources", starred: 0,
      key: `${SCHOOL_ID}/demo-file-handbook-Demo-High-Student-Handbook.txt`,
      content: "Schoolink Demo High School Student Handbook (Fictional)\n\nThis school exists only for preview testing.\nAll names, grades and records are fictional.\n",
    },
  ];
  for (const f of fileDefs) {
    const size = await putStorageObject(f.bucket, f.key, f.content);
    await insert("files", {
      id: f.id, school_id: SCHOOL_ID, owner_id: f.ownerId, folder_id: f.folderId, name: f.name, mime: f.mime,
      size, storage_key: f.key, storage_bucket: f.bucket, visibility: f.visibility, class_id: f.classId,
      starred: f.starred, deleted_at: null, created_at: iso(-7 * DAY),
    });
    await insert("file_versions", { id: `demo-fv-${f.id}`, file_id: f.id, storage_key: f.key, storage_bucket: f.bucket, size, author_id: f.ownerId, created_at: iso(-7 * DAY) });
  }
  await insert("file_stars", { file_id: "demo-file-notes", user_id: STUDENT_ID, created_at: iso(-2 * DAY) });
  await insert("file_shares", { id: "demo-fshare-1", file_id: "demo-file-reading", user_id: TEACHER_ID, permission: "view", created_at: iso(-1 * DAY) });

  // Connect threads.
  await insert("threads", { id: "demo-thread-teacher", school_id: SCHOOL_ID, subject: "Honors Biology question", type: "direct", class_id: null, created_by: STUDENT_ID, created_at: iso(-1 * DAY) });
  await insert("thread_members", { thread_id: "demo-thread-teacher", user_id: STUDENT_ID, last_read_at: null });
  await insert("thread_members", { thread_id: "demo-thread-teacher", user_id: TEACHER_ID, last_read_at: iso(-4 * 3600000) });
  await insert("messages", { id: "demo-msg-1", thread_id: "demo-thread-teacher", sender_id: STUDENT_ID, body: "Hi Mr. Ellis, for the lab report conclusion, should I explain water potential?", flagged: 0, created_at: iso(-6 * 3600000) });
  await insert("messages", { id: "demo-msg-2", thread_id: "demo-thread-teacher", sender_id: TEACHER_ID, body: "Yes. Add one sentence about water moving toward the more concentrated solution. (Fictional reply.)", flagged: 0, created_at: iso(-4 * 3600000) });
  await insert("threads", { id: "demo-thread-bio", school_id: SCHOOL_ID, subject: "Honors Biology class chat", type: "class", class_id: "demo-c-bio", created_by: TEACHER_ID, created_at: iso(-5 * DAY) });
  for (const [userId, readAt] of [[TEACHER_ID, iso(-1 * DAY)], [STUDENT_ID, iso(-1 * DAY)], [PEER1_ID, iso(-1 * DAY)], [PEER2_ID, iso(-1 * DAY)]]) {
    await insert("thread_members", { thread_id: "demo-thread-bio", user_id: userId, last_read_at: readAt });
  }
  await insert("messages", { id: "demo-msg-3", thread_id: "demo-thread-bio", sender_id: TEACHER_ID, body: "Remember to bring your lab notebook to the membrane models lab on Wednesday.", flagged: 0, created_at: iso(-2 * DAY) });
  await insert("messages", { id: "demo-msg-4", thread_id: "demo-thread-bio", sender_id: PEER1_ID, body: "Thanks! I added the lab to my planner.", flagged: 0, created_at: iso(-1 * DAY) });

  // Quizzes, questions and attempts.
  await insert("quizzes", { id: "demo-quiz-bio", school_id: SCHOOL_ID, class_id: "demo-c-bio", owner_id: TEACHER_ID, title: "Cell Transport Check-in", description: "Fictional practice check for Honors Biology.", mode: "assess", time_limit_min: 15, status: "published", settings: JSON.stringify({ shuffle: false, show_answers: true }), created_at: iso(-5 * DAY) });
  const quizQuestions = [
    ["demo-qq-1", "demo-quiz-bio", 1, "mcq", "Which process moves water across a membrane?", JSON.stringify(["Osmosis", "Photosynthesis", "Translation", "Mitosis"]), "Osmosis", 1, "Osmosis is the diffusion of water across a selectively permeable membrane."],
    ["demo-qq-2", "demo-quiz-bio", 2, "mcq", "Which transport process uses energy?", JSON.stringify(["Diffusion", "Osmosis", "Active transport", "Passive transport"]), "Active transport", 1, "Active transport moves substances against a gradient and uses energy."],
    ["demo-qq-3", "demo-quiz-bio", 3, "mcq", "What is the main job of the cell membrane?", JSON.stringify(["Store DNA", "Control what enters and leaves", "Build proteins", "Release energy"]), "Control what enters and leaves", 1, null],
    ["demo-qq-4", "demo-quiz-bio", 4, "mcq", "A cell is placed in distilled water. What is most likely to happen?", JSON.stringify(["It shrinks", "It swells", "Nothing changes", "It makes more DNA"]), "It swells", 1, "Water enters the cell by osmosis."],
  ];
  for (const [id, quizId, position, type, prompt, options, answer, points, explanation] of quizQuestions) {
    await insert("questions", { id, quiz_id: quizId, position, type, prompt, options, answer, points, explanation });
  }
  await insert("quizzes", { id: "demo-quiz-alg", school_id: SCHOOL_ID, class_id: "demo-c-alg", owner_id: TEACHER_ID, title: "Algebra II Warm-Up", description: "Fictional practice quiz on quadratics.", mode: "practice", time_limit_min: 10, status: "published", settings: JSON.stringify({ shuffle: true, show_answers: true }), created_at: iso(-4 * DAY) });
  const algQuestions = [
    ["demo-aq-1", "demo-quiz-alg", 1, "mcq", "What is the vertex of y = (x - 2)² + 3?", JSON.stringify(["(2, 3)", "(-2, 3)", "(3, 2)", "(-2, -3)"]), "(2, 3)", 1, "Vertex form is y = a(x - h)² + k, so the vertex is (h, k)."],
    ["demo-aq-2", "demo-quiz-alg", 2, "mcq", "Which expression is the discriminant?", JSON.stringify(["b² - 4ac", "2a", "a + b + c", "x = -b/2a"]), "b² - 4ac", 1, null],
    ["demo-aq-3", "demo-quiz-alg", 3, "mcq", "If a < 0, which way does the parabola open?", JSON.stringify(["Up", "Down", "Left", "Right"]), "Down", 1, null],
  ];
  for (const [id, quizId, position, type, prompt, options, answer, points, explanation] of algQuestions) {
    await insert("questions", { id, quiz_id: quizId, position, type, prompt, options, answer, points, explanation });
  }
  await insert("attempts", { id: "demo-attempt-1", quiz_id: "demo-quiz-alg", user_id: STUDENT_ID, answers: JSON.stringify({ "demo-aq-1": "(2, 3)", "demo-aq-2": "b² - 4ac", "demo-aq-3": "Up" }), score: 2, max_score: 3, status: "submitted", started_at: iso(-2 * DAY), submitted_at: iso(-2 * DAY) });

  // Academy courses and lessons.
  await insert("courses", { id: "demo-course-eco", school_id: SCHOOL_ID, owner_id: TEACHER_ID, title: "Fictional Ecology Field Course", description: "Explore a fictional lake ecosystem through three short lessons.", subject: "Biology", level: "High school", published: 1, created_at: iso(-12 * DAY) });
  const lessons = [
    ["demo-les-eco-1", "demo-course-eco", 1, "Observing a Habitat", "Choose one small area near water. Record the plants, insects and signs of animal life you see. Use only fictional field notes in this demo.", 10],
    ["demo-les-eco-2", "demo-course-eco", 2, "Food Webs", "Draw arrows to show the direction of energy flow. Producers are at the base of the food web.", 10],
    ["demo-les-eco-3", "demo-course-eco", 3, "Water Quality Indicators", "Dissolved oxygen, temperature and pH help scientists describe water quality.", 10],
  ];
  for (const [id, courseId, position, title, content, points] of lessons) {
    await insert("lessons", { id, course_id: courseId, position, title, content, points, created_at: iso(-12 * DAY) });
  }
  await insert("lesson_progress", { id: "demo-lp-1", lesson_id: "demo-les-eco-1", user_id: STUDENT_ID, status: "completed", score: 10, updated_at: iso(-3 * DAY) });
  await insert("lesson_progress", { id: "demo-lp-2", lesson_id: "demo-les-eco-2", user_id: STUDENT_ID, status: "completed", score: 9, updated_at: iso(-1 * DAY) });
  await insert("courses", { id: "demo-course-study", school_id: SCHOOL_ID, owner_id: TEACHER_ID, title: "Study Skills Lab", description: "Fictional short course on spaced practice and active recall.", subject: "Learning Skills", level: "High school", published: 1, created_at: iso(-9 * DAY) });
  await insert("lessons", { id: "demo-les-study-1", course_id: "demo-course-study", position: 1, title: "Active Recall", content: "Close your notes and try to explain the idea from memory before checking.", points: 10, created_at: iso(-9 * DAY) });
  await insert("lessons", { id: "demo-les-study-2", course_id: "demo-course-study", position: 2, title: "Spaced Practice", content: "Review a topic across several days instead of one long session.", points: 10, created_at: iso(-9 * DAY) });
  await insert("lesson_progress", { id: "demo-lp-3", lesson_id: "demo-les-study-1", user_id: STUDENT_ID, status: "completed", score: 10, updated_at: iso(-4 * DAY) });

  // Library books, loans and reading progress.
  const books = [
    ["demo-bk-1", "The Lantern of Marlow Bay", "A. R. Vale", "Fictional Fiction", "A quiet coastal mystery about a lighthouse keeper's missing journal.", 4, "#0e7490", 1],
    ["demo-bk-2", "A Field Guide to Fictional Habitats", "Mina Hart", "Fictional Science", "An illustrated guide to imaginary wetlands, forests and tide pools.", 3, "#15803d", 1],
    ["demo-bk-3", "The Clockwork Orchard", "Jules Avery", "Fictional Fantasy", "A young inventor discovers a mechanical orchard that predicts the weather.", 2, "#b45309", 0],
  ];
  for (const [id, title, author, genre, description, copies, cover, digital] of books) {
    await insert("books", { id, school_id: SCHOOL_ID, title, author, isbn: `978-0-0000-${id.slice(-1)}0-0`, genre, description, copies, cover, digital, created_at: iso(-14 * DAY) });
  }
  await insert("loans", { id: "demo-loan-1", book_id: "demo-bk-1", user_id: STUDENT_ID, borrowed_at: iso(-2 * DAY), due_at: iso(12 * DAY), returned_at: null, created_at: iso(-2 * DAY) });
  await insert("reading_progress", { id: "demo-rp-1", book_id: "demo-bk-1", user_id: STUDENT_ID, page: 64, total: 240, updated_at: iso(-1 * DAY) });
  await insert("reading_progress", { id: "demo-rp-2", book_id: "demo-bk-2", user_id: STUDENT_ID, page: 22, total: 180, updated_at: iso(-6 * 3600000) });

  // Student-accessible records across the wider app.
  const records = [
    ["demo-rec-resource-1", "class_resource", TEACHER_ID, "Lab Safety Guide", "Class resource", "Read the safety guide before the membrane lab.", "active", "class", "demo-c-bio", { class_id: "demo-c-bio", url: "https://example.org/demo/lab-safety", pinned: true, updated_at: iso(-2 * DAY) }],
    ["demo-rec-resource-2", "class_resource", TEACHER_ID, "Graphing Calculator Basics", "Class resource", "Quick steps for graphing parabolas in the demo calculator.", "active", "class", "demo-c-alg", { class_id: "demo-c-alg", url: "https://example.org/demo/graphing", pinned: true, updated_at: iso(-3 * DAY) }],
    ["demo-rec-group-1", "class_group", TEACHER_ID, "Lab Partners: Group A", "2 students", null, "approved", "class", "demo-c-bio", { class_id: "demo-c-bio", members: [STUDENT_ID, PEER1_ID], auto: false, updated_at: iso(-2 * DAY) }],
    ["demo-rec-part-1", "class_participation", TEACHER_ID, "+3 points", "3", "Active participation in the membrane lab.", "approved", "class", "demo-c-bio", { class_id: "demo-c-bio", student_id: STUDENT_ID, points: 3, date: dateOnly(), note: "Active participation in the membrane lab.", updated_at: iso(-1 * DAY) }],
    ["demo-rec-note-1", "notes", STUDENT_ID, "Biology Exam Revision List", "Exam prep", "1. Organelles\n2. Membrane transport\n3. Mitosis stages\n4. Photosynthesis inputs and outputs", "active", "private", SCHOOL_ID, { pinned: true }],
    ["demo-rec-note-2", "notes", STUDENT_ID, "Quadratic Formula Steps", "Mathematics", "1. Write in standard form ax² + bx + c = 0.\n2. Identify a, b and c.\n3. Substitute into the quadratic formula.\n4. Simplify carefully.", "active", "private", SCHOOL_ID, { pinned: false }],
    ["demo-rec-task-1", "task", STUDENT_ID, "Review cell transport flashcards", "Biology", "Spend 20 minutes on the Cell Structure & Transport set before the quiz.", "open", "private", SCHOOL_ID, { due_date: iso(1 * DAY), priority: "high", course: "Honors Biology", steps: [{ text: "Review cards 1-3", done: true }, { text: "Review cards 4-5", done: false }] }],
    ["demo-rec-task-2", "task", STUDENT_ID, "Finish algebra practice problems", "Mathematics", "Check problems 9-12 and correct any sign errors.", "in_progress", "private", SCHOOL_ID, { due_date: iso(2 * DAY), priority: "normal", course: "Algebra II" }],
    ["demo-rec-task-3", "task", STUDENT_ID, "Read next chapter of The Lantern of Marlow Bay", "Library", "Read chapters 5-7 and add a note to the reading log.", "done", "private", SCHOOL_ID, { due_date: iso(-1 * DAY), priority: "low", course: "World Literature" }],
    ["demo-rec-portfolio-1", "portfolio", STUDENT_ID, "Cell Model Project", "Honors Biology", "I built a fictional 3D plant cell model and labelled eight organelles. This entry is example data for preview testing.", "published", "school", SCHOOL_ID, { tags: ["biology", "model"], grade: "Grade 10" }],
    ["demo-rec-portfolio-2", "portfolio", STUDENT_ID, "Original Short Story: The Harbor Light", "World Literature", "A fictional short story about a lighthouse keeper who finds a message in a bottle. Example writing for preview testing.", "published", "school", SCHOOL_ID, { tags: ["writing", "fiction"], grade: "Grade 10" }],
    ["demo-rec-form-1", "forms", TEACHER_ID, "Science Showcase Registration", "Due in 3 days", "Register a fictional project for the Demo High Science Showcase.", "open", "school", SCHOOL_ID, { fields: [{ label: "Project title", type: "text", required: true }, { label: "Category", type: "select", options: ["Biology", "Mathematics", "Literature"], required: true }], due_at: iso(3 * DAY) }],
    ["demo-rec-club-1", "clubs", TEACHER_ID, "Robotics Club", "Thursdays, 3:30 PM, Room 118", "Build and program fictional robots for a spring showcase. All grades welcome.", "active", "school", SCHOOL_ID, { advisor: "Morgan Ellis", members: 14 }],
    ["demo-rec-club-2", "clubs", TEACHER_ID, "Ecology Club", "Fridays, 3:30 PM, Lab 204", "Explore local habitats and run a fictional school garden project.", "active", "school", SCHOOL_ID, { advisor: "Morgan Ellis", members: 11 }],
    ["demo-rec-cert-1", "certificates", TEACHER_ID, "Honors Biology Lab Safety Certification", STUDENT_NAME, "For completing the fictional lab safety module.", "issued", "school", SCHOOL_ID, { student: STUDENT_NAME, student_id: STUDENT_ID, issued: dateOnly(-5 * DAY), signer: "Morgan Ellis" }],
    ["demo-rec-lp-1", "learning_path", STUDENT_ID, "Master Cell Transport", "Learning Paths", "A fictional three-step path to prepare for the cell transport quiz.", "active", "private", SCHOOL_ID, { class_id: "demo-c-bio", student_id: STUDENT_ID, audience: "student", labels: ["Biology"], pinned: true, archived: false, link: "", review: null }],
    ["demo-rec-ls-1", "learning_step", STUDENT_ID, "Explain passive vs active transport", "Step 1", "Write one sentence that explains how the two processes differ.", "active", "private", SCHOOL_ID, { path_id: "demo-rec-lp-1", position: 1, completed: false }],
    ["demo-rec-ls-2", "learning_step", STUDENT_ID, "Draw a membrane diagram", "Step 2", "Label the phospholipid bilayer and two transport proteins.", "active", "private", SCHOOL_ID, { path_id: "demo-rec-lp-1", position: 2, completed: false }],
    ["demo-rec-lgoal-1", "learning_goal", STUDENT_ID, "Score 90% on the cell transport quiz", "Honors Biology", "Review the cell transport set three times before the quiz.", "active", "private", SCHOOL_ID, { class_id: "demo-c-bio", target: 90 }],
    ["demo-rec-lref-1", "learning_reflection", STUDENT_ID, "I learn best with diagrams", "Weekly reflection", "Drawing a membrane helped me remember which proteins use energy.", "active", "private", SCHOOL_ID, { class_id: "demo-c-bio" }],
    ["demo-rec-career-1", "career", TEACHER_ID, "Marine Biologist Career Path", "Science and environment", "Education: a bachelor's degree in biology, then a master's. Skills: fieldwork, data analysis and communication. All details are fictional examples for preview testing.", "active", "school", SCHOOL_ID, { pathway: "Science", demand: "Moderate" }],
    ["demo-rec-research-1", "research", STUDENT_ID, "Microplastics in Fictional Lake", "Research project", "A fictional study of microplastic concentration at three lake sites. Sources: a fictional water report and two journal articles.", "draft", "private", SCHOOL_ID, { sources: ["Fictional Lake Water Report 2026", "Journal of Fictional Freshwater Ecology"], progress: 60 }],
    ["demo-rec-studio-1", "studio", STUDENT_ID, "Lab Poster: Cell Transport", "Poster", "", "active", "private", SCHOOL_ID, { width: 1000, height: 625, background: "#ffffff", elements: [] }],
    ["demo-rec-whiteboard-1", "whiteboard", STUDENT_ID, "Cell Transport Whiteboard", "Honors Biology", "Fictional whiteboard notes: membrane diagram and key terms.", "active", "private", SCHOOL_ID, { class_id: "demo-c-bio", elements: [] }],
    ["demo-rec-game-1", "game_config", TEACHER_ID, "Fictional Cell Transport Review Game", "Cell Transport Check-in", "A fictional review game built from the Cell Transport Check-in quiz.", "published", "school", SCHOOL_ID, { quiz_id: "demo-quiz-bio", subject: "Science", mode: "individual", question_limit: 4, version: 1 }],
  ];
  for (const [id, app, ownerId, title, subtitle, body, status, visibility, scope, meta] of records) {
    await insert("records", {
      id, school_id: SCHOOL_ID, app, owner_id: ownerId, title, subtitle, body: body || null, status,
      visibility, meta: JSON.stringify(scope && typeof scope === "object" ? meta : meta), created_at: iso(-8 * DAY), updated_at: iso(-1 * DAY),
    });
  }
  await insert("record_responses", { id: "demo-rresp-1", record_id: "demo-rec-form-1", user_id: STUDENT_ID, data: JSON.stringify({ "Project title": "Fictional Cell Model", Category: "Biology" }), created_at: iso(-1 * DAY) });
  await insert("record_responses", { id: "demo-rresp-2", record_id: "demo-rec-ls-1", user_id: STUDENT_ID, data: JSON.stringify({ answer: "Passive transport does not use energy; active transport does." }), created_at: iso(-1 * DAY) });

  // Student agent and memory.
  await insert("agents", { id: "demo-agent-student", school_id: SCHOOL_ID, owner_id: null, name: "Student Agent", description: "Builds study plans, flashcards and practice sets from your fictional courses.", tools: JSON.stringify(["study", "academy", "assess", "planner", "docs", "drive"]), autonomy: "guided", memory: "Remember that the demo student is preparing for a cell transport quiz.", visibility: "school", status: "active", min_age: 0, system: 1, created_at: iso(-15 * DAY) });
  await insert("agent_memory", { id: "demo-am-1", agent_id: "demo-agent-student", user_id: STUDENT_ID, title: "Current study focus", value: "Cell transport and quadratic functions.", created_at: iso(-1 * DAY) });

  // Marketplace listing and a mock studio template visible to the student.
  await insert("marketplace_items", { id: "demo-mkt-1", school_id: SCHOOL_ID, owner_id: TEACHER_ID, title: "Fictional Cell Transport Study Pack", type: "study_set", description: "Example listing for the preview demo school.", content: JSON.stringify({ set_id: "demo-ss-bio" }), status: "approved", version: "1.0", downloads: 3, created_at: iso(-5 * DAY) });

  await client.query("COMMIT");

  const counts = {};
  for (const table of ["users", "classes", "assignments", "submissions", "study_sets", "docs", "decks", "files", "events", "notifications", "records", "quizzes", "questions", "courses", "books"]) {
    const r = await pool.query(`SELECT COUNT(*)::int AS n FROM ${table} WHERE ${["users", "classes", "assignments", "study_sets", "docs", "decks", "files", "events", "quizzes", "courses", "books"].includes(table) ? "school_id = $1 OR id = ANY($2)" : table === "records" ? "school_id = $1" : table === "questions" ? "quiz_id LIKE 'demo-%'" : table === "submissions" ? "assignment_id LIKE 'demo-%'" : "user_id = $1"}`, table === "notifications" ? [STUDENT_ID] : table === "questions" ? [] : table === "records" ? [SCHOOL_ID] : table === "submissions" ? [] : [SCHOOL_ID, demoUserIds]).catch(() => ({ rows: [{ n: "?" }] }));
    counts[table] = r.rows[0].n;
  }
  console.log(JSON.stringify({
    ok: true,
    created_auth_user: !!createdAuthUserId,
    preview_url: PREVIEW_URL,
    email: STUDENT_EMAIL,
    password: newPassword || null,
    password_note: newPassword ? "Generated now. Save it; it is not stored in any file." : "Existing account: password was not changed.",
    school: { id: SCHOOL_ID, name: "Schoolink Demo High School (Preview Testing)" },
    student: { id: STUDENT_ID, name: STUDENT_NAME, role: "student", status: "active", preview_only: true },
    teacher_fixture: { id: TEACHER_ID, name: "Morgan Ellis", note: "Fictional profile only; no Supabase Auth identity or password." },
    row_counts_estimate: counts,
  }, null, 2));
} catch (error) {
  if (client) { try { await client.query("ROLLBACK"); } catch {} }
  if (createdAuthUserId) {
    try { await authAdmin(`/admin/users/${encodeURIComponent(createdAuthUserId)}`, { method: "DELETE" }); } catch {}
  }
  console.error("Demo seed failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (client) client.release();
  await pool.end();
}
