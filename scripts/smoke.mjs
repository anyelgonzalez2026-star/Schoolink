import pg from "pg";

const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3000";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set. The smoke suite needs the Supabase Postgres connection.");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString, ssl: { rejectUnauthorized: false } });

function toPg(sql) {
  let out = "";
  let n = 0;
  let quoted = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "\x27") {
      if (quoted && sql[i + 1] === "\x27") { out += "\x27\x27"; i++; continue; }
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
const db = {
  prepare: (sql) => ({ run: (...args) => pool.query(toPg(sql), args) }),
};

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();

const users = {
  teacher: "u-teacher",
  student: "u-student",
  parent: "u-parent",
  admin: "u-admin",
  other: "u-teacher2",
};
const tokens = {};
for (const [role, userId] of Object.entries(users)) {
  const token = `smoke-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)")
    .run(token, userId, stamp, expires, "schoolink-smoke-test");
}

let passed = 0;
let failed = 0;
const results = [];
function check(name, ok, detail = "") {
  if (ok) { passed++; results.push(`PASS  ${name}`); }
  else { failed++; results.push(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}

function cookieFor(role) {
  return `schoolink_session=${tokens[role]}`;
}

async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookieFor(role) }, redirect: "manual" });
  const text = await res.text();
  return { res, text, status: res.status, location: res.headers.get("location") };
}

function parseForms(html) {
  const out = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = m[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of m[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1];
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
    out.push({ actionId, inputs, html: m[1] });
  }
  return out;
}

function findForm(html, required, mustContain = "") {
  return parseForms(html).find((f) =>
    required.every((n) => Object.prototype.hasOwnProperty.call(f.inputs, n)) &&
    (!mustContain || f.html.includes(mustContain))
  );
}

async function postAction(path, role, form, fields) {
  if (!form) throw new Error(`No matching form on ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  const merged = { ...form.inputs, ...fields };
  for (const [k, v] of Object.entries(merged)) fd.append(k, String(v));
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookieFor(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}

try {
  // Clean up prior smoke artifacts so a rerun starts from the same state.
  const seedSharedCode = await one("SELECT invite_code FROM schools WHERE id = 's-northfield'")?.invite_code || "NF-2026";
  await db.prepare("DELETE FROM notifications WHERE user_id = 'u-pending'").run();
  await db.prepare("UPDATE users SET status = 'active', membership_status = 'pending', school_id = NULL, district_id = NULL, verified_at = NULL, requested_school_id = 's-northfield', requested_school_name = (SELECT name FROM schools WHERE id = 's-northfield'), requested_at = COALESCE(requested_at, ?) WHERE id = 'u-pending'").run(stamp);
  await db.prepare("UPDATE verification_requests SET status = 'pending', decided_by = NULL, decided_at = NULL, school_id = 's-northfield', payload = '{\"role\":\"teacher\",\"subjects\":\"English\",\"requested_school_id\":\"s-northfield\"}' WHERE id = 'vr-1'").run();
  await db.prepare("DELETE FROM notifications WHERE link LIKE '/assignments/a_mxjai%'").run();
  await db.prepare("DELETE FROM assignments WHERE title = 'Smoke Test Assignment'").run();
  const priorTestAssignments = await all("SELECT id FROM assignments WHERE title = 'Photosynthesis Lab Design'");
  for (const a of priorTestAssignments) {
    await db.prepare("DELETE FROM notifications WHERE link = ?").run(`/assignments/${a.id}`);
    await db.prepare("DELETE FROM submissions WHERE assignment_id = ?").run(a.id);
    await db.prepare("DELETE FROM assignments WHERE id = ?").run(a.id);
  }
  await db.prepare("DELETE FROM submissions WHERE assignment_id = 'a-2' AND student_id = 'u-student'").run();
  await db.prepare("DELETE FROM notifications WHERE link = '/assignments/a-2' AND category IN ('submissions','grades')").run();
  const priorRuns = await all("SELECT id FROM agent_runs WHERE goal LIKE 'Create a lesson package about photosynthesis%'");
  for (const r of priorRuns) {
    await db.prepare("DELETE FROM agent_steps WHERE run_id = ?").run(r.id);
    await db.prepare("DELETE FROM agent_runs WHERE id = ?").run(r.id);
  }
  for (const d of await all("SELECT id FROM docs WHERE title IN ('Lesson Plan: Photosynthesis','Worksheet: Photosynthesis','Study Guide: Photosynthesis')")) {
    await db.prepare("DELETE FROM doc_revisions WHERE doc_id = ?").run(d.id);
    await db.prepare("DELETE FROM docs WHERE id = ?").run(d.id);
  }
  for (const d of await all("SELECT id FROM decks WHERE title = 'Photosynthesis — Lesson Slides'")) {
    await db.prepare("DELETE FROM slides WHERE deck_id = ?").run(d.id);
    await db.prepare("DELETE FROM decks WHERE id = ?").run(d.id);
  }
  for (const q of await all("SELECT id FROM quizzes WHERE title = 'Photosynthesis — Exit Quiz'")) {
    await db.prepare("DELETE FROM questions WHERE quiz_id = ?").run(q.id);
    await db.prepare("DELETE FROM quizzes WHERE id = ?").run(q.id);
  }
  await db.prepare("DELETE FROM notifications WHERE title = 'New lesson package in Biology 10A'").run();
  await db.prepare("DELETE FROM records WHERE app = 'class_resource' AND title LIKE 'Smoke Resource %'").run();
  await db.prepare("DELETE FROM records WHERE app = 'class_group' AND (meta::jsonb ->> 'class_id') = 'c-bio' AND (title LIKE 'Smoke Group %' OR (meta::jsonb ->> 'auto') = 'true')").run();
  await db.prepare("DELETE FROM records WHERE app = 'class_participation' AND body LIKE 'Smoke participation %'").run();
  for (const d of await all("SELECT id FROM docs WHERE title LIKE 'Smoke Template Doc %'")) {
    await db.prepare("DELETE FROM doc_revisions WHERE doc_id = ?").run(d.id);
    await db.prepare("DELETE FROM docs WHERE id = ?").run(d.id);
  }
  for (const d of await all("SELECT id FROM decks WHERE title LIKE 'Smoke Template Deck %'")) {
    await db.prepare("DELETE FROM slides WHERE deck_id = ?").run(d.id);
    await db.prepare("DELETE FROM decks WHERE id = ?").run(d.id);
  }
  for (const f of await all("SELECT id FROM files WHERE name = 'smoke-version.txt'")) {
    await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(f.id);
    await db.prepare("DELETE FROM files WHERE id = ?").run(f.id);
  }
  await db.prepare("DELETE FROM records WHERE app = 'studio' AND (title LIKE 'Smoke Studio %' OR title LIKE 'Copy of Smoke Studio %')").run();
  for (const s of await all("SELECT id FROM study_sets WHERE title LIKE 'Smoke Copy %' AND owner_id = 'u-student'")) {
    await db.prepare("DELETE FROM card_reviews WHERE card_id IN (SELECT id FROM cards WHERE set_id = ?)").run(s.id);
    await db.prepare("DELETE FROM cards WHERE set_id = ?").run(s.id);
    await db.prepare("DELETE FROM study_sets WHERE id = ?").run(s.id);
  }
  for (const c of await all("SELECT id FROM courses WHERE title LIKE 'Smoke Course %'")) {
    await db.prepare("DELETE FROM records WHERE app = 'certificates' AND (meta::jsonb ->> 'course_id') = ?").run(c.id);
    await db.prepare("DELETE FROM lesson_progress WHERE lesson_id IN (SELECT id FROM lessons WHERE course_id = ?)").run(c.id);
    await db.prepare("DELETE FROM lessons WHERE course_id = ?").run(c.id);
    await db.prepare("DELETE FROM courses WHERE id = ?").run(c.id);
  }

  // 1. Teacher creates an assignment.
  let page = await get("/classroom/c-bio?tab=assignments", "teacher");
  check("Teacher opens class assignments", page.status === 200 && page.text.includes("Create an assignment"), String(page.status));
  const createForm = findForm(page.text, ["class_id", "title", "points"], "Create assignment");
  const createRes = await postAction("/classroom/c-bio?tab=assignments", "teacher", createForm, {
    title: "Photosynthesis Lab Design",
    instructions: "Design a controlled experiment that tests one factor affecting photosynthesis. Submit your method and a labelled diagram.",
    points: 40,
    type: "lab",
    due_at: new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 16),
    allow_late: "on",
  });
  check("Teacher creates an assignment", createRes.status === 303 && /\/assignments\/a_/.test(createRes.location || ""), `${createRes.status} ${createRes.location}`);
  const created = await one("SELECT * FROM assignments WHERE title = 'Photosynthesis Lab Design'");
  check("Created assignment is persisted", !!created && created.points === 40, created ? `id=${created.id}` : "missing");

  // 2. Student submits the seeded reading assignment.
  page = await get("/assignments/a-2", "student");
  check("Student opens an assignment", page.status === 200 && page.text.includes("Turn in"), String(page.status));
  const submitForm = findForm(page.text, ["assignment_id", "content"]);
  const submitRes = await postAction("/assignments/a-2", "student", submitForm, {
    content: "Photosynthesis uses light energy to convert carbon dioxide and water into glucose and oxygen. The chloroplast contains chlorophyll, which absorbs the light.",
  });
  check("Student submits work", submitRes.status === 303 && submitRes.location.includes("submitted=1"), `${submitRes.status} ${submitRes.location}`);
  const submission = await one("SELECT * FROM submissions WHERE assignment_id = 'a-2' AND student_id = 'u-student'");
  check("Submission persisted with student ownership", !!submission && submission.status === "submitted", submission?.id || "missing");
  check("Teacher was notified of the submission", !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher' AND category = 'submissions' AND link = '/assignments/a-2' ORDER BY created_at DESC LIMIT 1"));

  // 3. Teacher grades it.
  page = await get("/assignments/a-2", "teacher");
  check("Teacher sees grading form", page.text.includes("Grading"), "");
  const gradingForm = findForm(page.text, ["submission_id", "grade"], "Save grade");
  const gradeRes = await postAction("/assignments/a-2", "teacher", gradingForm, {
    submission_id: submission.id,
    grade: 18,
    feedback: "Clear explanation. Add the word equation next time.",
  });
  check("Teacher grades submission", gradeRes.status === 200 || gradeRes.status === 303, String(gradeRes.status));
  const graded = await one("SELECT * FROM submissions WHERE id = ?", submission.id);
  check("Grade and feedback persisted", graded?.status === "graded" && Math.abs(graded.grade - 18) < 0.01, graded ? `grade=${graded.grade}` : "missing");
  check("Student was notified of the grade", !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND category = 'grades' AND link = '/assignments/a-2'"));
  check("Guardian was notified of the grade", !!await one("SELECT 1 FROM notifications WHERE user_id = 'u-parent' AND category = 'grades' AND link = '/assignments/a-2'"));

  // 4. Parent sees authorized progress only.
  page = await get("/assignments/a-2", "parent");
  check("Parent sees the verified child's grade", page.status === 200 && page.text.includes("18") && page.text.includes("Ava Chen"), String(page.status));
  const parentProgress = await get("/progress", "parent");
  check("Parent progress page loads", parentProgress.status === 200, String(parentProgress.status));
  const digestPage = await get("/notifications?tab=digest", "student");
  check("Student sees an in-app daily digest", digestPage.status === 200 && digestPage.text.includes("Daily digest") && digestPage.text.includes("grades"), String(digestPage.status));
  const notificationSearch = await get("/notifications?q=Photosynthesis", "student");
  check("Notification search filters records", notificationSearch.status === 200 && notificationSearch.text.includes("Photosynthesis"), String(notificationSearch.status));

  // 5. Role-based agent list.
  const studentAgents = await get("/agents", "student");
  check("Student agent list hides Teacher Agent", studentAgents.status === 200 && !studentAgents.text.includes("Teacher Agent"), String(studentAgents.status));
  check("Student agent list shows Student Agent", studentAgents.text.includes("Student Agent"), "");
  const teacherAgents = await get("/agents?tab=run&agent=ag-teacher", "teacher");
  check("Teacher can open the Teacher Agent", teacherAgents.status === 200 && teacherAgents.text.includes("Teacher Agent"), String(teacherAgents.status));

  // 6. Teacher runs a lesson package.
  const runForm = findForm(teacherAgents.text, ["agent_id", "goal"], "Run agent");
  const runRes = await postAction("/agents?tab=run&agent=ag-teacher", "teacher", runForm, {
    agent_id: "ag-teacher",
    goal: "Create a lesson package about photosynthesis",
    class_id: "c-bio",
  });
  check("Agent run redirects to its log", runRes.status === 303 && runRes.location.includes("run="), `${runRes.status} ${runRes.location}`);
  const run = await one("SELECT * FROM agent_runs WHERE user_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1");
  check("Agent run is awaiting approval, not auto-published", run?.status === "awaiting_approval" && run?.approval_status === "pending", run ? `${run.status}/${run.approval_status}` : "missing");
  const runSteps = run ? await all("SELECT * FROM agent_steps WHERE run_id = ? ORDER BY position", run.id) : [];
  check("Agent logged each tool step", runSteps.length >= 3 && runSteps.some((s) => s.status === "done"), `${runSteps.length} steps`);
  check("Agent run includes a Cloudflare AI review step", runSteps.some((s) => s.tool === "cloudflare" && s.status === "done"), runSteps.map((s) => `${s.tool}:${s.status}`).join(","));
  const createdDoc = await one("SELECT * FROM docs WHERE owner_id = 'u-teacher' AND title LIKE 'Lesson Plan:%' ORDER BY created_at DESC LIMIT 1");
  check("Agent created a real lesson document", !!createdDoc && createdDoc.visibility === "private", createdDoc?.title || "missing");
  const createdDeck = await one("SELECT * FROM decks WHERE owner_id = 'u-teacher' AND title LIKE '%Lesson Slides%' ORDER BY created_at DESC LIMIT 1");
  check("Agent created a slide deck", !!createdDeck, createdDeck?.title || "missing");
  const createdQuiz = await one("SELECT * FROM quizzes WHERE owner_id = 'u-teacher' AND title LIKE '%Exit Quiz%' ORDER BY created_at DESC LIMIT 1");
  check("Agent created an assessment draft", !!createdQuiz && createdQuiz.status === "draft", createdQuiz?.title || "missing");

  // 7. Approve the agent publication.
  const approvals = await get("/agents?tab=approvals", "teacher");
  const approveForm = parseForms(approvals.text).find((f) => f.inputs.run_id === run.id && f.html.includes("Approve"));
  const approveRes = await postAction("/agents?tab=approvals", "teacher", approveForm, { run_id: run.id });
  check("Teacher approves the agent action", approveRes.status === 303 && approveRes.location.includes("approved=1"), `${approveRes.status} ${approveRes.location}`);
  const approvedRun = await one("SELECT * FROM agent_runs WHERE id = ?", run.id);
  check("Approved run is completed", approvedRun?.status === "completed" && approvedRun?.approval_status === "approved", approvedRun?.status);
  const publishedDoc = await one("SELECT * FROM docs WHERE id = ?", createdDoc.id);
  check("Approved package is published to the class", publishedDoc?.visibility === "class" && publishedDoc?.class_id === "c-bio", `${publishedDoc?.visibility}/${publishedDoc?.class_id}`);

  // 8. Admin verifies a membership request, then restores the pending demo state.
  const adminPage = await get("/admin", "admin");
  check("Admin dashboard loads", adminPage.status === 200 && adminPage.text.includes("Membership"), String(adminPage.status));
  const verifyForm = parseForms(adminPage.text).find((f) => f.inputs.request_id === "vr-1" && f.html.toLowerCase().includes("approve"));
  if (verifyForm) {
    const verifyRes = await postAction("/admin", "admin", verifyForm, { request_id: "vr-1", decision: "approved" });
    check("Admin approves a school membership", verifyRes.status === 303 || verifyRes.status === 200, String(verifyRes.status));
    const approvedUser = await one("SELECT status, membership_status, school_id FROM users WHERE id = 'u-pending'");
    check("Approved user becomes a verified school member", approvedUser?.status === "active" && approvedUser?.membership_status === "verified" && approvedUser?.school_id === "s-northfield", JSON.stringify(approvedUser));
    await db.prepare("UPDATE users SET status = 'active', membership_status = 'pending', school_id = NULL, district_id = NULL, verified_at = NULL, requested_school_id = 's-northfield', requested_school_name = (SELECT name FROM schools WHERE id = 's-northfield'), requested_at = COALESCE(requested_at, ?) WHERE id = 'u-pending'").run(stamp);
    await db.prepare("UPDATE verification_requests SET status = 'pending', decided_by = NULL, decided_at = NULL, school_id = 's-northfield' WHERE id = 'vr-1'").run();
    await db.prepare("DELETE FROM notifications WHERE user_id = 'u-pending'").run();
  } else {
    check("Admin membership form is present", false, "no approve form found");
  }

  // 9. School isolation.
  const otherClass = await get("/classroom/c-bio", "other");
  check("Other-school teacher cannot open a class", otherClass.status === 404, String(otherClass.status));
  const otherAssignment = await get("/assignments/a-1", "other");
  check("Other-school teacher cannot open an assignment", otherAssignment.status === 404, String(otherAssignment.status));
  const studentPrivateThread = await get("/connect/t-parent", "student");
  check("Student cannot read a parent-teacher thread", studentPrivateThread.status === 404, String(studentPrivateThread.status));
  const restricted = await get("/admin", "teacher");
  check("Teacher cannot open school administration", restricted.status === 307 && restricted.location === "/dashboard", `${restricted.status} ${restricted.location}`);

  // 10. Meeting calendar export is authorized and school-isolated.
  const meetingsPage = await get("/meetings", "teacher");
  const meetingForm = findForm(meetingsPage.text, ["title", "starts_at", "duration"], "Schedule meeting");
  const meetingTitle = `Smoke Meeting ${Date.now()}`;
  if (meetingForm) {
    const meetingRes = await postAction("/meetings", "teacher", meetingForm, {
      title: meetingTitle,
      class_id: "c-bio",
      starts_at: new Date(Date.now() + 86400000).toISOString().slice(0, 16),
      duration: "30",
      description: "Smoke test meeting for calendar export.",
    });
    check("Teacher schedules a meeting", meetingRes.status === 303 && /\/meetings\/e_/.test(meetingRes.location || ""), `${meetingRes.status} ${meetingRes.location}`);
    const meeting = await one("SELECT * FROM events WHERE title = ? AND type = 'meeting'", meetingTitle);
    if (meeting) {
      const icsRes = await fetch(`${BASE}/api/meetings/${meeting.id}/ics`, { headers: { Cookie: cookieFor("teacher") } });
      const icsText = await icsRes.text();
      check("Meeting calendar export is valid", icsRes.status === 200 && (icsRes.headers.get("content-type") || "").includes("text/calendar") && icsText.includes("BEGIN:VCALENDAR") && icsText.includes(`SUMMARY:${meetingTitle}`) && icsText.includes("/meetings/") && !icsText.includes("0.0.0.0"), `${icsRes.status} ${icsRes.headers.get("content-type")}`);
      check("Meeting end time is 30 minutes after start", new Date(meeting.ends_at).getTime() - new Date(meeting.starts_at).getTime() === 1800000, `${meeting.starts_at} ${meeting.ends_at}`);
      const otherIcs = await fetch(`${BASE}/api/meetings/${meeting.id}/ics`, { headers: { Cookie: cookieFor("other") } });
      check("Other-school teacher cannot export the meeting", otherIcs.status === 404, String(otherIcs.status));
      await db.prepare("DELETE FROM notifications WHERE link = ?").run(`/meetings/${meeting.id}`);
      await db.prepare("DELETE FROM records WHERE title = ?").run(meeting.id);
      await db.prepare("DELETE FROM events WHERE id = ?").run(meeting.id);
    } else {
      check("Meeting calendar export is valid", false, "meeting row missing");
    }
  } else {
    check("Teacher schedules a meeting", false, "no meeting form found");
  }

  // 10. Student cannot grade.
  const studentAssignment = await get("/assignments/a-2", "student");
  check("Student assignment page has no grading action", !parseForms(studentAssignment.text).some((f) => f.inputs.grade !== undefined), "");

  // 11. Sign-up UI keeps account creation separate from school membership.
  const signUpPage = await fetch(BASE + "/sign-up");
  const signUpHtml = await signUpPage.text();
  const signUpForm = findForm(signUpHtml, ["name", "email", "password", "role"]);
  check("Sign-up form has no school selector", !!signUpForm && !signUpHtml.includes('name="school_id"') && !signUpHtml.includes('name="invite_code"'));
  check("Sign-up explains that school membership is a separate step", signUpHtml.includes("school membership is a separate step") && signUpHtml.includes("/schools"));
  if (signUpForm) {
    const dupEmailRes = await postAction("/sign-up", "student", signUpForm, {
      name: "Duplicate Account", email: "teacher@schoolink.app", password: "SmokeTest123!", role: "student",
    });
    check("Duplicate email registration is rejected clearly", dupEmailRes.status === 303 && (dupEmailRes.location || "").includes("/sign-up?error=") && /already\+?exists/i.test(dupEmailRes.location || ""), `${dupEmailRes.status} ${dupEmailRes.location}`);
  }

  // 12. Onboarding and membership boundaries for active accounts without a verified school.
  const tempIds = [];
  const tempInviteIds = [];
  const makeTempUser = async (label, role, email) => {
    const id = `u_smoke_${label}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const token = `smoke-${label}-${Math.random().toString(36).slice(2, 10)}`;
    tokens[label] = token;
    tempIds.push(id);
    await db.prepare("INSERT INTO users (id, email, password_hash, name, role, status, membership_status, avatar_color, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(id, email, "supabase-auth", `Smoke ${label}`, role, "active", "unverified", "#2563eb", stamp);
    await db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)")
      .run(token, id, stamp, expires, "schoolink-smoke-test");
    return id;
  };
  try {
    const tempId = await makeTempUser("temp", "teacher", `smoke-member-${Date.now()}@schoolink.app`);
    const onboarding = await get("/onboarding", "temp");
    check("Onboarding opens for an active account without school membership", onboarding.status === 200 && onboarding.text.includes("Find your school") && onboarding.text.includes("No school connected yet"), String(onboarding.status));
    const profileForm = findForm(onboarding.text, ["name", "role"]);
    if (profileForm) {
      const profileRes = await postAction("/onboarding", "temp", profileForm, { name: "Smoke Temp Teacher", role: "teacher", phone: "", grade_level: "", subjects: "Physics", grades_taught: "Grades 9-12" });
      check("Onboarding profile saves", profileRes.status === 303 && (profileRes.location || "").includes("profile=saved"), `${profileRes.status} ${profileRes.location}`);
    } else {
      check("Onboarding profile saves", false, "no profile form found");
    }
    const refreshedOnboarding = await get("/onboarding", "temp");
    const joinForm = parseForms(refreshedOnboarding.text).find((f) => f.inputs.school_id === "s-northfield" && Object.prototype.hasOwnProperty.call(f.inputs, "invite_code"));
    check("Onboarding offers a membership request form for an existing school", !!joinForm);
    const sharedCodeJoin = joinForm ? await postAction("/onboarding", "temp", joinForm, { school_id: "s-northfield", invite_code: seedSharedCode }) : null;
    check("A shared school code never verifies membership", !!sharedCodeJoin && sharedCodeJoin.status === 303 && (sharedCodeJoin.location || "").includes("/onboarding?error="), `${sharedCodeJoin?.status} ${sharedCodeJoin?.location}`);
    const afterShared = await one("SELECT membership_status, school_id FROM users WHERE id = ?", tempId);
    check("Shared-code attempt leaves the account unverified", afterShared?.membership_status === "unverified" && afterShared?.school_id === null, JSON.stringify(afterShared));
    const requestRes = joinForm ? await postAction("/onboarding", "temp", joinForm, { school_id: "s-northfield", invite_code: "" }) : null;
    const tempAfterRequest = await one("SELECT status, membership_status, school_id, requested_school_id FROM users WHERE id = ?", tempId);
    check("Selecting a school creates a pending membership request", !!requestRes && requestRes.status === 303 && (requestRes.location || "").includes("requested=1") && tempAfterRequest?.membership_status === "pending" && tempAfterRequest?.school_id === null && tempAfterRequest?.requested_school_id === "s-northfield", `${requestRes?.status} ${requestRes?.location} ${JSON.stringify(tempAfterRequest)}`);
    const tempVr = await one("SELECT id, school_id, status FROM verification_requests WHERE user_id = ? AND type = 'school_membership' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", tempId);
    check("Pending membership creates a reviewable school request", tempVr?.school_id === "s-northfield" && tempVr?.status === "pending", JSON.stringify(tempVr));
    const pendingDash = await get("/dashboard", "temp");
    check("Pending member sees personal dashboard and locked school workspace", pendingDash.status === 200 && pendingDash.text.includes("Membership pending") && pendingDash.text.includes("School workspace opens after verification"), String(pendingDash.status));
    const pendingClassroom = await get("/classroom", "temp");
    check("Pending member is redirected from school-only routes", pendingClassroom.status === 307 && pendingClassroom.location === "/onboarding?school=required", `${pendingClassroom.status} ${pendingClassroom.location}`);
    const pendingDirectory = await get("/directory", "temp");
    check("Pending member cannot open the school directory app", pendingDirectory.status === 307 && pendingDirectory.location === "/onboarding?school=required", `${pendingDirectory.status} ${pendingDirectory.location}`);
    if (tempVr) {
      const adminRequests = await get("/admin?tab=requests", "admin");
      const approveTempForm = parseForms(adminRequests.text).find((f) => f.inputs.request_id === tempVr.id && f.html.toLowerCase().includes("approve"));
      check("School administrators see the pending membership request", adminRequests.status === 200 && !!approveTempForm, String(adminRequests.status));
      if (approveTempForm) {
        const approveTempRes = await postAction("/admin", "admin", approveTempForm, { request_id: tempVr.id, decision: "approved" });
        const verifiedTemp = await one("SELECT status, membership_status, school_id FROM users WHERE id = ?", tempId);
        check("School administrator approval verifies membership", approveTempRes.status === 303 && verifiedTemp?.membership_status === "verified" && verifiedTemp?.school_id === "s-northfield", `${approveTempRes.status} ${JSON.stringify(verifiedTemp)}`);
        const classroom = await get("/classroom", "temp");
        check("Verified member enters the school workspace", classroom.status === 200, String(classroom.status));
      }
    }

    // Personal invite verifies a non-privileged membership.
    const adminInvites = await get("/admin?tab=invites", "admin");
    const inviteForm = findForm(adminInvites.text, ["role", "email"], "Create invite");
    const inviteEmail = `smoke-invited-${Date.now()}@schoolink.app`;
    const inviteRes = await postAction("/admin?tab=invites", "admin", inviteForm, { role: "teacher", email: inviteEmail });
    const inviteRow = await one("SELECT * FROM invites WHERE email = ?", inviteEmail);
    if (inviteRow) tempInviteIds.push(inviteRow.id);
    check("Admin creates a personal invite", inviteRes.status === 303 && !!inviteRow, String(inviteRes.status));
    if (inviteRow) {
      const inviteUserId = await makeTempUser("invited", "teacher", inviteEmail);
      const inviteOnboarding = await get("/onboarding", "invited");
      const inviteJoinForm = parseForms(inviteOnboarding.text).find((f) => f.inputs.school_id === "s-northfield" && Object.prototype.hasOwnProperty.call(f.inputs, "invite_code"));
      const invitedRes = await postAction("/onboarding", "invited", inviteJoinForm, { school_id: "s-northfield", invite_code: inviteRow.code });
      const invitedUser = await one("SELECT status, membership_status, school_id FROM users WHERE id = ?", inviteUserId);
      check("A valid personal invite verifies the membership", invitedRes.status === 303 && (invitedRes.location || "").startsWith("/dashboard") && invitedUser?.membership_status === "verified" && invitedUser?.school_id === "s-northfield", `${invitedRes.status} ${invitedRes.location} ${JSON.stringify(invitedUser)}`);
      const usedInvite = await one("SELECT used_by FROM invites WHERE id = ?", inviteRow.id);
      check("Personal invite is single-use", usedInvite?.used_by === inviteUserId, String(usedInvite?.used_by));
    }

    // Privileged role stays pending even with a valid personal invite.
    const privInviteEmail = `smoke-admin-invited-${Date.now()}@schoolink.app`;
    const invForAdmin = findForm((await get("/admin?tab=invites", "admin")).text, ["role", "email"], "Create invite");
    await postAction("/admin?tab=invites", "admin", invForAdmin, { role: "admin", email: privInviteEmail });
    const privInvite = await one("SELECT * FROM invites WHERE email = ?", privInviteEmail);
    if (privInvite) tempInviteIds.push(privInvite.id);
    check("Admin creates a personal invite for a privileged role", !!privInvite);
    if (privInvite) {
      const privId = await makeTempUser("priv", "admin", privInviteEmail);
      const privOnboarding = await get("/onboarding", "priv");
      const privJoinForm = parseForms(privOnboarding.text).find((f) => f.inputs.school_id === "s-northfield" && Object.prototype.hasOwnProperty.call(f.inputs, "invite_code"));
      const privRes = await postAction("/onboarding", "priv", privJoinForm, { school_id: "s-northfield", invite_code: privInvite.code });
      const privUser = await one("SELECT status, membership_status, school_id FROM users WHERE id = ?", privId);
      check("Privileged membership stays pending even with an invite", privRes.status === 303 && (privRes.location || "").includes("requested=1") && privUser?.status === "active" && privUser?.membership_status === "pending" && privUser?.school_id === null, `${privRes.status} ${privRes.location} ${JSON.stringify(privUser)}`);
      const privAdminPage = await get("/admin", "priv");
      check("Pending administrator cannot open school administration", privAdminPage.status === 307 && privAdminPage.location === "/onboarding?school=required", `${privAdminPage.status} ${privAdminPage.location}`);
    }
  } finally {
    for (const id of tempIds) {
      await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
      await db.prepare("DELETE FROM verification_requests WHERE user_id = ?").run(id);
      await db.prepare("DELETE FROM school_requests WHERE user_id = ?").run(id);
      await db.prepare("DELETE FROM notifications WHERE user_id = ?").run(id);
      await db.prepare("DELETE FROM audit_logs WHERE actor_id = ?").run(id);
      await db.prepare("DELETE FROM users WHERE id = ?").run(id);
    }
    for (const id of tempInviteIds) await db.prepare("DELETE FROM invites WHERE id = ?").run(id);
    await db.prepare("DELETE FROM notifications WHERE body LIKE ?").run("%Smoke temp%");
    await db.prepare("DELETE FROM notifications WHERE body LIKE ?").run("%Smoke invited%");
    await db.prepare("DELETE FROM notifications WHERE body LIKE ?").run("%Smoke priv%");
    await db.prepare("UPDATE schools SET invite_code = ? WHERE id = 's-northfield'").run(seedSharedCode);
  }

  // 13. Export and file isolation.
  const exportRes = await fetch(BASE + "/api/export", { headers: { Cookie: cookieFor("student") } });
  const exportText = await exportRes.text();
  check("Student data export returns JSON", exportRes.status === 200 && exportRes.headers.get("content-type")?.includes("application/json"), String(exportRes.status));
  check("Data export excludes password hashes", !exportText.includes("password_hash") && exportText.includes("Made By Anyel Gonzalez"), "");
  const okFile = await fetch(BASE + "/api/files/file-safety", { headers: { Cookie: cookieFor("student") } });
  check("Enrolled student reads a class file through private storage", okFile.status === 200 && (await okFile.text()).includes("LAB SAFETY"), String(okFile.status));
  const fileRes = await fetch(BASE + "/api/files/file-safety", { headers: { Cookie: cookieFor("other") } });
  check("Other-school teacher cannot download a private class file", fileRes.status === 403, String(fileRes.status));
  const anon = await fetch(BASE + "/dashboard", { redirect: "manual" });
  check("Signed-out visitor is redirected to sign in", anon.status === 307 && anon.headers.get("location") === "/sign-in", `${anon.status} ${anon.headers.get("location")}`);
  const googleStart = await fetch(BASE + "/api/auth/google/start", { redirect: "manual" });
  const googleLocation = googleStart.headers.get("location") || "";
  const googleProviderReady = !!process.env.SUPABASE_URL && googleLocation.startsWith(`${process.env.SUPABASE_URL}/auth/v1/authorize`);
  check(
    "Google sign-in starts the live OAuth flow or reports a disabled provider",
    googleStart.status === 307 &&
      ((googleProviderReady && googleLocation.includes("provider=google") && googleLocation.includes("code_challenge=")) ||
        (googleLocation.includes("/sign-in?error=") && decodeURIComponent(googleLocation.replace(/\+/g, " ")).includes("Google sign-in is not enabled"))),
    `${googleStart.status} ${googleLocation}`
  );

  // 14. Classroom resources, groups, and participation.
  const resourceTitle = `Smoke Resource ${stamp}`;
  const resourcesPage = await get("/classroom/c-bio?tab=resources", "teacher");
  check("Class resources tab loads for a teacher", resourcesPage.status === 200 && resourcesPage.text.includes("Share a resource"), String(resourcesPage.status));
  const resourceForm = findForm(resourcesPage.text, ["class_id", "title", "url", "body"], "Publish resource");
  const resourceRes = await postAction("/classroom/c-bio?tab=resources", "teacher", resourceForm, {
    class_id: "c-bio", title: resourceTitle, url: "https://example.org/smoke-resource", body: "Smoke resource note for the class.",
  });
  check("Teacher publishes a class resource", resourceRes.status === 303 && (resourceRes.location || "").includes("tab=resources"), `${resourceRes.status} ${resourceRes.location}`);
  const resource = await one("SELECT * FROM records WHERE app = 'class_resource' AND title = ?", resourceTitle);
  check("Class resource is stored for this class only", resource?.school_id === "s-northfield" && (resource?.meta || "").includes("c-bio") && resource?.visibility === "class", resource?.id || "missing");
  const studentResources = await get("/classroom/c-bio?tab=resources", "student");
  check("Enrolled student sees the class resource", studentResources.status === 200 && studentResources.text.includes(resourceTitle), String(studentResources.status));
  check("Student has no class-resource publish form", studentResources.status === 200 && !studentResources.text.includes("Publish resource"), "publishing form exposed");
  const forgedResourceTitle = `Forged Resource ${stamp}`;
  const forgedResourceRes = await postAction("/classroom/c-bio?tab=resources", "student", resourceForm, {
    class_id: "c-bio", title: forgedResourceTitle, url: "", body: "This must be rejected.",
  });
  check("Student cannot publish by forging the teacher action", forgedResourceRes.status !== 303 && !await one("SELECT 1 FROM records WHERE app = 'class_resource' AND title = ?", forgedResourceTitle), String(forgedResourceRes.status));

  const groupsPage = await get("/classroom/c-bio?tab=groups", "teacher");
  check("Class groups tab loads for a teacher", groupsPage.status === 200 && groupsPage.text.includes("Split the class automatically"), String(groupsPage.status));
  const autoGroupForm = findForm(groupsPage.text, ["class_id", "auto_split", "group_size"], "Create groups");
  const autoGroupRes = await postAction("/classroom/c-bio?tab=groups", "teacher", autoGroupForm, { class_id: "c-bio", auto_split: "1", group_size: "2" });
  check("Teacher splits the class into groups", autoGroupRes.status === 303 && (autoGroupRes.location || "").includes("tab=groups"), `${autoGroupRes.status} ${autoGroupRes.location}`);
  const autoGroups = await all("SELECT * FROM records WHERE app = 'class_group' AND (meta::jsonb ->> 'class_id') = 'c-bio' AND (meta::jsonb ->> 'auto') = 'true'");
  const enrolledIds = new Set((await all("SELECT user_id FROM enrollments WHERE class_id = 'c-bio' AND role = 'student'")).map((e) => e.user_id));
  const autoMembers = autoGroups.flatMap((g) => JSON.parse(g.meta || "{}").members || []);
  check("Automatic split covers every enrolled student once", autoGroups.length >= 1 && autoGroups.every((g) => JSON.parse(g.meta || "{}").members?.length >= 2) && new Set(autoMembers).size === enrolledIds.size && autoMembers.every((m) => enrolledIds.has(m)), `${autoGroups.length} groups, ${autoMembers.length} members, ${enrolledIds.size} students`);
  check("Every group member is enrolled in the class", autoGroups.every((g) => JSON.parse(g.meta || "{}").members.every((m) => enrolledIds.has(m))), "foreign member found");
  const studentGroups = await get("/classroom/c-bio?tab=groups", "student");
  check("Student cannot use group management", studentGroups.status === 200 && !studentGroups.text.includes("Split the class automatically"), "group form exposed");

  const participationNote = `Smoke participation ${stamp}`;
  const participationPage = await get("/classroom/c-bio?tab=participation", "teacher");
  check("Participation tab loads for a teacher", participationPage.status === 200 && participationPage.text.includes("Record participation"), String(participationPage.status));
  const participationForm = findForm(participationPage.text, ["class_id", "student_id", "points", "note"], "Save award");
  const participationRes = await postAction("/classroom/c-bio?tab=participation", "teacher", participationForm, {
    class_id: "c-bio", student_id: "u-student", points: "3", note: participationNote,
  });
  check("Teacher records participation", participationRes.status === 303 && (participationRes.location || "").includes("tab=participation"), `${participationRes.status} ${participationRes.location}`);
  const participation = await one("SELECT * FROM records WHERE app = 'class_participation' AND body = ?", participationNote);
  check("Participation award is stored for the student", !!participation && (participation.meta || "").includes("u-student") && (participation.meta || "").includes("3"), participation?.id || "missing");
  const studentParticipation = await get("/classroom/c-bio?tab=participation", "student");
  check("Student sees their own participation note", studentParticipation.status === 200 && studentParticipation.text.includes(participationNote), String(studentParticipation.status));
  const parentParticipation = await get("/classroom/c-bio?tab=participation", "parent");
  check("Verified parent sees the child participation note", parentParticipation.status === 200 && parentParticipation.text.includes(participationNote), String(parentParticipation.status));
  const forgedParticipationRes = await postAction("/classroom/c-bio?tab=participation", "student", participationForm, {
    class_id: "c-bio", student_id: "u-student2", points: "5", note: "Forged participation",
  });
  check("Student cannot award participation by forging the teacher action", forgedParticipationRes.status !== 303 && !await one("SELECT 1 FROM records WHERE app = 'class_participation' AND body = 'Forged participation'"), String(forgedParticipationRes.status));

  // 15. Documentation templates, exports, slide templates, and printable decks.
  const docTitle = `Smoke Template Doc ${stamp}`;
  const docsPage = await get("/docs", "teacher");
  const docForm = findForm(docsPage.text, ["title", "template", "visibility"], "Create document");
  const docRes = await postAction("/docs", "teacher", docForm, { title: docTitle, template: "lab-report", visibility: "private", class_id: "" });
  check("Teacher creates a document from a template", docRes.status === 303 && /\/docs\/doc_/.test(docRes.location || ""), `${docRes.status} ${docRes.location}`);
  const smokeDoc = await one("SELECT * FROM docs WHERE title = ?", docTitle);
  check("Document template seeds real content", !!smokeDoc && smokeDoc.content.includes("Hypothesis") && smokeDoc.content.includes("Procedure") && (await one("SELECT 1 FROM doc_revisions WHERE doc_id = ?", smokeDoc?.id || "")), smokeDoc?.id || "missing");
  const docMarkdown = await fetch(`${BASE}/api/docs/${smokeDoc?.id}/export?format=md`, { headers: { Cookie: cookieFor("teacher") } });
  const docMarkdownText = await docMarkdown.text();
  check("Document Markdown export succeeds", docMarkdown.status === 200 && (docMarkdown.headers.get("content-type") || "").includes("text/markdown") && docMarkdownText.includes(docTitle) && docMarkdownText.includes("Hypothesis") && docMarkdownText.includes("Made By Anyel Gonzalez"), `${docMarkdown.status} ${docMarkdown.headers.get("content-type")}`);
  const otherDocMarkdown = await fetch(`${BASE}/api/docs/${smokeDoc?.id}/export?format=md`, { headers: { Cookie: cookieFor("other") } });
  check("Other-school teacher cannot export a private document", otherDocMarkdown.status === 403, String(otherDocMarkdown.status));

  const deckTitle = `Smoke Template Deck ${stamp}`;
  const slidesPage = await get("/slides", "teacher");
  const deckForm = findForm(slidesPage.text, ["title", "template", "theme"], "Create presentation");
  const deckRes = await postAction("/slides", "teacher", deckForm, { title: deckTitle, template: "lesson", theme: "ocean", class_id: "" });
  check("Teacher creates a presentation from a template", deckRes.status === 303 && /\/slides\/deck_/.test(deckRes.location || ""), `${deckRes.status} ${deckRes.location}`);
  const smokeDeck = await one("SELECT * FROM decks WHERE title = ?", deckTitle);
  const smokeSlides = smokeDeck ? await all("SELECT * FROM slides WHERE deck_id = ? ORDER BY position", smokeDeck.id) : [];
  check("Presentation template seeds multiple slides", smokeSlides.length >= 3 && smokeSlides.some((s) => (s.notes || "").length > 0), `${smokeSlides.length} slides`);
  const printPage = await get(`/slides/${smokeDeck?.id}/print`, "teacher");
  check("Printable deck view loads for the owner", printPage.status === 200 && printPage.text.includes("Back to deck") && printPage.text.includes(deckTitle), String(printPage.status));
  const otherPrint = await get(`/slides/${smokeDeck?.id}/print`, "other");
  check("Other-school teacher cannot print the deck", otherPrint.status === 404, String(otherPrint.status));

  // 16. Drive version restore and access changes.
  const sourceFile = await one("SELECT storage_key, storage_bucket FROM files WHERE id = 'file-safety'");
  const smokeFileId = `file_smoke_${Date.now()}`;
  await db.prepare("INSERT INTO files (id, school_id, owner_id, name, mime, size, storage_key, storage_bucket, visibility, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(smokeFileId, "s-northfield", "u-student", "smoke-version.txt", "text/plain", 12, sourceFile?.storage_key || "smoke/current", sourceFile?.storage_bucket || "school-files", "private", new Date(Date.now() - 30000).toISOString());
  const versionKeys = ["smoke/v3", "smoke/v2", "smoke/v1"];
  const smokeVersionIds = [];
  for (const [i, key] of versionKeys.entries()) {
    const versionId = `fv_smoke_${stamp.replace(/[^0-9]/g, "")}_${i}`;
    smokeVersionIds.push(versionId);
    await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(versionId, smokeFileId, key, sourceFile?.storage_bucket || "school-files", 10 + i, "u-student", new Date(Date.now() - i * 60000).toISOString());
  }
  const filePage = await get(`/drive?preview=${smokeFileId}`, "student");
  const restoreForm = findForm(filePage.text, ["file_id", "version_id"]);
  const restoreRes = await postAction(`/drive?preview=${smokeFileId}`, "student", restoreForm, { file_id: smokeFileId, version_id: smokeVersionIds[2] });
  const restoredFile = await one("SELECT storage_key FROM files WHERE id = ?", smokeFileId);
  check("Owner restores an older file version", [303, 200].includes(restoreRes.status) && restoredFile?.storage_key === "smoke/v1", `${restoreRes.status} ${restoredFile?.storage_key}`);
  check("Restore adds a new version record", !!await one("SELECT 1 FROM file_versions WHERE file_id = ? AND storage_key = 'smoke/v1'", smokeFileId));
  const accessForm = findForm(filePage.text, ["file_id", "visibility", "class_id"], "Update access");
  const accessRes = await postAction(`/drive?preview=${smokeFileId}`, "student", accessForm, { file_id: smokeFileId, visibility: "school", class_id: "" });
  const accessFile = await one("SELECT visibility, class_id FROM files WHERE id = ?", smokeFileId);
  check("Owner changes file access to the school", [303, 200].includes(accessRes.status) && accessFile?.visibility === "school" && accessFile?.class_id === null, `${accessRes.status} ${accessFile?.visibility}`);

  // 17. Studio template and duplicate.
  const designTitle = `Smoke Studio ${stamp}`;
  const studioPage = await get("/studio", "teacher");
  const designForm = findForm(studioPage.text, ["title", "template"], "Create");
  const designRes = await postAction("/studio", "teacher", designForm, { title: designTitle, template: "poster" });
  check("Teacher creates a design from a template", designRes.status === 303 && (designRes.location || "").includes("design="), `${designRes.status} ${designRes.location}`);
  const smokeDesign = await one("SELECT * FROM records WHERE app = 'studio' AND title = ?", designTitle);
  const designData = JSON.parse(smokeDesign?.meta || "{}");
  check("Design template seeds canvas elements", Array.isArray(designData.elements) && designData.elements.length >= 3, `${designData.elements?.length ?? 0} elements`);
  const designPage = await get(`/studio?design=${smokeDesign?.id}`, "teacher");
  const duplicateForm = findForm(designPage.text, ["design_id"], "Duplicate");
  const duplicateRes = await postAction(`/studio?design=${smokeDesign?.id}`, "teacher", duplicateForm, { design_id: smokeDesign?.id || "" });
  check("Teacher duplicates a design", duplicateRes.status === 303 && (duplicateRes.location || "").includes("design="), `${duplicateRes.status} ${duplicateRes.location}`);
  const copiedDesign = await one("SELECT * FROM records WHERE app = 'studio' AND title = ?", `Copy of ${designTitle}`);
  check("Duplicated design keeps its canvas data", !!copiedDesign && copiedDesign.meta === smokeDesign?.meta, copiedDesign?.id || "missing");

  // 18. Study set copy and weak-card review.
  const copyTitle = `Smoke Copy ${stamp}`;
  const studySetPage = await get("/study/set-cell", "student");
  const copyForm = findForm(studySetPage.text, ["set_id"], "Copy to my sets");
  const copyRes = await postAction("/study/set-cell", "student", copyForm, { set_id: "set-cell", title: copyTitle });
  check("Student copies a shared study set", copyRes.status === 303 && /\/study\/set_/.test(copyRes.location || ""), `${copyRes.status} ${copyRes.location}`);
  const copiedSet = await one("SELECT * FROM study_sets WHERE title = ? AND owner_id = 'u-student'", copyTitle);
  const copiedCards = copiedSet ? await all("SELECT * FROM cards WHERE set_id = ? ORDER BY position", copiedSet.id) : [];
  check("Copied set is private and cards are reset", copiedSet?.visibility === "private" && copiedCards.length > 0 && copiedCards.every((c) => Number(c.reps) === 0 && Number(c.interval_days) === 0), `${copiedSet?.visibility} ${copiedCards.length} cards`);
  if (copiedCards.length) {
    await db.prepare("INSERT INTO card_reviews (id, card_id, user_id, rating, created_at) VALUES (?,?,?,?,?)")
      .run(`cr_smoke_${Date.now()}`, copiedCards[0].id, "u-student", 1, new Date().toISOString());
    const weakPage = await get(`/study/${copiedSet.id}?mode=weak`, "student");
    check("Weak-card mode filters to a failed card", weakPage.status === 200 && /1(?:<!-- -->)?\s*weak/.test(weakPage.text) && weakPage.text.includes(copiedCards[0].front), String(weakPage.status));
  } else {
    check("Weak-card mode filters to a failed card", false, "copy has no cards");
  }

  // 19. Academy course completion certificate.
  const courseTitle = `Smoke Course ${stamp}`;
  const academyPage = await get("/academy", "teacher");
  const courseForm = findForm(academyPage.text, ["title", "subject", "level", "description"], "Create course");
  const courseRes = await postAction("/academy", "teacher", courseForm, { title: courseTitle, subject: "Smoke", level: "High school", description: "Smoke course for certificate testing." });
  check("Teacher creates a course", courseRes.status === 303 && /\/academy\/course_/.test(courseRes.location || ""), `${courseRes.status} ${courseRes.location}`);
  const smokeCourse = await one("SELECT * FROM courses WHERE title = ?", courseTitle);
  const coursePage = await get(`/academy/${smokeCourse?.id}`, "teacher");
  const lessonForm = findForm(coursePage.text, ["course_id", "title", "content", "points"], "Add lesson");
  const lessonTitle = `Smoke Lesson ${stamp}`;
  const lessonRes = await postAction(`/academy/${smokeCourse?.id}`, "teacher", lessonForm, { course_id: smokeCourse?.id || "", title: lessonTitle, content: "Smoke lesson content. This is a real lesson body.", points: "10" });
  const smokeLesson = await one("SELECT * FROM lessons WHERE title = ?", lessonTitle);
  check("Course lesson is saved", [200, 303].includes(lessonRes.status) && !!smokeLesson, `${lessonRes.status} ${smokeLesson?.id}`);
  const studentCoursePage = await get(`/academy/${smokeCourse?.id}`, "student");
  const completeForm = findForm(studentCoursePage.text, ["lesson_id", "course_id"], "Mark lesson complete");
  const completeRes = await postAction(`/academy/${smokeCourse?.id}`, "student", completeForm, { lesson_id: smokeLesson?.id || "", course_id: smokeCourse?.id || "" });
  check("Student completes the final lesson", completeRes.status === 303 && (completeRes.location || "").includes("done=1"), `${completeRes.status} ${completeRes.location}`);
  const completedCoursePage = await get(`/academy/${smokeCourse?.id}`, "student");
  const certificateForm = findForm(completedCoursePage.text, ["course_id"], "Get certificate");
  const certificateRes = await postAction(`/academy/${smokeCourse?.id}`, "student", certificateForm, { course_id: smokeCourse?.id || "" });
  const smokeCertificate = await one("SELECT * FROM records WHERE app = 'certificates' AND (meta::jsonb ->> 'course_id') = ?", smokeCourse?.id || "");
  check("Completed course issues a certificate", [303, 200].includes(certificateRes.status) && !!smokeCertificate && (smokeCertificate.meta || "").includes("u-student"), `${certificateRes.status} ${smokeCertificate?.id}`);
  const certificatePage = await get(`/certificates/${smokeCertificate?.id}`, "student");
  check("Student can open the issued certificate", certificatePage.status === 200 && certificatePage.text.includes(courseTitle), String(certificatePage.status));

  // 20. Play report and rematch.
  const playPage = await get("/play", "teacher");
  const hostForm = findForm(playPage.text, ["quiz_id"], "Host");
  const hostRes = await postAction("/play", "teacher", hostForm, { quiz_id: "quiz-cell" });
  check("Teacher hosts a live quiz room", hostRes.status === 303 && /\/play\/room\/[A-Z2-9]{6}/.test(hostRes.location || ""), `${hostRes.status} ${hostRes.location}`);
  const roomCodeValue = (hostRes.location || "").split("/play/room/")[1] || "";
  const playRoom = await one("SELECT * FROM play_rooms WHERE upper(code) = ?", roomCodeValue.toUpperCase());
  const joinPage = await get("/play", "student");
  const joinForm = findForm(joinPage.text, ["code"], "Join game");
  const joinRes = await postAction("/play", "student", joinForm, { code: roomCodeValue });
  check("Student joins the live room", joinRes.status === 303 && !!playRoom && !!await one("SELECT 1 FROM play_players WHERE room_id = ? AND user_id = 'u-student'", playRoom.id), `${joinRes.status} ${joinRes.location}`);
  const hostRoomPage = await get(`/play/room/${roomCodeValue}`, "teacher");
  const startForm = findForm(hostRoomPage.text, ["room_id"], "Start game");
  const startRes = await postAction(`/play/room/${roomCodeValue}`, "teacher", startForm, { room_id: playRoom?.id || "" });
  check("Host starts the game", startRes.status === 303 && (await one("SELECT status FROM play_rooms WHERE id = ?", playRoom?.id))?.status === "active", `${startRes.status}`);
  const roomQuestions = playRoom ? await all("SELECT id, answer, points FROM questions WHERE quiz_id = ? AND type = 'mcq' ORDER BY position", playRoom.quiz_id) : [];
  for (const [i, q] of roomQuestions.entries()) {
    await db.prepare("INSERT INTO play_answers (id, room_id, question_id, user_id, answer, correct, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(`pa_smoke_${Date.now()}_${i}`, playRoom.id, q.id, "u-student", i === 0 ? q.answer : "wrong", i === 0 ? 1 : 0, new Date().toISOString());
  }
  if (playRoom) await db.prepare("UPDATE play_players SET score = 10 WHERE room_id = ? AND user_id = 'u-student'").run(playRoom.id);
  await db.prepare("UPDATE play_rooms SET status = 'finished' WHERE id = ?").run(playRoom?.id || "");
  const reportPage = await get(`/play/room/${roomCodeValue}`, "student");
  check("Finished game shows a per-question report", reportPage.status === 200 && reportPage.text.includes("Game report") && reportPage.text.includes("Your result") && reportPage.text.includes("Question"), String(reportPage.status));
  const hostReportPage = await get(`/play/room/${roomCodeValue}`, "teacher");
  const rematchForm = findForm(hostReportPage.text, ["room_id"], "Rematch");
  const rematchRes = await postAction(`/play/room/${roomCodeValue}`, "teacher", rematchForm, { room_id: playRoom?.id || "" });
  check("Host starts a rematch", rematchRes.status === 303 && /\/play\/room\/[A-Z2-9]{6}/.test(rematchRes.location || ""), `${rematchRes.status} ${rematchRes.location}`);
  const rematchCode = (rematchRes.location || "").split("/play/room/")[1] || "";
  const rematchRoom = await one("SELECT * FROM play_rooms WHERE upper(code) = ?", rematchCode.toUpperCase());
  check("Rematch opens a fresh lobby", !!rematchRoom && rematchRoom.status === "lobby" && rematchRoom.id !== playRoom?.id, rematchRoom?.id || "missing");

  // Clean up this batch's test rows.
  if (resource) await db.prepare("DELETE FROM records WHERE id = ?").run(resource.id);
  for (const g of autoGroups) await db.prepare("DELETE FROM records WHERE id = ?").run(g.id);
  if (participation) await db.prepare("DELETE FROM records WHERE id = ?").run(participation.id);
  if (smokeDoc) {
    await db.prepare("DELETE FROM doc_revisions WHERE doc_id = ?").run(smokeDoc.id);
    await db.prepare("DELETE FROM docs WHERE id = ?").run(smokeDoc.id);
  }
  if (smokeDeck) {
    await db.prepare("DELETE FROM slides WHERE deck_id = ?").run(smokeDeck.id);
    await db.prepare("DELETE FROM decks WHERE id = ?").run(smokeDeck.id);
  }
  await db.prepare("DELETE FROM files WHERE id = ?").run(smokeFileId);
  await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(smokeFileId);
  if (smokeDesign) await db.prepare("DELETE FROM records WHERE id = ?").run(smokeDesign.id);
  if (copiedDesign) await db.prepare("DELETE FROM records WHERE id = ?").run(copiedDesign.id);
  if (copiedSet) {
    await db.prepare("DELETE FROM card_reviews WHERE card_id IN (SELECT id FROM cards WHERE set_id = ?)").run(copiedSet.id);
    await db.prepare("DELETE FROM cards WHERE set_id = ?").run(copiedSet.id);
    await db.prepare("DELETE FROM study_sets WHERE id = ?").run(copiedSet.id);
  }
  if (smokeCertificate) await db.prepare("DELETE FROM records WHERE id = ?").run(smokeCertificate.id);
  if (smokeCourse) {
    await db.prepare("DELETE FROM lesson_progress WHERE lesson_id IN (SELECT id FROM lessons WHERE course_id = ?)").run(smokeCourse.id);
    await db.prepare("DELETE FROM lessons WHERE course_id = ?").run(smokeCourse.id);
    await db.prepare("DELETE FROM courses WHERE id = ?").run(smokeCourse.id);
  }
  for (const room of [playRoom, rematchRoom].filter(Boolean)) {
    await db.prepare("DELETE FROM play_answers WHERE room_id = ?").run(room.id);
    await db.prepare("DELETE FROM play_players WHERE room_id = ?").run(room.id);
    await db.prepare("DELETE FROM play_rooms WHERE id = ?").run(room.id);
  }

  // 21. Offline shell assets are public and installable.
  const offlinePage = await fetch(BASE + "/offline");
  const offlineText = await offlinePage.text();
  check("Offline fallback page is public", offlinePage.status === 200 && offlineText.includes("You are offline") && offlineText.includes("Made By Anyel Gonzalez"), String(offlinePage.status));
  const worker = await fetch(BASE + "/sw.js");
  const workerText = await worker.text();
  check("Service worker is served at the root scope", worker.status === 200 && (worker.headers.get("content-type") || "").includes("javascript") && workerText.includes("schoolink-shell") && workerText.includes("/offline"), `${worker.status} ${worker.headers.get("content-type")}`);
  const manifest = await fetch(BASE + "/manifest.webmanifest");
  const manifestText = await manifest.text();
  check("Web app manifest is valid JSON", manifest.status === 200 && JSON.parse(manifestText).name.includes("Schoolink"), String(manifest.status));
} catch (error) {
  failed++;
  results.push(`FAIL  Unexpected test error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  for (const token of Object.values(tokens)) await db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const headers = { apikey: process.env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}` };
    const listRes = await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users?page=1&per_page=1000`, { headers });
    if (listRes.ok) {
      const listed = await listRes.json();
      for (const u of listed.users || []) {
        if ((u.email || "").startsWith("smoke-")) {
          await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${u.id}`, { method: "DELETE", headers });
        }
      }
    }
  }
  await pool.end();
}

console.log(results.join("\n"));
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
