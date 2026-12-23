/**
 * Creates the five private Schoolink buckets and applies Storage RLS.
 * Usage: node --env-file=.env.local scripts/apply-storage.mjs
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const buckets = ["private-files", "school-files", "classroom-assignments", "student-portfolios", "shared-resources"];
const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!url || !key || !process.env.DATABASE_URL) {
  console.error("BLOCKED: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and DATABASE_URL are required.");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });

await pool.query("ALTER TABLE files ADD COLUMN IF NOT EXISTS storage_bucket text NOT NULL DEFAULT 'school-files'");
await pool.query("ALTER TABLE file_versions ADD COLUMN IF NOT EXISTS storage_bucket text NOT NULL DEFAULT 'school-files'");

const sql = fs.readFileSync(path.join(process.cwd(), "lib", "storage-rls.sql"), "utf8");
await pool.query(sql);
console.log("Storage columns and RLS policies applied.");

const headers = { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/json" };
for (const name of buckets) {
  const existing = await fetch(`${url}/storage/v1/bucket/${name}`, { headers });
  if (existing.ok) {
    const info = await existing.json();
    console.log(`Bucket ${name}: exists (public=${info.public})`);
    continue;
  }
  const existingText = await existing.text();
  const missing = existing.status === 404 || /NoSuchBucket|Bucket not found/i.test(existingText);
  if (!missing) {
    console.error(`Bucket ${name}: lookup failed ${existing.status} ${existingText.slice(0, 200)}`);
    process.exitCode = 1;
    continue;
  }
  const created = await fetch(`${url}/storage/v1/bucket`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      id: name,
      name,
      public: false,
      file_size_limit: 12 * 1024 * 1024,
      allowed_mime_types: null,
    }),
  });
  if (!created.ok) {
    console.error(`Bucket ${name}: create failed ${created.status} ${(await created.text()).slice(0, 200)}`);
    process.exitCode = 1;
    continue;
  }
  console.log(`Bucket ${name}: created private`);
}

const list = await fetch(`${url}/storage/v1/bucket`, { headers });
const rows = list.ok ? await list.json() : [];
for (const name of buckets) {
  const bucket = Array.isArray(rows) ? rows.find((b) => b.name === name || b.id === name) : null;
  if (!bucket) {
    console.error(`VERIFY FAIL: ${name} is missing.`);
    process.exitCode = 1;
  } else if (bucket.public !== false) {
    console.error(`VERIFY FAIL: ${name} is public.`);
    process.exitCode = 1;
  } else {
    console.log(`VERIFY OK: ${name} is private, limit ${bucket.file_size_limit ?? "default"}`);
  }
}

const policies = await pool.query(
  "SELECT policyname FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname LIKE 'schoolink_%' ORDER BY policyname"
);
console.log(`Storage policies: ${policies.rows.map((r) => r.policyname).join(", ")}`);
await pool.end();
