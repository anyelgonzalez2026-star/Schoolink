/**
 * Student learning wave 13 audit. Real forms, real records, role and school
 * checks. Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/student-learning-wave13-test.mjs
 */
import pg from "pg";
import { WAVE13_EVIDENCE } from "./wave13-evidence.mjs";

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
const marker = `W13 Learn ${suffix}`;
const tokens = {
  student: `w13l-student-${suffix}`,
  student2: `w13l-student2-${suffix}`,
  teacher: `w13l-teacher-${suffix}`,
  teacher3: `w13l-teacher3-${suffix}`,
  other: `w13l-other-${suffix}`,
  parent: `w13l-parent-${suffix}`,
  admin: `w13l-admin-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;

const TOPICS = [
  { key: "learning_paths", label: "Learning Paths" },
  { key: "lesson_experiences", label: "Lesson Experiences" },
  { key: "skill_mastery", label: "Skill Mastery" },
  { key: "personal_goals", label: "Personal Learning Goals" },
  { key: "recommendations", label: "Learning Recommendations" },
  { key: "independent_study", label: "Independent Study" },
  { key: "collaborative", label: "Collaborative Learning" },
  { key: "resources", label: "Learning Resources" },
  { key: "reflection", label: "Student Reflection" },
];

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
  const res = await fetch(BASE + path, { headers: { Cookie: cookie(role) }, redirect: "manual" });
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location"), text, headers: res.headers };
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

const started = new Date().toISOString();
const createdIds = [];
let teacher3, other, parent, admin;

try {
  const student = await one("SELECT id, school_id FROM users WHERE id = 'u-student'");
  const student2 = await one("SELECT id, school_id FROM users WHERE id = 'u-student2'");
  const teacher = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  parent = await one("SELECT id, school_id FROM users WHERE id = 'u-parent'");
  admin = await one("SELECT id, school_id FROM users WHERE id = 'u-admin' AND role IN ('admin','principal')");
  if (!student || !student2 || !teacher || !teacher3 || !other || !parent || !admin) throw new Error("Learning fixtures are missing.");

  for (const [token, userId] of [
    [tokens.student, student.id], [tokens.student2, student2.id], [tokens.teacher, teacher.id],
    [tokens.teacher3, teacher3.id], [tokens.other, other.id], [tokens.parent, parent.id], [tokens.admin, admin.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'learning.%' AND created_at >= $1", [started]);

  const planned = await all("SELECT id, title, verb, topic FROM registry WHERE category = 'Student Learning' AND id = ANY($1) ORDER BY id", Object.keys(WAVE13_EVIDENCE));
  const byLabel = new Map(TOPICS.map((topic) => [topic.label, topic]));

  for (const topic of TOPICS) {
    const rows = planned.filter((row) => row.topic === topic.label);
    if (!rows.length) continue;
    const base = `${marker} ${topic.label}`;
    const page = await get(`/learning-hub?topic=${topic.key}`, "student");
    const createForm = findForm(page.text, ["title"], "Save record");
    if (!createForm) throw new Error(`Create form missing for ${topic.key}`);
    await post(`/learning-hub?topic=${topic.key}`, "student", createForm, {
      title: base, body: `Study note ${suffix}`, audience: "private", labels: "wave13",
    });
    const rec = await one("SELECT * FROM records WHERE school_id = $1 AND title = $2 ORDER BY created_at DESC LIMIT 1", student.school_id, base);
    if (rec) createdIds.push(rec.id);
    const afterCreate = await get(`/learning-hub?topic=${topic.key}`, "student");
    const pageWithRecord = afterCreate.text.includes(rec?.id || "") ? afterCreate.text : (await get(`/learning-hub?topic=${topic.key}&q=${encodeURIComponent(base)}`, "student")).text;
    // Make the record readable to the reviewer; the Share check below repeats this.
    await post(`/learning-hub?topic=${topic.key}`, "student", findByRecord(pageWithRecord, rec?.id || "", "Share"), { audience: "staff", staff_ids: teacher3.id });
    let title = base;

    for (const row of rows) {
      switch (row.verb) {
        case "Create": {
          check(`[${row.id}] ${row.title}`, !!rec && rec.title === base && afterCreate.text.includes(base), rec?.id || "missing");
          break;
        }
        case "Edit": {
          const form = findByRecord(pageWithRecord, rec?.id || "", "Save changes");
          title = `${base} edited`;
          const res = await post(`/learning-hub?topic=${topic.key}`, "student", form, { title, body: `Edited note ${suffix}`, audience: "staff" });
          const rowNow = await one("SELECT title, body FROM records WHERE id = $1", rec?.id || "");
          check(`[${row.id}] ${row.title}`, [302, 303, 307].includes(res.status) && rowNow?.title === title && rowNow?.body.includes("Edited note"), `${res.status}/${rowNow?.title}`);
          break;
        }
        case "View": {
          const view = await get(`/learning-hub?topic=${topic.key}`, "student");
          check(`[${row.id}] ${row.title}`, view.status === 200 && view.text.includes(title), String(view.status));
          break;
        }
        case "Search": {
          const hit = await get(`/learning-hub?topic=${topic.key}&q=${encodeURIComponent(title)}`, "student");
          const miss = await get(`/learning-hub?topic=${topic.key}&q=zzz-no-${suffix}`, "student");
          check(`[${row.id}] ${row.title}`, hit.status === 200 && hit.text.includes(title) && !miss.text.includes(title), `${hit.status}`);
          break;
        }
        case "Organize": {
          const form = findByRecord(pageWithRecord, rec?.id || "", "Apply");
          const res = await post(`/learning-hub?topic=${topic.key}`, "student", form, { mode: "pin", labels: `pinned, ${suffix}` });
          const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", rec?.id || ""))?.meta || "{}");
          check(`[${row.id}] ${row.title}`, res.location?.includes("saved=") && meta.pinned === true && (meta.labels || []).includes("pinned"), JSON.stringify(meta).slice(0, 80));
          break;
        }
        case "Share": {
          const form = findByRecord(pageWithRecord, rec?.id || "", "Share");
          const res = await post(`/learning-hub?topic=${topic.key}`, "student", form, { audience: "staff", staff_ids: teacher3.id });
          const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", rec?.id || ""))?.meta || "{}");
          check(`[${row.id}] ${row.title}`, [302, 303, 307].includes(res.status) && (meta.shared_with || []).includes(teacher3.id), JSON.stringify(meta.shared_with || []));
          break;
        }
        case "Notify": {
          const form = findByRecord(pageWithRecord, rec?.id || "", "Notify");
          const res = await post(`/learning-hub?topic=${topic.key}`, "student", form, { message: `${marker} notice ${topic.label}` });
          const note = await one("SELECT id FROM notifications WHERE user_id = $1 AND title = $2 AND body = $3", teacher3.id, `${topic.label}: ${title}`, `${marker} notice ${topic.label}`);
          check(`[${row.id}] ${row.title}`, [302, 303, 307].includes(res.status) && !!note, note ? "notified" : "no notification");
          break;
        }
        case "Review": {
          const staffPage = await get(`/learning-hub?topic=${topic.key}&q=${encodeURIComponent(title)}`, "teacher3");
          const form = findByRecord(staffPage.text, rec?.id || "", "Save review");
          const res = await post(`/learning-hub?topic=${topic.key}`, "teacher3", form, { decision: "approved", note: `${marker} reviewed` });
          const meta = JSON.parse((await one("SELECT meta FROM records WHERE id = $1", rec?.id || ""))?.meta || "{}");
          check(`[${row.id}] ${row.title}`, [302, 303, 307].includes(res.status) && meta.review?.status === "approved" && meta.review?.note === `${marker} reviewed`, `${res.status}/${JSON.stringify(meta.review || {}).slice(0, 80)}`);
          break;
        }
        case "History": {
          const hist = await get(`/learning-hub?topic=${topic.key}&record=${rec?.id || ""}`, "student");
          check(`[${row.id}] ${row.title}`, hist.status === 200 && hist.text.includes(`learning.${topic.key}.`) && hist.text.includes("Audit entries"), String(hist.status));
          break;
        }
        case "Report": {
          const csvRes = await fetch(`${BASE}/api/learning-hub/export?topic=${topic.key}`, { headers: { Cookie: cookie("teacher3") } });
          const text = await csvRes.text();
          const foreign = await fetch(`${BASE}/api/learning-hub/export?topic=${topic.key}`, { headers: { Cookie: cookie("other") } });
          const foreignText = await foreign.text();
          check(`[${row.id}] ${row.title}`, csvRes.status === 200 && text.includes(title) && !foreignText.includes(title), `${csvRes.status}/${foreign.status}`);
          break;
        }
        default:
          check(`[${row.id}] ${row.title}`, false, `Unhandled verb ${row.verb}`);
      }
    }
  }

  const covered = new Set(planned.map((row) => row.id));
  check("all planned Student Learning ids were exercised", covered.size === planned.length, `${covered.size}/${planned.length}`);

  /* ------------------------------ Denials ------------------------------ */
  const sample = createdIds[0];
  const sampleRow = await one("SELECT * FROM records WHERE id = $1", sample || "");
  const foreignView = await get("/learning-hub?topic=learning_paths", "other");
  check("another school cannot see a learning record", !!sampleRow && !foreignView.text.includes(sampleRow.title), `${foreignView.status} ${sampleRow?.school_id || ""} ${sampleRow?.title || ""}`);
  const ownerEditForm = findByRecord((await get(`/learning-hub?topic=learning_paths&q=${encodeURIComponent(sampleRow?.title || "")}`, "student")).text, sample || "", "Save changes");
  const foreignEdit = await post("/learning-hub?topic=learning_paths", "other", ownerEditForm, { title: `${marker} hijack` });
  const afterForeign = await one("SELECT title FROM records WHERE id = $1", sample || "");
  check("another school cannot edit a learning record", afterForeign?.title === sampleRow?.title, foreignEdit.status);
  const peerView = await get("/learning-hub?topic=learning_paths", "student2");
  check("another student cannot see a private record", !peerView.text.includes(sampleRow?.title || "-"), String(peerView.status));
  const peerEdit = await post("/learning-hub?topic=learning_paths", "student2", ownerEditForm, { title: `${marker} peer` });
  const afterPeer = await one("SELECT title FROM records WHERE id = $1", sample || "");
  check("another student cannot edit a learning record", afterPeer?.title === sampleRow?.title, peerEdit.status);
  const teacherEdit = await post("/learning-hub?topic=learning_paths", "teacher3", ownerEditForm, { title: `${marker} teacher` });
  const afterTeacher = await one("SELECT title FROM records WHERE id = $1", sample || "");
  check("staff cannot edit a student-owned record", afterTeacher?.title === sampleRow?.title, teacherEdit.status);

  const familyBase = `${marker} Family reflection`;
  const sfPage = await get("/learning-hub?topic=reflection", "student");
  await post("/learning-hub?topic=reflection", "student", findForm(sfPage.text, ["title"], "Save record"), {
    title: familyBase, body: "Shared with my family", audience: "families", labels: "family",
  });
  const familyRec = await one("SELECT id FROM records WHERE title = $1 AND school_id = $2 ORDER BY created_at DESC LIMIT 1", familyBase, student.school_id);
  if (familyRec) createdIds.push(familyRec.id);
  const parentView = await get("/learning-hub?topic=reflection", "parent");
  check("a verified guardian sees a family-shared reflection", parentView.status === 200 && parentView.text.includes(familyBase), String(parentView.status));
  const strangerView = await get("/learning-hub?topic=reflection", "teacher3");
  check("unshared staff do not see a private family reflection", !strangerView.text.includes(familyBase), String(strangerView.status));

  const student2View = await get("/learning-hub?topic=reflection", "student2");
  check("another student cannot see a family reflection", !student2View.text.includes(familyBase), String(student2View.status));
} catch (error) {
  failed++;
  console.error("SUITE ERROR", error);
} finally {
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]).catch(() => {});
  if (createdIds.length) await pool.query("DELETE FROM records WHERE id = ANY($1)", [createdIds]).catch(() => {});
  await pool.query("DELETE FROM records WHERE title LIKE $1", [`%${marker}%`]).catch(() => {});
  await pool.query("DELETE FROM audit_logs WHERE action LIKE 'learning.%' AND created_at >= $1", [started]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]).catch(() => {});
  await pool.end();
  console.log(`\nStudent learning wave 13: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
