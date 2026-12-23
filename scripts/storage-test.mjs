/**
 * Real Supabase Storage tests.
 * Proves private buckets, school/class/portfolio RLS, write denials, service
 * access, and the app's permission-checked download route.
 *
 * Usage: node --env-file=.env.local scripts/storage-test.mjs
 */
import pg from "pg";

const URL_BASE = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BASE = process.env.SMOKE_BASE || "http://127.0.0.1:3000";
if (!URL_BASE || !ANON || !SERVICE) {
  console.error("BLOCKED: SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(2);
}

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const denied = (status) => [400, 401, 403, 404].includes(status);

async function tokenFor(email, password = "Schoolink1!") {
  const res = await fetch(`${URL_BASE}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Auth failed for ${email}: ${res.status}`);
  return (await res.json()).access_token;
}

const encoded = (key) => key.split("/").map(encodeURIComponent).join("/");

async function put(bucket, key, body, jwt = null) {
  const res = await fetch(`${URL_BASE}/storage/v1/object/${bucket}/${encoded(key)}`, {
    method: "POST",
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${jwt || SERVICE}`,
      "Content-Type": "text/plain",
      "x-upsert": "true",
    },
    body,
  });
  return res.status;
}

async function getAs(bucket, key, jwt) {
  const res = await fetch(`${URL_BASE}/storage/v1/object/${bucket}/${encoded(key)}`, {
    headers: { apikey: ANON, Authorization: `Bearer ${jwt}` },
    cache: "no-store",
  });
  return { status: res.status, text: await res.text() };
}
async function get(bucket, key) {
  return getAs(bucket, key, SERVICE);
}

async function del(bucket, key) {
  await fetch(`${URL_BASE}/storage/v1/object/${bucket}/${encoded(key)}`, {
    method: "DELETE",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
  }).catch(() => {});
}

const createdSessionTokens = [];
async function sessionFor(email) {
  const page = await fetch(`${BASE}/sign-in`, { redirect: "manual" });
  const html = await page.text();
  const action = html.match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
  if (!action) throw new Error("Sign-in form action not found");
  const fd = new FormData();
  fd.append(action, "");
  fd.append("email", email);
  fd.append("password", "Schoolink1!");
  fd.append("next", "/dashboard");
  const res = await fetch(`${BASE}/sign-in`, { method: "POST", body: fd, redirect: "manual", headers: { Origin: BASE } });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error(`No session cookie for ${email}`);
  const token = cookie.replace(/^schoolink_session=/, "");
  if (token) createdSessionTokens.push(token);
  return cookie;
}

const [teacher, fields, student, liam, parent, nair] = await Promise.all([
  tokenFor("teacher@schoolink.app"),
  tokenFor("fields@schoolink.app"),
  tokenFor("student@schoolink.app"),
  tokenFor("liam@schoolink.app"),
  tokenFor("parent@schoolink.app"),
  tokenFor("nair@schoolink.app"),
]);
console.log("Supabase Auth issued six access tokens.");

const bucketsRes = await fetch(`${URL_BASE}/storage/v1/bucket`, {
  headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` },
});
const buckets = await bucketsRes.json();
const names = ["school-files", "classroom-assignments", "student-portfolios", "shared-resources"];
check("All four Storage buckets exist", names.every((n) => buckets.some((b) => b.name === n || b.id === n)), JSON.stringify(buckets.map((b) => b.name)));
check("Every Schoolink bucket is private", names.every((n) => buckets.find((b) => b.name === n || b.id === n)?.public === false), "");

const stamp = Date.now();
const sharedKey = `s-northfield/shared-${stamp}.txt`;
const privateKey = `s-northfield/private-${stamp}.txt`;
const portfolioKey = `s-northfield/u-student/portfolio-${stamp}.txt`;
const classKey = `s-northfield/c-bio/teacher-upload-${stamp}.txt`;
const classDeniedKey = `s-northfield/c-alg/teacher-upload-${stamp}.txt`;
const sharedBody = `shared resource ${stamp}`;
const privateBody = `private file ${stamp}`;
const portfolioBody = `portfolio evidence ${stamp}`;

check("Service role uploads to shared-resources", (await put("shared-resources", sharedKey, sharedBody)) === 200);
check("Service role uploads to school-files", (await put("school-files", privateKey, privateBody)) === 200);
check("Service role uploads to student-portfolios", (await put("student-portfolios", portfolioKey, portfolioBody)) === 200);

const anonClass = await getAs("classroom-assignments", "s-northfield/c-bio/file-safety-lab-safety-checklist.txt", ANON);
check("Anon cannot download a class file", denied(anonClass.status), `status ${anonClass.status}`);
const anonUpload = await put("school-files", `s-northfield/anon-${stamp}.txt`, "no", ANON);
check("Anon cannot upload to school-files", denied(anonUpload), `status ${anonUpload}`);

const teacherClass = await getAs("classroom-assignments", "s-northfield/c-bio/file-safety-lab-safety-checklist.txt", teacher);
check("Class teacher reads the migrated class file", teacherClass.status === 200 && /safety/i.test(teacherClass.text), `status ${teacherClass.status}`);
const fieldClass = await getAs("classroom-assignments", "s-northfield/c-bio/file-safety-lab-safety-checklist.txt", fields);
check("Teacher of another class cannot read it", denied(fieldClass.status), `status ${fieldClass.status}`);
const studentClass = await getAs("classroom-assignments", "s-northfield/c-bio/file-safety-lab-safety-checklist.txt", student);
check("Enrolled student reads the class file", studentClass.status === 200, `status ${studentClass.status}`);
const otherSchoolClass = await getAs("classroom-assignments", "s-northfield/c-bio/file-safety-lab-safety-checklist.txt", nair);
check("Another school cannot read the class file", denied(otherSchoolClass.status), `status ${otherSchoolClass.status}`);

const teacherShared = await getAs("shared-resources", sharedKey, teacher);
check("School member reads a shared resource", teacherShared.status === 200 && teacherShared.text === sharedBody, `status ${teacherShared.status}`);
const otherSchoolShared = await getAs("shared-resources", sharedKey, nair);
check("Another school cannot read the shared resource", denied(otherSchoolShared.status), `status ${otherSchoolShared.status}`);

const teacherPrivate = await getAs("school-files", privateKey, teacher);
check("School member reads a school file", teacherPrivate.status === 200 && teacherPrivate.text === privateBody, `status ${teacherPrivate.status}`);
const otherSchoolPrivate = await getAs("school-files", privateKey, nair);
check("Another school cannot read the school file", denied(otherSchoolPrivate.status), `status ${otherSchoolPrivate.status}`);

const ownPortfolio = await getAs("student-portfolios", portfolioKey, student);
check("Student reads their own portfolio file", ownPortfolio.status === 200 && ownPortfolio.text === portfolioBody, `status ${ownPortfolio.status}`);
const otherStudentPortfolio = await getAs("student-portfolios", portfolioKey, liam);
check("Another student cannot read the portfolio file", denied(otherStudentPortfolio.status), `status ${otherStudentPortfolio.status}`);
const parentPortfolio = await getAs("student-portfolios", portfolioKey, parent);
check("Verified parent reads the child's portfolio file", parentPortfolio.status === 200, `status ${parentPortfolio.status}`);
const otherSchoolPortfolio = await getAs("student-portfolios", portfolioKey, nair);
check("Another school cannot read the portfolio file", denied(otherSchoolPortfolio.status), `status ${otherSchoolPortfolio.status}`);

const studentWrite = await put("shared-resources", `s-northfield/student-write-${stamp}.txt`, "no", student);
check("Student cannot upload directly to shared-resources", denied(studentWrite), `status ${studentWrite}`);
const wrongClassWrite = await put("classroom-assignments", classDeniedKey, "no", teacher);
check("Teacher cannot upload to a class they do not teach", denied(wrongClassWrite), `status ${wrongClassWrite}`);
const classWrite = await put("classroom-assignments", classKey, "teacher upload", teacher);
check("Class teacher can upload to their class folder", classWrite === 200, `status ${classWrite}`);

const publicUrl = await fetch(`${URL_BASE}/storage/v1/object/public/classroom-assignments/${encoded("s-northfield/c-bio/file-safety-lab-safety-checklist.txt")}`);
check("Private bucket has no public URL", denied(publicUrl.status), `status ${publicUrl.status}`);

const teacherCookie = await sessionFor("teacher@schoolink.app");
const nairCookie = await sessionFor("nair@schoolink.app");
const appTeacher = await fetch(`${BASE}/api/files/file-safety`, { headers: { Cookie: teacherCookie } });
const appTeacherText = await appTeacher.text();
check("App download route serves the Supabase object", appTeacher.status === 200 && /safety/i.test(appTeacherText), `status ${appTeacher.status}`);
const appOther = await fetch(`${BASE}/api/files/file-safety`, { headers: { Cookie: nairCookie } });
check("App download route denies another school", appOther.status === 403, `status ${appOther.status}`);

const roundTripKey = `s-northfield/storage-check-${stamp}.txt`;
check("Service upload to school-files succeeds", (await put("school-files", roundTripKey, "round trip")) === 200);
const roundTrip = await get("school-files", roundTripKey);
check("Service download matches the uploaded bytes", roundTrip.status === 200 && roundTrip.text === "round trip", `status ${roundTrip.status}`);
await del("school-files", roundTripKey);
const afterDelete = await get("school-files", roundTripKey);
check("Service delete removes the object", afterDelete.status === 404 || (afterDelete.status === 400 && /not_found|NoSuchKey/i.test(afterDelete.text)), `status ${afterDelete.status}`);

for (const [bucket, key] of [
  ["shared-resources", sharedKey],
  ["school-files", privateKey],
  ["student-portfolios", portfolioKey],
  ["classroom-assignments", classKey],
  ["classroom-assignments", classDeniedKey],
  ["shared-resources", `s-northfield/student-write-${stamp}.txt`],
  ["school-files", `s-northfield/anon-${stamp}.txt`],
]) await del(bucket, key);

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

// App-level check: a school-shared portfolio file is not readable by another student.
const appPortfolioKey = `s-northfield/u-student/app-portfolio-${stamp}.txt`;
await put("student-portfolios", appPortfolioKey, "app portfolio");
const appFileId = `file_storage_${stamp}`;
await pool.query(
  `INSERT INTO files (id, school_id, owner_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
   VALUES ($1,'s-northfield','u-student','app-portfolio.txt','text/plain',13,$2,'student-portfolios','school',null,now())`,
  [appFileId, appPortfolioKey]
);
const liamCookie = await sessionFor("liam@schoolink.app");
const parentCookie = await sessionFor("parent@schoolink.app");
const appLiam = await fetch(`${BASE}/api/files/${appFileId}`, { headers: { Cookie: liamCookie } });
check("Another student cannot download a portfolio file through the app", appLiam.status === 403, `status ${appLiam.status}`);
const appParent = await fetch(`${BASE}/api/files/${appFileId}`, { headers: { Cookie: parentCookie } });
const appParentText = await appParent.text();
check("Verified parent can download the portfolio file through the app", appParent.status === 200 && appParentText === "app portfolio", `status ${appParent.status}`);
await pool.query("DELETE FROM files WHERE id = $1", [appFileId]);
await del("student-portfolios", appPortfolioKey);

// Private uploads use a service-role-only bucket, and HTML is forced to download.
const privateBucketKey = `s-northfield/private-bucket-${stamp}.html`;
check("Service role uploads to private-files", (await put("private-files", privateBucketKey, "<script>alert(1)</script>")) === 200);
const teacherPrivateBucket = await getAs("private-files", privateBucketKey, teacher);
check("School member cannot read private-files directly", denied(teacherPrivateBucket.status), `status ${teacherPrivateBucket.status}`);
const appPrivateId = `file_private_${stamp}`;
await pool.query(
  `INSERT INTO files (id, school_id, owner_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
   VALUES ($1,'s-northfield','u-teacher','private-check.html','text/html',25,$2,'private-files','private',null,now())`,
  [appPrivateId, privateBucketKey]
);
const appHtml = await fetch(`${BASE}/api/files/${appPrivateId}`, { headers: { Cookie: teacherCookie } });
check(
  "App download forces HTML uploads to an attachment with a sandbox",
  appHtml.status === 200 &&
    (appHtml.headers.get("content-type") || "").includes("application/octet-stream") &&
    (appHtml.headers.get("content-disposition") || "").startsWith("attachment") &&
    (appHtml.headers.get("content-security-policy") || "").includes("sandbox"),
  `${appHtml.status} ${appHtml.headers.get("content-type") || ""}`
);
await pool.query("DELETE FROM files WHERE id = $1", [appPrivateId]);
await del("private-files", privateBucketKey);

// Non-Latin filenames must produce a valid ASCII header with a UTF-8 filename*.
const unicodeName = "成绩单-تقرير.txt";
const unicodeKey = `s-northfield/unicode-${stamp}.txt`;
check("Service role uploads a unicode-named object", (await put("private-files", unicodeKey, "unicode content")) === 200);
const unicodeFileId = `file_unicode_${stamp}`;
await pool.query(
  `INSERT INTO files (id, school_id, owner_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
   VALUES ($1,'s-northfield','u-teacher',$2,'text/plain',15,$3,'private-files','private',null,now())`,
  [unicodeFileId, unicodeName, unicodeKey]
);
const appUnicode = await fetch(`${BASE}/api/files/${unicodeFileId}?download=1`, { headers: { Cookie: teacherCookie } });
const unicodeDisposition = appUnicode.headers.get("content-disposition") || "";
const unicodeEncoded = encodeURIComponent(unicodeName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
check(
  "App download emits a safe UTF-8 filename header",
  appUnicode.status === 200 &&
    unicodeDisposition.startsWith("attachment;") &&
    unicodeDisposition.includes(`filename*=UTF-8''${unicodeEncoded}`) &&
    /^[\x20-\x7e]*$/.test(unicodeDisposition),
  `${appUnicode.status} ${unicodeDisposition}`
);
await pool.query("DELETE FROM files WHERE id = $1", [unicodeFileId]);
await del("private-files", unicodeKey);

// Submission subfolders are visible to the student, class teacher and admins only.
const submissionKey = `s-northfield/c-bio/submissions/u-student/submission-${stamp}.txt`;
check("Service role uploads a submission object", (await put("classroom-assignments", submissionKey, `submission ${stamp}`)) === 200);
const ownSubmission = await getAs("classroom-assignments", submissionKey, student);
check("Student reads their own submission object", ownSubmission.status === 200 && ownSubmission.text.includes("submission"), `status ${ownSubmission.status}`);
const classmateSubmission = await getAs("classroom-assignments", submissionKey, liam);
check("Classmate cannot read another student's submission object", denied(classmateSubmission.status), `status ${classmateSubmission.status}`);
const teacherSubmission = await getAs("classroom-assignments", submissionKey, teacher);
check("Class teacher reads a submission object", teacherSubmission.status === 200, `status ${teacherSubmission.status}`);
await del("classroom-assignments", submissionKey);

await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [createdSessionTokens]);

const usage = await pool.query(
  `SELECT bucket_id, count(*)::int AS objects, COALESCE(sum((metadata->>'size')::bigint),0)::bigint AS bytes
   FROM storage.objects GROUP BY bucket_id ORDER BY bucket_id`
);
const migrated = await pool.query("SELECT id, storage_bucket, storage_key, size FROM files WHERE id = 'file-safety'");
await pool.end();
check("Migrated file metadata points at classroom-assignments", migrated.rows[0]?.storage_bucket === "classroom-assignments" && migrated.rows[0]?.storage_key.startsWith("s-northfield/c-bio/"), JSON.stringify(migrated.rows[0]));
console.log("Storage usage:", usage.rows.map((r) => `${r.bucket_id}: ${r.objects} objects, ${r.bytes} bytes`).join("; ") || "none");

console.log(`\nStorage suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
