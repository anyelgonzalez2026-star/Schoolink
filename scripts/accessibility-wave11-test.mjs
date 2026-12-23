/**
 * Accessibility wave 11 audit. Exercises every remaining Planned registry entry
 * through the real forms and routes: screen-reader guides, keyboard profiles,
 * text presets, manual transcripts, language glossaries, reading resources,
 * dictation passages, focus plans, accessible assessment setups and the added
 * accommodation actions.
 * Usage: SMOKE_BASE=http://127.0.0.1:3001 node --env-file=.env.local scripts/accessibility-wave11-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3001").replace(/\/$/, "");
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `Accessibility Wave11 ${suffix}`;
const tokens = {
  teacher: `a11y11-teacher-${suffix}`,
  teacher2: `a11y11-teacher2-${suffix}`,
  teacher3: `a11y11-teacher3-${suffix}`,
  student: `a11y11-student-${suffix}`,
  admin: `a11y11-admin-${suffix}`,
  parent: `a11y11-parent-${suffix}`,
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
      if (name) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, predicate) {
  return parseForms(html).find(predicate);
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
async function rows(sql, ...params) {
  return (await pool.query(sql, params)).rows;
}
function metaOf(row) {
  try { return JSON.parse(row?.meta || "{}"); } catch { return {}; }
}

const TOPICS = [
  {
    key: "sr", app: "a11y_sr_guide",
    fields: { target: "Biology 10A cell reading", steps: "Open the reading. Move to main. Read headings in order.", landmarks: "One main region, labelled navigation", verified_with: "NVDA with Firefox" },
    edit: { landmarks: "One main region and a labelled table" },
    ids: { edit: "SK-1402", search: "SK-1404", organize: "SK-1405", share: "SK-1406", notify: "SK-1407", review: "SK-1408", history: "SK-1409", report: "SK-1410" },
  },
  {
    key: "keyboard", app: "a11y_keyboard_profile",
    fields: { bindings: "Skip to content = Alt+1\nAccessibility controls = Alt+2\nStop speech = Escape", platform: "Windows laptop with Chrome", verified_with: "Staff keyboard review", notes: "Test with Tab and Shift+Tab" },
    edit: { platform: "Chromebook with Chrome" },
    ids: { edit: "SK-1412", search: "SK-1414", organize: "SK-1415", share: "SK-1416", notify: "SK-1417", review: "SK-1418", history: "SK-1419", report: "SK-1420" },
  },
  {
    key: "text", app: "a11y_text_preset",
    fields: { text_size: 130, line_spacing: "1.9", wide_font: "on", contrast: "on", reduced_motion: "on", reading_ruler: "on", font_family: "sans" },
    edit: { text_size: 135 },
    ids: { search: "SK-1424", organize: "SK-1425", share: "SK-1426", notify: "SK-1427", review: "SK-1428", history: "SK-1429", report: "SK-1430" },
  },
  {
    key: "transcript", app: "a11y_transcript",
    fields: { media_url: "https://example.org/lesson-video", language: "en", transcript: "Teacher: Today we look at the cell membrane. Student: The membrane controls what enters.", manual: "on", captions_requested: "on" },
    edit: { transcript: "Teacher: Today we look at the cell membrane and the nucleus." },
    ids: { create: "SK-1431", edit: "SK-1432", view: "SK-1433", search: "SK-1434", organize: "SK-1435", share: "SK-1436", notify: "SK-1437", review: "SK-1438", history: "SK-1439", report: "SK-1440" },
    viewText: "cell membrane and the nucleus",
  },
  {
    key: "language", app: "a11y_language_glossary",
    fields: { language: "es", subject: "Biology", term: "Cell membrane", translation: "Membrana celular", manual: "on", notes: "Use in the cell reading" },
    edit: { translation: "Membrana de la célula" },
    ids: { edit: "SK-1442", search: "SK-1444", organize: "SK-1445", share: "SK-1446", notify: "SK-1447", review: "SK-1448", history: "SK-1449", report: "SK-1450" },
  },
  {
    key: "reading", app: "a11y_reading_resource",
    fields: { format: "audio", reading_level: "Grade 9", url: "https://example.org/audio-reading", minutes: 18, audio_available: "on" },
    edit: { reading_level: "Grade 8" },
    ids: { edit: "SK-1452", search: "SK-1454", organize: "SK-1455", share: "SK-1456", notify: "SK-1457", review: "SK-1458", history: "SK-1459", report: "SK-1460" },
  },
  {
    key: "speech", app: "a11y_dictation_passage",
    fields: { passage: "The chloroplast turns light into chemical energy.", language: "en", target_words: "chloroplast, energy", difficulty: "medium" },
    edit: { difficulty: "hard" },
    ids: { create: "SK-1461", edit: "SK-1462", search: "SK-1464", organize: "SK-1465", share: "SK-1466", notify: "SK-1467", review: "SK-1468", history: "SK-1469", report: "SK-1470" },
  },
  {
    key: "focus", app: "a11y_focus_plan",
    fields: { focus_minutes: 20, break_minutes: 5, movement: "Walk to the water fountain after each task", seating: "Front row away from the door", check_in: "Show the finished task to the teacher" },
    edit: { focus_minutes: 25 },
    ids: { share: "SK-1476", notify: "SK-1477", review: "SK-1478" },
  },
  {
    key: "assessment", app: "a11y_assessment_config",
    fields: { quiz_id: "quiz-cell", extra_minutes: 15, presentation: "large_print", breaks: "on", quiet_room: "on", notes: "Print the question sheet in 18 point" },
    edit: { extra_minutes: 20 },
    ids: { create: "SK-1481", search: "SK-1484", organize: "SK-1485", share: "SK-1486", notify: "SK-1487", review: "SK-1488", history: "SK-1489", report: "SK-1490" },
  },
];

const createdIds = [];
let accommodationId = "";

try {
  const fixtures = await rows("SELECT id, school_id, role FROM users WHERE id IN ('u-teacher','u-teacher2','u-teacher3','u-student','u-admin','u-parent')");
  if (fixtures.length !== 6) throw new Error("Accessibility fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, "u-teacher"],
    [tokens.teacher2, "u-teacher2"],
    [tokens.teacher3, "u-teacher3"],
    [tokens.student, "u-student"],
    [tokens.admin, "u-admin"],
    [tokens.parent, "u-parent"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM records WHERE app = ANY($1) AND title LIKE $2", [TOPICS.map((t) => t.app), `${marker}%`]);
  await pool.query("DELETE FROM records WHERE app = 'accommodation' AND body LIKE $1", [`${marker}%`]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);

  // The library page renders the authoring form for staff only.
  const landing = await get("/accessibility?tab=library&topic=sr", "teacher");
  check("library page renders for staff", landing.status === 200 && landing.text.includes("Screen reader guides") && landing.text.includes("Add to the library"));

  let firstRecordId = "";
  let firstShareForm = null;

  for (const topic of TOPICS) {
    const title = `${marker} ${topic.key}`;
    const editedTitle = `${title} edited`;
    const createPage = await get(`/accessibility?tab=library&topic=${topic.key}`, "teacher");
    const createForm = findForm(createPage.text, (form) => form.inputs.topic === topic.key && Object.prototype.hasOwnProperty.call(form.inputs, "title"));
    if (!createForm) throw new Error(`No create form for ${topic.key}`);
    const createPost = await post(`/accessibility?tab=library&topic=${topic.key}`, "teacher", createForm, {
      topic: topic.key,
      title,
      body: `${marker} notes for ${topic.key}`,
      ...topic.fields,
    });
    const created = await one(
      "SELECT id, title, status, meta FROM records WHERE app = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1",
      topic.app, title
    );
    check(`create ${topic.key}`, [302, 303, 307].includes(createPost.status) && !!created, `${createPost.status}`);
    if (!created) continue;
    createdIds.push(created.id);
    if (!firstRecordId) firstRecordId = created.id;
    if (topic.ids.create) check(`[${topic.ids.create}] create ${topic.key} was stored`, !!created);

    // Edit through the real edit form.
    const detail = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher");
    const editForm = findForm(detail.text, (form) => form.inputs.record_id === created.id && Object.prototype.hasOwnProperty.call(form.inputs, "title"));
    const editPost = await post(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher", editForm, {
      title: editedTitle,
      ...topic.edit,
    });
    const edited = await one("SELECT id, title, meta FROM records WHERE id = $1", created.id);
    if (topic.ids.edit) {
      check(`[${topic.ids.edit}] edit ${topic.key} persisted`, [302, 303, 307].includes(editPost.status) && edited?.title === editedTitle, `${editPost.status} ${edited?.title || ""}`);
    } else {
      check(`setup edit ${topic.key}`, edited?.title === editedTitle);
    }

    // View (only planned for transcripts).
    if (topic.ids.view) {
      const view = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher");
      check(`[${topic.ids.view}] view ${topic.key} shows the authored text`, view.status === 200 && view.text.includes(topic.viewText || editedTitle), String(view.status));
    }

    // Search is server-side and scoped.
    if (topic.ids.search) {
      const found = await get(`/accessibility?tab=library&topic=${topic.key}&q=${encodeURIComponent(marker)}`, "teacher");
      const missing = await get(`/accessibility?tab=library&topic=${topic.key}&q=${encodeURIComponent(`nomatch-${suffix}`)}`, "teacher");
      check(`[${topic.ids.search}] search ${topic.key}`, found.status === 200 && found.text.includes(editedTitle) && !missing.text.includes(editedTitle));
    }

    // Organize: pin.
    const list = await get(`/accessibility?tab=library&topic=${topic.key}`, "teacher");
    const pinForm = findForm(list.text, (form) => form.inputs.record_id === created.id && form.inputs.organize_action === "pin");
    const pinPost = await post(`/accessibility?tab=library&topic=${topic.key}`, "teacher", pinForm);
    const pinned = await one("SELECT meta FROM records WHERE id = $1", created.id);
    if (topic.ids.organize) {
      check(`[${topic.ids.organize}] organize ${topic.key} pins the record`, [302, 303, 307].includes(pinPost.status) && metaOf(pinned).pinned === true, `${pinPost.status}`);
    } else {
      check(`setup pin ${topic.key}`, metaOf(pinned).pinned === true);
    }

    // Share with a colleague in the same school.
    const detailForShare = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher");
    const shareForm = findForm(detailForShare.text, (form) => form.inputs.record_id === created.id && Object.prototype.hasOwnProperty.call(form.inputs, "staff_id"));
    if (!firstShareForm) firstShareForm = shareForm;
    const sharePost = await post(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher", shareForm, {
      staff_id: "u-teacher3", class_id: "",
    });
    const shared = await one("SELECT meta, visibility FROM records WHERE id = $1", created.id);
    const shareNotice = await one(
      "SELECT id FROM notifications WHERE user_id = 'u-teacher3' AND title = $1 LIMIT 1",
      `Accessibility support shared: ${editedTitle}`
    );
    if (topic.ids.share) {
      check(`[${topic.ids.share}] share ${topic.key} with a colleague`, [302, 303, 307].includes(sharePost.status) && (metaOf(shared).shared_with || []).includes("u-teacher3") && shared?.visibility === "staff" && !!shareNotice, `${sharePost.status}`);
    } else {
      check(`setup share ${topic.key}`, (metaOf(shared).shared_with || []).includes("u-teacher3") && !!shareNotice);
    }

    // Notify the shared audience.
    const detailForNotify = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher");
    const notifyForm = findForm(detailForNotify.text, (form) => form.inputs.record_id === created.id && Object.prototype.hasOwnProperty.call(form.inputs, "audience"));
    const notifyPost = await post(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher", notifyForm, { audience: "shared" });
    const notifyAudit = await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'accessibility.library.notify'", created.id);
    if (topic.ids.notify) {
      check(`[${topic.ids.notify}] notify ${topic.key}`, [302, 303, 307].includes(notifyPost.status) && !!notifyAudit, `${notifyPost.status}`);
    } else {
      check(`setup notify ${topic.key}`, !!notifyAudit);
    }

    // Review by an administrator only.
    const adminDetail = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "admin");
    const reviewForm = findForm(adminDetail.text, (form) => form.inputs.record_id === created.id && Object.prototype.hasOwnProperty.call(form.inputs, "decision"));
    const reviewPost = await post(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "admin", reviewForm, {
      decision: "approve", review_note: "Checked labels and sharing",
    });
    const reviewed = await one("SELECT status, meta FROM records WHERE id = $1", created.id);
    if (topic.ids.review) {
      check(`[${topic.ids.review}] review ${topic.key}`, [302, 303, 307].includes(reviewPost.status) && reviewed?.status === "approved" && metaOf(reviewed).reviewed_by === "u-admin", `${reviewPost.status} ${reviewed?.status || ""}`);
    } else {
      check(`setup review ${topic.key}`, reviewed?.status === "approved");
    }

    // History renders the audit trail.
    if (topic.ids.history) {
      const history = await get(`/accessibility?tab=library&topic=${topic.key}&record=${created.id}`, "teacher");
      check(
        `[${topic.ids.history}] history ${topic.key}`,
        history.status === 200 &&
          history.text.includes("Activity history") &&
          history.text.includes("accessibility.library.create") &&
          history.text.includes("accessibility.library.review")
      );
    }

    // CSV report with scope checks.
    if (topic.ids.report) {
      const csv = await fetch(`${BASE}/api/accessibility/library/export?topic=${topic.key}`, { headers: headers("teacher") });
      const csvText = await csv.text();
      const other = await fetch(`${BASE}/api/accessibility/library/export?topic=${topic.key}`, { headers: headers("teacher2") });
      const otherText = await other.text();
      const studentRes = await fetch(`${BASE}/api/accessibility/library/export?topic=${topic.key}`, { headers: headers("student") });
      check(
        `[${topic.ids.report}] report ${topic.key}`,
        csv.status === 200 &&
          csvText.includes(editedTitle) &&
          /private, no-store/i.test(csv.headers.get("cache-control") || "") &&
          !otherText.includes(marker) &&
          studentRes.status === 403,
        `${csv.status}/${other.status}/${studentRes.status}`
      );
    }
  }

  // Authorization failures on the first record.
  const firstDetail = await get(`/accessibility?tab=library&topic=sr&record=${firstRecordId}`, "teacher");
  const firstEditForm = findForm(firstDetail.text, (form) => form.inputs.record_id === firstRecordId && Object.prototype.hasOwnProperty.call(form.inputs, "title"));
  const titleBefore = (await one("SELECT title FROM records WHERE id = $1", firstRecordId))?.title;
  const crossSchool = await post("/accessibility?tab=library&topic=sr", "teacher2", firstEditForm, { title: `${marker} Cross school edit` });
  const titleAfter = (await one("SELECT title FROM records WHERE id = $1", firstRecordId))?.title;
  check("another school cannot edit the record", [302, 303, 307].includes(crossSchool.status) && titleAfter === titleBefore, `${crossSchool.status}`);

  const createForStudent = await get("/accessibility?tab=library&topic=sr", "teacher");
  const studentCreateForm = findForm(createForStudent.text, (form) => form.inputs.topic === "sr" && Object.prototype.hasOwnProperty.call(form.inputs, "title"));
  const studentCreate = await post("/accessibility?tab=library&topic=sr", "student", studentCreateForm, {
    topic: "sr", title: `${marker} Student create attempt`, target: "No", steps: "Should not save",
  });
  const studentRow = await one("SELECT id FROM records WHERE title = $1", `${marker} Student create attempt`);
  check("a student cannot create a library record", [302, 303, 307].includes(studentCreate.status) && !studentRow, `${studentCreate.status}`);

  const adminReviewPage = await get(`/accessibility?tab=library&topic=sr&record=${firstRecordId}`, "admin");
  const adminReviewForm = findForm(adminReviewPage.text, (form) => form.inputs.record_id === firstRecordId && Object.prototype.hasOwnProperty.call(form.inputs, "decision"));
  const studentReview = await post("/accessibility?tab=library&topic=sr", "student", adminReviewForm, { decision: "approve", review_note: "forged" });
  const stillApproved = await one("SELECT meta FROM records WHERE id = $1", firstRecordId);
  check("a student cannot review a record", [302, 303, 307].includes(studentReview.status) && metaOf(stillApproved).reviewed_by === "u-admin");

  // The archive action keeps the row and its history.
  const archivePage = await get("/accessibility?tab=library&topic=sr", "teacher");
  const archiveForm = findForm(archivePage.text, (form) => form.inputs.record_id === firstRecordId && form.inputs.organize_action === "archive");
  await post("/accessibility?tab=library&topic=sr", "teacher", archiveForm);
  const archived = await one("SELECT meta FROM records WHERE id = $1", firstRecordId);
  const archivedList = await get("/accessibility?tab=library&topic=sr", "teacher");
  check("archive keeps the record under Archived", metaOf(archived).archived === true && archivedList.text.includes("Archived"));

  const classSharePage = await get(`/accessibility?tab=library&topic=sr&record=${firstRecordId}`, "teacher");
  const classShareForm = findForm(classSharePage.text, (form) => form.inputs.record_id === firstRecordId && Object.prototype.hasOwnProperty.call(form.inputs, "class_id"));
  const classSharePost = await post("/accessibility?tab=library&topic=sr", "teacher", classShareForm, { class_id: "c-bio", staff_id: "" });
  const classShared = await one("SELECT visibility, meta FROM records WHERE id = $1", firstRecordId);
  const studentLib = await get(`/accessibility?tab=library&topic=sr&q=${encodeURIComponent(marker)}`, "student");
  const otherSchoolLib = await get(`/accessibility?tab=library&topic=sr&q=${encodeURIComponent(marker)}`, "teacher2");
  check(
    "class sharing opens the record to the enrolled student and not another school",
    [302, 303, 307].includes(classSharePost.status) &&
      classShared?.visibility === "class" &&
      studentLib.status === 200 &&
      studentLib.text.includes(`${marker} sr edited`) &&
      !studentLib.text.includes("Add to the library") &&
      !otherSchoolLib.text.includes(`${marker} sr edited`),
    `${classSharePost.status}/${studentLib.status}`
  );

  /* ------------------------- Accommodation management ------------------------ */

  const accPage = await get("/accessibility?tab=accommodations", "teacher");
  const accForm = findForm(accPage.text, (form) => Object.prototype.hasOwnProperty.call(form.inputs, "student_id") && Object.prototype.hasOwnProperty.call(form.inputs, "type") && Object.prototype.hasOwnProperty.call(form.inputs, "details"));
  const existingTypes = new Set(
    (await rows("SELECT meta FROM records WHERE app = 'accommodation' AND (meta::jsonb ->> 'student_id') = 'u-student'"))
      .map((row) => metaOf(row).type)
  );
  const chosenType = ["quiet_room", "large_print", "visual_support", "hearing_support", "attention_support", "other"].find((type) => !existingTypes.has(type)) || "other";
  const accTitle = `${marker} accommodation`;
  const accPost = await post("/accessibility?tab=accommodations", "teacher", accForm, {
    student_id: "u-student",
    type: chosenType,
    extra_minutes: 0,
    details: `${marker} quiet room during the cell quiz`,
    start_date: new Date().toISOString().slice(0, 10),
    end_date: "",
    status: "active",
    quiz_id: "",
  });
  const accRow = await one("SELECT id, meta FROM records WHERE app = 'accommodation' AND body LIKE $1 ORDER BY updated_at DESC LIMIT 1", `${marker}%`);
  accommodationId = accRow?.id || "";
  check("accommodation was created through the real form", [302, 303, 307].includes(accPost.status) && !!accommodationId, `${accPost.status}`);

  if (accommodationId) {
    const accSearch = await get(`/accessibility?tab=accommodations&q=${encodeURIComponent(marker)}`, "teacher");
    const accMissing = await get(`/accessibility?tab=accommodations&q=${encodeURIComponent(`nomatch-${suffix}`)}`, "teacher");
    check("[SK-1494] accommodation search", accSearch.status === 200 && accSearch.text.includes(marker) && !accMissing.text.includes(marker));

    const accList = await get("/accessibility?tab=accommodations", "teacher");
    const accPin = findForm(accList.text, (form) => form.inputs.accommodation_id === accommodationId && form.inputs.organize_action === "pin");
    const accPinPost = await post("/accessibility?tab=accommodations", "teacher", accPin, {});
    const accPinned = await one("SELECT meta FROM records WHERE id = $1", accommodationId);
    check("[SK-1495] organize accommodation", [302, 303, 307].includes(accPinPost.status) && metaOf(accPinned).pinned === true, `${accPinPost.status}`);

    const accShare = findForm(accList.text, (form) => form.inputs.accommodation_id === accommodationId && Object.prototype.hasOwnProperty.call(form.inputs, "staff_id"));
    const accSharePost = await post("/accessibility?tab=accommodations", "teacher", accShare, { staff_id: "u-teacher3" });
    const accShared = await one("SELECT meta FROM records WHERE id = $1", accommodationId);
    const accShareNotice = await one("SELECT id FROM notifications WHERE user_id = 'u-teacher3' AND title LIKE 'Support plan shared:%' ORDER BY created_at DESC LIMIT 1");
    check("[SK-1496] share accommodation with staff", [302, 303, 307].includes(accSharePost.status) && (metaOf(accShared).shared_with || []).includes("u-teacher3") && !!accShareNotice, `${accSharePost.status}`);

    const accNotify = findForm(accList.text, (form) => form.inputs.accommodation_id === accommodationId && !form.html.includes("Update") && form.html.includes("Notify family"));
    const accNotifyPost = await post("/accessibility?tab=accommodations", "teacher", accNotify, {});
    const familyNotice = await one("SELECT id FROM notifications WHERE user_id = 'u-student' AND title = 'Your support plan was updated' ORDER BY created_at DESC LIMIT 1");
    const parentNotice = await one("SELECT id FROM notifications WHERE user_id = 'u-parent' AND title = 'Your support plan was updated' ORDER BY created_at DESC LIMIT 1");
    const accNotifyAudit = await one("SELECT id FROM audit_logs WHERE target = $1 AND action = 'accessibility.accommodation.notify'", accommodationId);
    check("[SK-1497] notify family about a support", [302, 303, 307].includes(accNotifyPost.status) && !!familyNotice && !!parentNotice && !!accNotifyAudit, `${accNotifyPost.status}`);

    const accCsv = await fetch(`${BASE}/api/accessibility/accommodations/export`, { headers: headers("teacher") });
    const accCsvText = await accCsv.text();
    const accOther = await fetch(`${BASE}/api/accessibility/accommodations/export`, { headers: headers("teacher2") });
    const accOtherText = await accOther.text();
    const accStudentCsv = await fetch(`${BASE}/api/accessibility/accommodations/export`, { headers: headers("student") });
    check(
      "[SK-1500] accommodation report",
      accCsv.status === 200 &&
        accCsvText.includes("Ava Chen") &&
        accCsvText.includes(marker) &&
        /private, no-store/i.test(accCsv.headers.get("cache-control") || "") &&
        !accOtherText.includes(marker) &&
        accStudentCsv.status === 403,
      `${accCsv.status}/${accOther.status}/${accStudentCsv.status}`
    );

    const accStudentShare = await post("/accessibility?tab=accommodations", "student", accShare, { staff_id: "u-teacher3" });
    const accUnchanged = await one("SELECT meta FROM records WHERE id = $1", accommodationId);
    check("a student cannot share an accommodation", [302, 303, 307].includes(accStudentShare.status) && (metaOf(accUnchanged).shared_with || []).length === 1);
  }
} catch (error) {
  failed += 1;
  console.log(`FAIL  suite error — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (createdIds.length) {
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]);
  }
  await pool.query("DELETE FROM records WHERE app = ANY($1) AND title LIKE $2", [TOPICS.map((t) => t.app), `${marker}%`]);
  if (accommodationId) {
    await pool.query("DELETE FROM records WHERE id = $1", [accommodationId]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1", [accommodationId]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
  await pool.query(
    "DELETE FROM notifications WHERE title IN ('Your support plan was updated') AND user_id IN ('u-student','u-parent') AND created_at > now() - interval '30 minutes'"
  );
  await pool.query(
    "DELETE FROM notifications WHERE title LIKE 'Support plan shared:%' AND user_id = 'u-teacher3' AND created_at > now() - interval '30 minutes'"
  );
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
