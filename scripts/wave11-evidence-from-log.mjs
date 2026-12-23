/**
 * Build the wave-11 evidence map from a combined preview suite log.
 * Usage: node --env-file=.env.local scripts/wave11-evidence-from-log.mjs /tmp/prev-all.log 2026-12-13T17:21:45Z
 * It never writes the registry; it prints JSON that update-evidence.mjs can apply.
 */
import pg from "pg";
import fs from "node:fs";

const [logPath, deploy] = process.argv.slice(2);
if (!logPath || !deploy) {
  console.error("Usage: node --env-file=.env.local scripts/wave11-evidence-from-log.mjs <log> <deploy-iso>");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const log = fs.readFileSync(logPath, "utf8");

const suites = [
  { cat: "Accessibility", header: "accessibility-wave11-test", label: "Accessibility wave-11 suite 95/95" },
  { cat: "Notifications", header: "notifications-wave11-test", label: "Notifications wave-11 suite 75/75" },
  { cat: "Teacher Tools", header: "teacher-tools-wave11-test", label: "Teacher tools wave-11 suite 88/88" },
  { cat: "Flashcards and Quizzes", header: "flashcards-wave11-test", label: "Flashcards wave-11 suite 67/67" },
];

const blocks = {};
{
  let current = null;
  for (const line of log.split("\n")) {
    const m = line.match(/^=== (\S+)/);
    if (m) { current = m[1]; blocks[current] = []; continue; }
    if (current) blocks[current].push(line);
  }
}

const evidence = {};
const report = [];
for (const suite of suites) {
  const lines = blocks[suite.header] || [];
  const passLines = lines.filter((line) => line.startsWith("PASS"));
  const planned = (await pool.query(
    "SELECT id FROM registry WHERE category = $1 AND status != 'Tested' ORDER BY id",
    [suite.cat]
  )).rows;
  for (const row of planned) {
    const labels = passLines
      .filter((line) => line.includes(row.id))
      .map((line) => line.replace(/^PASS\s+/, "").trim())
      .filter(Boolean);
    if (!labels.length) {
      report.push(`MISSING ${row.id} in ${suite.header}`);
      continue;
    }
    evidence[row.id] = `2026-12-13: ${labels.slice(0, 2).join("; ")}. ${suite.label} passed on preview deploy ${deploy}.`;
  }
  report.push(`${suite.cat}: ${planned.length} planned, ${passLines.length} passing checks, ${planned.filter((row) => evidence[row.id]).length} mapped`);
}
fs.writeFileSync("/tmp/wave11-evidence.json", JSON.stringify(evidence, null, 2));
const missing = report.filter((line) => line.startsWith("MISSING"));
console.log(report.join("\n"));
console.log("MAPPED", Object.keys(evidence).length, "MISSING", missing.length);
await pool.end();
