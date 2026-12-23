/**
 * One-way migration: local data/uploads -> private Supabase Storage buckets.
 * Every object is uploaded, downloaded again, and compared by SHA-256 before
 * its database row is updated. Local files are kept as a backup.
 *
 * Usage: node --env-file=.env.local scripts/migrate-files-to-supabase.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import pg from "pg";

const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
if (!url || !serviceKey || !process.env.DATABASE_URL) {
  console.error("BLOCKED: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and DATABASE_URL are required.");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const dataDir = process.env.SCHOOLINK_DATA_DIR || path.join(process.cwd(), "data");
const headers = { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey };

function safeName(name) {
  const base = String(name || "file").split(/[\\/]/).pop() || "file";
  return base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 90) || "file";
}

function pathFor(bucket, file, id, name) {
  const folder = bucket === "classroom-assignments" ? file.class_id : bucket === "student-portfolios" ? file.owner_id : null;
  return [file.school_id || "no-school", folder, `${id}-${safeName(name)}`]
    .filter(Boolean)
    .map((p) => String(p).replace(/[^a-zA-Z0-9._-]/g, "_"))
    .join("/");
}

function sha(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function download(bucket, key) {
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  return fetch(`${url}/storage/v1/object/${bucket}/${encoded}`, { headers, cache: "no-store" });
}

async function upload(bucket, key, buffer, contentType) {
  const encoded = key.split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${url}/storage/v1/object/${bucket}/${encoded}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": contentType || "application/octet-stream", "x-upsert": "true", "Cache-Control": "private, max-age=0, no-store" },
    body: new Uint8Array(buffer),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`upload ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const files = (await pool.query(
  `SELECT f.*, u.role AS owner_role FROM files f JOIN users u ON u.id = f.owner_id ORDER BY f.created_at`
)).rows;
let uploaded = 0;
let verified = 0;
let skipped = 0;
let failed = 0;
let bytes = 0;

for (const file of files) {
  const bucket = file.class_id
    ? "classroom-assignments"
    : file.visibility === "school"
      ? "shared-resources"
      : file.owner_role === "student"
        ? "student-portfolios"
        : "school-files";

  const mainName = file.name || path.basename(file.storage_key || "file");
  const mainKey = pathFor(bucket, file, file.id, mainName);
  const local = path.join(dataDir, "uploads", path.basename(file.storage_key || ""));
  if (!fs.existsSync(local)) {
    const exists = await download(bucket, mainKey);
    if (exists.ok) {
      skipped++;
      console.log(`SKIP  ${file.id}: no local copy, object already present at ${bucket}/${mainKey}`);
    } else {
      failed++;
      console.error(`FAIL  ${file.id}: local object missing and no object at ${bucket}/${mainKey}`);
    }
    continue;
  }

  const buffer = fs.readFileSync(local);
  const hash = sha(buffer);
  try {
    await upload(bucket, mainKey, buffer, file.mime);
    uploaded++;
    bytes += buffer.byteLength;
    const check = await download(bucket, mainKey);
    if (!check.ok) throw new Error(`download ${check.status}`);
    const got = Buffer.from(await check.arrayBuffer());
    if (sha(got) !== hash) throw new Error("hash mismatch after upload");
    verified++;
    await pool.query("UPDATE files SET storage_key = $2, storage_bucket = $3, size = $4 WHERE id = $1", [
      file.id, mainKey, bucket, buffer.byteLength,
    ]);
    console.log(`OK    ${file.id}: ${bucket}/${mainKey} (${buffer.byteLength} bytes)`);
  } catch (error) {
    failed++;
    console.error(`FAIL  ${file.id}: ${error.message}`);
    continue;
  }

  const versions = (await pool.query("SELECT id, storage_key, size FROM file_versions WHERE file_id = $1", [file.id])).rows;
  for (const version of versions) {
    if (!version.storage_key) continue;
    const versionLocal = path.join(dataDir, "uploads", path.basename(version.storage_key));
    if (!fs.existsSync(versionLocal)) {
      await pool.query("UPDATE file_versions SET storage_bucket = $2 WHERE id = $1", [version.id, bucket]);
      continue;
    }
    const versionBuffer = fs.readFileSync(versionLocal);
    const versionKey = pathFor(bucket, file, version.id, mainName);
    try {
      await upload(bucket, versionKey, versionBuffer, file.mime);
      const check = await download(bucket, versionKey);
      if (!check.ok) throw new Error(`download ${check.status}`);
      const got = Buffer.from(await check.arrayBuffer());
      if (sha(got) !== sha(versionBuffer)) throw new Error("hash mismatch after upload");
      await pool.query("UPDATE file_versions SET storage_key = $2, storage_bucket = $3, size = $4 WHERE id = $1", [
        version.id, versionKey, bucket, versionBuffer.byteLength,
      ]);
      bytes += versionBuffer.byteLength;
    } catch (error) {
      failed++;
      console.error(`FAIL  version ${version.id}: ${error.message}`);
    }
  }
}

await pool.query(
  "INSERT INTO app_meta (key, value) VALUES ('storage_provider', 'supabase-storage') ON CONFLICT (key) DO UPDATE SET value = 'supabase-storage'"
);
await pool.query(
  "INSERT INTO app_meta (key, value) VALUES ('storage_buckets', 'school-files,classroom-assignments,student-portfolios,shared-resources') ON CONFLICT (key) DO UPDATE SET value = excluded.value"
);

const usage = await pool.query(
  `SELECT bucket_id, count(*)::int AS objects, COALESCE(sum((metadata->>'size')::bigint),0)::bigint AS bytes
   FROM storage.objects GROUP BY bucket_id ORDER BY bucket_id`
);
console.log(`\nMigration: ${uploaded} uploaded, ${verified} verified, ${skipped} skipped, ${failed} failed, ${bytes} bytes transferred.`);
console.log("Storage usage:", usage.rows.map((r) => `${r.bucket_id}: ${r.objects} objects, ${r.bytes} bytes`).join("; ") || "none");
console.log("Local files were kept. Remove them only after a manual review.");
await pool.end();
process.exitCode = failed === 0 ? 0 : 1;
