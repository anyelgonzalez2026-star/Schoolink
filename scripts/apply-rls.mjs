/**
 * Applies lib/rls.sql to Supabase Postgres.
 * Usage: node --env-file=.env.local scripts/apply-rls.mjs
 */
import pg from "pg";
import fs from "node:fs";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const sql = fs.readFileSync(new URL("../lib/rls.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  await client.query(sql);
  const { rows } = await client.query(
    "select count(*)::int as policies, count(distinct tablename)::int as tables from pg_policies where schemaname = 'public'"
  );
  console.log(`RLS applied. Policies: ${rows[0].policies} across ${rows[0].tables} tables.`);
} finally {
  await client.end();
}
