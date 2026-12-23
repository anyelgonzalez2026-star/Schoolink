/**
 * Loads the source-backed global school directory into Supabase Postgres.
 * Source data: data/school-directory.json (built by scripts/build-school-directory.mjs).
 * Usage: node --env-file=.env.local scripts/seed-school-directory.mjs
 */
import pg from "pg";
import fs from "node:fs";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const dataUrl = new URL("../data/school-directory.json", import.meta.url);
if (!fs.existsSync(dataUrl)) {
  console.error("data/school-directory.json was not found. Run scripts/build-school-directory.mjs first.");
  process.exit(1);
}
const entries = JSON.parse(fs.readFileSync(dataUrl, "utf8"));
if (!Array.isArray(entries) || entries.length < 100) {
  console.error("The school directory file is empty or invalid.");
  process.exit(1);
}

const columns = [
  "id", "name", "country", "country_code", "region", "city", "school_type", "levels",
  "website", "source_name", "source_url", "source_id", "verified",
];
const rows = entries.map((entry) => ({
  ...entry,
  levels: Array.isArray(entry.levels) ? entry.levels.join(", ") : String(entry.levels || ""),
  verified: entry.verified ? 1 : 0,
}));

const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  const chunkSize = 300;
  let written = 0;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const params = [];
    const tuples = chunk.map((row) => {
      const marks = columns.map((column) => {
        params.push(row[column] ?? null);
        return `$${params.length}`;
      });
      return `(${marks.join(",")}, 'published', now(), now())`;
    });
    const sql = `
      INSERT INTO school_directory (${columns.join(",")}, status, created_at, updated_at)
      VALUES ${tuples.join(",")}
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name, country = EXCLUDED.country, country_code = EXCLUDED.country_code,
        region = EXCLUDED.region, city = EXCLUDED.city, school_type = EXCLUDED.school_type,
        levels = EXCLUDED.levels, website = EXCLUDED.website, source_name = EXCLUDED.source_name,
        source_url = EXCLUDED.source_url, source_id = EXCLUDED.source_id, verified = EXCLUDED.verified,
        status = 'published', updated_at = now()`;
    await client.query(sql, params);
    written += chunk.length;
    process.stdout.write(`\rSeeded ${written}/${rows.length}`);
  }
  const counts = await client.query(
    `SELECT COUNT(*)::int AS total, COUNT(DISTINCT country_code)::int AS countries,
            COUNT(*) FILTER (WHERE verified = 1)::int AS verified
     FROM school_directory WHERE status = 'published'`
  );
  console.log(`\nSchool directory ready: ${counts.rows[0].total} institutions, ${counts.rows[0].countries} countries, ${counts.rows[0].verified} verified against official datasets.`);
} finally {
  await client.end();
}
