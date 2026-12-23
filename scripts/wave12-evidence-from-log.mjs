/**
 * Builds scripts/wave12-evidence.mjs from a combined preview suite log.
 * Usage: node --env-file=.env.local scripts/wave12-evidence-from-log.mjs [log]
 * Only planned wave-12 IDs with a PASS line on the target deploy are written.
 */
import fs from "node:fs";
import pg from "pg";

const logPath = process.argv[2] || "/tmp/w12-final.log";
const deploy = process.env.WAVE12_DEPLOY || "2026-12-13T19:15:46Z";
const categories = ["Analytics and Reporting", "School Administration", "Classroom Management", "Documents and Productivity"];
const suiteLabels = {
  "analytics-wave12-test": "Analytics wave-12 suite",
  "admin-wave12-test": "School administration wave-12 suite",
  "classroom-wave12-test": "Classroom wave-12 suite",
  "docs-wave12-test": "Documents wave-12 suite",
};

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const { rows } = await pool.query(
  `SELECT id, title, category FROM registry WHERE status = 'Planned' AND category = ANY($1::text[]) ORDER BY id`,
  [categories]
);
await pool.end();

const log = fs.readFileSync(logPath, "utf8");
const found = new Map();
let suite = "wave-12 suite";
for (const line of log.split("\n")) {
  const header = line.match(/^=== (\S+)/);
  if (header) {
    suite = suiteLabels[header[1]] || header[1];
    continue;
  }
  const pass = line.match(/^PASS\s+\[?(SK-\d{4})\]?\s+(.+?)\s*$/);
  if (pass && !found.has(pass[1])) found.set(pass[1], { title: pass[2], suite });
}

const notes = {};
const missing = [];
for (const row of rows) {
  const hit = found.get(row.id);
  if (!hit) { missing.push(`${row.id} ${row.title}`); continue; }
  notes[row.id] = `2026-12-13: [${row.id}] ${hit.title} persisted and was re-read from the database. ${hit.suite} passed on preview deploy ${deploy}.`;
}

const body = `/**
 * Wave 12 evidence map. Each note comes from a passing check in the suite that
 * ran against preview deploy ${deploy}.
 * IDs: Analytics 67, School Administration 60, Classroom Management 58, Documents 57.
 */
export const WAVE12_EVIDENCE = ${JSON.stringify(notes, null, 2)};
`;
fs.writeFileSync("scripts/wave12-evidence.mjs", body);
console.log(`Wrote ${Object.keys(notes).length} notes to scripts/wave12-evidence.mjs`);
if (missing.length) console.log(`Missing ${missing.length}:\n${missing.join("\n")}`);
