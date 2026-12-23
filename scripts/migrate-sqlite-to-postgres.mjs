/**
 * One-way migration: data/schoolink.db (SQLite) -> Supabase Postgres.
 * Preserves every primary key and row, then creates Supabase Auth identities
 * for existing accounts so password sign-in moves to GoTrue.
 *
 * Usage: node --env-file=.env.local scripts/migrate-sqlite-to-postgres.mjs
 */
import Database from "better-sqlite3";
import pg from "pg";
import fs from "node:fs";

const sqlitePath = process.env.SCHOOLINK_DATA_DIR
  ? `${process.env.SCHOOLINK_DATA_DIR}/schoolink.db`
  : "data/schoolink.db";
if (!fs.existsSync(sqlitePath)) {
  console.error(`SQLite source not found at ${sqlitePath}`);
  process.exit(1);
}

const connectionString = process.env.DATABASE_URL;
const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!connectionString || !supabaseUrl || !serviceKey) {
  console.error("DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(1);
}

const sqlite = new Database(sqlitePath, { readonly: true });
const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: false } });
await client.connect();

const TABLES = [
  "districts", "schools", "users", "verification_requests", "parent_links", "invites",
  "classes", "enrollments", "assignments", "submissions", "attendance",
  "docs", "doc_revisions", "decks", "slides", "folders", "files", "file_versions",
  "file_shares", "file_stars", "threads", "thread_members", "messages",
  "notifications", "notification_prefs", "events", "records", "record_responses",
  "study_sets", "cards", "card_reviews", "quizzes", "questions", "attempts",
  "play_rooms", "play_players", "play_answers", "courses", "lessons", "lesson_progress",
  "books", "loans", "reading_progress", "agents", "agent_runs", "agent_steps", "agent_memory",
  "marketplace_items", "audit_logs", "registry", "app_meta",
];

// New physical columns that do not exist in the SQLite source.
const PG_ONLY = {
  users: ["auth_user_id", "oauth_provider"],
};

const summary = [];
try {
  await client.query("BEGIN");
  for (const table of TABLES) {
    const exists = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table);
    if (!exists) {
      summary.push([table, "skipped (no source table)"]);
      continue;
    }
    const rows = sqlite.prepare(`SELECT * FROM "${table}"`).all();
    if (!rows.length) {
      summary.push([table, 0]);
      continue;
    }
    const skip = new Set(PG_ONLY[table] || []);
    const cleaned = rows.map((row) => {
      const out = {};
      for (const [k, v] of Object.entries(row)) if (!skip.has(k)) out[k] = v;
      return out;
    });
    await client.query(`INSERT INTO public."${table}" SELECT * FROM jsonb_populate_recordset(NULL::public."${table}", $1::jsonb)`, [
      JSON.stringify(cleaned),
    ]);
    summary.push([table, rows.length]);
  }
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  console.error("Migration failed:", error.message);
  process.exit(1);
}

// Create Supabase Auth identities for the migrated accounts.
const { rows: users } = await client.query(
  "SELECT id, email, name FROM users ORDER BY created_at LIMIT 200"
);
const DEMO_PASSWORD = "Schoolink1!";
let authCreated = 0;
let authLinked = 0;
let authFailed = 0;

async function listAuthUsers() {
  const res = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1000`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
  });
  if (!res.ok) return [];
  const body = await res.json();
  return body.users || [];
}
const existing = new Map((await listAuthUsers()).map((u) => [u.email.toLowerCase(), u.id]));

for (const user of users) {
  if (existing.has(user.email.toLowerCase())) {
    await client.query("UPDATE users SET auth_user_id = $1 WHERE id = $2", [existing.get(user.email.toLowerCase()), user.id]);
    authLinked += 1;
    continue;
  }
  const res = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      email: user.email,
      password: DEMO_PASSWORD,
      email_confirm: true,
      user_metadata: { schoolink_user_id: user.id, name: user.name },
    }),
  });
  if (!res.ok) {
    authFailed += 1;
    console.error(`Auth create failed for ${user.email}: ${res.status} ${(await res.text()).slice(0, 160)}`);
    continue;
  }
  const body = await res.json();
  await client.query("UPDATE users SET auth_user_id = $1 WHERE id = $2", [body.id, user.id]);
  authCreated += 1;
}

const { rows: verify } = await client.query(
  "SELECT (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM users WHERE auth_user_id IS NOT NULL) AS linked, (SELECT count(*)::int FROM registry) AS registry, (SELECT count(*)::int FROM classes) AS classes"
);

console.log("SQLite -> Postgres migration complete");
for (const [table, count] of summary) console.log(`  ${table}: ${count}`);
console.log(`Supabase Auth: ${authCreated} created, ${authLinked} linked, ${authFailed} failed`);
console.log("Verification:", JSON.stringify(verify[0]));

await client.end();
sqlite.close();
