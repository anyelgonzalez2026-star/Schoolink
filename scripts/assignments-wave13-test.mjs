/**
 * Assignments and homework wave 13 audit. Real forms, records, roles and school
 * boundaries. Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/assignments-wave13-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3014").replace(/\/$/, "");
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
const marker = `W13 Homework ${suffix}`;
const tokens = {
  teacher: `w13a-teacher-${suffix}`,
  teacher3: `w13a-teacher3-${suffix}`,
  other: `w13a-other-${suffix}`,
  student: `w13a-student-${suffix}`,
  admin: `w13a-admin-${suffix}`,
  parent: `w13a-parent-${suffix}`,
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
      if (name && inputs[name] === undefined) inputs[name] = value;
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

const TOPICS = [
  {
    key: "creation", audit: "assign.creation", label: "Assignment plan", ids: {
      search: "SK-0104", organize: "SK-0105", share: "SK-0106", review: "SK-0108", history: "SK-0109", report: "SK-0110",
    },
  },
  {
    key: "instructions", audit: "assign.instructions", label: "Instructions", ids: {
      search: "SK-0114", organize: "SK-0115", share: "SK-0116", notify: "SK-0117", review: "SK-0118", history: "SK-0119", report: "SK-0120",
    },
  },
  {
    key: "submission", audit: "assign.submission", label: "Submission workflow", ids: {
      search: "SK-0124", organize: "SK-0125", share: "SK-0126", review: "SK-0128", history: "SK-0129", report: "SK-0130",
    },
  },
  {
    key: "deadline", audit: "assign.deadline", label: "Deadline plan", ids: {
      search: "SK-0134", organize: "SK-0135", share: "SK-0136", notify: "SK-0137", review: "SK-0138", history: "SK-0139", report: "SK-0140",
    },
  },
  {
    key: "rubric", audit: "assign.rubric", label: "Rubric", ids: {
      search: "SK-0144", organize: "SK-0145", share: "SK-0146", notify: "SK-0147", review: "SK-0148", history: "SK-0149", report: "SK-0150",
    },
  },
  {
    key: "feedback", audit: "assign.feedback", label: "Feedback plan", ids: {
      search: "SK-0154", organize: "SK-0155", share: "SK-0156", review: "SK-0158", history: "SK-0159", report: "SK-0160",
    },
  },
  {
    key: "late", audit: "assign.late", label: "Late-work rule", ids: {
      edit: "SK-0172", search: "SK-0174", organize: "SK-0175", share: "SK-0176", notify: "SK-0177", review: "SK-0178", history: "SK-0179", report: "SK-0180",
    },
  },
  {
    key: "reporting", audit: "assign.reporting", label: "Assignment report", ids: {
      edit: "SK-0192", search: "SK-0194", organize: "SK-0195", share: "SK-0196", notify: "SK-0197", review: "SK-0198", history: "SK-0199", report: "SK-0200",
    },
  },
];

const createdIds = [];
const started = new Date().toISOString();
let teacher, teacher3, other, student, admin, parent, assignmentId;

try {
  teacher = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher'");
  teacher3 = await one("SELECT id, name, school_id FROM users WHERE id = 'u-teacher3'");
  other = await one("SELECT id, school_id FROM users WHERE id = 'u-teacher2'");
  student = await one("SELECT id, name, school_id FROM users WHERE id = 'u-student'");
  admin = await one("SELECT id FROM users WHERE id = 'u-admin'");
  parent = await one("SELECT id FROM users WHERE id = 'u-parent'");
  if (!teacher || !teacher3 || !other || !student || !admin || !parent) throw new Error("Assignment fixtures are missing.");
  assignmentId = await one("SELECT id FROM assignments WHERE class_id = 'c-bio' ORDER BY created_at DESC LIMIT 1");

  for (const [token, userId] of [
    [tokens.teacher, teacher.id], [tokens.teacher3, teacher3.id], [tokens.other, other.id],
    [tokens.student, student.id], [tokens.admin, admin.id], [tokens.parent, parent.id],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM records WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE meta::jsonb ->> 'marker' = $1", [marker]);

  const first = await get(`/assignments/workspace?tab=creation`, "teacher");
  check("assignment workspace opens for the class teacher", first.status === 200 && first.text.includes("Assignment workspace"), `${first.status}`);

  for (const topic of TOPICS) {
    const url = `/assignments/workspace?tab=${topic.key}`;
    const page = await get(url, "teacher");
    check(`${topic.key} tab renders real records and create form`, page.status === 200 && page.text.includes(topic.label) && !!findForm(page.text, ["title", "class_id", "body"], "Create"), `${page.status}`);

    const title = `${marker} ${topic.label}`;
    const createForm = findForm(page.text, ["title", "class_id", "body"], "Create");
    const created = await post(url, "teacher", createForm, {
      topic: topic.key, title, class_id: CL, body: `${marker} notes for ${topic.label}.`,
      due_at: "2026-12-20", points: "20", criteria: `${marker} clarity`, policy: "deduct",
      student_name: student.name, period: "Term 2", assignment_id: assignmentId?.id || "",
    });
    const row = await one("SELECT * FROM records WHERE app = $1 AND title = $2 AND school_id = $3", `assign_${topic.key}`, title, teacher.school_id);
    if (row) createdIds.push(row.id);
    check(`${topic.key} record persists with class and metadata`, !!row && row.meta.includes(CL) && row.meta.includes("Term 2") && [302, 303].includes(created.status), `${created.status}/${row?.id || "missing"}`);

    const searched = await get(`${url}&q=${encodeURIComponent(marker)}`, "teacher");
    check(`[${topic.ids.search}] Search ${topic.label}`, searched.status === 200 && searched.text.includes(title));
    const missed = await get(`${url}&q=zzz-${suffix}-not-found`, "teacher");
    check(`${topic.key} search hides a non-matching record`, missed.status === 200 && !missed.text.includes(title));

    const fresh = await get(url, "teacher");
    const organizeForm = findByRecord(fresh.text, row.id, "Organise");
    await post(url, "teacher", organizeForm, { topic: topic.key, record_id: row.id, labels: "unit2, lab", pinned: "on" });
    const organized = await one("SELECT meta FROM records WHERE id = $1", row.id);
    check(`[${topic.ids.organize}] Organize ${topic.label}`, !!organized && organized.meta.includes("\"pinned\":true") && organized.meta.includes("unit2"));

    const shareForm = findByRecord(fresh.text, row.id, "Share and notify");
    await post(url, "teacher", shareForm, { topic: topic.key, record_id: row.id, staff_ids: [teacher3.id], message: `${marker} shared` });
    const shared = await one("SELECT visibility, meta FROM records WHERE id = $1", row.id);
    const sharedNote = await one(
      "SELECT 1 AS ok FROM notifications WHERE user_id = $1 AND title LIKE $2", teacher3.id, `%${title}%`
    );
    check(`[${topic.ids.share}] Share ${topic.label}`, shared?.visibility === "staff" && shared.meta.includes(teacher3.id) && !!sharedNote);

    if (topic.ids.notify) {
      const notifyForm = findByRecord(fresh.text, row.id, ">Send<");
      await post(url, "teacher", notifyForm, { topic: topic.key, record_id: row.id, audience: "class", message: `${marker} class update` });
      const studentNote = await one(
        "SELECT 1 AS ok FROM notifications WHERE user_id = $1 AND title LIKE $2", student.id, `%${title}%`
      );
      const notified = await one("SELECT meta FROM records WHERE id = $1", row.id);
      check(`[${topic.ids.notify}] Notify ${topic.label}`, !!studentNote && notified.meta.includes("last_notified_at"));
    }

    const reviewForm = findByRecord(fresh.text, row.id, "Record review");
    await post(url, "teacher", reviewForm, { topic: topic.key, record_id: row.id, decision: "approved", note: `${marker} checked` });
    const reviewed = await one("SELECT meta FROM records WHERE id = $1", row.id);
    check(`[${topic.ids.review}] Review ${topic.label}`, reviewed.meta.includes("\"status\":\"approved\"") && reviewed.meta.includes(`${marker} checked`));

    if (topic.ids.edit) {
      const editForm = findByRecord(fresh.text, row.id, "Save changes");
      const nextTitle = `${title} v2`;
      await post(url, "teacher", editForm, {
        topic: topic.key, record_id: row.id, title: nextTitle, body: `${marker} revised notes.`,
        due_at: "2026-12-22", points: "25", criteria: `${marker} revised criteria`, policy: "contact_family",
      });
      const edited = await one("SELECT title, body, meta FROM records WHERE id = $1", row.id);
      check(`[${topic.ids.edit}] Edit ${topic.label}`, edited?.title === nextTitle && edited.body.includes("revised") && edited.meta.includes("contact_family"));
    }

    const history = await get(`/assignments/workspace/history?topic=${topic.key}&record=${row.id}`, "teacher");
    check(`[${topic.ids.history}] History ${topic.label}`, history.status === 200 && history.text.includes(`${topic.audit}.review`) && history.text.includes(`${topic.audit}.share`));

    const csv = await fetch(`${BASE}/api/assignments/workspace/export?topic=${topic.key}`, { headers: { Cookie: cookie("teacher") } });
    const csvText = await csv.text();
    check(`[${topic.ids.report}] Report ${topic.label}`, csv.status === 200 && (csv.headers.get("content-type") || "").includes("text/csv") && csvText.includes(title));

    const adminPage = await get(url, "admin");
    check(`${topic.key} administrator sees the school record`, adminPage.status === 200 && adminPage.text.includes(title));
  }

  const anyRow = createdIds[0];
  const recordRow = await one("SELECT * FROM records WHERE id = $1", anyRow);
  const studentPage = await get("/assignments/workspace?tab=creation", "student");
  check("student cannot open the staff assignment workspace", studentPage.status === 307 && studentPage.location === "/dashboard", `${studentPage.status} ${studentPage.location}`);
  const studentHistory = await get(`/assignments/workspace/history?topic=creation&record=${anyRow}`, "student");
  check("student cannot read assignment change history", [307, 404].includes(studentHistory.status), `${studentHistory.status}`);

  const teacherPage = await get("/assignments/workspace?tab=creation", "teacher3");
  const foreignForm = findByRecord(teacherPage.text, anyRow, "Save changes");
  const before = await one("SELECT title FROM records WHERE id = $1", anyRow);
  const foreignEdit = await post("/assignments/workspace?tab=creation", "teacher3", foreignForm, { topic: "creation", record_id: anyRow, title: `${marker} hacked`, body: "x" });
  const after = await one("SELECT title FROM records WHERE id = $1", anyRow);
  check("another teacher cannot edit a class record", foreignEdit.status >= 400 && before.title === after.title, `${foreignEdit.status}`);

  const otherPage = await get("/assignments/workspace?tab=creation", "other");
  check("another school sees no assignment records", otherPage.status === 200 && !otherPage.text.includes(recordRow.title));
  const otherEditForm = findByRecord((await get("/assignments/workspace?tab=creation", "teacher")).text, anyRow, "Organise");
  const otherOrganize = await post("/assignments/workspace?tab=creation", "other", otherEditForm, { topic: "creation", record_id: anyRow, labels: "x" });
  const afterOther = await one("SELECT meta FROM records WHERE id = $1", anyRow);
  check("another school cannot organize a record", otherOrganize.status >= 400 && afterOther.meta.includes("unit2"));
  const otherHistory = await get(`/assignments/workspace/history?topic=creation&record=${anyRow}`, "other");
  check("another school cannot read the record history", otherHistory.status === 404, `${otherHistory.status}`);
  const otherCsv = await fetch(`${BASE}/api/assignments/workspace/export?topic=creation`, { headers: { Cookie: cookie("other") } });
  const otherCsvText = await otherCsv.text();
  check("another school CSV excludes this school's records", otherCsv.status === 200 && !otherCsvText.includes(recordRow.title));

  const parentPage = await get("/assignments/workspace?tab=creation", "parent");
  check("guardian cannot open the staff assignment workspace", parentPage.status === 307, `${parentPage.status}`);
} catch (error) {
  failed++;
  console.log(`FAIL  suite crashed — ${error?.stack || error}`);
} finally {
  const ids = createdIds.filter(Boolean);
  if (ids.length) {
    await pool.query("DELETE FROM records WHERE id = ANY($1)", [ids]);
    await pool.query("DELETE FROM audit_logs WHERE target = ANY($1)", [ids]);
  }
  await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND action LIKE 'assign.%'", [started]);
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  await pool.end();
  console.log(`\nAssignments wave 13: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
