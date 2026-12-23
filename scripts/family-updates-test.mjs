/**
 * Family update center audit: create, edit, review, publish, view, search,
 * organize, share, notify, acknowledge, history and scoped CSV report.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/family-updates-test.mjs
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
const title = `Family Audit ${suffix}`;
const editedTitle = `Family Audit Edited ${suffix}`;
const body = `Please review the updated laboratory schedule. Unique ${suffix}.`;
const tokens = {
  teacher: `family-teacher-${suffix}`,
  parent: `family-parent-${suffix}`,
  other: `family-other-${suffix}`,
  student: `family-student-${suffix}`,
};

function cookie(role) {
  return `schoolink_session=${tokens[role]}`;
}

async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text() };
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

function findForm(html, required, mustContain = "", notContain = "") {
  return parseForms(html).find((f) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(f.inputs, name)) &&
    (!mustContain || f.html.includes(mustContain)) &&
    (!notContain || !f.html.includes(notContain))
  );
}

async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No matching form on ${path}`);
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

const { rows: classRows } = await pool.query("SELECT id FROM classes WHERE teacher_id = 'u-teacher' AND school_id = 's-northfield' ORDER BY id");
const otherClass = classRows.find((row) => row.id !== "c-bio")?.id || "c-bio";

try {
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, "u-teacher"],
    [tokens.parent, "u-parent"],
    [tokens.other, "u-teacher2"],
    [tokens.student, "u-student"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  const list = await get("/connect?tab=family", "teacher");
  check("Teacher opens the family update tab", list.status === 200 && list.text.includes("Family updates"), String(list.status));
  const createForm = findForm(list.text, ["title", "body", "audience", "class_id"], "Save draft");
  check("Create form is rendered", !!createForm);

  await post("/connect?tab=family", "teacher", createForm, {
    title, body, category: "Academics", audience: "class", class_id: "c-bio", priority: "high", require_ack: "1",
  });
  const created = (await pool.query(
    "SELECT * FROM records WHERE app='family_update' AND school_id='s-northfield' AND title=$1 ORDER BY created_at DESC LIMIT 1",
    [title]
  )).rows[0];
  await post("/connect?tab=family", "teacher", createForm, {
    title: `School Scope Abuse ${suffix}`, body: "This must not be stored.", category: "General", audience: "school", class_id: "", priority: "normal",
  });
  const schoolAbuse = (await pool.query("SELECT COUNT(*)::int AS n FROM records WHERE app='family_update' AND title=$1", [`School Scope Abuse ${suffix}`])).rows[0].n;
  check("Teacher cannot create a whole-school update", schoolAbuse === 0);
  check("Create stores a class-scoped draft", !!created && created.status === "draft" && created.visibility === "class", created?.status);
  const meta = JSON.parse(created?.meta || "{}");
  check("Create keeps class, priority and acknowledgement", meta.class_id === "c-bio" && meta.priority === "high" && meta.require_ack === true);

  const detail = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  check("Author views the draft detail", detail.status === 200 && detail.text.includes(title) && detail.text.includes(body));
  check("Review and publish action is available", detail.text.includes("Review and publish") && detail.text.includes("family_update"));

  const editForm = findForm(detail.text, ["update_id", "title", "body", "category", "priority"], "Save changes");
  await post("/connect?tab=family", "teacher", editForm, {
    update_id: created.id, title: editedTitle, body: `${body} Revised.`, category: "Events", priority: "normal", require_ack: "1",
  });
  const edited = (await pool.query("SELECT * FROM records WHERE id=$1", [created.id])).rows[0];
  check("Edit updates the title, body and category", edited?.title === editedTitle && edited?.body.includes("Revised") && edited?.subtitle === "Events");

  const afterEdit = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  const publishForm = findForm(afterEdit.text, ["update_id", "confirmed"], "Review and publish");
  await post("/connect?tab=family", "teacher", publishForm, { update_id: created.id, confirmed: "1" });
  const published = (await pool.query("SELECT * FROM records WHERE id=$1", [created.id])).rows[0];
  check("Review publishes the update", published?.status === "published" && JSON.parse(published.meta || "{}").published_at);

  const parentView = await get(`/connect?tab=family&family_update=${created.id}`, "parent");
  check("Verified guardian sees the published update", parentView.status === 200 && parentView.text.includes(editedTitle) && parentView.text.includes("I have read this update"));
  check("Guardian has no staff review controls", !parentView.text.includes("Review and publish") && !parentView.text.includes("Edit update"));
  const ackForm = findForm(parentView.text, ["update_id"], "I have read this update");
  await post("/connect?tab=family", "parent", ackForm, { update_id: created.id });
  const ack = (await pool.query("SELECT COUNT(*)::int AS n FROM record_responses WHERE record_id=$1 AND user_id='u-parent'", [created.id])).rows[0].n;
  check("Guardian acknowledgement is stored", ack === 1);

  const afterAck = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  check("Author sees the acknowledgement count", afterAck.text.includes("Acknowledgement receipts") && afterAck.text.includes("1"));

  const notifyForm = findForm(afterAck.text, ["update_id"], "Notify families");
  await post("/connect?tab=family", "teacher", notifyForm, { update_id: created.id });
  const notification = (await pool.query(
    "SELECT COUNT(*)::int AS n FROM notifications WHERE user_id='u-parent' AND title=$1 AND link LIKE $2",
    [`Family update: ${editedTitle}`, `%${created.id}%`]
  )).rows[0].n;
  const notified = (await pool.query("SELECT meta FROM records WHERE id=$1", [created.id])).rows[0].meta;
  check("Notify creates a guardian in-app notification", notification > 0);
  check("Notify records the delivery time", !!JSON.parse(notified || "{}").notified_at);

  const search = await get(`/connect?tab=family&family_q=${encodeURIComponent(suffix)}`, "teacher");
  check("Search finds the update by unique text", search.status === 200 && search.text.includes(editedTitle));
  const empty = await get("/connect?tab=family&family_q=zz-no-such-family-update", "teacher");
  check("Search excludes non-matching updates", !empty.text.includes(editedTitle));

  const pinForm = findForm(afterAck.text, ["update_id"], ">Pin<", ">Unpin<");
  await post("/connect?tab=family", "teacher", pinForm, { update_id: created.id });
  const pinned = JSON.parse((await pool.query("SELECT meta FROM records WHERE id=$1", [created.id])).rows[0].meta || "{}").pinned;
  check("Organize pins the update", pinned === true);

  const detailPinned = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  const shareForm = findForm(detailPinned.text, ["update_id", "audience", "class_id"], "Update audience");
  check("Share form is available to the author", !!shareForm);
  await post("/connect?tab=family", "teacher", shareForm, { update_id: created.id, audience: "class", class_id: otherClass });
  const sharedMeta = JSON.parse((await pool.query("SELECT meta FROM records WHERE id=$1", [created.id])).rows[0].meta || "{}");
  check("Share changes the class audience", sharedMeta.class_id === otherClass);
  const parentAfterShare = await get(`/connect?tab=family&family_update=${created.id}`, "parent");
  check("Unrelated class guardian no longer sees the update", !parentAfterShare.text.includes(editedTitle));

  const sharedBackPage = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  await post("/connect?tab=family", "teacher", findForm(sharedBackPage.text, ["update_id", "audience", "class_id"], "Update audience"), { update_id: created.id, audience: "class", class_id: "c-bio" });
  check("Re-sharing returns a published update to review",
    (await pool.query("SELECT status FROM records WHERE id=$1", [created.id])).rows[0].status === "draft");
  const republishPage = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  await post("/connect?tab=family", "teacher", findForm(republishPage.text, ["update_id", "confirmed"], "Review and publish"), { update_id: created.id, confirmed: "1" });

  const parentReport = await fetch(`${BASE}/api/family-updates/export?family_q=${encodeURIComponent(suffix)}`, { headers: { Cookie: cookie("parent") } });
  const parentCsv = await parentReport.text();
  check("Guardian report exports the scoped update", parentReport.status === 200 && (parentReport.headers.get("content-type") || "").includes("text/csv") && parentCsv.includes(editedTitle));
  check("Report is private and no-store", (parentReport.headers.get("cache-control") || "").includes("no-store"));
  const otherReport = await fetch(`${BASE}/api/family-updates/export?family_q=${encodeURIComponent(suffix)}`, { headers: { Cookie: cookie("other") } });
  const otherCsv = await otherReport.text();
  check("Other-school report cannot read the update", otherReport.status === 200 && !otherCsv.includes(editedTitle));

  const otherView = await get(`/connect?tab=family&family_update=${created.id}`, "other");
  check("Other-school teacher cannot open the detail", !otherView.text.includes(editedTitle));
  const studentView = await get(`/connect?tab=family&family_update=${created.id}`, "student");
  check("Student cannot open family updates", !studentView.text.includes("Create a family update"));
  const studentReport = await fetch(`${BASE}/api/family-updates/export`, { headers: { Cookie: cookie("student") } });
  check("Student report is denied", studentReport.status === 403, String(studentReport.status));

  const history = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  check("History shows create, publish, share and notify actions",
    history.text.includes("family_update.create") && history.text.includes("family_update.review.publish") &&
    history.text.includes("family_update.share") && history.text.includes("family_update.notify"));

  const exportTeacher = await fetch(`${BASE}/api/family-updates/export`, { headers: { Cookie: cookie("teacher") } });
  const teacherCsv = await exportTeacher.text();
  check("Teacher report includes acknowledgement and audience columns",
    exportTeacher.status === 200 && teacherCsv.includes("acknowledgements") && teacherCsv.includes(editedTitle));

  const beforePublishedEdit = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  const publishedEditForm = findForm(beforePublishedEdit.text, ["update_id", "title", "body", "category", "priority"], "Save changes");
  await post("/connect?tab=family", "teacher", publishedEditForm, {
    update_id: created.id, title: `${editedTitle} Final`, body: `${body} Final revision.`, category: "Events", priority: "normal", require_ack: "1",
  });
  check("Editing a published update returns it to review",
    (await pool.query("SELECT status FROM records WHERE id=$1", [created.id])).rows[0].status === "draft");
  await post("/connect?tab=family", "teacher", findForm((await get(`/connect?tab=family&family_update=${created.id}`, "teacher")).text, ["update_id", "confirmed"], "Review and publish"), { update_id: created.id, confirmed: "1" });

  const detailBeforeArchive = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  const archiveForm = findForm(detailBeforeArchive.text, ["update_id"], ">Archive<");
  await post("/connect?tab=family", "teacher", archiveForm, { update_id: created.id });
  check("Archive removes the update from the active library",
    (await pool.query("SELECT status FROM records WHERE id=$1", [created.id])).rows[0].status === "archived");
  const restorePage = await get(`/connect?tab=family&family_update=${created.id}`, "teacher");
  const restoreForm = findForm(restorePage.text, ["update_id"], ">Restore<");
  await post("/connect?tab=family", "teacher", restoreForm, { update_id: created.id });
  check("Restore returns the update to draft", (await pool.query("SELECT status FROM records WHERE id=$1", [created.id])).rows[0].status === "draft");
} catch (error) {
  failed++;
  console.error("Family updates audit crashed:", error);
} finally {
  const ids = (await pool.query("SELECT id FROM records WHERE app='family_update' AND title LIKE $1", [`%${suffix}%`])).rows.map((row) => row.id);
  if (ids.length) {
    await pool.query("DELETE FROM record_responses WHERE record_id = ANY($1)", [ids]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]);
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1", [`Family update: %${suffix}%`]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nFamily updates suite: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
