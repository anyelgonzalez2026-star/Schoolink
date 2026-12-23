/**
 * Applies lib/schema.pg.sql to the configured Supabase Postgres database.
 * Usage: node --env-file=.env.local scripts/apply-schema.mjs
 */
import pg from "pg";
import fs from "node:fs";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const sql = fs.readFileSync(new URL("../lib/schema.pg.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query(sql);
  const { rows } = await client.query(
    "select count(*)::int as tables from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'"
  );
  console.log(`Schema applied. public tables: ${rows[0].tables}`);
} finally {
  await client.end();
}
