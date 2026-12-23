/**
 * Notes sharing and revisions, read-only whiteboards, and certificate
 * verification/revocation audit. Uses real forms, sessions and PostgreSQL.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/notes-whiteboard-certificates-test.mjs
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
const marker = `Notes Board Cert Audit ${suffix}`;
const boardId = `rec_wb_audit_${suffix}`;
const noteTitle = `${marker} note`;
const certTitle = `${marker} certificate`;
const tokens = {
  teacher: `nbc-teacher-${suffix}`,
  student: `nbc-student-${suffix}`,
  student2: `nbc-student2-${suffix}`,
  parent: `nbc-parent-${suffix}`,
  admin: `nbc-admin-${suffix}`,
  other: `nbc-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role, extra = {}) => ({ Cookie: cookie(role), ...extra });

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
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), headers: res.headers };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const body = new FormData();
  body.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) body.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: headers(role, { Origin: BASE }), body, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }
function metaOf(raw) { try { return JSON.parse(raw || "{}"); } catch { return {}; } }

let noteId = "";
let boardShareId = "";
let certId = "";
const started = new Date().toISOString();
try {
  const fixtures = await pool.query("SELECT id, school_id, role FROM users WHERE id = ANY($1)", [[
    "u-teacher", "u-student", "u-student2", "u-parent", "u-admin", "u-teacher2",
  ]]);
  const byId = new Map(fixtures.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-student2", "u-parent", "u-admin", "u-teacher2"]) {
    if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  }
  for (const [role, userId] of [
    ["teacher", "u-teacher"], ["student", "u-student"], ["student2", "u-student2"],
    ["parent", "u-parent"], ["admin", "u-admin"], ["other", "u-teacher2"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours') ON CONFLICT (token) DO NOTHING", [tokens[role], userId]);
  }

  // Notes create, revision, search, share and revoke.
  const notesPage = await get("/notes");
  check("notes page renders the create form", notesPage.status === 200 && notesPage.text.includes("Quick capture") && notesPage.text.includes("New note title"), String(notesPage.status));
  const createForm = findForm(notesPage.text, ["title"], "Create note");
  check("notes create form has a real title field", !!createForm);
  const created = await post("/notes", "teacher", createForm, { title: noteTitle });
  const note = await one("SELECT * FROM records WHERE app = 'notes' AND owner_id = 'u-teacher' AND title = $1 AND status = 'active'", noteTitle);
  noteId = note?.id || "";
  check("note create persists a private owner record", [303, 302, 307].includes(created.status) && !!noteId && note?.visibility === "private", String(created.status));

  const notePage = await get(`/notes?note=${noteId}`);
  const saveForm = findForm(notePage.text, ["note_id", "title", "body"], "Save note");
  check("note detail exposes the versioned save form", !!saveForm && notePage.text.includes("Version history"));
  const noteBody = `${marker} body first version`;
  const saved = await post(`/notes?note=${noteId}`, "teacher", saveForm, { title: `${noteTitle} edited`, body: noteBody, color: "#eef7ff", pinned: "on" });
  const savedNote = await one("SELECT title, body, meta FROM records WHERE id = $1", noteId);
  const revision = await one("SELECT id, body FROM records WHERE app = 'note_revision' AND title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", noteId);
  check("note save persists content and colour", [303, 302, 307].includes(saved.status) && savedNote?.body === noteBody && metaOf(savedNote?.meta).pinned === true && metaOf(savedNote?.meta).color === "#eef7ff", String(saved.status));
  check("note save keeps the previous version", !!revision?.id && revision.body === "");

  const noteSearch = await get(`/notes?q=${encodeURIComponent(marker)}`);
  const missingSearch = await get(`/notes?q=${encodeURIComponent(`missing-${suffix}`)}`);
  check("note search finds the note and hides a non-match", noteSearch.text.includes(`${noteTitle} edited`) && !missingSearch.text.includes(`${noteTitle} edited`));

  const sharePage = await get(`/notes?note=${noteId}`);
  const shareForm = findForm(sharePage.text, ["note_id", "user_id"], "Share");
  check("note owner gets a school-member share form", !!shareForm);
  const shared = await post(`/notes?note=${noteId}`, "teacher", shareForm, { user_id: "u-student" });
  const share = await one("SELECT * FROM records WHERE app = 'note_share' AND title = $1 AND owner_id = 'u-teacher' AND status = 'active' AND (meta::jsonb ->> 'user_id') = 'u-student'", noteId);
  const noteNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${noteTitle} edited%`, started);
  check("note share persists and notifies the reader", [303, 302, 307].includes(shared.status) && !!share?.id && !!noteNotice, String(shared.status));
  const crossSchoolNote = await post(`/notes?note=${noteId}`, "teacher", shareForm, { user_id: "u-teacher2" });
  check("note share rejects a member of another school", [302, 303, 307, 500].includes(crossSchoolNote.status) && !(await one("SELECT 1 FROM records WHERE app = 'note_share' AND title = $1 AND status = 'active' AND (meta::jsonb ->> 'user_id') = 'u-teacher2'", noteId)), String(crossSchoolNote.status));

  const studentNote = await get(`/notes?note=${noteId}`, "student");
  check("shared note opens read-only for the student", studentNote.status === 200 && studentNote.text.includes(noteBody) && studentNote.text.includes("Read only") && !studentNote.text.includes("Save note"), String(studentNote.status));
  const forgedSave = await post(`/notes?note=${noteId}`, "student", saveForm, { title: "Forged", body: "forged body" });
  const afterForged = await one("SELECT body FROM records WHERE id = $1", noteId);
  check("shared reader cannot overwrite the note", [302, 303, 307, 500].includes(forgedSave.status) && afterForged?.body === noteBody, String(forgedSave.status));

  const revokePage = await get(`/notes?note=${noteId}`);
  const revokeForm = findForm(revokePage.text, ["share_id"], "Revoke");
  check("note owner gets a revoke control", !!revokeForm);
  const revoked = await post(`/notes?note=${noteId}`, "teacher", revokeForm, { share_id: share?.id || "" });
  const revokedShare = await one("SELECT status FROM records WHERE id = $1", share?.id || "");
  const studentAfterRevoke = await get(`/notes?note=${noteId}`, "student");
  check("note revoke removes student access", [303, 302, 307].includes(revoked.status) && revokedShare?.status === "revoked" && !studentAfterRevoke.text.includes(noteBody), String(revoked.status));

  // Whiteboard read-only sharing, view and SVG export.
  await pool.query(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES ($1,'s-northfield','whiteboard','u-teacher',$2,'Whiteboard',NULL,'active','private',$3,now(),now())`,
    [boardId, `${marker} board`, JSON.stringify({ strokes: [
      { color: "#2563eb", size: 6, points: [[0.1, 0.2], [0.4, 0.5], [0.6, 0.35]] },
      { color: "#be123c", size: 3, erase: false, points: [[0.2, 0.7], [0.8, 0.7]] },
    ] })]
  );
  const boardPage = await get(`/whiteboard?board=${boardId}`);
  check("board page renders the canvas and share form", boardPage.status === 200 && boardPage.text.includes(`${marker} board`) && !!findForm(boardPage.text, ["board_id", "user_id"], "Share"), String(boardPage.status));
  const boardShareForm = findForm(boardPage.text, ["board_id", "user_id"], "Share");
  const boardShared = await post(`/whiteboard?board=${boardId}`, "teacher", boardShareForm, { user_id: "u-student" });
  const boardShare = await one("SELECT * FROM records WHERE app = 'whiteboard_share' AND title = $1 AND status = 'active' AND (meta::jsonb ->> 'user_id') = 'u-student'", boardId);
  boardShareId = boardShare?.id || "";
  const boardNotice = await one("SELECT 1 FROM notifications WHERE user_id = 'u-student' AND title LIKE $1 AND created_at >= $2", `%${marker} board%`, started);
  check("board share persists and notifies the reader", [303, 302, 307].includes(boardShared.status) && !!boardShareId && !!boardNotice, String(boardShared.status));
  const crossSchoolBoard = await post(`/whiteboard?board=${boardId}`, "teacher", boardShareForm, { user_id: "u-teacher2" });
  check("board share rejects a member of another school", [302, 303, 307, 500].includes(crossSchoolBoard.status) && !(await one("SELECT 1 FROM records WHERE app = 'whiteboard_share' AND title = $1 AND status = 'active' AND (meta::jsonb ->> 'user_id') = 'u-teacher2'", boardId)), String(crossSchoolBoard.status));

  const sharedBoard = await get(`/whiteboard/view/${boardId}`, "student");
  check("shared board opens as a read-only SVG view", sharedBoard.status === 200 && sharedBoard.text.includes("View only") && sharedBoard.text.includes("<polyline"), String(sharedBoard.status));
  const unsharedBoard = await get(`/whiteboard/view/${boardId}`, "student2");
  check("unshared student cannot open the board", unsharedBoard.status === 404, String(unsharedBoard.status));
  const boardExport = await get(`/api/whiteboard/${boardId}/export`, "student");
  check("shared reader exports an SVG", boardExport.status === 200 && boardExport.headers.get("content-type")?.includes("image/svg+xml") && boardExport.headers.get("cache-control")?.includes("no-store") && boardExport.text.includes("<polyline"), String(boardExport.status));
  const otherBoard = await get(`/whiteboard/view/${boardId}`, "other");
  check("another school cannot open the board", otherBoard.status === 404, String(otherBoard.status));

  const boardManage = await get(`/whiteboard?board=${boardId}`);
  const boardRevokeForm = findForm(boardManage.text, ["share_id"], "Revoke");
  const boardRevoked = await post(`/whiteboard?board=${boardId}`, "teacher", boardRevokeForm, { share_id: boardShareId });
  const boardShareStatus = await one("SELECT status FROM records WHERE id = $1", boardShareId);
  const boardAfterRevoke = await get(`/whiteboard/view/${boardId}`, "student");
  check("board revoke removes read-only access", [303, 302, 307].includes(boardRevoked.status) && boardShareStatus?.status === "revoked" && boardAfterRevoke.status === 404, String(boardRevoked.status));

  // Certificates issue, verify, revoke and restore.
  const certPage = await get("/certificates");
  const issueForm = findForm(certPage.text, ["student_id", "title", "description", "signer"], "Issue certificate");
  check("certificate page has a real issue form", certPage.status === 200 && !!issueForm, String(certPage.status));
  const issued = await post("/certificates", "teacher", issueForm, {
    student_id: "u-student", title: certTitle, description: `${marker} citation`, signer: "Audit Teacher", template: "modern",
  });
  const cert = await one("SELECT * FROM records WHERE app = 'certificates' AND title = $1 AND school_id = 's-northfield' ORDER BY created_at DESC LIMIT 1", certTitle);
  certId = cert?.id || "";
  const certMeta = metaOf(cert?.meta);
  check("certificate issue persists issued status, template and a code", [303, 302, 307].includes(issued.status) && !!certId && cert?.status === "issued" && certMeta.template === "modern" && /^[A-F0-9]{12}$/.test(String(certMeta.verification_code || "")), String(issued.status));

  const detail = await get(`/certificates/${certId}`);
  const revokeCertForm = findForm(detail.text, ["certificate_id", "reason"], "Revoke certificate");
  check("certificate detail renders code, verify and revoke controls", detail.status === 200 && detail.text.includes(String(certMeta.verification_code)) && detail.text.includes("Verify") && !!revokeCertForm, String(detail.status));
  const verified = await get(`/certificates/verify?code=${encodeURIComponent(String(certMeta.verification_code))}`, "student");
  check("verification code finds the issued certificate", verified.status === 200 && verified.text.includes(certTitle) && verified.text.includes("Valid record"), String(verified.status));
  const wrongCode = await get(`/certificates/verify?code=NOT-A-REAL-CODE-${suffix}`, "student");
  check("unknown code shows no certificate", wrongCode.status === 200 && wrongCode.text.includes("No certificate in your school matches this code"));
  const studentDetail = await get(`/certificates/${certId}`, "student");
  check("student can open their issued certificate", studentDetail.status === 200 && studentDetail.text.includes(certTitle), String(studentDetail.status));

  const revokedCert = await post(`/certificates/${certId}`, "teacher", revokeCertForm, { reason: `${marker} reason` });
  const revokedRow = await one("SELECT status, meta FROM records WHERE id = $1", certId);
  const revokedMeta = metaOf(revokedRow?.meta);
  const studentAfterCertRevoke = await get("/certificates", "student");
  const revokedStudentDetail = await get(`/certificates/${certId}`, "student");
  check("certificate revoke persists reason and hides it from the student", [303, 302, 307].includes(revokedCert.status) && revokedRow?.status === "revoked" && revokedMeta.revoked_reason === `${marker} reason` && !studentAfterCertRevoke.text.includes(certTitle) && revokedStudentDetail.status === 404, String(revokedCert.status));
  const revokedVerify = await get(`/certificates/verify?code=${encodeURIComponent(String(certMeta.verification_code))}`, "student");
  check("verification reports a revoked certificate", revokedVerify.text.includes("Revoked") && revokedVerify.text.includes(`${marker} reason`));
  const audit = await one("SELECT 1 FROM audit_logs WHERE action = 'certificate.revoke' AND target = $1", certId);
  check("certificate revoke writes an audit entry", !!audit);

  const teacherRevoked = await get(`/certificates/${certId}`);
  const restoreForm = findForm(teacherRevoked.text, ["certificate_id"], "Restore");
  check("issuer sees the revoked record and restore control", teacherRevoked.status === 200 && teacherRevoked.text.includes("Revoked certificate") && !!restoreForm, String(teacherRevoked.status));
  const forgedRestore = await post(`/certificates/${certId}`, "student", restoreForm, { certificate_id: certId });
  const stillRevoked = await one("SELECT status FROM records WHERE id = $1", certId);
  check("student cannot restore a revoked certificate", [302, 303, 307, 500].includes(forgedRestore.status) && stillRevoked?.status === "revoked", String(forgedRestore.status));

  const restored = await post(`/certificates/${certId}`, "teacher", restoreForm, { certificate_id: certId });
  const restoredRow = await one("SELECT status FROM records WHERE id = $1", certId);
  const studentRestored = await get("/certificates", "student");
  check("restore returns the certificate to the student", [303, 302, 307].includes(restored.status) && restoredRow?.status === "issued" && studentRestored.text.includes(certTitle), String(restored.status));

  const otherVerify = await get(`/certificates/verify?code=${encodeURIComponent(String(certMeta.verification_code))}`, "other");
  const otherDetail = await get(`/certificates/${certId}`, "other");
  check("another school cannot verify or open the certificate", otherVerify.text.includes("No certificate in your school matches this code") && otherDetail.status === 404, `${otherVerify.status}/${otherDetail.status}`);

  const history = await get(`/notes?note=${noteId}`);
  check("note history renders the saved version", history.status === 200 && history.text.includes("Version history") && history.text.includes("Earlier version"), String(history.status));
} catch (error) {
  failed++;
  console.error("Notes/whiteboard/certificates audit crashed:", error);
} finally {
  try {
    if (certId) {
      await pool.query("DELETE FROM notifications WHERE link = $1 AND created_at >= $2", [`/certificates/${certId}`, started]);
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [certId, started]);
      await pool.query("DELETE FROM records WHERE id = $1", [certId]);
    }
    if (noteId) {
      await pool.query("DELETE FROM notifications WHERE link LIKE $1 AND created_at >= $2", [`/notes?note=${noteId}%`, started]);
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [noteId, started]);
      await pool.query("DELETE FROM records WHERE app IN ('note_share','note_revision') AND title = $1", [noteId]);
      await pool.query("DELETE FROM records WHERE id = $1 AND app = 'notes'", [noteId]);
    }
    await pool.query("DELETE FROM notifications WHERE link LIKE $1 AND created_at >= $2", [`/whiteboard/view/${boardId}%`, started]);
    await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [boardId, started]);
    await pool.query("DELETE FROM records WHERE app = 'whiteboard_share' AND title = $1", [boardId]);
    await pool.query("DELETE FROM records WHERE id = $1 AND app = 'whiteboard'", [boardId]);
    await pool.query("DELETE FROM notifications WHERE (title LIKE $1 OR body LIKE $1) AND created_at >= $2", [`%${marker}%`, started]);
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nNotes/whiteboard/certificates suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
