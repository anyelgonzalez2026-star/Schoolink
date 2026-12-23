import pg from "pg";

const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3000";
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set. The V1 audit needs the Supabase Postgres connection.");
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
const db = { prepare: (sql) => ({ run: (...args) => pool.query(toPg(sql), args) }) };

const stamp = new Date().toISOString();
const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const users = { teacher: "u-teacher", student: "u-student", parent: "u-parent", admin: "u-admin", other: "u-teacher2" };
const tokens = {};
for (const [role, userId] of Object.entries(users)) {
  const token = `v1audit-${role}-${Math.random().toString(36).slice(2, 10)}`;
  tokens[role] = token;
  await db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at, user_agent) VALUES (?,?,?,?,?)")
    .run(token, userId, stamp, expires, "schoolink-v1-audit");
}

let passed = 0;
let failed = 0;
const results = [];
function check(name, ok, detail = "") {
  if (ok) { passed++; results.push(`PASS  ${name}`); }
  else { failed++; results.push(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
function cookieFor(role) { return `schoolink_session=${tokens[role]}`; }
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
async function cleanup() {
  const threadRows = await all("SELECT id FROM threads WHERE subject LIKE 'V1A%'");
  for (const t of threadRows) {
    await db.prepare("DELETE FROM messages WHERE thread_id = ?").run(t.id);
    await db.prepare("DELETE FROM thread_members WHERE thread_id = ?").run(t.id);
    await db.prepare("DELETE FROM threads WHERE id = ?").run(t.id);
  }
  const docRows = await all("SELECT id FROM docs WHERE title LIKE 'V1A%'");
  for (const d of docRows) {
    await db.prepare("DELETE FROM doc_revisions WHERE doc_id = ?").run(d.id);
    await db.prepare("DELETE FROM docs WHERE id = ?").run(d.id);
  }
  const fileRows = await all("SELECT id FROM files WHERE name LIKE 'V1A%'");
  for (const f of fileRows) {
    await db.prepare("DELETE FROM file_shares WHERE file_id = ?").run(f.id);
    await db.prepare("DELETE FROM files WHERE id = ?").run(f.id);
  }
  const deckRows = await all("SELECT id FROM decks WHERE title LIKE 'V1A%'");
  for (const d of deckRows) {
    await db.prepare("DELETE FROM slides WHERE deck_id = ?").run(d.id);
    await db.prepare("DELETE FROM decks WHERE id = ?").run(d.id);
  }
  const quizRows = await all("SELECT id FROM quizzes WHERE title LIKE 'V1A%'");
  for (const q of quizRows) {
    await db.prepare("DELETE FROM questions WHERE quiz_id = ?").run(q.id);
    await db.prepare("DELETE FROM attempts WHERE quiz_id = ?").run(q.id);
    await db.prepare("DELETE FROM quizzes WHERE id = ?").run(q.id);
  }
  await db.prepare("DELETE FROM events WHERE title LIKE 'V1A%'").run();
  await db.prepare("DELETE FROM folders WHERE name LIKE 'V1A%'").run();
  await db.prepare("DELETE FROM records WHERE title LIKE 'V1A%' OR body LIKE 'V1A%'").run();
  await db.prepare("DELETE FROM notifications WHERE title LIKE '%V1A%' OR body LIKE '%V1A%'").run();
}

try {
  await cleanup();

  // 1. Parent-teacher conference slot, booking, cancellation, close.
  {
    const page = await get("/connect?tab=conferences", "teacher");
    const form = findForm(page.text, ["class_id", "starts_at", "duration", "location", "notes"]);
    const starts = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 16);
    const post = await postAction("/connect?tab=conferences", "teacher", form, {
      class_id: "c-bio", starts_at: starts, duration: "20", location: "V1A Room", notes: "V1A conference",
    });
    const slot = await one("SELECT * FROM records WHERE app = 'conference_slot' AND body = 'V1A conference' ORDER BY created_at DESC LIMIT 1");
    check("conference slot created", post.status === 303 && !!slot, `status ${post.status}`);
    check("conference slot is open and class-scoped", slot?.status === "open" && slot?.visibility === "class");

    const parentPage = await get("/connect?tab=conferences", "parent");
    const bookForm = findForm(parentPage.text, ["slot_id", "student_id", "note"]);
    const book = await postAction("/connect?tab=conferences", "parent", bookForm, {
      slot_id: slot?.id || "", student_id: "u-student", note: "V1A booking",
    });
    const booking = await one("SELECT * FROM records WHERE app = 'conference_booking' AND title = ? AND status = 'booked'", slot?.id || "");
    check("parent books conference slot", book.status === 303 && !!booking, `status ${book.status}`);
    const bookedSlot = await one("SELECT status FROM records WHERE id = ?", slot?.id || "");
    check("slot becomes booked", bookedSlot?.status === "booked");

    const parentAgain = await get("/connect?tab=conferences", "parent");
    const cancelForm = findForm(parentAgain.text, ["booking_id"], "Cancel booking");
    const cancel = await postAction("/connect?tab=conferences", "parent", cancelForm, { booking_id: booking?.id || "" });
    const cancelled = await one("SELECT status FROM records WHERE id = ?", booking?.id || "");
    const reopened = await one("SELECT status FROM records WHERE id = ?", slot?.id || "");
    check("parent cancels conference booking", cancel.status === 303 && cancelled?.status === "cancelled" && reopened?.status === "open");

    const teacherAgain = await get("/connect?tab=conferences", "teacher");
    const closeForm = findForm(teacherAgain.text, ["slot_id"], "Close slot");
    const close = await postAction("/connect?tab=conferences", "teacher", closeForm, { slot_id: slot?.id || "" });
    const closed = await one("SELECT status FROM records WHERE id = ?", slot?.id || "");
    check("teacher closes conference slot", close.status === 303 && closed?.status === "closed");

    const otherPage = await get("/connect?tab=conferences", "other");
    check("other school cannot see conference slot", !otherPage.text.includes("V1A Room"));
  }

  // 2. Announcement acknowledgement.
  {
    const page = await get("/connect", "teacher");
    const form = findForm(page.text, ["title", "body", "audience", "class_id", "priority", "require_ack"]);
    const post = await postAction("/connect", "teacher", form, {
      title: "V1A Announcement", body: "Please read this V1A announcement.", audience: "class",
      class_id: "c-bio", priority: "normal", require_ack: "on",
    });
    const thread = await one("SELECT * FROM threads WHERE subject = 'V1A Announcement' ORDER BY created_at DESC LIMIT 1");
    check("announcement created with acknowledgement", post.status === 303 && !!thread, `status ${post.status}`);

    const studentPage = await get(`/connect/${thread?.id || ""}`, "student");
    const ackForm = findForm(studentPage.text, ["thread_id"], "I have read this");
    const ack = await postAction(`/connect/${thread?.id || ""}`, "student", ackForm, { thread_id: thread?.id || "" });
    const meta = await one("SELECT id FROM records WHERE app = 'announcement_meta' AND title = ?", thread?.id || "");
    const response = await one("SELECT COUNT(*)::int AS c FROM record_responses WHERE record_id = ? AND user_id = 'u-student'", meta?.id || "");
    check("student acknowledges announcement", ack.status === 303 && response?.c === 1);
    const after = await get(`/connect/${thread?.id || ""}`, "student");
    check("acknowledgement is shown after submit", after.text.includes("Acknowledged"));
  }

  // 3. Event ICS export and school isolation.
  {
    const page = await get("/events", "teacher");
    const form = findForm(page.text, ["return_to", "title", "class_id", "starts_at", "ends_at", "location", "description"]);
    const start = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 16);
    const end = new Date(Date.now() + 8 * 86400000 + 3600000).toISOString().slice(0, 16);
    const post = await postAction("/events", "teacher", form, {
      return_to: "/events", title: "V1A Event", class_id: "c-bio", starts_at: start, ends_at: end,
      location: "V1A Hall", description: "V1A event description",
    });
    const event = await one("SELECT * FROM events WHERE title = 'V1A Event' ORDER BY created_at DESC LIMIT 1");
    check("event created", post.status === 303 && !!event, `status ${post.status}`);
    const ics = await get(`/api/events/${event?.id || ""}/ics`, "teacher");
    check("event ICS export works", ics.status === 200 && ics.text.includes("BEGIN:VCALENDAR") && ics.text.includes("V1A Event"));
    const otherIcs = await get(`/api/events/${event?.id || ""}/ics`, "other");
    check("event ICS blocks other school", otherIcs.status === 404 || otherIcs.status === 403, `status ${otherIcs.status}`);
  }

  // 4. Policy publish, staff acknowledgement, audience isolation, audit CSV.
  {
    const page = await get("/admin?tab=policies", "admin");
    const form = findForm(page.text, ["title", "audience", "summary", "body", "effective_date", "status"]);
    const post = await postAction("/admin?tab=policies", "admin", form, {
      title: "V1A Staff Policy", audience: "staff", summary: "V1A summary",
      body: "V1A policy body", effective_date: "2026-12-11", status: "published",
    });
    const policy = await one("SELECT * FROM records WHERE app = 'policy' AND title = 'V1A Staff Policy' ORDER BY created_at DESC LIMIT 1");
    check("policy published", post.status === 303 && policy?.status === "published", `status ${post.status}`);

    const teacherPage = await get("/admin?tab=policies", "teacher");
    const ackForm = findForm(teacherPage.text, ["policy_id"], "Acknowledge");
    const ack = await postAction("/admin?tab=policies", "teacher", ackForm, { policy_id: policy?.id || "" });
    const response = await one("SELECT COUNT(*)::int AS c FROM record_responses WHERE record_id = ? AND user_id = 'u-teacher'", policy?.id || "");
    check("staff acknowledges policy", ack.status === 303 && response?.c === 1);

    const studentPage = await get("/admin?tab=policies", "student");
    check("student cannot see staff-only policy", studentPage.status === 200 && !studentPage.text.includes("V1A Staff Policy"));

    const csv = await get("/api/admin/audit", "admin");
    check("audit CSV export works", csv.status === 200 && csv.text.includes("policy.create") && csv.text.includes("V1A Staff Policy"));
    const teacherCsv = await get("/api/admin/audit", "teacher");
    check("audit CSV blocks non-admin", teacherCsv.status === 403 || teacherCsv.status === 307, `status ${teacherCsv.status}`);
  }

  // 5. Operations request and admin decision.
  {
    const page = await get("/admin?tab=operations", "teacher");
    const form = findForm(page.text, ["category", "priority", "title", "details"]);
    const post = await postAction("/admin?tab=operations", "teacher", form, {
      category: "technology", priority: "high", title: "V1A Request", details: "V1A request details",
    });
    const request = await one("SELECT * FROM records WHERE app = 'school_request' AND title = 'V1A Request' ORDER BY created_at DESC LIMIT 1");
    check("operations request created", post.status === 303 && request?.status === "open", `status ${post.status}`);

    const adminPage = await get("/admin?tab=operations", "admin");
    const decideForm = findForm(adminPage.text, ["request_id", "note"]);
    const decide = await postAction("/admin?tab=operations", "admin", decideForm, {
      request_id: request?.id || "", decision: "approved", note: "V1A approved",
    });
    const decided = await one("SELECT status FROM records WHERE id = ?", request?.id || "");
    check("admin decides operations request", decide.status === 303 && decided?.status === "approved");

    const studentPage = await get("/admin?tab=operations", "student");
    check("student cannot open operations requests", studentPage.status === 307 && String(studentPage.location || "").includes("/dashboard"));
  }

  // 6. Question bank and assessment security.
  {
    const page = await get("/assess", "teacher");
    const bankForm = findForm(page.text, ["prompt", "subject", "type", "options", "answer", "points", "explanation"]);
    const bankPost = await postAction("/assess", "teacher", bankForm, {
      prompt: "V1A Bank Question", subject: "Biology", type: "mcq", options: "A\nB\nC", answer: "B", points: "2", explanation: "V1A explanation",
    });
    const bank = await one("SELECT * FROM records WHERE app = 'question_bank' AND title = 'V1A Bank Question' ORDER BY created_at DESC LIMIT 1");
    check("question bank item created", bankPost.status === 303 && !!bank, `status ${bankPost.status}`);

    const bankPage = await get("/assess", "teacher");
    const addBankForm = findForm(bankPage.text, ["quiz_id", "question_id"]);
    const before = await one("SELECT COUNT(*)::int AS c FROM questions WHERE quiz_id = 'quiz-cell'");
    const addBank = await postAction("/assess", "teacher", addBankForm, { quiz_id: "quiz-cell", question_id: bank?.id || "" });
    const after = await one("SELECT COUNT(*)::int AS c FROM questions WHERE quiz_id = 'quiz-cell'");
    check("bank question copied into quiz", addBank.status === 303 && after?.c === (before?.c || 0) + 1);

    const createForm = findForm(page.text, ["title", "class_id", "mode", "time_limit", "description"]);
    const create = await postAction("/assess", "teacher", createForm, {
      title: "V1A Quiz", class_id: "c-bio", mode: "assess", time_limit: "10", description: "V1A quiz",
    });
    const quiz = await one("SELECT * FROM quizzes WHERE title = 'V1A Quiz' ORDER BY created_at DESC LIMIT 1");
    check("quiz created", create.status === 303 && !!quiz, `status ${create.status}`);

    const quizDetail = await get(`/assess/${quiz?.id || ""}`, "teacher");
    const addQuestionForm = findForm(quizDetail.text, ["quiz_id", "prompt", "type", "points", "options", "answer", "explanation"]);
    const addQuestion = await postAction(`/assess/${quiz?.id || ""}`, "teacher", addQuestionForm, {
      quiz_id: quiz?.id || "", prompt: "V1A Quiz Question", type: "mcq", points: "1", options: "Yes\nNo", answer: "Yes", explanation: "V1A",
    });
    const question = await one("SELECT * FROM questions WHERE quiz_id = ? AND prompt = 'V1A Quiz Question'", quiz?.id || "");
    check("quiz question added", (addQuestion.status === 200 || addQuestion.status === 303) && !!question, `status ${addQuestion.status}`);

    const settingsForm = findForm(quizDetail.text, ["quiz_id", "mode", "time_limit", "access_code", "max_attempts", "randomize"]);
    const settings = await postAction(`/assess/${quiz?.id || ""}`, "teacher", settingsForm, {
      quiz_id: quiz?.id || "", mode: "assess", time_limit: "10", access_code: "V1A123", max_attempts: "1", randomize: "on",
    });
    const savedQuiz = await one("SELECT settings FROM quizzes WHERE id = ?", quiz?.id || "");
    const parsed = JSON.parse(savedQuiz?.settings || "{}");
    check("quiz access code and attempt limit saved", settings.status === 303 && parsed.access_code === "V1A123" && parsed.max_attempts === 1);

    const studentQuiz = await get(`/assess/${quiz?.id || ""}`, "student");
    check("student sees access code gate", studentQuiz.status === 200 && studentQuiz.text.includes("Access code"));
    const wrongCode = await get(`/assess/${quiz?.id || ""}?code=WRONG`, "student");
    check("wrong access code is rejected", wrongCode.text.includes("not correct"));
    const rightCode = await get(`/assess/${quiz?.id || ""}?code=V1A123`, "student");
    check("correct access code opens quiz", rightCode.text.includes("V1A Quiz Question") && !rightCode.text.includes("not correct"));

    const accommodationForm = findForm(quizDetail.text, ["quiz_id", "student_id", "extra_minutes", "note"]);
    const accommodation = await postAction(`/assess/${quiz?.id || ""}`, "teacher", accommodationForm, {
      quiz_id: quiz?.id || "", student_id: "u-student", extra_minutes: "10", note: "V1A accommodation",
    });
    const accommodationRow = await one("SELECT * FROM records WHERE app = 'accommodation' AND (meta::jsonb ->> 'quiz_id') = ? AND (meta::jsonb ->> 'student_id') = 'u-student'", quiz?.id || "");
    check("assessment accommodation saved", accommodation.status === 303 && !!accommodationRow);
  }

  // 7. Drive folders, move, rename, delete.
  {
    const page = await get("/drive", "teacher");
    const folderForm = findForm(page.text, ["name", "parent_id"]);
    const create = await postAction("/drive", "teacher", folderForm, { name: "V1A Folder", parent_id: "" });
    const folder = await one("SELECT * FROM folders WHERE name = 'V1A Folder' ORDER BY created_at DESC LIMIT 1");
    check("drive folder created", create.status === 303 && !!folder, `status ${create.status}`);

    const nested = await postAction("/drive", "teacher", folderForm, { name: "V1A Nested", parent_id: folder?.id || "" });
    const nestedFolder = await one("SELECT * FROM folders WHERE name = 'V1A Nested' ORDER BY created_at DESC LIMIT 1");
    check("nested drive folder created", nested.status === 303 && nestedFolder?.parent_id === folder?.id);

    const renameForm = findForm(page.text, ["folder_id", "name"]);
    const rename = await postAction("/drive", "teacher", renameForm, { folder_id: folder?.id || "", name: "V1A Renamed" });
    const renamed = await one("SELECT name FROM folders WHERE id = ?", folder?.id || "");
    check("drive folder renamed", rename.status === 303 && renamed?.name === "V1A Renamed");

    const file = await one("SELECT id FROM files WHERE owner_id = 'u-teacher' LIMIT 1");
    if (file) {
      const preview = await get(`/drive?preview=${file.id}`, "teacher");
      const moveForm = findForm(preview.text, ["file_id", "folder_id"], "Move file");
      const move = await postAction(`/drive?preview=${file.id}`, "teacher", moveForm, { file_id: file.id, folder_id: folder?.id || "" });
      const moved = await one("SELECT folder_id FROM files WHERE id = ?", file.id);
      check("drive file moved into folder", move.status === 303 && moved?.folder_id === folder?.id);
      await db.prepare("UPDATE files SET folder_id = NULL WHERE id = ?").run(file.id);
    } else {
      check("drive file moved into folder", false, "no teacher file available");
    }

    const nestedPage = await get(`/drive?folder=${folder?.id || ""}`, "teacher");
    const deleteNested = parseForms(nestedPage.text).find((f) => f.inputs.folder_id === nestedFolder?.id && f.html.includes("Delete"));
    const delNested = await postAction(`/drive?folder=${folder?.id || ""}`, "teacher", deleteNested, { folder_id: nestedFolder?.id || "" });
    const drivePage2 = await get("/drive", "teacher");
    const deleteForm = parseForms(drivePage2.text).find((f) => f.inputs.folder_id === folder?.id && f.html.includes("Delete"));
    const del = await postAction("/drive", "teacher", deleteForm, { folder_id: folder?.id || "" });
    const gone = await one("SELECT id FROM folders WHERE id = ?", folder?.id || "");
    const nestedGone = await one("SELECT id FROM folders WHERE id = ?", nestedFolder?.id || "");
    check("drive folder deleted", delNested.status === 303 && del.status === 303 && !gone && !nestedGone);
  }

  // 8. Document individual share and revoke.
  {
    const doc = await one("SELECT id, title FROM docs WHERE owner_id = 'u-teacher' AND visibility = 'private' LIMIT 1");
    if (doc) {
      const page = await get(`/docs/${doc.id}`, "teacher");
      const shareForm = findForm(page.text, ["doc_id", "email", "permission"]);
      const share = await postAction(`/docs/${doc.id}`, "teacher", shareForm, {
        doc_id: doc.id, email: "student@schoolink.app", permission: "view",
      });
      const shareRow = await one("SELECT * FROM records WHERE app = 'doc_share' AND (meta::jsonb ->> 'doc_id') = ? AND (meta::jsonb ->> 'user_id') = 'u-student'", doc.id);
      check("document shared with student", share.status === 303 && !!shareRow);

      const studentPage = await get(`/docs/${doc.id}`, "student");
      check("student can open shared document", studentPage.status === 200 && studentPage.text.includes(doc.title));

      const teacherPage = await get(`/docs/${doc.id}`, "teacher");
      const revokeForm = findForm(teacherPage.text, ["share_id", "doc_id"], "Remove");
      const revoke = await postAction(`/docs/${doc.id}`, "teacher", revokeForm, { share_id: shareRow?.id || "", doc_id: doc.id });
      const after = await get(`/docs/${doc.id}`, "student");
      check("document share revoked", revoke.status === 303 && after.status === 404);
    } else {
      check("document shared with student", false, "no teacher document available");
    }
  }

  // 9. Studio design sharing.
  {
    const page = await get("/studio", "teacher");
    const createForm = findForm(page.text, ["title", "template"]);
    const create = await postAction("/studio", "teacher", createForm, { title: "V1A Design", template: "blank" });
    const design = await one("SELECT * FROM records WHERE app = 'studio' AND title = 'V1A Design' ORDER BY created_at DESC LIMIT 1");
    check("studio design created", create.status === 303 && !!design, `status ${create.status}`);

    const designPage = await get(`/studio?design=${design?.id || ""}`, "teacher");
    const accessForm = findForm(designPage.text, ["design_id", "visibility", "class_id"]);
    const access = await postAction(`/studio?design=${design?.id || ""}`, "teacher", accessForm, {
      design_id: design?.id || "", visibility: "school", class_id: "",
    });
    const shared = await one("SELECT visibility FROM records WHERE id = ?", design?.id || "");
    check("studio design shared with school", access.status === 303 && shared?.visibility === "school");

    const studentPage = await get(`/studio?design=${design?.id || ""}`, "student");
    check("student can view shared design", studentPage.status === 200 && studentPage.text.includes("V1A Design"));
  }

  // 10. Reports, CSV export, schedules.
  {
    const teacher = await get("/reports", "teacher");
    const student = await get("/reports", "student");
    const parent = await get("/reports", "parent");
    check("reports render for teacher, student, parent", teacher.status === 200 && student.status === 200 && parent.status === 200);

    const teacherCsv = await get("/api/reports/export?type=school&range=90", "teacher");
    const studentCsv = await get("/api/reports/export?type=student&range=90", "student");
    const parentCsv = await get("/api/reports/export?type=family&range=90", "parent");
    check("role-scoped report CSV exports work", teacherCsv.status === 200 && studentCsv.status === 200 && parentCsv.status === 200);
    const forbidden = await get("/api/reports/export?type=school&range=90", "student");
    check("student cannot export school report", forbidden.status === 403);

    const scheduleForm = findForm(teacher.text, ["range", "term", "class_id", "report_type", "frequency", "note"]);
    const schedule = await postAction("/reports", "teacher", scheduleForm, {
      range: "90", term: "", class_id: "", report_type: "school", frequency: "weekly", note: "V1A schedule",
    });
    const scheduleRow = await one("SELECT * FROM records WHERE app = 'report_schedule' AND body = 'V1A schedule' ORDER BY created_at DESC LIMIT 1");
    check("report schedule created", schedule.status === 303 && !!scheduleRow);
  }

  // 11. Accessibility pages and global preference bootstrap.
  {
    const page = await get("/accessibility", "teacher");
    const special = await get("/special-learning", "student");
    check("accessibility controls render", page.status === 200 && page.text.includes("Reading and speech controls"));
    check("special learning supports render", special.status === 200 && special.text.includes("Special Learning"));

  }

  // 12. Policy navigation link is present for staff and families.
  {
    const teacher = await get("/dashboard", "teacher");
    const student = await get("/dashboard", "student");
    check("policies navigation link is visible", teacher.text.includes("Policies") && student.text.includes("Policies"));
  }
} catch (error) {
  failed++;
  results.push(`FAIL  audit crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanup();
  for (const token of Object.values(tokens)) await db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
  await pool.end();
  console.log(results.join("\n"));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
