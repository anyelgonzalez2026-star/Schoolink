/**
 * Notifications wave-11 audit: categories, channels, push/email setup, reminders,
 * preference profiles, alerts, action templates, sharing and monitoring.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/notifications-wave11-test.mjs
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
const marker = `W11 ${suffix}`;
const tokens = {
  teacher: `w11-teacher-${suffix}`,
  teacher3: `w11-teacher3-${suffix}`,
  teacher2: `w11-teacher2-${suffix}`,
  student: `w11-student-${suffix}`,
  admin: `w11-admin-${suffix}`,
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
function itemForm(html, kind, id, contains) {
  return parseForms(html).find((form) => form.inputs.kind === kind && form.inputs.item_id === id && form.html.includes(contains));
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
async function all(sql, ...params) {
  return (await pool.query(sql, params)).rows;
}
async function report(kind, role) {
  const res = await fetch(`${BASE}/api/notifications/library/export?kind=${kind}`, { headers: headers(role), redirect: "manual" });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}
const futureLocal = () => new Date(Date.now() + 3600000).toISOString().slice(0, 16);
const createdIds = [];
const createdSessions = Object.values(tokens);

let teacher, teacher3, teacher2, student, admin;

async function createItem(role, tab, kind, fields, button) {
  const page = await get(`/notifications?tab=${tab}`, role);
  const form = parseForms(page.text).find((f) => f.inputs.kind === kind && !f.inputs.item_id && f.html.includes(button));
  const res = await post(`/notifications?tab=${tab}`, role, form, fields);
  return { res, page };
}

try {
  teacher = await one("SELECT * FROM users WHERE id = $1", "u-teacher");
  student = await one("SELECT * FROM users WHERE id = $1", "u-student");
  teacher2 = await one("SELECT * FROM users WHERE id = $1", "u-teacher2");
  admin = await one("SELECT * FROM users WHERE id = $1", "u-admin");
  teacher3 = await one("SELECT * FROM users WHERE id = $1 AND school_id = $2 AND role IN ('teacher','assistant','substitute') AND id <> $3 ORDER BY id LIMIT 1", "u-teacher3", teacher.school_id, teacher.id)
    || await one("SELECT * FROM users WHERE school_id = $1 AND role IN ('teacher','assistant','substitute') AND status = 'active' AND id <> $2 ORDER BY id LIMIT 1", teacher.school_id, teacher.id);
  if (!teacher || !student || !teacher2 || !admin || !teacher3) throw new Error("Wave-11 notification fixtures are missing.");

  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [createdSessions]);
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
  await pool.query(
    `DELETE FROM records WHERE title LIKE $1 OR (meta::jsonb ->> 'item_title') LIKE $1`,
    [`%${marker}%`]
  );
  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.teacher2, teacher2.id],
    [tokens.student, student.id], [tokens.admin, admin.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  const inboxId = `n_w11_${suffix}`;
  await pool.query(
    "INSERT INTO notifications (id,user_id,category,title,body,link,priority,created_at) VALUES ($1,$2,'messages',$3,'Share body','/notifications','normal',now())",
    [inboxId, teacher.id, `${marker} Inbox item`]
  );

  /* ------------------------------ Notification center ------------------------------ */

  const centerPage = await get("/notifications?tab=center", "teacher");
  const shareNotificationForm = findForm(centerPage.text, ["notification_id", "recipient_id"], "Share notification");
  const shareCenterPost = await post("/notifications?tab=center", "teacher", shareNotificationForm, {
    notification_id: inboxId, recipient_id: teacher3.id, note: "Please review this item.",
  });
  const centerShare = await one(
    "SELECT * FROM records WHERE app = 'notification_center_share' AND school_id = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1",
    teacher.school_id, inboxId
  );
  const centerNote = centerShare ? await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Shared notification: ${marker} Inbox item`) : null;
  check("SK-1506 share a notification from the center", [302, 303, 307].includes(shareCenterPost.status) && centerShare?.subtitle === teacher3.id && !!centerNote, `${shareCenterPost.status}`);

  const centerAfter = await get("/notifications?tab=center", "teacher");
  const centerHistoryRow = await one(
    "SELECT * FROM audit_logs WHERE action = 'notification.center.share' AND target = $1 AND actor_id = $2",
    inboxId, teacher.id
  );
  const otherCenter = await get("/notifications?tab=center", "teacher2");
  check(
    "SK-1509 notification sharing history",
    centerAfter.status === 200 && centerAfter.text.includes("Sharing history") && centerAfter.text.includes(`${marker} Inbox item`) && !!centerHistoryRow && !otherCenter.text.includes(`${marker} Inbox item`),
    String(centerAfter.status)
  );

  /* --------------------------------- Categories --------------------------------- */

  const catKey = `w11_cat_${suffix}`;
  const catTitle = `${marker} Category`;
  const catCreate = await createItem("admin", "categories", "category", {
    title: catTitle, subtitle: catKey, body: "Created by the wave-11 audit.", color: "amber", default_priority: "high", roles: "teacher", active: "on",
  }, "Create category");
  const cat = await one("SELECT * FROM records WHERE app = 'notification_category' AND title = $1", catTitle);
  if (cat) createdIds.push(cat.id);
  const catAudit = cat ? await one("SELECT * FROM audit_logs WHERE action = 'notification.category.create' AND target = $1", cat.id) : null;
  check("SK-1511 create a notification category", [302, 303, 307].includes(catCreate.res.status) && !!cat && cat.subtitle === catKey && cat.status === "active" && !!catAudit, `${catCreate.res.status}`);

  const catCountBefore = Number((await one("SELECT COUNT(*)::int AS c FROM records WHERE app = 'notification_category' AND school_id = $1", teacher.school_id)).c);
  const catPageAdmin = await get("/notifications?tab=categories", "admin");
  const catCreateForm = parseForms(catPageAdmin.text).find((f) => f.inputs.kind === "category" && !f.inputs.item_id && f.html.includes("Create category"));
  const catDenied = await post("/notifications?tab=categories", "teacher", catCreateForm, { title: `${marker} Forbidden category`, subtitle: "forbidden_cat", active: "on" });
  const catCountAfter = Number((await one("SELECT COUNT(*)::int AS c FROM records WHERE app = 'notification_category' AND school_id = $1", teacher.school_id)).c);
  check("teacher cannot create a school category", [302, 303, 307].includes(catDenied.status) && (catDenied.location || "").includes("error=") && catCountAfter === catCountBefore, `${catDenied.status} ${catDenied.location || ""}`);

  const catId = cat?.id || "";
  const editCatPage = await get("/notifications?tab=categories", "admin");
  const catEditForm = itemForm(editCatPage.text, "category", catId, "Save changes");
  const catEdit = await post("/notifications?tab=categories", "admin", catEditForm, {
    title: `${catTitle} Renamed`, subtitle: catKey, body: "Updated description for the audit.", color: "green", default_priority: "normal", active: "on",
  });
  const catEdited = catId ? await one("SELECT * FROM records WHERE id = $1", catId) : null;
  const catMeta = catEdited ? JSON.parse(catEdited.meta || "{}") : {};
  check("SK-1512 edit a notification category", [302, 303, 307].includes(catEdit.status) && catEdited?.title === `${catTitle} Renamed` && catEdited?.body === "Updated description for the audit." && catMeta.color === "green" && catMeta.default_priority === "normal", `${catEdit.status}`);

  const catView = await get("/notifications?tab=categories", "admin");
  check("SK-1513 view notification categories", catView.status === 200 && catView.text.includes(`${catTitle} Renamed`) && catView.text.includes(catKey) && catView.text.includes("Updated description for the audit."), String(catView.status));

  const catSearchHit = await get(`/notifications?tab=categories&lq=${encodeURIComponent("Renamed")}`, "admin");
  const catSearchMiss = await get("/notifications?tab=categories&lq=NoSuchCategoryXYZ", "admin");
  check("SK-1514 search notification categories", catSearchHit.text.includes(`${catTitle} Renamed`) && !catSearchMiss.text.includes(`${catTitle} Renamed`));

  const catOrganizePage = await get("/notifications?tab=categories", "admin");
  const pinCat = await post("/notifications?tab=categories", "admin", itemForm(catOrganizePage.text, "category", catId, "Organize"), { op: "pin" });
  const catPinned = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const pinMeta = catPinned ? JSON.parse(catPinned.meta || "{}") : {};
  const pinnedPage = await get("/notifications?tab=categories", "admin");
  const archiveCat = await post("/notifications?tab=categories", "admin", itemForm(pinnedPage.text, "category", catId, "Organize"), { op: "archive" });
  const catArchived = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const archiveMeta = catArchived ? JSON.parse(catArchived.meta || "{}") : {};
  const hiddenPage = await get("/notifications?tab=categories", "admin");
  const catRestoreForm = findForm(hiddenPage.text, ["item_id"], "Restore") ? null : null;
  const restoreCat = await post("/notifications?tab=categories", "admin", catOrganizePage && itemForm(catOrganizePage.text, "category", catId, "Organize"), { op: "restore" });
  const catRestored = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const restoreMeta = catRestored ? JSON.parse(catRestored.meta || "{}") : {};
  check(
    "SK-1515 organize notification categories",
    [302, 303, 307].includes(pinCat.status) && pinMeta.pinned === true && pinnedPage.text.includes("Pinned") &&
    [302, 303, 307].includes(archiveCat.status) && archiveMeta.archived === true && !hiddenPage.text.includes(`${catTitle} Renamed`) &&
    [302, 303, 307].includes(restoreCat.status) && restoreMeta.archived === false,
    `${pinCat.status}/${archiveCat.status}/${restoreCat.status}`
  );

  const shareCatPage = await get("/notifications?tab=categories", "admin");
  const shareCat = await post("/notifications?tab=categories", "admin", itemForm(shareCatPage.text, "category", catId, "Share"), { recipient_id: teacher3.id, note: "Category for your review." });
  const catShared = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const sharedMeta = catShared ? JSON.parse(catShared.meta || "{}") : {};
  const catShareRow = await one("SELECT * FROM records WHERE app = 'notification_share' AND title = $1 AND subtitle = $2", catId, teacher3.id);
  const catShareNote = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Shared: ${catTitle} Renamed`);
  check("SK-1516 share a notification category", [302, 303, 307].includes(shareCat.status) && (sharedMeta.shared_with || []).includes(teacher3.id) && !!catShareRow && !!catShareNote, `${shareCat.status}`);

  const notifyCatPage = await get("/notifications?tab=categories", "admin");
  const notifyCat = await post("/notifications?tab=categories", "admin", itemForm(notifyCatPage.text, "category", catId, "Notify"), { audience: "self", message: "Category updated", class_id: "" });
  const catNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", admin.id, `Notification category: ${catTitle} Renamed`);
  check("SK-1517 notify about a notification category", [302, 303, 307].includes(notifyCat.status) && !!catNotice && catNotice.priority === "high", `${notifyCat.status}`);

  const reviewCatPage = await get("/notifications?tab=categories", "admin");
  const reviewCatForm = itemForm(reviewCatPage.text, "category", catId, "Review");
  const reviewCat = await post("/notifications?tab=categories", "admin", reviewCatForm, { decision: "approved", note: "Approved for staff use." });
  const catReviewed = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const reviewMeta = catReviewed ? JSON.parse(catReviewed.meta || "{}") : {};
  const reviewAudit = catId ? await one("SELECT * FROM audit_logs WHERE action = 'notification.category.review' AND target = $1", catId) : null;
  const teacherReview = await post("/notifications?tab=categories", "teacher", reviewCatForm, { decision: "changes_requested", note: "Should not work" });
  const catAfterTeacher = catId ? await one("SELECT meta FROM records WHERE id = $1", catId) : null;
  const afterTeacherMeta = catAfterTeacher ? JSON.parse(catAfterTeacher.meta || "{}") : {};
  check(
    "SK-1518 review a notification category",
    [302, 303, 307].includes(reviewCat.status) && reviewMeta.review_status === "approved" && reviewMeta.review_note === "Approved for staff use." && !!reviewAudit &&
    [302, 303, 307].includes(teacherReview.status) && afterTeacherMeta.review_status === "approved",
    `${reviewCat.status}/${teacherReview.status}`
  );

  const catHistoryPage = await get("/notifications?tab=categories", "admin");
  check(
    "SK-1519 notification category history",
    catHistoryPage.text.includes("notification.category.create") && catHistoryPage.text.includes("notification.category.update") && catHistoryPage.text.includes("notification.category.review") && catHistoryPage.text.includes("notification.category.share")
  );

  const catReport = await report("category", "admin");
  const catReportTeacher = await report("category", "teacher");
  const catReportStudent = await report("category", "student");
  const catReportOther = await report("category", "teacher2");
  check(
    "SK-1520 notification category report",
    catReport.status === 200 && /private, no-store/i.test(catReport.headers.get("cache-control") || "") && catReport.text.includes(catKey) &&
    catReportTeacher.status === 200 && catReportStudent.status === 403 && !catReportOther.text.includes(catKey),
    `${catReport.status}/${catReportTeacher.status}/${catReportStudent.status}`
  );

  /* ---------------------------------- Channels ---------------------------------- */

  const channelTitle = `${marker} Email channel`;
  const channelCreate = await createItem("admin", "channels", "channel", {
    title: channelTitle, subtitle: "email", body: "Requested sent mail for family notices.",
  }, "Save channel");
  const channel = await one("SELECT * FROM records WHERE app = 'notification_channel' AND title = $1", channelTitle);
  if (channel) createdIds.push(channel.id);
  const channelMeta = channel ? JSON.parse(channel.meta || "{}") : {};
  const channelAudit = channel ? await one("SELECT * FROM audit_logs WHERE action = 'notification.channel.create' AND target = $1", channel.id) : null;
  check(
    "SK-1521 create a delivery channel",
    [302, 303, 307].includes(channelCreate.res.status) && !!channel && channel.subtitle === "email" && channel.status === "not_configured" && channelMeta.provider_status === "not_configured" && !!channelAudit,
    `${channelCreate.res.status}`
  );

  const channelView = await get("/notifications?tab=channels", "admin");
  check("SK-1523 view delivery channels", channelView.status === 200 && channelView.text.includes(channelTitle) && channelView.text.includes("provider not configured"), String(channelView.status));

  const channelId = channel?.id || "";
  const channelEditForm = itemForm(channelView.text, "channel", channelId, "Save changes");
  const channelEdit = await post("/notifications?tab=channels", "admin", channelEditForm, { title: `${channelTitle} edited`, subtitle: "email", body: "Edited channel note." });
  const channelEdited = channelId ? await one("SELECT * FROM records WHERE id = $1", channelId) : null;
  check("SK-1522 edit a delivery channel", [302, 303, 307].includes(channelEdit.status) && channelEdited?.title === `${channelTitle} edited` && channelEdited?.body === "Edited channel note." && channelEdited?.status === "not_configured", `${channelEdit.status}`);

  const channelSearchHit = await get(`/notifications?tab=channels&lq=${encodeURIComponent("edited")}`, "admin");
  const channelSearchMiss = await get("/notifications?tab=channels&lq=NoSuchChannelXYZ", "admin");
  check("SK-1524 search delivery channels", channelSearchHit.text.includes(`${channelTitle} edited`) && !channelSearchMiss.text.includes(`${channelTitle} edited`));

  const chOrganizePage = await get("/notifications?tab=channels", "admin");
  const pinChannel = await post("/notifications?tab=channels", "admin", itemForm(chOrganizePage.text, "channel", channelId, "Organize"), { op: "pin" });
  const channelPinned = channelId ? await one("SELECT meta FROM records WHERE id = $1", channelId) : null;
  const channelPinMeta = channelPinned ? JSON.parse(channelPinned.meta || "{}") : {};
  const chPinnedPage = await get("/notifications?tab=channels", "admin");
  const archiveChannel = await post("/notifications?tab=channels", "admin", itemForm(chPinnedPage.text, "channel", channelId, "Organize"), { op: "archive" });
  const channelArchived = channelId ? await one("SELECT meta FROM records WHERE id = $1", channelId) : null;
  const channelArchiveMeta = channelArchived ? JSON.parse(channelArchived.meta || "{}") : {};
  const channelHidden = await get("/notifications?tab=channels", "admin");
  const restoreChannel = await post("/notifications?tab=channels", "admin", itemForm(chOrganizePage.text, "channel", channelId, "Organize"), { op: "restore" });
  check(
    "SK-1525 organize delivery channels",
    channelPinMeta.pinned === true && chPinnedPage.text.includes("Pinned") && channelArchiveMeta.archived === true && !channelHidden.text.includes(`${channelTitle} edited`) && [302, 303, 307].includes(restoreChannel.status),
    `${pinChannel.status}/${archiveChannel.status}`
  );

  const chSharePage = await get("/notifications?tab=channels", "admin");
  const shareChannel = await post("/notifications?tab=channels", "admin", itemForm(chSharePage.text, "channel", channelId, "Share"), { recipient_id: teacher3.id, note: "Channel review." });
  const channelShared = channelId ? await one("SELECT meta FROM records WHERE id = $1", channelId) : null;
  const channelSharedMeta = channelShared ? JSON.parse(channelShared.meta || "{}") : {};
  const channelShareRow = await one("SELECT * FROM records WHERE app = 'notification_share' AND title = $1 AND subtitle = $2", channelId, teacher3.id);
  check("SK-1526 share a delivery channel", [302, 303, 307].includes(shareChannel.status) && (channelSharedMeta.shared_with || []).includes(teacher3.id) && !!channelShareRow, `${shareChannel.status}`);

  const chNotifyPage = await get("/notifications?tab=channels", "admin");
  const notifyChannel = await post("/notifications?tab=channels", "admin", itemForm(chNotifyPage.text, "channel", channelId, "Notify"), { audience: "self", message: "Channel change" });
  const channelNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", admin.id, `Notification channel: ${channelTitle} edited`);
  check("SK-1527 notify about a delivery channel", [302, 303, 307].includes(notifyChannel.status) && !!channelNotice, `${notifyChannel.status}`);

  const chReviewPage = await get("/notifications?tab=channels", "admin");
  const channelReviewForm = itemForm(chReviewPage.text, "channel", channelId, "Review");
  const reviewChannel = await post("/notifications?tab=channels", "admin", channelReviewForm, { decision: "approved", note: "Channel note reviewed." });
  const channelReviewed = channelId ? await one("SELECT meta FROM records WHERE id = $1", channelId) : null;
  const channelReviewMeta = channelReviewed ? JSON.parse(channelReviewed.meta || "{}") : {};
  const channelDenied = await post("/notifications?tab=channels", "teacher", channelReviewForm, { decision: "approved", note: "No" });
  check(
    "SK-1528 review a delivery channel",
    reviewChannel.status === 303 && channelReviewMeta.review_status === "approved" && channelReviewMeta.review_note === "Channel note reviewed." && [302, 303, 307].includes(channelDenied.status),
    `${reviewChannel.status}`
  );

  const chHistoryPage = await get("/notifications?tab=channels", "admin");
  check("SK-1529 delivery channel history", chHistoryPage.text.includes("notification.channel.create") && chHistoryPage.text.includes("notification.channel.update") && chHistoryPage.text.includes("notification.channel.review"));

  const chReport = await report("channel", "admin");
  const chReportStudent = await report("channel", "student");
  const chReportOther = await report("channel", "teacher2");
  check(
    "SK-1530 delivery channel report",
    chReport.status === 200 && /private, no-store/i.test(chReport.headers.get("cache-control") || "") && chReport.text.includes("email") &&
    chReportStudent.status === 403 && !chReportOther.text.includes(`${channelTitle} edited`),
    `${chReport.status}/${chReportStudent.status}`
  );

  /* ------------------------------------ Push ------------------------------------ */

  const pushTitle = `${marker} Push setup`;
  const pushCreate = await createItem("admin", "channels", "push", {
    title: pushTitle, subtitle: "web-push", environment: "preview", status: "not_configured", body: "Push provider request.",
  }, "Record push setup");
  const pushRow = await one("SELECT * FROM records WHERE app = 'notification_push' AND title = $1", pushTitle);
  if (pushRow) createdIds.push(pushRow.id);
  const pushMeta = pushRow ? JSON.parse(pushRow.meta || "{}") : {};
  const pushAudit = pushRow ? await one("SELECT * FROM audit_logs WHERE action = 'notification.push.create' AND target = $1", pushRow.id) : null;
  check("SK-1531 record push delivery setup", pushCreate.res.status === 303 && !!pushRow && pushRow.status === "not_configured" && pushMeta.provider_status === "not_configured" && !!pushAudit, `${pushCreate.res.status}`);

  const pushView = await get("/notifications?tab=channels", "admin");
  check("SK-1533 view push delivery setup", pushView.text.includes(pushTitle) && pushView.text.includes("No push provider") && pushView.text.includes("provider not configured"));

  const pushId = pushRow?.id || "";
  const pushEdit = await post("/notifications?tab=channels", "admin", itemForm(pushView.text, "push", pushId, "Save changes"), { title: `${pushTitle} edited`, subtitle: "web-push", body: "Edited push request.", environment: "preview" });
  const pushEdited = pushId ? await one("SELECT * FROM records WHERE id = $1", pushId) : null;
  check("SK-1532 edit push delivery setup", pushEdit.status === 303 && pushEdited?.title === `${pushTitle} edited` && pushEdited?.body === "Edited push request.", `${pushEdit.status}`);

  const pushSearchHit = await get(`/notifications?tab=channels&lq=${encodeURIComponent("Push setup edited")}`, "admin");
  const pushSearchMiss = await get("/notifications?tab=channels&lq=NoSuchPushXYZ", "admin");
  check("SK-1534 search push delivery setup", pushSearchHit.text.includes(`${pushTitle} edited`) && !pushSearchMiss.text.includes(`${pushTitle} edited`));

  const pushOrgPage = await get("/notifications?tab=channels", "admin");
  const pinPush = await post("/notifications?tab=channels", "admin", itemForm(pushOrgPage.text, "push", pushId, "Organize"), { op: "pin" });
  const pushPinned = pushId ? await one("SELECT meta FROM records WHERE id = $1", pushId) : null;
  const pushPinMeta = pushPinned ? JSON.parse(pushPinned.meta || "{}") : {};
  const pushPinnedPage = await get("/notifications?tab=channels", "admin");
  const archivePush = await post("/notifications?tab=channels", "admin", itemForm(pushPinnedPage.text, "push", pushId, "Organize"), { op: "archive" });
  const pushArchived = pushId ? await one("SELECT meta FROM records WHERE id = $1", pushId) : null;
  const pushArchiveMeta = pushArchived ? JSON.parse(pushArchived.meta || "{}") : {};
  const restorePush = await post("/notifications?tab=channels", "admin", itemForm(pushOrgPage.text, "push", pushId, "Organize"), { op: "restore" });
  check("SK-1535 organize push delivery setup", pushPinMeta.pinned === true && pushPinnedPage.text.includes("Pinned") && pushArchiveMeta.archived === true && pushArchiveMeta.archived === true && [302, 303, 307].includes(restorePush.status));

  const pushSharePage = await get("/notifications?tab=channels", "admin");
  const sharePush = await post("/notifications?tab=channels", "admin", itemForm(pushSharePage.text, "push", pushId, "Share"), { recipient_id: teacher3.id, note: "Push setup review." });
  const pushShared = pushId ? await one("SELECT meta FROM records WHERE id = $1", pushId) : null;
  const pushSharedMeta = pushShared ? JSON.parse(pushShared.meta || "{}") : {};
  check("SK-1536 share push delivery setup", sharePush.status === 303 && (pushSharedMeta.shared_with || []).includes(teacher3.id));

  const pushNotifyPage = await get("/notifications?tab=channels", "admin");
  const notifyPush = await post("/notifications?tab=channels", "admin", itemForm(pushNotifyPage.text, "push", pushId, "Notify"), { audience: "self", message: "Push setup change" });
  const pushNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", admin.id, `Notification push provider: ${pushTitle} edited`);
  check("SK-1537 notify about push delivery setup", notifyPush.status === 303 && !!pushNotice);

  const pushReviewPage = await get("/notifications?tab=channels", "admin");
  const reviewPush = await post("/notifications?tab=channels", "admin", itemForm(pushReviewPage.text, "push", pushId, "Review"), { decision: "approved", note: "Push note reviewed." });
  const pushReviewed = pushId ? await one("SELECT meta FROM records WHERE id = $1", pushId) : null;
  const pushReviewMeta = pushReviewed ? JSON.parse(pushReviewed.meta || "{}") : {};
  check("SK-1538 review push delivery setup", reviewPush.status === 303 && pushReviewMeta.review_status === "approved" && pushReviewMeta.review_note === "Push note reviewed.");

  const pushHistoryPage = await get("/notifications?tab=channels", "admin");
  check("SK-1539 push delivery history", pushHistoryPage.text.includes("notification.push.create") && pushHistoryPage.text.includes("notification.push.update") && pushHistoryPage.text.includes("notification.push.share"));

  const pushReport = await report("push", "admin");
  const pushReportStudent = await report("push", "student");
  check("SK-1540 push delivery report", pushReport.status === 200 && /private, no-store/i.test(pushReport.headers.get("cache-control") || "") && pushReport.text.includes(pushTitle) && pushReportStudent.status === 403);

  /* ------------------------------------ Email ----------------------------------- */

  const emailTitle = `${marker} Email setup`;
  const emailCreate = await createItem("admin", "channels", "email", {
    title: emailTitle, subtitle: "smtp", environment: "preview", status: "not_configured", body: "Email provider request.",
  }, "Record email setup");
  const emailRow = await one("SELECT * FROM records WHERE app = 'notification_email' AND title = $1", emailTitle);
  if (emailRow) createdIds.push(emailRow.id);
  const emailMeta = emailRow ? JSON.parse(emailRow.meta || "{}") : {};
  const emailAudit = emailRow ? await one("SELECT * FROM audit_logs WHERE action = 'notification.email.create' AND target = $1", emailRow.id) : null;
  check("SK-1541 record email delivery setup", emailCreate.res.status === 303 && !!emailRow && emailRow.status === "not_configured" && emailMeta.provider_status === "not_configured" && !!emailAudit);

  const emailView = await get("/notifications?tab=channels", "admin");
  check("SK-1543 view email delivery setup", emailView.text.includes(emailTitle) && emailView.text.includes("No sender credential") && emailView.text.includes("provider not configured"));

  const emailId = emailRow?.id || "";
  const emailEdit = await post("/notifications?tab=channels", "admin", itemForm(emailView.text, "email", emailId, "Save changes"), { title: `${emailTitle} edited`, subtitle: "smtp", body: "Edited email request.", environment: "preview" });
  const emailEdited = emailId ? await one("SELECT * FROM records WHERE id = $1", emailId) : null;
  check("SK-1542 edit email delivery setup", emailEdit.status === 303 && emailEdited?.title === `${emailTitle} edited` && emailEdited?.body === "Edited email request.");

  const emailSearchHit = await get(`/notifications?tab=channels&lq=${encodeURIComponent("Email setup edited")}`, "admin");
  const emailSearchMiss = await get("/notifications?tab=channels&lq=NoSuchEmailXYZ", "admin");
  check("SK-1544 search email delivery setup", emailSearchHit.text.includes(`${emailTitle} edited`) && !emailSearchMiss.text.includes(`${emailTitle} edited`));

  const emailOrgPage = await get("/notifications?tab=channels", "admin");
  const pinEmail = await post("/notifications?tab=channels", "admin", itemForm(emailOrgPage.text, "email", emailId, "Organize"), { op: "pin" });
  const emailPinned = emailId ? await one("SELECT meta FROM records WHERE id = $1", emailId) : null;
  const emailPinMeta = emailPinned ? JSON.parse(emailPinned.meta || "{}") : {};
  const emailPinnedPage = await get("/notifications?tab=channels", "admin");
  const archiveEmail = await post("/notifications?tab=channels", "admin", itemForm(emailPinnedPage.text, "email", emailId, "Organize"), { op: "archive" });
  const emailArchived = emailId ? await one("SELECT meta FROM records WHERE id = $1", emailId) : null;
  const emailArchiveMeta = emailArchived ? JSON.parse(emailArchived.meta || "{}") : {};
  const restoreEmail = await post("/notifications?tab=channels", "admin", itemForm(emailOrgPage.text, "email", emailId, "Organize"), { op: "restore" });
  check("SK-1545 organize email delivery setup", emailPinMeta.pinned === true && emailPinnedPage.text.includes("Pinned") && emailArchiveMeta.archived === true && [302, 303, 307].includes(restoreEmail.status));

  const emailSharePage = await get("/notifications?tab=channels", "admin");
  const shareEmail = await post("/notifications?tab=channels", "admin", itemForm(emailSharePage.text, "email", emailId, "Share"), { recipient_id: teacher3.id, note: "Email setup review." });
  const emailShared = emailId ? await one("SELECT meta FROM records WHERE id = $1", emailId) : null;
  const emailSharedMeta = emailShared ? JSON.parse(emailShared.meta || "{}") : {};
  check("SK-1546 share email delivery setup", shareEmail.status === 303 && (emailSharedMeta.shared_with || []).includes(teacher3.id));

  const emailNotifyPage = await get("/notifications?tab=channels", "admin");
  const notifyEmail = await post("/notifications?tab=channels", "admin", itemForm(emailNotifyPage.text, "email", emailId, "Notify"), { audience: "self", message: "Email setup change" });
  const emailNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", admin.id, `Notification email provider: ${emailTitle} edited`);
  check("SK-1547 notify about email delivery setup", notifyEmail.status === 303 && !!emailNotice);

  const emailReviewPage = await get("/notifications?tab=channels", "admin");
  const reviewEmail = await post("/notifications?tab=channels", "admin", itemForm(emailReviewPage.text, "email", emailId, "Review"), { decision: "changes_requested", note: "Add a verified sender first." });
  const emailReviewed = emailId ? await one("SELECT meta FROM records WHERE id = $1", emailId) : null;
  const emailReviewMeta = emailReviewed ? JSON.parse(emailReviewed.meta || "{}") : {};
  check("SK-1548 review email delivery setup", reviewEmail.status === 303 && emailReviewMeta.review_status === "changes_requested" && emailReviewMeta.review_note === "Add a verified sender first.");

  const emailHistoryPage = await get("/notifications?tab=channels", "admin");
  check("SK-1549 email delivery history", emailHistoryPage.text.includes("notification.email.create") && emailHistoryPage.text.includes("notification.email.update") && emailHistoryPage.text.includes("notification.email.review"));

  const emailReport = await report("email", "admin");
  const emailReportStudent = await report("email", "student");
  check("SK-1550 email delivery report", emailReport.status === 200 && /private, no-store/i.test(emailReport.headers.get("cache-control") || "") && emailReport.text.includes(emailTitle) && emailReportStudent.status === 403);

  /* ---------------------------------- Reminders --------------------------------- */

  const reminderTitle = `${marker} Reminder`;
  const remindersPage = await get("/notifications?tab=reminders", "teacher");
  const reminderCreateForm = findForm(remindersPage.text, ["title", "due_at", "category", "audience"], "Schedule reminder");
  const reminderCreate = await post("/notifications?tab=reminders", "teacher", reminderCreateForm, {
    title: reminderTitle, body: "Wave-11 reminder body", category: "announcements", priority: "normal",
    due_at: futureLocal(), recurrence: "none", audience: "self", class_id: "", link: "",
  });
  const reminder = await one("SELECT * FROM records WHERE app = 'notification_reminder' AND title = $1", reminderTitle);
  if (reminder) createdIds.push(reminder.id);
  check("reminder fixture created", [302, 303, 307].includes(reminderCreate.status) && !!reminder, `${reminderCreate.status}`);

  const reminderId = reminder?.id || "";
  const remEditPage = await get("/notifications?tab=reminders", "teacher");
  const remEditForm = parseForms(remEditPage.text).find((f) => f.inputs.reminder_id === reminderId && f.html.includes("Save reminder"));
  const remEdit = await post("/notifications?tab=reminders", "teacher", remEditForm, {
    title: `${reminderTitle} edited`, body: "Edited reminder body", due_at: futureLocal(), recurrence: "weekly", priority: "high",
  });
  const remEdited = reminderId ? await one("SELECT * FROM records WHERE id = $1", reminderId) : null;
  const remMeta = remEdited ? JSON.parse(remEdited.meta || "{}") : {};
  const remAudit = reminderId ? await one("SELECT * FROM audit_logs WHERE action = 'notification.reminder.update' AND target = $1", reminderId) : null;
  check("SK-1552 edit a scheduled reminder", [302, 303, 307].includes(remEdit.status) && remEdited?.title === `${reminderTitle} edited` && remEdited?.body === "Edited reminder body" && remMeta.priority === "high" && remMeta.recurrence === "weekly" && !!remAudit, `${remEdit.status}`);

  const remOrgPage = await get("/notifications?tab=reminders", "teacher");
  const remOrgForm = parseForms(remOrgPage.text).find((f) => f.inputs.reminder_id === reminderId && f.html.includes("Organize"));
  const pinRem = await post("/notifications?tab=reminders", "teacher", remOrgForm, { op: "pin" });
  const remPinned = reminderId ? await one("SELECT meta FROM records WHERE id = $1", reminderId) : null;
  const remPinMeta = remPinned ? JSON.parse(remPinned.meta || "{}") : {};
  const remPinnedPage = await get("/notifications?tab=reminders", "teacher");
  const remArchiveForm = parseForms(remPinnedPage.text).find((f) => f.inputs.reminder_id === reminderId && f.html.includes("Organize"));
  const archiveRem = await post("/notifications?tab=reminders", "teacher", remArchiveForm, { op: "archive" });
  const remArchived = reminderId ? await one("SELECT meta FROM records WHERE id = $1", reminderId) : null;
  const remArchiveMeta = remArchived ? JSON.parse(remArchived.meta || "{}") : {};
  const remHidden = await get("/notifications?tab=reminders", "teacher");
  const remArchiveView = await get("/notifications?tab=reminders&ra=reminders", "teacher");
  const restoreRem = await post("/notifications?tab=reminders", "teacher", remArchiveForm, { op: "restore" });
  check(
    "SK-1555 organize scheduled reminders",
    remPinMeta.pinned === true && remPinnedPage.text.includes("Pinned") && remArchiveMeta.archived === true && !remHidden.text.includes(`${reminderTitle} edited`) && remArchiveView.text.includes(`${reminderTitle} edited`) && [302, 303, 307].includes(restoreRem.status),
    `${pinRem.status}/${archiveRem.status}/${restoreRem.status}`
  );

  const remSharePage = await get("/notifications?tab=reminders", "teacher");
  const remShareForm = parseForms(remSharePage.text).find((f) => f.inputs.reminder_id === reminderId && f.html.includes("Share"));
  const shareRem = await post("/notifications?tab=reminders", "teacher", remShareForm, { recipient_id: teacher3.id, note: "Please cover this reminder." });
  const remShareRow = await one("SELECT * FROM records WHERE app = 'notification_share' AND title = $1 AND subtitle = $2", reminderId, teacher3.id);
  const remNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Shared reminder: ${reminderTitle} edited`);
  const remShareAudit = reminderId ? await one("SELECT * FROM audit_logs WHERE action = 'notification.reminder.share' AND target = $1", reminderId) : null;
  check("SK-1556 share a scheduled reminder", [302, 303, 307].includes(shareRem.status) && !!remShareRow && !!remNotice && !!remShareAudit, `${shareRem.status}`);

  /* --------------------------------- Preferences -------------------------------- */

  const prefsTitle = `${marker} Prefs profile`;
  const prefsCreate = await createItem("teacher", "preferences", "prefs", {
    title: prefsTitle, subtitle: "weekly", body: "A quieter week for grading.", quiet_start: "22:30", quiet_end: "06:30", categories: "grades,assignments",
  }, "Create preference profile");
  const prefsRow = await one("SELECT * FROM records WHERE app = 'notification_prefs_template' AND title = $1", prefsTitle);
  if (prefsRow) createdIds.push(prefsRow.id);
  const prefsMeta = prefsRow ? JSON.parse(prefsRow.meta || "{}") : {};
  const prefsAudit = prefsRow ? await one("SELECT * FROM audit_logs WHERE action = 'notification.prefs.create' AND target = $1", prefsRow.id) : null;
  check(
    "SK-1561 create a quiet-hours preference profile",
    [302, 303, 307].includes(prefsCreate.res.status) && !!prefsRow && prefsMeta.quiet_start === "22:30" && prefsMeta.quiet_end === "06:30" && (prefsMeta.categories || []).includes("grades") && !!prefsAudit,
    `${prefsCreate.res.status}`
  );

  const prefsSearchHit = await get(`/notifications?tab=preferences&lq=${encodeURIComponent("Prefs profile")}`, "teacher");
  const prefsSearchMiss = await get("/notifications?tab=preferences&lq=NoSuchPrefsXYZ", "teacher");
  check("SK-1564 search quiet-hours preference profiles", prefsSearchHit.text.includes(prefsTitle) && !prefsSearchMiss.text.includes(prefsTitle));

  const prefsPage = await get("/notifications?tab=preferences", "teacher");
  const prefsId = prefsRow?.id || "";
  const sharePrefs = await post("/notifications?tab=preferences", "teacher", itemForm(prefsPage.text, "prefs", prefsId, "Share"), { recipient_id: teacher3.id, note: "Try these quiet hours." });
  const prefsShared = prefsId ? await one("SELECT meta FROM records WHERE id = $1", prefsId) : null;
  const prefsSharedMeta = prefsShared ? JSON.parse(prefsShared.meta || "{}") : {};
  check("SK-1566 share a preference profile", [302, 303, 307].includes(sharePrefs.status) && (prefsSharedMeta.shared_with || []).includes(teacher3.id));

  const prefsNotifyPage = await get("/notifications?tab=preferences", "teacher");
  const notifyPrefs = await post("/notifications?tab=preferences", "teacher", itemForm(prefsNotifyPage.text, "prefs", prefsId, "Notify"), { audience: "self", message: "Shared quiet hours" });
  const prefsNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Notification preference profile: ${prefsTitle}`);
  check("SK-1567 notify about a preference profile", [302, 303, 307].includes(notifyPrefs.status) && !!prefsNotice);

  const prefsReviewPage = await get("/notifications?tab=preferences", "admin");
  const prefsReviewForm = itemForm(prefsReviewPage.text, "prefs", prefsId, "Review");
  const reviewPrefs = await post("/notifications?tab=preferences", "admin", prefsReviewForm, { decision: "approved", note: "Quiet hours approved." });
  const prefsReviewed = prefsId ? await one("SELECT meta FROM records WHERE id = $1", prefsId) : null;
  const prefsReviewMeta = prefsReviewed ? JSON.parse(prefsReviewed.meta || "{}") : {};
  const prefsDenied = await post("/notifications?tab=preferences", "teacher", prefsReviewForm, { decision: "changes_requested", note: "No" });
  check(
    "SK-1568 review a preference profile",
    [302, 303, 307].includes(reviewPrefs.status) && prefsReviewMeta.review_status === "approved" && prefsReviewMeta.review_note === "Quiet hours approved." && [302, 303, 307].includes(prefsDenied.status),
    `${reviewPrefs.status}/${prefsDenied.status}`
  );

  const prefsHistoryPage = await get("/notifications?tab=preferences", "admin");
  check("SK-1569 preference profile history", prefsHistoryPage.text.includes("notification.prefs.create") && prefsHistoryPage.text.includes("notification.prefs.share") && prefsHistoryPage.text.includes("notification.prefs.review"));

  const prefsReport = await report("prefs", "teacher");
  const prefsReportStudent = await report("prefs", "student");
  check("SK-1570 preference profile report", prefsReport.status === 200 && /private, no-store/i.test(prefsReport.headers.get("cache-control") || "") && prefsReport.text.includes(prefsTitle) && prefsReportStudent.status === 403);

  /* ----------------------------------- Alerts ----------------------------------- */

  const alertTitle = `${marker} Emergency Alert`;
  const alertsPage = await get("/notifications?tab=alerts", "admin");
  const alertCreateForm = findForm(alertsPage.text, ["title", "body", "audience"], "Send emergency alert");
  const alertCreate = await post("/notifications?tab=alerts", "admin", alertCreateForm, {
    title: alertTitle, body: "Initial alert body", audience: "staff", class_id: "", role: "", link: "/notifications", mandatory: "on",
  });
  const alertRow = await one("SELECT * FROM records WHERE app = 'notification_alert' AND title = $1", alertTitle);
  if (alertRow) createdIds.push(alertRow.id);
  check("SK-1571 create an emergency alert", [302, 303, 307].includes(alertCreate.status) && !!alertRow && alertRow.status === "sent", `${alertCreate.status}`);

  const alertId = alertRow?.id || "";
  const alertsAfter = await get("/notifications?tab=alerts", "admin");
  const alertEditForm = parseForms(alertsAfter.text).find((f) => f.inputs.alert_id === alertId && f.html.includes("Save correction"));
  const alertEdit = await post("/notifications?tab=alerts", "admin", alertEditForm, {
    title: `${alertTitle} corrected`, body: "Corrected alert body", correction_note: "Time corrected.",
  });
  const alertEdited = alertId ? await one("SELECT * FROM records WHERE id = $1", alertId) : null;
  const alertMeta = alertEdited ? JSON.parse(alertEdited.meta || "{}") : {};
  check("SK-1572 edit an emergency alert with a correction", [302, 303, 307].includes(alertEdit.status) && alertEdited?.title === `${alertTitle} corrected` && alertEdited?.body === "Corrected alert body" && alertMeta.correction_note === "Time corrected.");

  const alertSharePage = await get("/notifications?tab=alerts", "admin");
  const alertShareForm = parseForms(alertSharePage.text).find((f) => f.inputs.alert_id === alertId && f.html.includes("Share record"));
  const shareAlert = await post("/notifications?tab=alerts", "admin", alertShareForm, { recipient_id: teacher3.id });
  const alertShareRow = await one("SELECT * FROM records WHERE app = 'notification_share' AND title = $1 AND subtitle = $2", alertId, teacher3.id);
  const alertShareNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher3.id, `Shared alert: ${alertTitle} corrected`);
  check("SK-1576 share an emergency alert record", [302, 303, 307].includes(shareAlert.status) && !!alertShareRow && !!alertShareNotice);

  const alertNotifyPage = await get("/notifications?tab=alerts", "admin");
  const alertResendForm = parseForms(alertNotifyPage.text).find((f) => f.inputs.alert_id === alertId && f.html.includes("Resend urgent"));
  const resendAlert = await post("/notifications?tab=alerts", "admin", alertResendForm, { audience: "staff", message: "Corrected times." });
  const alertNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Updated alert: ${alertTitle} corrected`);
  const alertNotifyAudit = alertId ? await one("SELECT * FROM audit_logs WHERE action = 'notification.alert.notify' AND target = $1", alertId) : null;
  check("SK-1577 notify recipients about an alert update", [302, 303, 307].includes(resendAlert.status) && !!alertNotice && alertNotice.priority === "urgent" && !!alertNotifyAudit);

  const alertHistoryPage = await get("/notifications?tab=alerts", "admin");
  check("SK-1579 emergency alert history", alertHistoryPage.text.includes("notification.alert.update") && alertHistoryPage.text.includes("notification.alert.share") && alertHistoryPage.text.includes("notification.alert.notify"));

  const alertReport = await report("alert", "admin");
  const alertReportTeacher = await report("alert", "teacher");
  check("SK-1580 emergency alert report", alertReport.status === 200 && /private, no-store/i.test(alertReport.headers.get("cache-control") || "") && alertReport.text.includes(`${alertTitle} corrected`) && alertReportTeacher.status === 403);

  /* ---------------------------------- Actions ----------------------------------- */

  const actionTitle = `${marker} Action template`;
  const actionCreate = await createItem("teacher", "actions", "action", {
    title: actionTitle, subtitle: "done", body: "Review and finish this task.", target: "/assignments", roles: "teacher",
  }, "Create action template");
  const actionRow = await one("SELECT * FROM records WHERE app = 'notification_action_template' AND title = $1", actionTitle);
  if (actionRow) createdIds.push(actionRow.id);
  const actionMeta = actionRow ? JSON.parse(actionRow.meta || "{}") : {};
  const actionAudit = actionRow ? await one("SELECT * FROM audit_logs WHERE action = 'notification.action.create' AND target = $1", actionRow.id) : null;
  check("SK-1581 create a notification action template", [302, 303, 307].includes(actionCreate.res.status) && !!actionRow && actionRow.owner_id === teacher.id && actionMeta.action_type === "done" && !!actionAudit);

  const actionView = await get("/notifications?tab=actions", "teacher");
  check("SK-1583 view notification action templates", actionView.text.includes(actionTitle) && actionView.text.includes("done") && actionView.text.includes("Review and finish this task."));

  const actionSearchHit = await get(`/notifications?tab=actions&lq=${encodeURIComponent("Action template")}`, "teacher");
  const actionSearchMiss = await get("/notifications?tab=actions&lq=NoSuchActionXYZ", "teacher");
  check("SK-1584 search notification action templates", actionSearchHit.text.includes(actionTitle) && !actionSearchMiss.text.includes(actionTitle));

  const actionId = actionRow?.id || "";
  const shareAction = await post("/notifications?tab=actions", "teacher", itemForm(actionView.text, "action", actionId, "Share"), { recipient_id: teacher3.id, note: "Use this action." });
  const actionShared = actionId ? await one("SELECT meta FROM records WHERE id = $1", actionId) : null;
  const actionSharedMeta = actionShared ? JSON.parse(actionShared.meta || "{}") : {};
  check("SK-1586 share a notification action template", [302, 303, 307].includes(shareAction.status) && (actionSharedMeta.shared_with || []).includes(teacher3.id));

  const actionNotifyPage = await get("/notifications?tab=actions", "teacher");
  const notifyAction = await post("/notifications?tab=actions", "teacher", itemForm(actionNotifyPage.text, "action", actionId, "Notify"), { audience: "self", message: "New action available" });
  const actionNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", teacher.id, `Notification action template: ${actionTitle}`);
  check("SK-1587 notify about a notification action template", [302, 303, 307].includes(notifyAction.status) && !!actionNotice);

  const actionHistoryPage = await get("/notifications?tab=actions", "teacher");
  check("SK-1589 notification action history", actionHistoryPage.text.includes("notification.action.create") && actionHistoryPage.text.includes("notification.action.share") && actionHistoryPage.text.includes("notification.action.notify"));

  const actionReport = await report("action", "teacher");
  const actionReportStudent = await report("action", "student");
  const actionReportOther = await report("action", "teacher2");
  check("SK-1590 notification action template report", actionReport.status === 200 && /private, no-store/i.test(actionReport.headers.get("cache-control") || "") && actionReport.text.includes(actionTitle) && actionReportStudent.status === 403 && !actionReportOther.text.includes(actionTitle));

  /* --------------------------------- Monitoring --------------------------------- */

  const monitorTitle = `${marker} Monitor run`;
  const monitorCreate = await createItem("admin", "monitoring", "monitor", { title: monitorTitle, body: "Wave-11 delivery check" }, "Record monitoring run");
  const monitorRow = await one("SELECT * FROM records WHERE app = 'notification_monitor' AND title = $1", monitorTitle);
  if (monitorRow) createdIds.push(monitorRow.id);
  const monitorMeta = monitorRow ? JSON.parse(monitorRow.meta || "{}") : {};
  const monitorAudit = monitorRow ? await one("SELECT * FROM audit_logs WHERE action = 'notification.monitor.create' AND target = $1", monitorRow.id) : null;
  check("SK-1591 create a delivery monitoring run", [302, 303, 307].includes(monitorCreate.res.status) && !!monitorRow && typeof monitorMeta.counts?.notifications === "number" && !!monitorAudit, `${monitorCreate.res.status}`);

  const monitorId = monitorRow?.id || "";
  const monitorView = await get("/notifications?tab=monitoring", "admin");
  const monitorEdit = await post("/notifications?tab=monitoring", "admin", itemForm(monitorView.text, "monitor", monitorId, "Save changes"), { title: `${monitorTitle} edited`, subtitle: "school", body: "Edited monitoring note" });
  const monitorEdited = monitorId ? await one("SELECT * FROM records WHERE id = $1", monitorId) : null;
  const monitorEditedMeta = monitorEdited ? JSON.parse(monitorEdited.meta || "{}") : {};
  const monitorUpdateAudit = monitorId ? await one("SELECT * FROM audit_logs WHERE action = 'notification.monitor.update' AND target = $1", monitorId) : null;
  check("SK-1592 edit a delivery monitoring run", [302, 303, 307].includes(monitorEdit.status) && monitorEdited?.title === `${monitorTitle} edited` && monitorEditedMeta.notes === "Edited monitoring note" && !!monitorUpdateAudit);

  const monitorSearchHit = await get(`/notifications?tab=monitoring&lq=${encodeURIComponent("Monitor run edited")}`, "admin");
  const monitorSearchMiss = await get("/notifications?tab=monitoring&lq=NoSuchMonitorXYZ", "admin");
  check("SK-1594 search delivery monitoring runs", monitorSearchHit.text.includes(`${monitorTitle} edited`) && !monitorSearchMiss.text.includes(`${monitorTitle} edited`));

  const monitorOrgPage = await get("/notifications?tab=monitoring", "admin");
  const pinMonitor = await post("/notifications?tab=monitoring", "admin", itemForm(monitorOrgPage.text, "monitor", monitorId, "Organize"), { op: "pin" });
  const monitorPinned = monitorId ? await one("SELECT meta FROM records WHERE id = $1", monitorId) : null;
  const monitorPinMeta = monitorPinned ? JSON.parse(monitorPinned.meta || "{}") : {};
  const monitorPinnedPage = await get("/notifications?tab=monitoring", "admin");
  const archiveMonitor = await post("/notifications?tab=monitoring", "admin", itemForm(monitorPinnedPage.text, "monitor", monitorId, "Organize"), { op: "archive" });
  const monitorArchived = monitorId ? await one("SELECT meta FROM records WHERE id = $1", monitorId) : null;
  const monitorArchiveMeta = monitorArchived ? JSON.parse(monitorArchived.meta || "{}") : {};
  const restoreMonitor = await post("/notifications?tab=monitoring", "admin", itemForm(monitorOrgPage.text, "monitor", monitorId, "Organize"), { op: "restore" });
  check("SK-1595 organize delivery monitoring runs", monitorPinMeta.pinned === true && monitorPinnedPage.text.includes("Pinned") && monitorArchiveMeta.archived === true && [302, 303, 307].includes(restoreMonitor.status));

  const monitorSharePage = await get("/notifications?tab=monitoring", "admin");
  const shareMonitor = await post("/notifications?tab=monitoring", "admin", itemForm(monitorSharePage.text, "monitor", monitorId, "Share"), { recipient_id: teacher3.id, note: "Review the delivery counts." });
  const monitorShared = monitorId ? await one("SELECT meta FROM records WHERE id = $1", monitorId) : null;
  const monitorSharedMeta = monitorShared ? JSON.parse(monitorShared.meta || "{}") : {};
  check("SK-1596 share a delivery monitoring run", [302, 303, 307].includes(shareMonitor.status) && (monitorSharedMeta.shared_with || []).includes(teacher3.id));

  const monitorNotifyPage = await get("/notifications?tab=monitoring", "admin");
  const notifyMonitor = await post("/notifications?tab=monitoring", "admin", itemForm(monitorNotifyPage.text, "monitor", monitorId, "Notify"), { audience: "self", message: "Monitoring updated" });
  const monitorNotice = await one("SELECT * FROM notifications WHERE user_id = $1 AND title = $2", admin.id, `Notification monitoring run: ${monitorTitle} edited`);
  check("SK-1597 notify about a delivery monitoring run", [302, 303, 307].includes(notifyMonitor.status) && !!monitorNotice);

  const monitorReviewPage = await get("/notifications?tab=monitoring", "admin");
  const monitorReviewForm = itemForm(monitorReviewPage.text, "monitor", monitorId, "Review");
  const reviewMonitor = await post("/notifications?tab=monitoring", "admin", monitorReviewForm, { decision: "approved", note: "Counts look correct." });
  const monitorReviewed = monitorId ? await one("SELECT meta FROM records WHERE id = $1", monitorId) : null;
  const monitorReviewMeta = monitorReviewed ? JSON.parse(monitorReviewed.meta || "{}") : {};
  const monitorDenied = await post("/notifications?tab=monitoring", "teacher", monitorReviewForm, { decision: "approved", note: "No" });
  check("SK-1598 review a delivery monitoring run", [302, 303, 307].includes(reviewMonitor.status) && monitorReviewMeta.review_status === "approved" && monitorReviewMeta.review_note === "Counts look correct." && [302, 303, 307].includes(monitorDenied.status));

  const monitorHistoryPage = await get("/notifications?tab=monitoring", "admin");
  check("SK-1599 delivery monitoring history", monitorHistoryPage.text.includes("notification.monitor.create") && monitorHistoryPage.text.includes("notification.monitor.update") && monitorHistoryPage.text.includes("notification.monitor.share"));
} catch (error) {
  failed++;
  console.error("SUITE ERROR", error);
} finally {
  try {
    if (createdIds.length) {
      await pool.query("DELETE FROM records WHERE title = ANY($1) OR id = ANY($1)", [createdIds]);
      await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [createdIds]);
    }
    await pool.query("DELETE FROM records WHERE app IN ('notification_category','notification_channel','notification_push','notification_email','notification_action_template','notification_prefs_template','notification_monitor','notification_share','notification_center_share') AND (title LIKE $1 OR (meta::jsonb ->> 'item_title') LIKE $1) AND school_id = $2", [`%${marker}%`, teacher?.school_id || ""]);
    await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`%${marker}%`]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [createdSessions]);
  } catch (error) {
    console.error("cleanup failed", error);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}
