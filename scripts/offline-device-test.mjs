/**
 * Offline fallback, queue logic and device-status audit.
 *
 * The queue module is transpiled from lib/offline.ts and executed in Node with a
 * fake storage, so the queue behavior is checked without a browser. HTTP checks
 * cover the persisted session, status API and public service worker on the
 * deployed preview.
 *
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/offline-device-test.mjs
 */
import fs from "node:fs";
import ts from "typescript";
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const token = `offline-test-${suffix}`;
const started = new Date().toISOString();

class FakeStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(index) { return [...this.map.keys()][index] ?? null; }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

try {
  const source = fs.readFileSync(new URL("../lib/offline.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const queue = await import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);

  const storage = new FakeStorage();
  const now = Date.now();
  storage.setItem("schoolink:doc-draft:doc-one", JSON.stringify({ title: "Offline one", content: "<p>One</p>", savedAt: now - 1000 }));
  storage.setItem("schoolink:doc-draft:doc-two", JSON.stringify({ title: "Offline two", content: "<p>Two</p>", savedAt: now }));
  storage.setItem("schoolink:doc-draft:broken", "{bad json");
  storage.setItem("schoolink:doc-draft:bad-time", JSON.stringify({ title: "Bad", content: "x", savedAt: 0 }));
  storage.setItem("other:key", "ignored");

  const listed = queue.listQueuedDrafts(storage);
  check("queue lists only valid Schoolink draft keys", listed.length === 2 && listed[0].id === "doc-two" && listed[1].id === "doc-one", JSON.stringify(listed.map((d) => d.id)));
  check("queue ignores malformed and out-of-range drafts", !listed.some((d) => d.id === "broken" || d.id === "bad-time"));
  check("queue parses title and content", listed[0].title === "Offline two" && listed[0].content === "<p>Two</p>");
  check("clear keeps a newer queued revision", queue.clearSyncedDraft(storage, "doc-one", now - 5000) === false && storage.getItem("schoolink:doc-draft:doc-one") !== null);
  check("clear removes the exact synced revision", queue.clearSyncedDraft(storage, "doc-one", now - 1000) === true && storage.getItem("schoolink:doc-draft:doc-one") === null);

  const successStorage = new FakeStorage();
  successStorage.setItem("schoolink:doc-draft:ok", JSON.stringify({ title: "Sync me", content: "<p>Sync</p>", savedAt: 12345 }));
  const calls = [];
  const success = await queue.syncQueuedDrafts(successStorage, async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ updated_at: new Date().toISOString() }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  check("sync sends a draft to the existing Docs endpoint", calls.length === 1 && calls[0].url === "/api/docs/ok" && calls[0].body.title === "Sync me");
  check("successful sync removes the queued draft", success[0]?.status === "synced" && successStorage.length === 0, JSON.stringify(success));

  const failedStorage = new FakeStorage();
  failedStorage.setItem("schoolink:doc-draft:no", JSON.stringify({ title: "Keep me", content: "<p>Keep</p>", savedAt: 999 }));
  const failedSync = await queue.syncQueuedDrafts(failedStorage, async () => new Response("nope", { status: 500 }));
  check("failed sync keeps the draft on the device", failedSync[0]?.status === "failed" && failedStorage.length === 1 && failedSync[0]?.message.includes("500"), JSON.stringify(failedSync));

  const staleStorage = new FakeStorage();
  staleStorage.setItem("schoolink:doc-draft:newer", JSON.stringify({ title: "Old", content: "<p>Old</p>", savedAt: 500 }));
  const staleSync = await queue.syncQueuedDrafts(staleStorage, async () => {
    staleStorage.setItem("schoolink:doc-draft:newer", JSON.stringify({ title: "New", content: "<p>New</p>", savedAt: 501 }));
    return new Response(JSON.stringify({ updated_at: new Date().toISOString() }), { status: 200 });
  });
  check("a newer edit stays queued after a successful request", staleSync[0]?.status === "stale" && staleStorage.getItem("schoolink:doc-draft:newer") !== null, JSON.stringify(staleSync));

  const offline = await fetch(`${BASE}/offline`, { redirect: "manual" });
  const offlineText = await offline.text();
  check("public offline fallback renders", offline.status === 200 && offlineText.includes("You are offline") && offlineText.includes("Open offline center when online"), String(offline.status));

  const worker = await fetch(`${BASE}/sw.js`, { redirect: "manual" });
  const workerText = await worker.text();
  check("service worker has the public fallback and skip-waiting message", worker.status === 200 && workerText.includes("schoolink-shell-v3") && workerText.includes("SKIP_WAITING") && workerText.includes("/offline"), String(worker.status));

  const anonStatus = await fetch(`${BASE}/api/offline/status`, { redirect: "manual" });
  check("signed-out device status is denied", anonStatus.status === 401, String(anonStatus.status));

  const anonCenter = await fetch(`${BASE}/offline-center`, { redirect: "manual" });
  check("signed-out offline center redirects to sign in", [302, 303, 307].includes(anonCenter.status), String(anonCenter.status));

  const teacher = (await pool.query("SELECT id FROM users WHERE id = 'u-teacher'")).rows[0];
  if (!teacher) throw new Error("Teacher fixture is missing.");
  await pool.query("DELETE FROM sessions WHERE token = $1", [token]);
  await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '1 hour')", [token, teacher.id]);
  const cookie = { Cookie: `schoolink_session=${token}` };

  const center = await fetch(`${BASE}/offline-center`, { headers: cookie, redirect: "manual" });
  const centerText = await center.text();
  check("authenticated offline center renders status controls", center.status === 200 && centerText.includes("Offline center") && centerText.includes("Sync queued drafts") && centerText.includes("Supabase is the source of truth"), String(center.status));

  const status = await fetch(`${BASE}/api/offline/status`, { headers: cookie, redirect: "manual" });
  const statusJson = await status.json().catch(() => ({}));
  check("authenticated status API reports online and no-store", status.status === 200 && statusJson.online === true && statusJson.authenticated === true && /no-store/.test(status.headers.get("cache-control") || ""), `${status.status} ${status.headers.get("cache-control")}`);
  check("status API returns a server timestamp", typeof statusJson.server_time === "string" && !Number.isNaN(Date.parse(statusJson.server_time)));
} catch (error) {
  failed++;
  console.error("Offline/device audit crashed:", error);
} finally {
  await pool.query("DELETE FROM sessions WHERE token = $1", [token]);
  await pool.query("DELETE FROM audit_logs WHERE created_at >= $1 AND actor_id = 'u-teacher' AND action LIKE 'doc.%' AND target LIKE 'offline%'", [started]).catch(() => {});
  await pool.end();
}
console.log(`\nOffline/device suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
