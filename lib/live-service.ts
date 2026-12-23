import { canAccessClass, getCurrentUser, type SessionUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { broadcastLive, liveConfigured, livePeople, liveTopic } from "@/lib/live-room";
import { LIVE_REACTIONS, type LivePerson } from "@/lib/live-types";

export class LiveAccessError extends Error {
  status: number;
  constructor(message: string, status = 403) {
    super(message);
    this.status = status;
  }
}

async function guard(classId: string): Promise<{ user: SessionUser; topic: string }> {
  if (!classId || typeof classId !== "string") throw new LiveAccessError("A class is required.", 400);
  const user = await getCurrentUser();
  if (!user || user.status !== "active") throw new LiveAccessError("Authentication required.", 401);
  if (user.role === "parent") throw new LiveAccessError("The live classroom is for staff and students.");
  if (!user.school_id) throw new LiveAccessError("A school is required.");
  if (!liveConfigured()) throw new LiveAccessError("Live classroom is not configured.", 503);
  if (!(await canAccessClass(user, classId))) throw new LiveAccessError("You do not have access to this class.");
  return { user, topic: liveTopic(user.school_id, classId) };
}

export async function heartbeatLive(classId: string): Promise<LivePerson[]> {
  const { user, topic } = await guard(classId);
  await db.prepare(
    `INSERT INTO live_presence (class_id, user_id, school_id, last_seen)
     VALUES (?, ?, ?, now())
     ON CONFLICT (class_id, user_id)
     DO UPDATE SET last_seen = now(), school_id = EXCLUDED.school_id`
  ).run(classId, user.id, user.school_id);
  const people = await livePeople(user.school_id || "", classId);
  await broadcastLive(topic, "state", { people });
  return people;
}

export async function setHandLive(classId: string, raised: boolean): Promise<LivePerson[]> {
  const { user, topic } = await guard(classId);
  await db.prepare(
    `INSERT INTO live_presence (class_id, user_id, school_id, hand_raised, last_seen)
     VALUES (?, ?, ?, ?, now())
     ON CONFLICT (class_id, user_id)
     DO UPDATE SET hand_raised = EXCLUDED.hand_raised, last_seen = now()`
  ).run(classId, user.id, user.school_id, raised ? 1 : 0);
  const people = await livePeople(user.school_id || "", classId);
  await broadcastLive(topic, "state", { people });
  return people;
}

export async function leaveLive(classId: string): Promise<void> {
  const { user, topic } = await guard(classId);
  await db.prepare("DELETE FROM live_presence WHERE class_id = ? AND user_id = ?").run(classId, user.id);
  const people = await livePeople(user.school_id || "", classId);
  await broadcastLive(topic, "state", { people });
}

export async function reactLive(
  classId: string,
  value: string
): Promise<{ id: string; value: string; name: string; user_id: string; at: number }> {
  const { user, topic } = await guard(classId);
  if (!(LIVE_REACTIONS as readonly string[]).includes(value)) throw new LiveAccessError("Unsupported reaction.", 400);
  const reaction = {
    id: `${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    value,
    name: user.name,
    user_id: user.id,
    at: Date.now(),
  };
  await broadcastLive(topic, "reaction", reaction);
  return reaction;
}
