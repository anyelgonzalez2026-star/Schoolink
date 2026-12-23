/**
 * Supabase Realtime classroom audit.
 * Verifies server-authorized room access, private presence storage and
 * fan-out to two independent Realtime clients on the real class topic.
 * Usage: SMOKE_BASE=http://127.0.0.1:3000 node --env-file=.env.local scripts/realtime-test.mjs
 */
import pg from "pg";
import { createClient } from "@supabase/supabase-js";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
const URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`PASS  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

if (!process.env.DATABASE_URL || !URL || !ANON || !SERVICE) {
  console.error("DATABASE_URL, Supabase URL, anon key and service role key are required.");
  process.exit(2);
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const suffix = Math.random().toString(36).slice(2, 10);
const tokens = { teacher: `rt-teacher-${suffix}`, other: `rt-other-${suffix}`, parent: `rt-parent-${suffix}` };
const expires = new Date(Date.now() + 3600000).toISOString();
const clients = [];

async function call(path, role) {
  const res = await fetch(BASE + path, {
    headers: role ? { Cookie: `schoolink_session=${tokens[role]}` } : {},
    redirect: "manual",
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body, text };
}

async function subscribe(topic) {
  const client = createClient(URL, ANON, { auth: { persistSession: false } });
  clients.push(client);
  const received = [];
  await new Promise((resolve, reject) => {
    const channel = client
      .channel(topic, { config: { broadcast: { self: false } } })
      .on("broadcast", { event: "state" }, ({ payload }) => received.push(payload))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") resolve();
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") reject(new Error(status));
      });
    setTimeout(() => reject(new Error("Realtime subscribe timeout")), 8000);
  });
  return received;
}

try {
  const teacher = (await pool.query("SELECT id, school_id FROM users WHERE id = 'u-teacher'")).rows[0];
  const other = (await pool.query("SELECT id FROM users WHERE id = 'u-teacher2'")).rows[0];
  const parent = (await pool.query("SELECT id FROM users WHERE id = 'u-parent'")).rows[0];
  const cls = (await pool.query("SELECT id FROM classes WHERE teacher_id = 'u-teacher' ORDER BY id LIMIT 1")).rows[0];
  if (!teacher || !other || !parent || !cls) throw new Error("Realtime fixtures are missing.");

  for (const [role, userId] of [["teacher", teacher.id], ["other", other.id], ["parent", parent.id]]) {
    await pool.query(
      "INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3) ON CONFLICT (token) DO NOTHING",
      [tokens[role], userId, expires]
    );
  }

  const anonymous = await call(`/api/live/room?classId=${encodeURIComponent(cls.id)}`);
  check("Live room rejects a signed-out request", anonymous.status === 401, String(anonymous.status));

  const parentRoom = await call(`/api/live/room?classId=${encodeURIComponent(cls.id)}`, "parent");
  check("Live room rejects a guardian", parentRoom.status === 403, String(parentRoom.status));

  const otherRoom = await call(`/api/live/room?classId=${encodeURIComponent(cls.id)}`, "other");
  check("Live room rejects another school", otherRoom.status === 403, String(otherRoom.status));

  await pool.query(
    `INSERT INTO live_presence (class_id, user_id, school_id, last_seen) VALUES ($1, $2, $3, now())
     ON CONFLICT (class_id, user_id) DO UPDATE SET last_seen = now()`,
    [cls.id, teacher.id, teacher.school_id]
  );
  const room = await call(`/api/live/room?classId=${encodeURIComponent(cls.id)}`, "teacher");
  const topic = room.body?.topic || "";
  const people = Array.isArray(room.body?.people) ? room.body.people : [];
  check("Authorized teacher receives the class topic", room.status === 200 && /^classroom-[a-f0-9]{40}$/.test(topic), `${room.status} ${topic.slice(0, 20)}`);
  check("Room state includes the present teacher", people.some((p) => p.user_id === teacher.id && p.name), String(people.length));

  const first = await subscribe(topic);
  const second = await subscribe(topic);
  const message = {
    topic,
    event: "state",
    payload: { people: [{ user_id: teacher.id, name: "Realtime Check", role: "teacher", avatar_color: "#334155", hand_raised: 1 }] },
    private: false,
  };
  const sent = await fetch(`${URL}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [message] }),
  });
  check("Server broadcast is accepted", sent.status === 202, String(sent.status));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  check("First independent client receives the state", first.some((p) => p?.people?.[0]?.name === "Realtime Check"), String(first.length));
  check("Second independent client receives the state", second.some((p) => p?.people?.[0]?.name === "Realtime Check"), String(second.length));

  const anonClient = createClient(URL, ANON, { auth: { persistSession: false } });
  const anonRead = await anonClient.from("live_presence").select("user_id").limit(1);
  check("Anonymous cannot read private presence rows", !!anonRead.error, anonRead.error?.code || "no error");
  const serviceRead = await createClient(URL, SERVICE, { auth: { persistSession: false } })
    .from("live_presence")
    .select("user_id")
    .eq("class_id", cls.id)
    .limit(1);
  check("Service role reads presence for server-authorized actions", !serviceRead.error && (serviceRead.data || []).length > 0, serviceRead.error?.code || "0 rows");

  const wrongTopic = await subscribe(`classroom-${"0".repeat(40)}`);
  await fetch(`${URL}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [message] }),
  });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  check("A different channel does not receive class state", wrongTopic.length === 0, String(wrongTopic.length));
} catch (error) {
  failed++;
  console.log(`FAIL  Realtime audit crashed — ${error instanceof Error ? error.message : String(error)}`);
} finally {
  for (const client of clients) await client.removeAllChannels().catch(() => {});
  await pool.query("DELETE FROM live_presence WHERE user_id = ANY($1::text[])", [[ "u-teacher" ]]).catch(() => {});
  await pool.query("DELETE FROM sessions WHERE token = ANY($1::text[])", [Object.values(tokens)]).catch(() => {});
  await pool.end();
}

console.log(`\nRealtime suite: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
