/**
 * Classroom management wave 12 audit. Real forms, real records, role and
 * school checks. Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/classroom-wave12-test.mjs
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
const marker = `W12 Class ${suffix}`;
const tokens = {
  teacher: `w12c-teacher-${suffix}`,
  teacher3: `w12c-teacher3-${suffix}`,
  other: `w12c-other-${suffix}`,
  student: `w12c-student-${suffix}`,
  student2: `w12c-student2-${suffix}`,
  parent: `w12c-parent-${suffix}`,
  admin: `w12c-admin-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const CL = "c-bio";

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
function findAppForm(html, app, label, required = []) {
  return parseForms(html).find((form) =>
    form.html.includes(`name="app" value="${app}"`) && form.html.includes(label) &&
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name))
  );
}
function findByRecord(html, recordId, label) {
  return parseForms(html).find((form) => form.html.includes(`value="${recordId}"`) && form.html.includes(label));
}
async function get(path, role) {
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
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

const createdIds = [];
let settingsBackup = null;
const started = new Date().toISOString();
let teacher, teacher3, other, student, student2, parent, admin;

try {
  teacher = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher3");
  other = await one("SELECT id, school_id FROM users WHERE id = $1", "u-teacher2");
  student = await one("SELECT id, name, school_id FROM users WHERE id = $1", "u-student");
  student2 = await one("SELECT id, name, school_id FROM users WHERE id = $1", "u-student2");
  parent = await one("SELECT id, school_id FROM users WHERE id = $1", "u-parent");
  admin = await one("SELECT id, school_id FROM users WHERE id = $1 AND role IN ('admin','principal')", "u-admin");
  if (!teacher || !teacher3 || !other || !student || !parent || !admin) throw new Error("Classroom fixtures are missing.");
  settingsBackup = await one(
    "SELECT * FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1",
    teacher.school_id, CL
  );
  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.student, student.id], [tokens.student2, student2?.id || student.id], [tokens.parent, parent.id], [tokens.admin, admin.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE meta::jsonb ->> 'class_id' = $1 AND created_at >= $2 AND (action LIKE 'class.setup.%' OR action LIKE 'class.roster.%' OR action LIKE 'class.invite.%' OR action LIKE 'class.resource.%' OR action LIKE 'class.group.%' OR action LIKE 'class.participation.%')", [CL, started]);

  const manage = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("manage tab renders for the class teacher", manage.status === 200 && manage.text.includes("Manage Biology 10A") && manage.text.includes("Classroom setup plans"), `${manage.status}`);

  /* ------------------------------- Classroom setup ------------------------------- */
  const setupForm = findForm(manage.text, ["setup_title", "setup_theme", "setup_layout", "setup_rules", "setup_routines"], "Create setup plan");
  const setupTitle = `${marker} Setup`;
  await post(`/classroom/${CL}?tab=manage`, "teacher", setupForm, {
    setup_title: setupTitle, setup_theme: "Group work", setup_layout: "pods",
    setup_rules: `${marker} rules: enter quietly and wear goggles.`, setup_routines: "Bell ringer, lab groups, clean up", setup_notes: "Room 12",
  });
  const setup = await one("SELECT * FROM records WHERE app = 'class_setup_plan' AND title = $1 AND school_id = $2", setupTitle, teacher.school_id);
  if (setup) createdIds.push(setup.id);
  let setupMeta = JSON.parse(setup?.meta || "{}");
  check("[SK-0001] Create Classroom Setup", !!setup && setupMeta.class_id === CL && setupMeta.layout === "pods" && setup.body.includes(`${marker} rules`), setup ? "saved" : "missing");

  let page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  const setupEdit = findByRecord(page.text, setup?.id || "", "Save setup plan");
  await post(`/classroom/${CL}?tab=manage`, "teacher", setupEdit, {
    setup_title: `${setupTitle} v2`, setup_theme: "Station work", setup_layout: "stations",
    setup_rules: `${marker} rules revised`, setup_routines: "Rotate every 12 minutes", setup_notes: "Updated",
  });
  const setupAfter = await one("SELECT * FROM records WHERE id = $1", setup?.id || "");
  setupMeta = JSON.parse(setupAfter?.meta || "{}");
  check("[SK-0002] Edit Classroom Setup", setupMeta.layout === "stations" && setupAfter.title === `${setupTitle} v2` && String(setupAfter.body).includes("revised"), setupMeta.layout);

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0003] View Classroom Setup", page.text.includes(`${setupTitle} v2`) && page.text.includes("Station work"));

  const searched = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent(`${marker} Setup`)}`, "teacher");
  const missed = await get(`/classroom/${CL}?tab=manage&q=zzz-no-class-record-zzz`, "teacher");
  check("[SK-0004] Search Classroom Setup", searched.text.includes(`${setupTitle} v2`) && !missed.text.includes(`${setupTitle} v2`));

  const organize = findAppForm(page.text, "class_setup_plan", "Organise record");
  await post(`/classroom/${CL}?tab=manage`, "teacher", organize, { app: "class_setup_plan", record_id: setup.id, mode: "pin", label: "observation" });
  setupMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setup.id))?.meta || "{}");
  check("[SK-0005] Organize Classroom Setup", setupMeta.pinned === true && (setupMeta.labels || []).includes("observation"), JSON.stringify(setupMeta.labels || []));

  const share = findAppForm(page.text, "class_setup_plan", "Share record");
  await post(`/classroom/${CL}?tab=manage`, "teacher", share, {
    app: "class_setup_plan", record_id: setup.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} setup share`,
  });
  const setupShareNote = await one("SELECT id FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${setupTitle}%`);
  setupMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setup.id))?.meta || "{}");
  check("[SK-0006] Share Classroom Setup", !!setupShareNote && (setupMeta.shared_with || []).includes(teacher3.id));

  const notify = findAppForm(page.text, "class_setup_plan", "Notify record");
  await post(`/classroom/${CL}?tab=manage`, "teacher", notify, {
    app: "class_setup_plan", record_id: setup.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} setup notice`,
  });
  const setupNotice = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} setup notice`);
  check("[SK-0007] Notify Classroom Setup", !!setupNotice);

  const review = findAppForm(page.text, "class_setup_plan", "Review record");
  await post(`/classroom/${CL}?tab=manage`, "teacher", review, {
    app: "class_setup_plan", record_id: setup.id, decision: "approved", note: `${marker} setup checked`,
  });
  setupMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setup.id))?.meta || "{}");
  check("[SK-0008] Review Classroom Setup", setupMeta.review?.status === "approved" && setupMeta.review?.note === `${marker} setup checked`);

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0009] History Classroom Setup", ["class.setup.create", "class.setup.update", "class.setup.share", "class.setup.notify", "class.setup.review"].every((action) => page.text.includes(action)));

  const setupCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=setup`, "teacher");
  check("[SK-0010] Report Classroom Setup", setupCsv.status === 200 && setupCsv.text.includes(`${setupTitle} v2`) && /private, no-store/i.test(setupCsv.headers.get("cache-control") || ""), `${setupCsv.status}`);
  check("another school cannot read the class setup report", (await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=setup`, "other")).status === 403);

  /* -------------------------------- Roster notes -------------------------------- */
  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  const rosterForm = findForm(page.text, ["roster_student_id", "roster_category", "roster_note"], "Add roster note");
  await post(`/classroom/${CL}?tab=manage`, "teacher", rosterForm, {
    roster_student_id: student.id, roster_category: "support", roster_note: `${marker} roster note`, roster_follow_up: "2027-01-15",
  });
  const roster = await one("SELECT * FROM records WHERE app = 'class_roster_note' AND body = $1", `${marker} roster note`);
  if (roster) createdIds.push(roster.id);
  let rosterMeta = JSON.parse(roster?.meta || "{}");
  check("[SK-0011] Create Roster Management", !!roster && rosterMeta.student_id === student.id && roster.title === student.name && rosterMeta.follow_up === "2027-01-15", JSON.stringify({ title: roster?.title, expected: student.name, meta: rosterMeta }));

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  const rosterEdit = findByRecord(page.text, roster.id, "Save roster note");
  await post(`/classroom/${CL}?tab=manage`, "teacher", rosterEdit, {
    roster_student_id: student.id, roster_category: "celebration", roster_note: `${marker} roster edited`, roster_follow_up: "2027-02-01",
  });
  const rosterAfter = await one("SELECT * FROM records WHERE id = $1", roster.id);
  rosterMeta = JSON.parse(rosterAfter?.meta || "{}");
  check("[SK-0012] Edit Roster Management", rosterAfter.subtitle === "celebration" && rosterMeta.follow_up === "2027-02-01" && String(rosterAfter.body).includes("edited"));

  check("[SK-0013] View Roster Management", page.text.includes(`${marker} roster note`) || (await get(`/classroom/${CL}?tab=manage`, "teacher")).text.includes(`${marker} roster edited`));
  const rosterSearch = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent("roster edited")}`, "teacher");
  const rosterMiss = await get(`/classroom/${CL}?tab=manage&q=zzz-no-roster-zzz`, "teacher");
  check("[SK-0014] Search Roster Management", rosterSearch.text.includes(`${marker} roster edited`) && !rosterMiss.text.includes(`${marker} roster edited`));

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_roster_note", "Organise record"), { app: "class_roster_note", record_id: roster.id, mode: "pin", label: "family" });
  rosterMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", roster.id))?.meta || "{}");
  check("[SK-0015] Organize Roster Management", rosterMeta.pinned === true);

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [parent.id, `${marker} roster family`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_roster_note", "Share record"), {
    app: "class_roster_note", record_id: roster.id, audience: "families", message: `${marker} roster family`,
  });
  const familyShare = await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", parent.id, `${marker} roster family`);
  check("[SK-0016] Share Roster Management", !!familyShare);

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_roster_note", "Notify record"), {
    app: "class_roster_note", record_id: roster.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} roster staff`,
  });
  check("[SK-0017] Notify Roster Management", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} roster staff`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_roster_note", "Review record"), {
    app: "class_roster_note", record_id: roster.id, decision: "approved", note: `${marker} roster review`,
  });
  rosterMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", roster.id))?.meta || "{}");
  check("[SK-0018] Review Roster Management", rosterMeta.review?.status === "approved");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0019] History Roster Management", ["class.roster.create", "class.roster.update", "class.roster.share", "class.roster.notify", "class.roster.review"].every((action) => page.text.includes(action)));

  const rosterCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=roster`, "teacher");
  check("[SK-0020] Report Roster Management", rosterCsv.status === 200 && rosterCsv.text.includes(student.name) && rosterCsv.text.includes("celebration") && /private, no-store/i.test(rosterCsv.headers.get("cache-control") || ""));

  const badRoster = await post(`/classroom/${CL}?tab=manage`, "teacher", rosterForm, {
    roster_student_id: teacher3.id, roster_category: "support", roster_note: `${marker} invalid student`,
  });
  check("roster rejects a user who is not an enrolled student", [302, 303, 307].includes(badRoster.status) && !(await one("SELECT id FROM records WHERE body = $1", `${marker} invalid student`)));

  /* --------------------------------- invitations -------------------------------- */
  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  const inviteCode = `W12-${suffix.toUpperCase()}`;
  const inviteForm = findForm(page.text, ["invite_label", "invite_code", "invite_role", "invite_max_uses"], "Create invitation");
  await post(`/classroom/${CL}?tab=manage`, "teacher", inviteForm, {
    invite_label: `${marker} Invite`, invite_code: inviteCode, invite_role: "co_teacher", invite_max_uses: "12", invite_expires: "2027-03-01", invite_note: `${marker} invite note`,
  });
  const invite = await one("SELECT * FROM records WHERE app = 'class_invitation' AND title = $1", `${marker} Invite`);
  if (invite) createdIds.push(invite.id);
  let inviteMeta = JSON.parse(invite?.meta || "{}");
  check("[SK-0021] Create Enrollment And Invitations", !!invite && invite.subtitle === inviteCode && inviteMeta.role === "co_teacher" && inviteMeta.max_uses === 12);

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, invite.id, "Save invitation"), {
    invite_label: `${marker} Invite v2`, invite_code: inviteCode, invite_role: "co_teacher", invite_max_uses: "20", invite_expires: "2027-04-01", invite_note: `${marker} invite edited`,
  });
  const inviteAfter = await one("SELECT * FROM records WHERE id = $1", invite.id);
  inviteMeta = JSON.parse(inviteAfter?.meta || "{}");
  check("[SK-0022] Edit Enrollment And Invitations", inviteAfter.title === `${marker} Invite v2` && inviteMeta.max_uses === 20 && inviteMeta.expires_on === "2027-04-01");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0023] View Enrollment And Invitations", page.text.includes(inviteCode) && page.text.includes(`${marker} Invite v2`));
  const inviteSearch = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent(inviteCode)}`, "teacher");
  check("[SK-0024] Search Enrollment And Invitations", inviteSearch.text.includes(inviteCode));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_invitation", "Organise record"), { app: "class_invitation", record_id: invite.id, mode: "label", label: "spring" });
  inviteMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", invite.id))?.meta || "{}");
  check("[SK-0025] Organize Enrollment And Invitations", (inviteMeta.labels || []).includes("spring"));

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [teacher3.id, `${marker} invite share`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_invitation", "Share record"), {
    app: "class_invitation", record_id: invite.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} invite share`,
  });
  check("[SK-0026] Share Enrollment And Invitations", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} invite share`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_invitation", "Notify record"), {
    app: "class_invitation", record_id: invite.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} invite notice`,
  });
  check("[SK-0027] Notify Enrollment And Invitations", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} invite notice`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_invitation", "Review record"), {
    app: "class_invitation", record_id: invite.id, decision: "approved", note: `${marker} invite review`,
  });
  inviteMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", invite.id))?.meta || "{}");
  check("[SK-0028] Review Enrollment And Invitations", inviteMeta.review?.status === "approved");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0029] History Enrollment And Invitations", ["class.invite.create", "class.invite.update", "class.invite.share", "class.invite.notify", "class.invite.review"].every((action) => page.text.includes(action)));

  const inviteCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=invites`, "teacher");
  check("[SK-0030] Report Enrollment And Invitations", inviteCsv.status === 200 && inviteCsv.text.includes(inviteCode) && /private, no-store/i.test(inviteCsv.headers.get("cache-control") || ""));

  const duplicate = await post(`/classroom/${CL}?tab=manage`, "teacher", inviteForm, {
    invite_label: `${marker} Duplicate`, invite_code: inviteCode, invite_role: "student", invite_max_uses: "5", invite_expires: "", invite_note: "",
  });
  check("duplicate invitation codes are rejected", [302, 303, 307].includes(duplicate.status) && !(await one("SELECT id FROM records WHERE title = $1", `${marker} Duplicate`)));

  /* ---------------------------------- resources --------------------------------- */
  const resourcePage = await get(`/classroom/${CL}?tab=resources`, "teacher");
  const resourceForm = findForm(resourcePage.text, ["title", "url", "body"], "Publish resource");
  const resourceTitle = `${marker} Resource`;
  await post(`/classroom/${CL}?tab=resources`, "teacher", resourceForm, { title: resourceTitle, url: "https://example.org/class", body: `${marker} resource body` });
  const resource = await one("SELECT * FROM records WHERE app = 'class_resource' AND title = $1", resourceTitle);
  if (resource) createdIds.push(resource.id);
  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, resource.id, "Save resource"), {
    resource_title: `${resourceTitle} v2`, resource_url: "https://example.org/class-v2", resource_body: `${marker} resource edited`,
  });
  const resourceAfter = await one("SELECT * FROM records WHERE id = $1", resource.id);
  const resourceMeta = JSON.parse(resourceAfter?.meta || "{}");
  check("[SK-0042] Edit Classroom Resources", resourceAfter.title === `${resourceTitle} v2` && resourceMeta.url === "https://example.org/class-v2" && String(resourceAfter.body).includes("edited"));
  check("[SK-0043] View Classroom Resources", page.text.includes(`${marker} resource body`));

  const resSearch = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent("resource edited")}`, "teacher");
  const resMiss = await get(`/classroom/${CL}?tab=manage&q=zzz-no-resource-zzz`, "teacher");
  check("[SK-0044] Search Classroom Resources", resSearch.text.includes(`${resourceTitle} v2`) && !resMiss.text.includes(`${resourceTitle} v2`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_resource", "Organise record"), { app: "class_resource", record_id: resource.id, mode: "pin" });
  check("[SK-0045] Organize Classroom Resources", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", resource.id))?.meta || "{}").pinned === true);

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [parent.id, `${marker} resource family`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_resource", "Notify record"), {
    app: "class_resource", record_id: resource.id, audience: "families", message: `${marker} resource family`,
  });
  check("[SK-0047] Notify Classroom Resources", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", parent.id, `${marker} resource family`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_resource", "Review record"), {
    app: "class_resource", record_id: resource.id, decision: "changes_requested", note: `${marker} resource review`,
  });
  check("[SK-0048] Review Classroom Resources", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", resource.id))?.meta || "{}").review?.status === "changes_requested");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0049] History Classroom Resources", ["class.resource.create", "class.resource.update", "class.resource.notify", "class.resource.review"].every((action) => page.text.includes(action)));

  const resCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=resources`, "teacher");
  check("[SK-0050] Report Classroom Resources", resCsv.status === 200 && resCsv.text.includes(`${resourceTitle} v2`) && /private, no-store/i.test(resCsv.headers.get("cache-control") || ""));

  /* ----------------------------------- groups ---------------------------------- */
  const groupPage = await get(`/classroom/${CL}?tab=groups`, "teacher");
  const groupForm = findForm(groupPage.text, ["name", "members"], "Create group");
  const groupTitle = `${marker} Group`;
  await post(`/classroom/${CL}?tab=groups`, "teacher", groupForm, { name: groupTitle, class_id: CL, members: [student.id, student2?.id || ""].filter(Boolean) });
  const group = await one("SELECT * FROM records WHERE app = 'class_group' AND title = $1", groupTitle);
  if (group) createdIds.push(group.id);
  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, group.id, "Save group"), {
    group_title: `${groupTitle} v2`, group_members: [student.id, student2?.id || ""].filter(Boolean).join(", "),
  });
  const groupAfter = await one("SELECT * FROM records WHERE id = $1", group.id);
  const groupMeta = JSON.parse(groupAfter?.meta || "{}");
  check("[SK-0062] Edit Group Management", groupAfter.title === `${groupTitle} v2` && (groupMeta.members || []).includes(student.id));
  check("[SK-0063] View Group Management", page.text.includes(`${marker} Group`));

  const groupSearch = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent("Group v2")}`, "teacher");
  const groupMiss = await get(`/classroom/${CL}?tab=manage&q=zzz-no-group-zzz`, "teacher");
  check("[SK-0064] Search Group Management", groupSearch.text.includes(`${groupTitle} v2`) && !groupMiss.text.includes(`${groupTitle} v2`));

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [teacher3.id, `${marker} group share`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_group", "Share record"), {
    app: "class_group", record_id: group.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} group share`,
  });
  check("[SK-0066] Share Group Management", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} group share`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_group", "Notify record"), {
    app: "class_group", record_id: group.id, audience: "staff", staff_ids: teacher3.id, message: `${marker} group notice`,
  });
  check("[SK-0067] Notify Group Management", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", teacher3.id, `${marker} group notice`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_group", "Review record"), {
    app: "class_group", record_id: group.id, decision: "approved", note: `${marker} group review`,
  });
  check("[SK-0068] Review Group Management", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", group.id))?.meta || "{}").review?.status === "approved");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0069] History Group Management", ["class.group.create", "class.group.update", "class.group.notify", "class.group.review"].every((action) => page.text.includes(action)));

  const groupCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=groups`, "teacher");
  check("[SK-0070] Report Group Management", groupCsv.status === 200 && groupCsv.text.includes(`${groupTitle} v2`) && /private, no-store/i.test(groupCsv.headers.get("cache-control") || ""));

  const badGroup = await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, group.id, "Save group"), {
    group_title: groupAfter.title, group_members: teacher3.id,
  });
  check("group rejects a member who is not on the roster", [302, 303, 307].includes(badGroup.status) && String((await one("SELECT meta FROM records WHERE id = $1", group.id))?.meta).includes(student.id));

  /* -------------------------------- participation ------------------------------- */
  const partPage = await get(`/classroom/${CL}?tab=participation`, "teacher");
  const partForm = findForm(partPage.text, ["student_id", "points", "note"], "Save award");
  const partNote = `${marker} participation`;
  await post(`/classroom/${CL}?tab=participation`, "teacher", partForm, { student_id: student.id, points: "2", note: partNote });
  const participation = await one("SELECT * FROM records WHERE app = 'class_participation' AND body = $1", partNote);
  if (participation) createdIds.push(participation.id);
  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, participation.id, "Save participation"), {
    participation_points: "4", participation_note: `${marker} participation edited`,
  });
  const partAfter = await one("SELECT * FROM records WHERE id = $1", participation.id);
  check("[SK-0072] Edit Participation Tracking", partAfter.subtitle === "4" && String(partAfter.body).includes("edited"), partAfter?.subtitle);

  const partSearch = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent("participation edited")}`, "teacher");
  const partMiss = await get(`/classroom/${CL}?tab=manage&q=zzz-no-part-zzz`, "teacher");
  check("[SK-0074] Search Participation Tracking", partSearch.text.includes(`${marker} participation edited`) && !partMiss.text.includes(`${marker} participation edited`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_participation", "Organise record"), { app: "class_participation", record_id: participation.id, mode: "pin" });
  check("[SK-0075] Organize Participation Tracking", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", participation.id))?.meta || "{}").pinned === true);

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [parent.id, `${marker} part family`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_participation", "Share record"), {
    app: "class_participation", record_id: participation.id, audience: "families", message: `${marker} part family`,
  });
  check("[SK-0076] Share Participation Tracking", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", parent.id, `${marker} part family`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_participation", "Notify record"), {
    app: "class_participation", record_id: participation.id, audience: "families", message: `${marker} part notice`,
  });
  check("[SK-0077] Notify Participation Tracking", !!await one("SELECT id FROM notifications WHERE user_id = $1 AND body = $2", parent.id, `${marker} part notice`));

  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_participation", "Review record"), {
    app: "class_participation", record_id: participation.id, decision: "approved", note: `${marker} part review`,
  });
  check("[SK-0078] Review Participation Tracking", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", participation.id))?.meta || "{}").review?.status === "approved");

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  check("[SK-0079] History Participation Tracking", ["class.participation.save", "class.participation.update", "class.participation.share", "class.participation.review"].every((action) => page.text.includes(action)));

  const partCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=participation`, "teacher");
  check("[SK-0080] Report Participation Tracking", partCsv.status === 200 && partCsv.text.includes("4") && /private, no-store/i.test(partCsv.headers.get("cache-control") || ""));

  /* ---------------------------------- settings --------------------------------- */
  const settingsPage = await get(`/classroom/${CL}?tab=settings`, "teacher");
  const settingsForm = findForm(settingsPage.text, ["syllabus", "grading_policy", "late_policy", "family_note"]);
  await post(`/classroom/${CL}?tab=settings`, "teacher", settingsForm, {
    syllabus: "Updated class guide for the review.", grading_policy: "40% assignments, 30% labs, 30% assessments.",
    late_policy: "penalty", family_note: "Ask questions any school day.",
  });
  const settings = await one(
    "SELECT * FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2 ORDER BY updated_at DESC LIMIT 1",
    teacher.school_id, CL
  );
  if (settings) createdIds.push(settings.id);

  page = await get(`/classroom/${CL}?tab=manage&q=${encodeURIComponent("Class settings")}`, "teacher");
  check("[SK-0094] Search Classroom Settings", !!settings && page.text.includes("Class settings") && page.text.includes("Updated class guide for the review."));

  await pool.query("DELETE FROM notifications WHERE user_id = $1 AND body = $2", [teacher3.id, `${marker} settings notice`]);
  await post(`/classroom/${CL}?tab=manage`, "teacher", findAppForm(page.text, "class_settings", "Organise record"), { app: "class_settings", record_id: settings.id, mode: "pin" });
  check("[SK-0095] Organize Classroom Settings", JSON.parse((await one("SELECT meta FROM records WHERE id = $1", settings.id))?.meta || "{}").pinned === true);

  page = await get(`/classroom/${CL}?tab=manage`, "teacher");
  await post(`/classroom/${CL}?tab=manage`, "teacher", findByRecord(page.text, settings.id, "Review settings"), {
    decision: "approved", note: `${marker} settings review`,
  });
  const settingsMeta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", settings.id))?.meta || "{}");
  check("[SK-0098] Review Classroom Settings", settingsMeta.review?.status === "approved" && settingsMeta.syllabus === "Updated class guide for the review.");

  const settingsCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=settings`, "teacher");
  check("[SK-0100] Report Classroom Settings", settingsCsv.status === 200 && settingsCsv.text.includes("Class settings") && /private, no-store/i.test(settingsCsv.headers.get("cache-control") || ""));

  /* ---------------------------------- security --------------------------------- */
  const studentManage = await get(`/classroom/${CL}?tab=manage`, "student");
  check("students cannot open the class manage panel", studentManage.status === 200 && !studentManage.text.includes("Classroom setup plans"));

  const colleagueManage = await get(`/classroom/${CL}?tab=manage`, "teacher3");
  check("another teacher cannot open the class manage panel", [200, 404].includes(colleagueManage.status) && !colleagueManage.text.includes("Classroom setup plans"));

  const otherClass = await get(`/classroom/${CL}?tab=manage`, "other");
  check("another school cannot open the class", otherClass.status === 404);

  const studentCsv = await get(`/api/classroom/toolkit/export?class_id=${CL}&topic=setup`, "student");
  check("students cannot export the class report", studentCsv.status === 403);

  const countBefore = Number((await one("SELECT COUNT(*)::int AS n FROM records WHERE body = $1", `${marker} forbidden`)).n);
  await post(`/classroom/${CL}?tab=manage`, "student", setupForm, { setup_title: `${marker} Forbidden`, setup_rules: `${marker} forbidden`, setup_layout: "rows" });
  const countAfter = Number((await one("SELECT COUNT(*)::int AS n FROM records WHERE body = $1", `${marker} forbidden`)).n);
  check("students cannot create a class setup plan", countAfter === countBefore);

  const teacher3Post = await post(`/classroom/${CL}?tab=manage`, "teacher3", organize, { app: "class_setup_plan", record_id: setup.id, mode: "archive" });
  check("a colleague who is not on the teaching team cannot change the plan", [302, 303, 307, 404].includes(teacher3Post.status) && JSON.parse((await one("SELECT meta FROM records WHERE id = $1", setup.id))?.meta || "{}").archived !== true);

  const adminManage = await get(`/classroom/${CL}?tab=manage`, "admin");
  check("a school administrator can read the manage panel", adminManage.status === 200 && adminManage.text.includes("Classroom setup plans"));
} catch (error) {
  failed++;
  console.error("Classroom audit crashed:", error);
} finally {
  // Manual edits to the shared class guide are restored.
  if (settingsBackup) {
    await pool.query(
      "UPDATE records SET title=$2, subtitle=$3, body=$4, status=$5, visibility=$6, meta=$7, updated_at=$8 WHERE id=$1",
      [settingsBackup.id, settingsBackup.title, settingsBackup.subtitle, settingsBackup.body, settingsBackup.status, settingsBackup.visibility, settingsBackup.meta, settingsBackup.updated_at]
    ).catch(() => {});
  } else if (teacher) {
    await pool.query(
      "DELETE FROM records WHERE app = 'class_settings' AND school_id = $1 AND (meta::jsonb ->> 'class_id') = $2",
      [teacher.school_id, CL]
    ).catch(() => {});
  }
  await pool.query("DELETE FROM audit_logs WHERE target = ANY($1) AND created_at >= $2", [createdIds, started]).catch(() => {});
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  await pool.end();
}
console.log(`\nClassroom wave 12: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
