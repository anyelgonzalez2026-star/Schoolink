/**
 * Exports the live registry from Supabase Postgres.
 * Usage: node --env-file=.env.local scripts/export-registry.mjs
 */
import fs from "node:fs";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const { rows } = await pool.query(
  "SELECT id, category, topic, verb, title, description, roles, status, coalesce(evidence, '') AS evidence FROM registry ORDER BY id"
);
const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
const header = ["id", "category", "topic", "verb", "title", "description", "roles", "status", "evidence"];
const csv = [header.join(","), ...rows.map((r) => header.map((h) => quote(r[h])).join(","))].join("\n");
fs.mkdirSync("out", { recursive: true });
fs.writeFileSync("out/schoolink-feature-registry.csv", `${csv}\n`);
const counts = rows.reduce((acc, r) => {
  acc[r.status] = (acc[r.status] || 0) + 1;
  return acc;
}, {});
console.log(`Exported ${rows.length} rows to out/schoolink-feature-registry.csv`);
console.log(JSON.stringify(counts));
await pool.end();
