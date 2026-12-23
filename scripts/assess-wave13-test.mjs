/**
 * Assessments and Testing wave 13 audit. Real forms, real records, role and
 * school checks. Usage: SMOKE_BASE=http://127.0.0.1:3011 node --env-file=.env.local scripts/assess-wave13-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3011").replace(/\/$/, "");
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
const marker = `W13 Assess ${suffix}`;
const tokens = {
  teacher: `w13a-teacher-${suffix}`,
  teacher3: `w13a-teacher3-${suffix}`,
  other: `w13a-other-${suffix}`,
  admin: `w13a-admin-${suffix}`,
  student: `w13a-student-${suffix}`,
};
const cookie = (role) => (tokens[role] ? `schoolink_session=${tokens[role]}` : "");
const SCHOOL = "s-northfield";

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
      if (name && inputs[name] === undefined) inputs[name] = "";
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
function findByRecord(html, recordId, label) {
  return parseForms(html).find((form) => form.html.includes(`value="${recordId}"`) && form.html.includes(label));
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? { Cookie: cookie(role) } : {}, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) { for (const item of value) fd.append(key, String(item)); }
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { Cookie: cookie(role), Origin: BASE },
    body: fd,
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;

const created = [];
const prefix = `${marker}%`;
let teacher, teacher3, other, admin, student;

function metaOf(row) { try { return JSON.parse(row?.meta || "{}"); } catch { return {}; } }

async function createRecord(topic, app, title, fields) {
  const page = await get(`/assess/testing?topic=${topic}`, "teacher");
  const form = findForm(page.text, ["topic", "title"], "Create record");
  const res = await post(`/assess/testing?topic=${topic}`, "teacher", form, { title, ...fields });
  const row = await one("SELECT * FROM records WHERE app = $1 AND title = $2 AND school_id = $3", app, title, SCHOOL);
  if (!row) throw new Error(`Create failed for ${topic}: ${res.status} ${res.location || ""}`);
  created.push(row.id);
  return row;
}
async function detail(topic, id, role = "teacher") {
  return get(`/assess/testing?topic=${topic}&record=${id}`, role);
}
async function shareRecord(topic, row, intended = true) {
  const page = await detail(topic, row.id);
  const form = findForm(page.text, ["audience", "staff_ids"], "Share");
  const res = await post(`/assess/testing?topic=${topic}&record=${row.id}`, "teacher", form, {
    audience: "staff", staff_ids: "u-teacher3", message: `${marker} shared ${topic}`,
  });
  const after = await one("SELECT * FROM records WHERE id = $1", row.id);
  const ok = metaOf(after).shared_with?.includes("u-teacher3") && ["staff"].includes(after.visibility);
  if (intended) check(`share ${topic}`, ok, `${res.status}/${after?.visibility}`);
  return ok;
}
async function notifyRecord(topic, row) {
  const page = await detail(topic, row.id);
  const form = findForm(page.text, ["audience", "message"], "Notify");
  const res = await post(`/assess/testing?topic=${topic}&record=${row.id}`, "teacher", form, {
    audience: "shared", message: `${marker} notice ${topic} ${suffix}`,
  });
  const note = await one(
    "SELECT id FROM notifications WHERE user_id = 'u-teacher3' AND (title LIKE $1 OR body LIKE $1) ORDER BY created_at DESC LIMIT 1",
    `%${marker} notice ${topic}%`
  );
  return { ok: !!note, status: res.status };
}
async function reviewRecord(topic, row, decision = "approved") {
  const page = await detail(topic, row.id, "admin");
  const form = findForm(page.text, ["decision", "note"], "Save review");
  const res = await post(`/assess/testing?topic=${topic}&record=${row.id}`, "admin", form, {
    decision, note: `${marker} review ${topic}`,
  });
  const after = await one("SELECT * FROM records WHERE id = $1", row.id);
  return { ok: metaOf(after).review?.status === decision, after, status: res.status };
}
async function auditCount(row) {
  return (await one("SELECT count(*)::int AS n FROM audit_logs WHERE target = $1", row.id))?.n || 0;
}
function csvHas(text, value) { return text.toLowerCase().includes(String(value).toLowerCase()); }

try {
  teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin'");
  student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  if (!teacher || !teacher3 || !other || !admin || !student) throw new Error("Assessment fixtures are missing.");

  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.admin, admin.id], [tokens.student, student.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM audit_logs WHERE target IN (SELECT id FROM records WHERE title LIKE $1)", [prefix]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [prefix]);
  await pool.query("DELETE FROM records WHERE title LIKE $1", [prefix]);

  const page0 = await get("/assess/testing?topic=authoring", "teacher");
  check("teacher opens the assessment workspace", page0.status === 200 && page0.text.includes("Assessment workspace") && page0.text.includes("Assessment authoring"), String(page0.status));

  /* ------------------------------- authoring ------------------------------- */
  const authoringTitle = `${marker} Authoring`;
  const authoring = await createRecord("authoring", "assess_authoring", authoringTitle, {
    class_id: "c-bio", assessment_type: "exam", total_points: "50",
    instructions: "Show every step.", notes: "Covers cells and genetics.",
  });
  const am = metaOf(authoring);
  check("[SK-0801] Create Assessment Authoring", am.class_id === "c-bio" && am.assessment_type === "exam" && am.total_points === 50 && authoring.body.includes("Covers cells"), JSON.stringify(am));
  {
    const hit = await get(`/assess/testing?topic=authoring&q=${encodeURIComponent(authoringTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=authoring&q=zzz-no-such-record", "teacher");
    check("[SK-0804] Search Assessment Authoring", hit.text.includes(authoringTitle) && !miss.text.includes(authoringTitle));
  }
  check("[SK-0806] Share Assessment Authoring", await shareRecord("authoring", authoring));
  {
    const result = await notifyRecord("authoring", authoring);
    check("[SK-0807] Notify Assessment Authoring", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("authoring", authoring);
    check("[SK-0808] Review Assessment Authoring", result.ok && result.after.status === "active", String(result.status));
  }
  {
    const page = await detail("authoring", authoring.id);
    check("[SK-0809] History Assessment Authoring", (await auditCount(authoring)) >= 3 && page.text.includes("History") && page.text.includes("assess.authoring"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=authoring`, { headers: { Cookie: cookie("teacher") } });
    const body = await res.text();
    check("[SK-0810] Report Assessment Authoring", res.status === 200 && csvHas(body, authoringTitle), `${res.status}`);
  }

  /* -------------------------------- bank -------------------------------- */
  const bankTitle = `${marker} Bank`;
  const bank = await createRecord("bank", "assess_question_bank", bankTitle, {
    subject: "Biology", grade_level: "10", item_count: "24", source: "teacher", notes: "Cell unit item bank.",
  });
  {
    const page = await detail("bank", bank.id);
    const form = findByRecord(page.text, bank.id, "Save changes");
    const res = await post(`/assess/testing?topic=bank&record=${bank.id}`, "teacher", form, { title: `${bankTitle} v2` });
    const after = await one("SELECT * FROM records WHERE id = $1", bank.id);
    check("[SK-0812] Edit Question Banks", after?.title === `${bankTitle} v2` && metaOf(after).item_count === 24, String(res.status));
  }
  {
    const hit = await get(`/assess/testing?topic=bank&q=${encodeURIComponent(bankTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=bank&q=zzz-no-such-record", "teacher");
    check("[SK-0814] Search Question Banks", hit.text.includes(`${bankTitle} v2`) && !miss.text.includes(`${bankTitle} v2`));
  }
  await shareRecord("bank", bank, false);
  {
    const result = await notifyRecord("bank", bank);
    check("[SK-0817] Notify Question Banks", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("bank", bank);
    check("[SK-0818] Review Question Banks", result.ok, String(result.status));
  }
  {
    const page = await detail("bank", bank.id);
    check("[SK-0819] History Question Banks", (await auditCount(bank)) >= 2 && page.text.includes("assess.bank"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=bank`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0820] Report Question Banks", res.status === 200 && csvHas(await res.text(), `${bankTitle} v2`), String(res.status));
  }

  /* ------------------------------- delivery ------------------------------- */
  const deliveryTitle = `${marker} Delivery`;
  const delivery = await createRecord("delivery", "assess_delivery", deliveryTitle, {
    class_id: "c-bio", mode: "in_person", window: "Mon 9:00-10:30", proctor: "Ms. Chen", notes: "Chromebooks charged.",
  });
  {
    const hit = await get(`/assess/testing?topic=delivery&q=${encodeURIComponent(deliveryTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=delivery&q=zzz-no-such-record", "teacher");
    check("[SK-0824] Search Test Delivery", hit.text.includes(deliveryTitle) && !miss.text.includes(deliveryTitle));
  }
  {
    const page = await detail("delivery", delivery.id);
    const form = findForm(page.text, ["mode"], "Apply");
    const res = await post(`/assess/testing?topic=delivery&record=${delivery.id}`, "teacher", form, { mode: "pin" });
    const after = await one("SELECT * FROM records WHERE id = $1", delivery.id);
    check("[SK-0825] Organize Test Delivery", metaOf(after).pinned === true && after.status === "active", String(res.status));
  }
  check("[SK-0826] Share Test Delivery", await shareRecord("delivery", delivery));
  {
    const result = await reviewRecord("delivery", delivery);
    check("[SK-0828] Review Test Delivery", result.ok, String(result.status));
  }
  {
    const page = await detail("delivery", delivery.id);
    check("[SK-0829] History Test Delivery", (await auditCount(delivery)) >= 3 && page.text.includes("assess.delivery"), "");
  }

  /* ------------------------------- practice ------------------------------- */
  const practiceTitle = `${marker} Practice`;
  const practice = await createRecord("practice", "assess_practice", practiceTitle, {
    class_id: "c-bio", subject: "Biology", difficulty: "mixed", attempts_allowed: "3", notes: "Low-stakes practice for the cell unit.",
  });
  check("[SK-0831] Create Practice Tests", metaOf(practice).difficulty === "mixed" && metaOf(practice).attempts_allowed === 3, "");
  {
    const page = await detail("practice", practice.id);
    const form = findByRecord(page.text, practice.id, "Save changes");
    const res = await post(`/assess/testing?topic=practice&record=${practice.id}`, "teacher", form, { title: `${practiceTitle} v2` });
    const after = await one("SELECT * FROM records WHERE id = $1", practice.id);
    check("[SK-0832] Edit Practice Tests", after?.title === `${practiceTitle} v2`, String(res.status));
  }
  {
    const page = await detail("practice", practice.id);
    check("[SK-0833] View Practice Tests", page.status === 200 && page.text.includes(`${practiceTitle} v2`) && page.text.includes("Attempts allowed"), String(page.status));
  }
  {
    const hit = await get(`/assess/testing?topic=practice&q=${encodeURIComponent(practiceTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=practice&q=zzz-no-such-record", "teacher");
    check("[SK-0834] Search Practice Tests", hit.text.includes(`${practiceTitle} v2`) && !miss.text.includes(`${practiceTitle} v2`));
  }
  {
    const page = await detail("practice", practice.id);
    const form = findForm(page.text, ["mode"], "Apply");
    await post(`/assess/testing?topic=practice&record=${practice.id}`, "teacher", form, { mode: "pin" });
    const after = await one("SELECT * FROM records WHERE id = $1", practice.id);
    check("[SK-0835] Organize Practice Tests", metaOf(after).pinned === true);
  }
  check("[SK-0836] Share Practice Tests", await shareRecord("practice", practice));
  {
    const result = await notifyRecord("practice", practice);
    check("[SK-0837] Notify Practice Tests", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("practice", practice);
    check("[SK-0838] Review Practice Tests", result.ok, String(result.status));
  }
  {
    const page = await detail("practice", practice.id);
    check("[SK-0839] History Practice Tests", (await auditCount(practice)) >= 4 && page.text.includes("assess.practice"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=practice`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0840] Report Practice Tests", res.status === 200 && csvHas(await res.text(), `${practiceTitle} v2`), String(res.status));
  }

  /* ------------------------------ diagnostics ------------------------------ */
  const diagnosticTitle = `${marker} Diagnostic`;
  const diagnostic = await createRecord("diagnostic", "assess_diagnostic", diagnosticTitle, {
    class_id: "c-bio", skill_area: "Cell transport", grade_band: "9-10", notes: "Start-of-unit diagnostic.",
  });
  check("[SK-0841] Create Diagnostic Assessments", metaOf(diagnostic).skill_area === "Cell transport" && metaOf(diagnostic).class_id === "c-bio", "");
  {
    const hit = await get(`/assess/testing?topic=diagnostic&q=${encodeURIComponent(diagnosticTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=diagnostic&q=zzz-no-such-record", "teacher");
    check("[SK-0844] Search Diagnostic Assessments", hit.text.includes(diagnosticTitle) && !miss.text.includes(diagnosticTitle));
  }
  {
    const page = await detail("diagnostic", diagnostic.id);
    const form = findForm(page.text, ["mode"], "Apply");
    await post(`/assess/testing?topic=diagnostic&record=${diagnostic.id}`, "teacher", form, { mode: "favorite" });
    const after = await one("SELECT * FROM records WHERE id = $1", diagnostic.id);
    check("[SK-0845] Organize Diagnostic Assessments", metaOf(after).favorite === true);
  }
  check("[SK-0846] Share Diagnostic Assessments", await shareRecord("diagnostic", diagnostic));
  {
    const result = await notifyRecord("diagnostic", diagnostic);
    check("[SK-0847] Notify Diagnostic Assessments", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("diagnostic", diagnostic);
    check("[SK-0848] Review Diagnostic Assessments", result.ok, String(result.status));
  }
  {
    const page = await detail("diagnostic", diagnostic.id);
    check("[SK-0849] History Diagnostic Assessments", (await auditCount(diagnostic)) >= 4 && page.text.includes("assess.diagnostic"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=diagnostic`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0850] Report Diagnostic Assessments", res.status === 200 && csvHas(await res.text(), diagnosticTitle), String(res.status));
  }

  /* ----------------------------- accommodations ----------------------------- */
  const accommodationTitle = `${marker} Accommodation`;
  const accommodation = await createRecord("accommodation", "assess_accommodation", accommodationTitle, {
    class_id: "c-bio", student_name: "Nora Student", accommodation_type: "extra_time", minutes: "15", notes: "Extra time for the unit test.",
  });
  {
    const page = await detail("accommodation", accommodation.id);
    const form = findByRecord(page.text, accommodation.id, "Save changes");
    const res = await post(`/assess/testing?topic=accommodation&record=${accommodation.id}`, "teacher", form, { title: `${accommodationTitle} v2` });
    const after = await one("SELECT * FROM records WHERE id = $1", accommodation.id);
    check("[SK-0862] Edit Accommodations", after?.title === `${accommodationTitle} v2` && metaOf(after).minutes === 15, String(res.status));
  }
  {
    const hit = await get(`/assess/testing?topic=accommodation&q=${encodeURIComponent(accommodationTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=accommodation&q=zzz-no-such-record", "teacher");
    check("[SK-0864] Search Accommodations", hit.text.includes(`${accommodationTitle} v2`) && !miss.text.includes(`${accommodationTitle} v2`));
  }
  {
    const page = await detail("accommodation", accommodation.id);
    const form = findForm(page.text, ["mode"], "Apply");
    await post(`/assess/testing?topic=accommodation&record=${accommodation.id}`, "teacher", form, { mode: "pin" });
    const after = await one("SELECT * FROM records WHERE id = $1", accommodation.id);
    check("[SK-0865] Organize Accommodations", metaOf(after).pinned === true);
  }
  check("[SK-0866] Share Accommodations", await shareRecord("accommodation", accommodation));
  {
    const result = await notifyRecord("accommodation", accommodation);
    check("[SK-0867] Notify Accommodations", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("accommodation", accommodation);
    check("[SK-0868] Review Accommodations", result.ok, String(result.status));
  }
  {
    const page = await detail("accommodation", accommodation.id);
    check("[SK-0869] History Accommodations", (await auditCount(accommodation)) >= 4 && page.text.includes("assess.accommodation"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=accommodation`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0870] Report Accommodations", res.status === 200 && csvHas(await res.text(), `${accommodationTitle} v2`), String(res.status));
  }

  /* ------------------------------- security ------------------------------- */
  const securityTitle = `${marker} Security`;
  const security = await createRecord("security", "assess_security", securityTitle, {
    class_id: "c-bio", risk_level: "medium", control: "locked_browser", incident_date: "2026-12-15", notes: "Locked browser during the exam.",
  });
  {
    const hit = await get(`/assess/testing?topic=security&q=${encodeURIComponent(securityTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=security&q=zzz-no-such-record", "teacher");
    check("[SK-0874] Search Assessment Security", hit.text.includes(securityTitle) && !miss.text.includes(securityTitle));
  }
  {
    const page = await detail("security", security.id);
    const form = findForm(page.text, ["mode"], "Apply");
    await post(`/assess/testing?topic=security&record=${security.id}`, "teacher", form, { mode: "pin" });
    const after = await one("SELECT * FROM records WHERE id = $1", security.id);
    check("[SK-0875] Organize Assessment Security", metaOf(after).pinned === true);
  }
  check("[SK-0876] Share Assessment Security", await shareRecord("security", security));
  {
    const result = await notifyRecord("security", security);
    check("[SK-0877] Notify Assessment Security", result.ok, String(result.status));
  }
  {
    const result = await reviewRecord("security", security);
    check("[SK-0878] Review Assessment Security", result.ok, String(result.status));
  }
  {
    const page = await detail("security", security.id);
    check("[SK-0879] History Assessment Security", (await auditCount(security)) >= 4 && page.text.includes("assess.security"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=security`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0880] Report Assessment Security", res.status === 200 && csvHas(await res.text(), securityTitle), String(res.status));
  }

  /* -------------------------------- results -------------------------------- */
  const resultsTitle = `${marker} Results`;
  const results = await createRecord("results", "assess_results_review", resultsTitle, {
    class_id: "c-bio", assessment: "Unit 3 test", cohort: "10A", average: "82", notes: "Review item 7 with the class.",
  });
  {
    const hit = await get(`/assess/testing?topic=results&q=${encodeURIComponent(resultsTitle)}`, "teacher");
    const miss = await get("/assess/testing?topic=results&q=zzz-no-such-record", "teacher");
    check("[SK-0884] Search Results Review", hit.text.includes(resultsTitle) && !miss.text.includes(resultsTitle));
  }
  {
    const page = await detail("results", results.id);
    const form = findForm(page.text, ["mode"], "Apply");
    await post(`/assess/testing?topic=results&record=${results.id}`, "teacher", form, { mode: "pin" });
    const after = await one("SELECT * FROM records WHERE id = $1", results.id);
    check("[SK-0885] Organize Results Review", metaOf(after).pinned === true);
  }
  check("[SK-0886] Share Results Review", await shareRecord("results", results));
  {
    const result = await reviewRecord("results", results);
    check("[SK-0888] Review Results Review", result.ok, String(result.status));
  }
  {
    const page = await detail("results", results.id);
    check("[SK-0889] History Results Review", (await auditCount(results)) >= 3 && page.text.includes("assess.results"), "");
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=results`, { headers: { Cookie: cookie("teacher") } });
    check("[SK-0890] Report Results Review", res.status === 200 && csvHas(await res.text(), resultsTitle), String(res.status));
  }

  /* ------------------------------- denials ------------------------------- */
  {
    const page = await get("/assess/testing?topic=authoring", "student");
    check("student cannot open the assessment workspace", page.status === 307 && page.location === "/assess", `${page.status} ${page.location}`);
  }
  {
    const page = await get("/assess/testing?topic=authoring", "");
    check("signed-out visitor is redirected", page.status === 307 && String(page.location || "").includes("/sign-in"), `${page.status} ${page.location}`);
  }
  {
    const page = await get(`/assess/testing?topic=authoring&record=${authoring.id}`, "other");
    check("another school cannot read the record", page.status === 200 && !page.text.includes(authoringTitle), `${page.status}`);
  }
  {
    const res = await fetch(`${BASE}/api/assess/wave13/export?topic=authoring`, { headers: { Cookie: cookie("other") } });
    const body = res.status === 200 ? await res.text() : "";
    check("another school cannot export this school's records", res.status === 403 || (res.status === 200 && !csvHas(body, authoringTitle)), `${res.status}`);
  }
  {
    const adminPage = await detail("authoring", authoring.id, "admin");
    const reviewForm = findForm(adminPage.text, ["decision", "note"], "Save review");
    await post(`/assess/testing?topic=authoring&record=${authoring.id}`, "teacher3", reviewForm, { decision: "needs_work", note: "forged" });
    const after = await one("SELECT * FROM records WHERE id = $1", authoring.id);
    check("teacher cannot change a review decision", metaOf(after).review?.status === "approved" && metaOf(after).review?.by === "u-admin");
  }
  {
    const page = await detail("authoring", authoring.id);
    const editForm = findByRecord(page.text, authoring.id, "Save changes");
    await post(`/assess/testing?topic=authoring&record=${authoring.id}`, "other", editForm, { title: "forged cross-school edit" });
    const after = await one("SELECT * FROM records WHERE id = $1", authoring.id);
    check("another school cannot edit the record", after?.title === authoringTitle);
  }
} catch (error) {
  failed++;
  console.error("SUITE ERROR:", error instanceof Error ? error.message : error);
} finally {
  try {
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [created]);
    await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [prefix]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [created]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("cleanup failed:", error instanceof Error ? error.message : error);
  }
  await pool.end();
  console.log(`Assessments wave 13 suite: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
}
