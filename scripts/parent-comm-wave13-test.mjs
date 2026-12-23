/**
 * Parent communication wave 13 audit. Real forms, real records, role and
 * school checks. Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/parent-comm-wave13-test.mjs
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
const suffix = Math.random().toString(36).slice(2, 8);
const marker = `PC13 ${suffix}`;
const email = `pc13-${suffix}@example.test`;
const email2 = `pc13-${suffix}-edited@example.test`;
const PAGE = "/connect/families/communication";
const tokens = {
  teacher: `pc13-teacher-${suffix}`, teacher3: `pc13-teacher3-${suffix}`, admin: `pc13-admin-${suffix}`,
  student: `pc13-student-${suffix}`, parent: `pc13-parent-${suffix}`, other: `pc13-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name && !name.startsWith("$ACTION")) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && inputs[name] === undefined) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, fields = [], label = "") {
  return parseForms(html).find((form) =>
    fields.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!label || form.html.includes(label))
  );
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: role ? { Cookie: cookie(role) } : {}, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) {
    if (Array.isArray(value)) value.forEach((item) => fd.append(key, String(item)));
    else fd.append(key, String(value));
  }
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
const one = async (sql, ...params) => (await pool.query(sql, params)).rows[0];
const all = async (sql, ...params) => (await pool.query(sql, params)).rows;
const meta = (row) => { try { return JSON.parse(row?.meta || "{}"); } catch { return {}; } };

const createdIds = [];
let parentId = "";
let parentAccountRecord = "";
let messageId = "";
let announcementId = "";
const started = new Date().toISOString();

try {
  const teacher = await one("SELECT id, school_id, name FROM users WHERE id = 'u-teacher'");
  const teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  const admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin' AND role IN ('admin','principal')");
  const student = await one("SELECT id, school_id, name FROM users WHERE id = 'u-student'");
  const parent = await one("SELECT id, school_id FROM users WHERE id = 'u-parent'");
  const other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  if (!teacher || !teacher3 || !admin || !student || !parent || !other) throw new Error("Family fixtures are missing.");
  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.admin, admin.id],
    [tokens.student, student.id], [tokens.parent, parent.id], [tokens.other, other.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  const link = await one(
    "SELECT pl.id FROM parent_links pl JOIN users p ON p.id = pl.parent_id WHERE pl.parent_id = 'u-parent' AND pl.student_id = 'u-student' AND pl.status = 'verified'"
  );
  if (!link) throw new Error("Verified family link fixture is missing.");

  /* ------------------------------ Parent accounts ------------------------------ */
  const adminHome = await get(`${PAGE}?tab=parent_account`, "admin");
  check("administrator opens the family communication workspace", adminHome.status === 200 && adminHome.text.includes("Family communication workspace"), String(adminHome.status));
  const parentForm = findForm(adminHome.text, ["name", "email", "student_id"], "Create parent account");
  check("parent account form has real fields", !!parentForm);
  await post(`${PAGE}?tab=parent_account`, "admin", parentForm, {
    name: `${marker} Guardian`, email, student_id: "u-student", notes: `${marker} notes`,
  });
  const parentRow = await one("SELECT id, name, email, role, status, school_id FROM users WHERE lower(email) = $1", email);
  parentId = parentRow?.id || "";
  const account = parentRow ? await one("SELECT * FROM records WHERE app = 'family_parent_account' AND meta::jsonb->>'parent_user_id' = $1", parentRow.id) : null;
  parentAccountRecord = account?.id || "";
  if (account) createdIds.push(account.id);
  check("[SK-0501] Create Parent Accounts", parentRow?.role === "parent" && parentRow?.status === "pending" && parentRow.school_id === teacher.school_id && !!account);

  let detail = await get(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin");
  check("[SK-0509] History Parent Accounts", detail.text.includes("family_parent_account.create"), "no audit entry");
  const editForm = findForm(detail.text, ["record_id", "name", "email"], "Save parent account");
  await post(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin", editForm, {
    name: `${marker} Guardian Edited`, email: email2, notes: `${marker} edited notes`,
  });
  const parentEdited = await one("SELECT name, email FROM users WHERE id = $1", parentId);
  const accountEdited = await one("SELECT title, subtitle FROM records WHERE id = $1", parentAccountRecord);
  check("[SK-0502] Edit Parent Accounts", parentEdited?.email === email2 && parentEdited.name.includes("Edited") && accountEdited?.title.includes("Edited"));

  detail = await get(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin");
  const organizeForm = findForm(detail.text, ["record_id", "labels", "op"], "Organise");
  await post(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin", organizeForm, { labels: "priority, new family" });
  let accountRow = await one("SELECT * FROM records WHERE id = $1", parentAccountRecord);
  check("[SK-0505] Organize Parent Accounts", meta(accountRow).pinned === true && (meta(accountRow).labels || []).includes("priority"));

  detail = await get(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin");
  const shareForm = findForm(detail.text, ["record_id", "target_user_id", "op"], "Share");
  await post(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin", shareForm, { target_user_id: teacher3.id });
  accountRow = await one("SELECT * FROM records WHERE id = $1", parentAccountRecord);
  const shareNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = 'Shared parent account' AND body LIKE $2", teacher3.id, `%${marker}%`);
  check("[SK-0506] Share Parent Accounts", (meta(accountRow).shared_with || []).includes(teacher3.id) && !!shareNote);

  detail = await get(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin");
  const notifyForm = findForm(detail.text, ["record_id", "op"], "Notify parent");
  await post(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin", notifyForm);
  accountRow = await one("SELECT * FROM records WHERE id = $1", parentAccountRecord);
  const parentNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = 'Your Schoolink parent account'", parentId);
  check("[SK-0507] Notify Parent Accounts", !!meta(accountRow).notified_at && !!parentNotice);

  detail = await get(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin");
  const reviewForm = findForm(detail.text, ["record_id", "decision", "op"], "Review");
  await post(`${PAGE}?tab=parent_account&record=${parentAccountRecord}`, "admin", reviewForm, { decision: "approved", review_note: `${marker} approved` });
  accountRow = await one("SELECT * FROM records WHERE id = $1", parentAccountRecord);
  check("[SK-0508] Review Parent Accounts", meta(accountRow).review?.status === "approved" && accountRow.status === "confirmed");

  /* ------------------------------ Verified family links ------------------------------ */
  const linkSearch = await get(`${PAGE}?tab=family_link&q=${encodeURIComponent("Elena")}`, "admin");
  const linkMiss = await get(`${PAGE}?tab=family_link&q=zzznomatch`, "admin");
  check("[SK-0514] Search Verified Family Links", linkSearch.text.includes(link.id) && !linkMiss.text.includes("Elena Chen"), `${linkSearch.status}`);
  const linkDetail = await get(`${PAGE}?tab=family_link&record=${link.id}`, "admin");
  check("verified link detail renders guardian and student", linkDetail.status === 200 && linkDetail.text.includes("Elena Chen") && linkDetail.text.includes("Ava Chen") && linkDetail.text.includes("verified guardian"));
  const linkOrg = findForm(linkDetail.text, ["link_id", "labels"], "Organise");
  await post(`${PAGE}?tab=family_link&record=${link.id}`, "admin", linkOrg, { labels: "verified, priority" });
  const linkMetaRow = await one("SELECT * FROM records WHERE app = 'family_link_meta' AND title = $1 AND school_id = $2", link.id, teacher.school_id);
  if (linkMetaRow) createdIds.push(linkMetaRow.id);
  check("[SK-0515] Organize Verified Family Links", meta(linkMetaRow).pinned === true && (meta(linkMetaRow).labels || []).includes("verified"));
  const linkShare = findForm((await get(`${PAGE}?tab=family_link&record=${link.id}`, "admin")).text, ["link_id", "target_user_id"], "Share");
  await post(`${PAGE}?tab=family_link&record=${link.id}`, "admin", linkShare, { target_user_id: teacher3.id });
  const linkMetaAfter = await one("SELECT * FROM records WHERE app = 'family_link_meta' AND title = $1", link.id);
  const linkNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = 'Shared verified family link'", teacher3.id);
  check("[SK-0516] Share Verified Family Links", (meta(linkMetaAfter).shared_with || []).includes(teacher3.id) && !!linkNotice);

  /* ------------------------------ Teacher communication ------------------------------ */
  const teacherHome = await get(`${PAGE}?tab=teacher_message`, "teacher");
  const msgForm = findForm(teacherHome.text, ["student_id", "title", "body"], "Save teacher message");
  check("teacher sees the teacher message form", !!msgForm && !teacherHome.text.includes("Create parent account"));
  await post(`${PAGE}?tab=teacher_message`, "teacher", msgForm, {
    student_id: "u-student", title: `${marker} Science update`, body: `${marker} Your child finished the lab safely.`, send_now: "on",
  });
  const message = await one("SELECT * FROM records WHERE app = 'family_teacher_message' AND title = $1", `${marker} Science update`);
  messageId = message?.id || "";
  if (message) createdIds.push(message.id);
  const guardianNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2", parent.id, `${marker} Science update`);
  check("[SK-0521] Create Teacher Communication", message?.status === "sent" && !!guardianNote && meta(message).notified_count >= 1);

  const msgDetail = await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher");
  check("[SK-0523] View Teacher Communication", msgDetail.status === 200 && msgDetail.text.includes("finished the lab safely") && msgDetail.text.includes("Science update"));
  const msgOrg = findForm(msgDetail.text, ["record_id", "labels", "op"], "Organise");
  await post(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher", msgOrg, { labels: "science, update" });
  let msgRow = await one("SELECT * FROM records WHERE id = $1", messageId);
  check("[SK-0525] Organize Teacher Communication", meta(msgRow).pinned === true && (meta(msgRow).labels || []).includes("science"));
  const msgShare = findForm((await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher")).text, ["record_id", "target_user_id", "op"], "Share");
  await post(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher", msgShare, { target_user_id: teacher3.id });
  msgRow = await one("SELECT * FROM records WHERE id = $1", messageId);
  check("[SK-0526] Share Teacher Communication", (meta(msgRow).shared_with || []).includes(teacher3.id));
  const msgNotify = findForm((await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher")).text, ["record_id", "op"], "Notify guardian");
  await post(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher", msgNotify);
  msgRow = await one("SELECT * FROM records WHERE id = $1", messageId);
  check("[SK-0527] Notify Teacher Communication", !!meta(msgRow).notified_at && Number(meta(msgRow).notified_count || 0) >= 1);
  const msgReview = findForm((await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "admin")).text, ["record_id", "decision", "op"], "Review");
  await post(`${PAGE}?tab=teacher_message&record=${messageId}`, "admin", msgReview, { decision: "approved", review_note: `${marker} checked` });
  msgRow = await one("SELECT * FROM records WHERE id = $1", messageId);
  check("[SK-0528] Review Teacher Communication", meta(msgRow).review?.status === "approved");
  check("[SK-0529] History Teacher Communication", (await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "teacher")).text.includes("family_teacher_message.create"));

  /* ------------------------------ School announcements ------------------------------ */
  announcementId = `t_pc13_${suffix}`;
  await pool.query(
    "INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES ($1,$2,$3,'announcement',NULL,$4,now())",
    [announcementId, teacher.school_id, `${marker} School notice`, admin.id]
  );
  await pool.query(
    "INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES ($1,$2,$3,$4,now())",
    [`m_pc13_${suffix}`, announcementId, admin.id, `${marker} Original notice body`]
  );
  createdIds.push(announcementId);
  const annHome = await get(`${PAGE}?tab=announcement`, "admin");
  check("administrator sees school announcements", annHome.status === 200 && annHome.text.includes(`${marker} School notice`));
  const annDetail = await get(`${PAGE}?tab=announcement&record=${announcementId}`, "admin");
  const annEdit = findForm(annDetail.text, ["record_id", "title", "body"], "Save announcement");
  check("announcement edit form exists", !!annEdit);
  await post(`${PAGE}?tab=announcement&record=${announcementId}`, "admin", annEdit, { title: `${marker} School notice edited`, body: `${marker} Edited notice body` });
  const threadRow = await one("SELECT subject FROM threads WHERE id = $1", announcementId);
  const latestMsg = await one("SELECT body FROM messages WHERE thread_id = $1 ORDER BY created_at DESC LIMIT 1", announcementId);
  check("[SK-0532] Edit School Announcements", threadRow?.subject.includes("edited") && latestMsg?.body.includes("Edited notice body"));
  const annSearch = await get(`${PAGE}?tab=announcement&q=${encodeURIComponent("notice edited")}`, "admin");
  const annMiss = await get(`${PAGE}?tab=announcement&q=zzznomatch`, "admin");
  check("[SK-0534] Search School Announcements", annSearch.text.includes(announcementId) && !annMiss.text.includes(announcementId));
  const annOrg = findForm((await get(`${PAGE}?tab=announcement&record=${announcementId}`, "admin")).text, ["record_id", "labels", "op"], "Organise");
  await post(`${PAGE}?tab=announcement&record=${announcementId}`, "admin", annOrg, { labels: "notice, pinned" });
  const annMetaRow = await one("SELECT * FROM records WHERE app = 'family_announcement_meta' AND title = $1", announcementId);
  if (annMetaRow) createdIds.push(annMetaRow.id);
  check("[SK-0535] Organize School Announcements", meta(annMetaRow).pinned === true && (meta(annMetaRow).labels || []).includes("notice"));
  const annShare = findForm((await get(`${PAGE}?tab=announcement&record=${announcementId}`, "admin")).text, ["record_id", "target_user_id", "op"], "Share");
  await post(`${PAGE}?tab=announcement&record=${announcementId}`, "admin", annShare, { target_user_id: teacher3.id });
  const annMetaAfter = await one("SELECT * FROM records WHERE app = 'family_announcement_meta' AND title = $1", announcementId);
  check("[SK-0536] Share School Announcements", (meta(annMetaAfter).shared_with || []).includes(teacher3.id));
  check("[SK-0539] History School Announcements", (await get(`${PAGE}?tab=announcement&record=${announcementId}`, "admin")).text.includes("announcement.edit"));
  const annCsv = await fetch(`${BASE}/api/connect/families/communication/export?tab=announcement`, { headers: { Cookie: cookie("admin") } });
  const annCsvText = await annCsv.text();
  check("[SK-0540] Report School Announcements", annCsv.status === 200 && /text\/csv/.test(annCsv.headers.get("content-type") || "") && annCsvText.includes("School notice edited"));
  const annTeacherCsv = await fetch(`${BASE}/api/connect/families/communication/export?tab=announcement`, { headers: { Cookie: cookie("teacher") } });
  check("teacher cannot export the announcement report", annTeacherCsv.status === 403, String(annTeacherCsv.status));

  /* ------------------------------ Translation and accessibility ------------------------------ */
  const trHome = await get(`${PAGE}?tab=translation_review`, "teacher");
  const trForm = findForm(trHome.text, ["title", "language", "source_text"], "Save review record");
  await post(`${PAGE}?tab=translation_review`, "teacher", trForm, {
    title: `${marker} Family letter`, language: "Spanish", source_text: "Please sign the form.", translated_text: "Firme el formulario.",
  });
  const trRow = await one("SELECT * FROM records WHERE app = 'family_translation_review' AND title = $1", `${marker} Family letter`);
  if (trRow) createdIds.push(trRow.id);
  const trReview = findForm((await get(`${PAGE}?tab=translation_review&record=${trRow?.id || ""}`, "admin")).text, ["record_id", "decision"], "Review translation");
  await post(`${PAGE}?tab=translation_review&record=${trRow?.id || ""}`, "admin", trReview, { decision: "approved", review_note: `${marker} checked by hand` });
  const trAfter = await one("SELECT status, meta FROM records WHERE id = $1", trRow?.id || "");
  check("[SK-0558] Review Translation And Accessibility", meta(trAfter).review?.status === "approved" && trAfter?.status === "approved");
  check("[SK-0559] History Translation And Accessibility", (await get(`${PAGE}?tab=translation_review&record=${trRow?.id || ""}`, "teacher")).text.includes("family_translation_review.review"));

  /* ------------------------------ Conference coordination ------------------------------ */
  const confId = `conf_pc13_${suffix}`;
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,$2,'conference_slot',$3,$4,'Room 4','', 'open','class',$5,now(),now())`,
    [confId, teacher.school_id, teacher.id, `${marker} Family conference`, JSON.stringify({ starts_at: "2027-01-15", class_id: "c-bio" })]
  );
  createdIds.push(confId);
  const confDetail = await get(`${PAGE}?tab=conference&record=${confId}`, "teacher");
  const confEdit = findForm(confDetail.text, ["record_id", "title", "location", "status"], "Save conference slot");
  check("conference edit form exists", !!confEdit);
  await post(`${PAGE}?tab=conference&record=${confId}`, "teacher", confEdit, {
    title: `${marker} Family conference moved`, location: "Room 9", status: "closed", starts_at: "2027-01-16", body: `${marker} bring reports`,
  });
  const confAfter = await one("SELECT * FROM records WHERE id = $1", confId);
  check("[SK-0562] Edit Conference Coordination", confAfter?.title.includes("moved") && confAfter.status === "closed" && meta(confAfter).location === "Room 9");
  const confSearch = await get(`${PAGE}?tab=conference&q=${encodeURIComponent("moved")}`, "teacher");
  const confMiss = await get(`${PAGE}?tab=conference&q=zzznomatch`, "teacher");
  check("[SK-0564] Search Conference Coordination", confSearch.text.includes(confId) && !confMiss.text.includes(confId));
  const confOrg = findForm((await get(`${PAGE}?tab=conference&record=${confId}`, "teacher")).text, ["record_id", "labels", "op"], "Organise");
  await post(`${PAGE}?tab=conference&record=${confId}`, "teacher", confOrg, { labels: "family, reschedule" });
  const confPinned = await one("SELECT * FROM records WHERE id = $1", confId);
  check("[SK-0565] Organize Conference Coordination", meta(confPinned).pinned === true && (meta(confPinned).labels || []).includes("family"));
  const confShare = findForm((await get(`${PAGE}?tab=conference&record=${confId}`, "teacher")).text, ["record_id", "target_user_id", "op"], "Share");
  await post(`${PAGE}?tab=conference&record=${confId}`, "teacher", confShare, { target_user_id: teacher3.id });
  const confShared = await one("SELECT * FROM records WHERE id = $1", confId);
  check("[SK-0566] Share Conference Coordination", (meta(confShared).shared_with || []).includes(teacher3.id));
  const confReview = findForm((await get(`${PAGE}?tab=conference&record=${confId}`, "admin")).text, ["record_id", "decision", "op"], "Review");
  await post(`${PAGE}?tab=conference&record=${confId}`, "admin", confReview, { decision: "approved", review_note: `${marker} ok` });
  const confReviewed = await one("SELECT * FROM records WHERE id = $1", confId);
  check("[SK-0568] Review Conference Coordination", meta(confReviewed).review?.status === "approved");
  check("[SK-0569] History Conference Coordination", (await get(`${PAGE}?tab=conference&record=${confId}`, "teacher")).text.includes("conference.edit"));
  const confCsv = await fetch(`${BASE}/api/connect/families/communication/export?tab=conference`, { headers: { Cookie: cookie("teacher") } });
  const confCsvText = await confCsv.text();
  check("[SK-0570] Report Conference Coordination", confCsv.status === 200 && confCsvText.includes("Family conference moved"));

  /* ------------------------------ Denials ------------------------------ */
  const studentPage = await get(PAGE, "student");
  check("student is redirected away from family communication", [302, 303, 307].includes(studentPage.status) && (studentPage.location || "").includes("/connect/families"), `${studentPage.status} ${studentPage.location}`);
  const parentPage = await get(PAGE, "parent");
  check("guardian cannot open the staff workspace", [302, 303, 307].includes(parentPage.status), `${parentPage.status}`);
  const foreign = await get(`${PAGE}?tab=teacher_message&record=${messageId}`, "other");
  check("another school cannot read this message", foreign.status === 200 && !foreign.text.includes("finished the lab safely"), String(foreign.status));
  const foreignCsv = await fetch(`${BASE}/api/connect/families/communication/export?tab=teacher_message`, { headers: { Cookie: cookie("other") } });
  const foreignCsvText = await foreignCsv.text();
  check("another school export contains none of this school's records", foreignCsv.status === 200 && !foreignCsvText.includes(marker));
  const teacherAnn = await get(`${PAGE}?tab=announcement`, "teacher");
  check("teacher announcement tab is not offered", teacherAnn.status === 200 && !teacherAnn.text.includes("School announcements"), `${teacherAnn.status}`);
  const teacherNoCreate = await get(`${PAGE}?tab=parent_account`, "teacher");
  check("teacher cannot see the parent account form", teacherNoCreate.status === 200 && !teacherNoCreate.text.includes("Create parent account"));

  console.log(`\nParent communication wave 13: ${passed} passed, ${failed} failed.`);
} catch (error) {
  failed++;
  console.error("Suite crashed:", error);
  console.log(`\nParent communication wave 13: ${passed} passed, ${failed} failed.`);
} finally {
  try {
    if (parentId) {
      await pool.query("DELETE FROM parent_links WHERE parent_id = $1", [parentId]);
      await pool.query("DELETE FROM sessions WHERE user_id = $1", [parentId]);
      await pool.query("DELETE FROM users WHERE id = $1", [parentId]);
    }
    if (createdIds.length) {
      await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]);
      await pool.query("DELETE FROM messages WHERE thread_id = ANY($1)", [createdIds]);
      await pool.query("DELETE FROM threads WHERE id = ANY($1)", [createdIds]);
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]);
    }
    await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1 OR meta::text LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM threads WHERE subject LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM notifications WHERE body LIKE $1 OR title LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
    await pool.query("DELETE FROM audit_logs WHERE action LIKE 'family_%' AND created_at >= $1 AND target LIKE 'fh_%'", [started]);
    await pool.query("DELETE FROM audit_logs WHERE action LIKE 'conference.%' AND created_at >= $1 AND target = $2", [started, `conf_pc13_${suffix}`]);
  } catch (cleanup) {
    console.error("Cleanup error:", cleanup.message);
  }
  await pool.end();
}
