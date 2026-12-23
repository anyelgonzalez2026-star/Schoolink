/**
 * Applies the registration, membership and school-directory schema changes.
 * Safe to run more than once.
 * Usage: node --env-file=.env.local scripts/migrate-registration-directory.mjs
 */
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("DATABASE_URL is not set.");
  process.exit(1);
}
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();
try {
  const statements = [
    "ALTER TABLE schools ADD COLUMN IF NOT EXISTS directory_id text",
    "ALTER TABLE schools ADD COLUMN IF NOT EXISTS region text",
    "ALTER TABLE schools ADD COLUMN IF NOT EXISTS school_type text",
    "ALTER TABLE schools ADD COLUMN IF NOT EXISTS levels text",
    "ALTER TABLE schools ADD COLUMN IF NOT EXISTS website text",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS membership_status text NOT NULL DEFAULT 'verified'",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS requested_school_id text",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS requested_school_name text",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS requested_at timestamptz",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarded_at timestamptz",
    `CREATE TABLE IF NOT EXISTS school_directory (
      id text PRIMARY KEY, name text NOT NULL, country text NOT NULL, country_code text NOT NULL,
      region text, city text NOT NULL, school_type text NOT NULL, levels text NOT NULL DEFAULT '',
      website text, source_name text, source_url text, source_id text, verified integer NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'published', created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )`,
    `CREATE TABLE IF NOT EXISTS school_requests (
      id text PRIMARY KEY, user_id text NOT NULL, type text NOT NULL DEFAULT 'add', directory_id text,
      school_name text NOT NULL, country text, region text, city text, school_type text, levels text,
      website text, note text, status text NOT NULL DEFAULT 'pending', reviewed_by text, review_note text,
      created_school_id text, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
    )`,
    "CREATE INDEX IF NOT EXISTS idx_users_membership ON users(membership_status, school_id)",
    "CREATE INDEX IF NOT EXISTS idx_schools_directory ON schools(directory_id)",
    "CREATE INDEX IF NOT EXISTS idx_school_directory_name ON school_directory(lower(name))",
    "CREATE INDEX IF NOT EXISTS idx_school_directory_country ON school_directory(country_code, region, city)",
    "CREATE INDEX IF NOT EXISTS idx_school_directory_type ON school_directory(school_type)",
    "CREATE INDEX IF NOT EXISTS idx_school_directory_status ON school_directory(status)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_school_directory_unique ON school_directory(lower(name), lower(city), country_code)",
    "CREATE INDEX IF NOT EXISTS idx_school_requests_status ON school_requests(status, created_at)",
  ];
  for (const sql of statements) await client.query(sql);

  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_school_directory_search ON school_directory
       USING gin (lower(name || ' ' || city || ' ' || coalesce(region, '') || ' ' || country || ' ' || coalesce(school_type, '')) gin_trgm_ops)`
    );
    await client.query(
      "CREATE INDEX IF NOT EXISTS idx_school_directory_name_trgm ON school_directory USING gin (lower(name) gin_trgm_ops)"
    );
    await client.query(
      "CREATE INDEX IF NOT EXISTS idx_school_directory_city_trgm ON school_directory USING gin (lower(city) gin_trgm_ops)"
    );
    console.log("Trigram search indexes are ready.");
  } catch (error) {
    console.warn("pg_trgm is not available; basic indexes remain:", error.message);
  }

  // Legacy pending sign-ups become active accounts with a pending school membership.
  // They keep no school scope until a school administrator approves the request.
  const migrated = await client.query(
    `UPDATE users u
     SET membership_status = 'pending',
         requested_school_id = COALESCE(u.requested_school_id, u.school_id),
         requested_school_name = COALESCE(u.requested_school_name, (SELECT s.name FROM schools s WHERE s.id = u.school_id)),
         requested_at = COALESCE(u.requested_at, u.created_at),
         status = 'active',
         school_id = NULL,
         district_id = NULL,
         verified_at = NULL
     WHERE u.status = 'pending'`
  );
  console.log(`Legacy pending accounts moved to active account + pending membership: ${migrated.rowCount}`);
  console.log("Registration and directory schema applied.");
} finally {
  await client.end();
}
