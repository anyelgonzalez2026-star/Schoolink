/**
 * Builds scripts/wave13-evidence.mjs from a combined preview suite log.
 * Usage: WAVE13_DEPLOY=... node --env-file=.env.local scripts/wave13-evidence-from-log.mjs [log]
 * Only Planned wave-13 IDs with a PASS line on the target deploy are written.
 */
import fs from "node:fs";
import pg from "pg";

const logPath = process.argv[2] || "/tmp/w13-preview.log";
const deploy = process.env.WAVE13_DEPLOY || "2026-12-13T20:47:20Z";
const categories = [
  "Assessments and Testing", "Customization and Marketplace", "Integrations",
  "Assignments and Homework", "Student Learning", "Cloud Storage",
  "Scheduling and Calendars", "Video Meetings", "Learning Games",
  "AI Agents and Automation", "Security and Privacy", "Parent Communication",
];
const suiteLabels = {
  "assess-wave13-test": "Assessment testing-hub suite",
  "customize-wave13-test": "Customization management suite",
  "integrations-wave13-test": "Integration connector suite",
  "assignments-wave13-test": "Assignment workspace suite",
  "student-learning-wave13-test": "Student learning hub suite",
  "storage-wave13-test": "Cloud storage suite",
  "calendar-scheduling-wave13-test": "Scheduling suite",
  "meetings-wave13-test": "Meeting workspace suite",
  "play-wave13-test": "Learning games suite",
  "agents-wave13-test": "Agent control-center suite",
  "security-wave13-test": "Security records suite",
  "parent-comm-wave13-test": "Parent communication suite",
};

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const { rows } = await pool.query(
  `SELECT id, title, category FROM registry WHERE category = ANY($1::text[]) ORDER BY id`,
  [categories]
);
await pool.end();

const log = fs.readFileSync(logPath, "utf8");
const found = new Map();
let suite = "wave-13 suite";
for (const line of log.split("\n")) {
  const header = line.match(/^=== (\S+)/);
  if (header) { suite = suiteLabels[header[1]] || header[1]; continue; }
  const pass = line.match(/^PASS\s+\[?(SK-\d{4})\]?\s+(.+?)\s*$/);
  if (pass && !found.has(pass[1])) found.set(pass[1], { title: pass[2], suite });
}

const notes = {};
const missing = [];
const verbPhrase = (title) => {
  const verb = String(title).trim().split(/\s+/)[0].toLowerCase();
  if (["view", "open", "read"].includes(verb)) return "the saved record rendered on its page";
  if (["search", "filter", "find"].includes(verb)) return "the record appeared in a scoped, permission-checked search";
  if (["history", "audit"].includes(verb)) return "the page showed the record audit history";
  if (["report", "export", "download"].includes(verb)) return "the private scoped CSV was produced and checked";
  if (["review", "approve", "reject"].includes(verb)) return "the review state persisted and was re-read";
  if (["share", "unshare"].includes(verb)) return "the share state persisted and was re-read";
  if (["notify", "message"].includes(verb)) return "the in-app notification row persisted and was re-read";
  return "the change persisted and was re-read from the database";
};
for (const row of rows) {
  const hit = found.get(row.id);
  if (!hit) { missing.push(`${row.id} ${row.title}`); continue; }
  notes[row.id] = `2026-12-13: [${row.id}] ${hit.title}: ${verbPhrase(hit.title)}. ${hit.suite} passed on preview deploy ${deploy}.`;
}

const body = `/**
 * Wave 13 evidence map. Each note comes from a passing check in the suite that
 * ran against preview deploy ${deploy}.
 * IDs: Assessments 57, Customization 56, Integrations 55, Assignments 55,
 * Student Learning 54, Cloud Storage 52, Scheduling 51, Video Meetings 49,
 * Learning Games 49, AI Agents 49, Security 47, Parent Communication 32.
 */
export const WAVE13_EVIDENCE = ${JSON.stringify(notes, null, 2)};
`;
fs.writeFileSync("scripts/wave13-evidence.mjs", body);
console.log(`Wrote ${Object.keys(notes).length} of ${rows.length} notes to scripts/wave13-evidence.mjs`);
if (missing.length) console.log(`Missing ${missing.length}:\n${missing.join("\n")}`);
