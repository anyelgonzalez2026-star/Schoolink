/**
 * Document comments, review and permissions audit.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/docs-comments-test.mjs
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
const marker = `Doc Review Audit ${suffix}`;
const docTitle = `${marker} document`;
const docId = `doc_dc_${suffix}`;
const tokens = {
  teacher: `dc-teacher-${suffix}`,
  teacher3: `dc-teacher3-${suffix}`,
  other: `dc-other-${suffix}`,
  admin: `dc-admin-${suffix}`,
  student: `dc-student-${suffix}`,
};
const headers = (role, extra = {}) => ({ Cookie: `schoolink_session=${tokens[role]}`, ...extra });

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
function findForm(html, required = [], mustContain = "", match = {}) {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    Object.entries(match).every(([key, value]) => form.inputs[key] === value) &&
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
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function csv(path, role) {
  const res = await fetch(BASE + path, { headers: role ? headers(role) : {}, redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
async function one(sql, ...params) {
  const values = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return (await pool.query(sql, values)).rows[0];
}

const started = new Date().toISOString();
let firstCommentId = "";
try {
  const fixtures = await pool.query("SELECT count(*)::int AS n FROM users WHERE id = ANY($1)", [["u-teacher", "u-teacher3", "u-teacher2", "u-admin", "u-student"]]);
  if (fixtures.rows[0]?.n !== 5) throw new Error("Document review fixtures are missing.");
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [role, userId] of [["teacher", "u-teacher"], ["teacher3", "u-teacher3"], ["other", "u-teacher2"], ["admin", "u-admin"], ["student", "u-student"]]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [tokens[role], userId]);
  }
  await pool.query(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES ($1,'s-northfield','u-teacher',$2,'<p>Review this draft.</p>','school',null,now(),now())`,
    [docId, docTitle]
  );

  const page = await get(`/docs/${docId}`, "teacher");
  check("owner opens the document review page", page.status === 200 && page.text.includes(docTitle) && page.text.includes("Review this draft."), String(page.status));
  const commentForm = findForm(page.text, ["doc_id", "body"], "Post comment", { doc_id: docId });
  check("comment composer has real fields", !!commentForm);
  await post(`/docs/${docId}`, "student", commentForm, { doc_id: docId, body: `${marker} first comment` });
  const firstComment = await one("SELECT * FROM records WHERE app = 'doc_comment' AND title = 'Ava Chen' AND body = $1 ORDER BY created_at DESC LIMIT 1", `${marker} first comment`);
  firstCommentId = firstComment?.id || "";
  check("reader comment persists with the document link", firstComment?.owner_id === "u-student" && JSON.parse(firstComment?.meta || "{}").doc_id === docId);

  const studentPage = await get(`/docs/${docId}`, "student");
  const studentEditForm = findForm(studentPage.text, ["doc_id", "comment_id", "body"], "Save comment", { comment_id: firstCommentId });
  check("author sees the comment edit form", !!studentEditForm);
  await post(`/docs/${docId}`, "student", studentEditForm, { doc_id: docId, comment_id: firstCommentId, body: `${marker} first comment edited` });
  const editedComment = await one("SELECT * FROM records WHERE id = $1", firstCommentId);
  check("comment edit persists the body and edit time", editedComment?.body === `${marker} first comment edited` && !!JSON.parse(editedComment?.meta || "{}").edited_at);
  check("comment edit writes an audit entry", !!(await one("SELECT 1 FROM audit_logs WHERE action = 'doc.comment.edit' AND target = $1", firstCommentId)));

  const forgedEdit = await post(`/docs/${docId}`, "teacher3", studentEditForm, { doc_id: docId, comment_id: firstCommentId, body: "Teacher overwrite" });
  const stillEdited = await one("SELECT body FROM records WHERE id = $1", firstCommentId);
  check("another reader cannot edit someone else's comment", [400, 403, 500].includes(forgedEdit.status) && stillEdited?.body === `${marker} first comment edited`, String(forgedEdit.status));

  const commentSearchPage = await get(`/docs/${docId}?cq=${encodeURIComponent("first comment")}`, "teacher");
  check("comment search finds the matching comment", commentSearchPage.status === 200 && commentSearchPage.text.includes(`${marker} first comment edited`));
  const commentEmptyPage = await get(`/docs/${docId}?cq=${encodeURIComponent("zz-no-such-comment")}`, "teacher");
  check("comment search hides a non-match", !commentEmptyPage.text.includes(`${marker} first comment edited`));

  const managerPage = await get(`/docs/${docId}`, "teacher");
  const pinForm = findForm(managerPage.text, ["doc_id", "comment_id"], "Pin", { comment_id: firstCommentId });
  await post(`/docs/${docId}`, "teacher", pinForm, { doc_id: docId, comment_id: firstCommentId });
  check("owner pins a comment and records the change", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", firstCommentId))?.meta || "{}").pinned === true && !!(await one("SELECT 1 FROM audit_logs WHERE action = 'doc.comment.pin' AND target = $1", firstCommentId)));

  const reviewForm = findForm(managerPage.text, ["doc_id", "comment_id", "review_note"], "Save review", { comment_id: firstCommentId });
  const reviewPost = await post(`/docs/${docId}`, "teacher", reviewForm, { doc_id: docId, comment_id: firstCommentId, review_note: "Checked the evidence." });
  const reviewedComment = await one("SELECT * FROM records WHERE id = $1", firstCommentId);
  check("owner review stores the status and note", [200, 302, 303, 307].includes(reviewPost.status) && reviewedComment?.status === "reviewed" && JSON.parse(reviewedComment?.meta || "{}").review_note === "Checked the evidence.");

  const shareCommentForm = findForm(managerPage.text, ["doc_id", "comment_id", "target_user_id"], "Share comment", { comment_id: firstCommentId });
  await post(`/docs/${docId}`, "teacher", shareCommentForm, { doc_id: docId, comment_id: firstCommentId, target_user_id: "u-teacher3" });
  const sharedComment = await one("SELECT meta FROM records WHERE id = $1", firstCommentId);
  check("comment share stores the staff recipient and notifies them", (JSON.parse(sharedComment?.meta || "{}").shared_with || []).includes("u-teacher3") && (await one("SELECT count(*)::int n FROM notifications WHERE user_id = 'u-teacher3' AND title = $1", `Comment shared: ${docTitle}`)).n > 0);

  const historyPage = await get(`/docs/${docId}`, "teacher");
  check("comment history renders edit, pin and review entries", historyPage.text.includes("doc.comment.edit") && historyPage.text.includes("doc.comment.pin") && historyPage.text.includes("doc.comment.review"));

  const commentCsv = await csv(`/api/docs/${docId}/comments/export`, "teacher");
  check("comment CSV includes the comment and review", commentCsv.status === 200 && (commentCsv.headers.get("cache-control") || "").includes("no-store") && commentCsv.text.includes(`${marker} first comment edited`) && commentCsv.text.includes("Checked the evidence."));
  check("comment CSV denies a student", (await csv(`/api/docs/${docId}/comments/export`, "student")).status === 403);
  check("comment CSV denies another school", (await csv(`/api/docs/${docId}/comments/export`, "other")).status === 404);

  // Document permissions.
  const sharingPage = await get(`/docs/${docId}`, "teacher");
  const shareDocForm = findForm(sharingPage.text, ["doc_id", "email", "permission"], "Share document", { doc_id: docId });
  const sharePost = await post(`/docs/${docId}`, "teacher", shareDocForm, { doc_id: docId, email: "student@schoolink.app", permission: "view" });
  const shareRow = await one("SELECT * FROM records WHERE app = 'doc_share' AND (meta::jsonb ->> 'doc_id') = $1 AND (meta::jsonb ->> 'user_id') = 'u-student' ORDER BY created_at DESC LIMIT 1", docId);
  check("owner shares document access and notifies the person", [200, 302, 303, 307].includes(sharePost.status) && shareRow?.body === "view" && (await one("SELECT count(*)::int n FROM notifications WHERE user_id = 'u-student' AND title = $1", `Marcus Reed shared a document with you`)).n > 0);

  const permissionPanel = await get(`/docs/${docId}?sq=student`, "teacher");
  check("permission panel lists the shared person", permissionPanel.status === 200 && permissionPanel.text.includes("Ava Chen") && permissionPanel.text.includes("student@schoolink.app"));
  check("permission search hides a non-match", !permissionPanel.text.includes("fields@schoolink.app"));

  const updateForm = findForm(permissionPanel.text, ["doc_id", "share_id", "permission"], "Update", { share_id: shareRow.id });
  const updatePost = await post(`/docs/${docId}`, "teacher", updateForm, { doc_id: docId, share_id: shareRow.id, permission: "edit" });
  const updatedShare = await one("SELECT * FROM records WHERE id = $1", shareRow.id);
  check("permission edit persists edit access and notifies the person", [200, 302, 303, 307].includes(updatePost.status) && updatedShare?.body === "edit" && (await one("SELECT count(*)::int n FROM notifications WHERE user_id = 'u-student' AND title = $1", `Document access updated: ${docTitle}`)).n > 0);

  const shareHistoryPage = await get(`/docs/${docId}`, "teacher");
  check("share history renders share and update entries", shareHistoryPage.text.includes("doc.share") && shareHistoryPage.text.includes("doc.share.update"));

  const permissionCsv = await csv(`/api/docs/${docId}/permissions/export`, "teacher");
  check("permission CSV includes the shared person and edit access", permissionCsv.status === 200 && (permissionCsv.headers.get("cache-control") || "").includes("no-store") && permissionCsv.text.includes("Ava Chen") && permissionCsv.text.includes("edit"));
  check("permission CSV denies another teacher", (await csv(`/api/docs/${docId}/permissions/export`, "teacher3")).status === 403);
  check("permission CSV denies another school", (await csv(`/api/docs/${docId}/permissions/export`, "other")).status === 404);

  const removeForm = findForm(shareHistoryPage.text, ["share_id", "doc_id"], "Remove", { share_id: shareRow.id });
  await post(`/docs/${docId}`, "teacher", removeForm, { share_id: shareRow.id, doc_id: docId });
  check("owner removes personal access and records the change", !(await one("SELECT 1 FROM records WHERE id = $1", shareRow.id)) && !!(await one("SELECT 1 FROM audit_logs WHERE action = 'doc.share.revoke' AND target = $1", docId)));

  const studentManager = await get(`/docs/${docId}`, "student");
  check("a reader cannot see the permission manager", !studentManager.text.includes("Search people with access") && !studentManager.text.includes("Share document"));
} catch (error) {
  failed++;
  console.error("Document review audit crashed:", error);
} finally {
  const commentIds = (await pool.query("SELECT id FROM records WHERE app = 'doc_comment' AND (meta::jsonb ->> 'doc_id') = $1", [docId])).rows.map((row) => row.id);
  const shareIds = (await pool.query("SELECT id FROM records WHERE app = 'doc_share' AND (meta::jsonb ->> 'doc_id') = $1", [docId])).rows.map((row) => row.id);
  const targets = [docId, ...commentIds, ...shareIds];
  await pool.query("DELETE FROM notifications WHERE link LIKE $1 OR title LIKE $2", [`%/docs/${docId}%`, `%${docTitle}%`]);
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) OR created_at >= $2 AND actor_id = 'u-teacher' AND action LIKE 'doc.share%'", [targets, started]);
  await pool.query("DELETE FROM records WHERE id = ANY($1)", [commentIds.length || shareIds.length ? [...commentIds, ...shareIds] : [""]]);
  await pool.query("DELETE FROM doc_revisions WHERE doc_id = $1", [docId]);
  await pool.query("DELETE FROM docs WHERE id = $1", [docId]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nDocument comments/permissions suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
