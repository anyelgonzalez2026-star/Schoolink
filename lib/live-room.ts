import { createHmac } from "node:crypto";
import { all } from "@/lib/db";
import type { LivePerson } from "@/lib/live-types";

export type { LivePerson, LiveReaction } from "@/lib/live-types";
export { LIVE_REACTIONS } from "@/lib/live-types";

export function publicLiveConfig(): { url: string; anonKey: string } {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "",
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "",
  };
}

export function liveConfigured(): boolean {
  const { url, anonKey } = publicLiveConfig();
  return !!(url && anonKey && process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.SCHOOLINK_SECRET);
}

/**
 * The channel name is an unguessable capability derived on the server.
 * Class and school IDs are never put in the public topic.
 */
export function liveTopic(schoolId: string, classId: string): string {
  const secret = process.env.SCHOOLINK_SECRET || "";
  const digest = createHmac("sha256", secret)
    .update(`schoolink-live-v1.${schoolId}.${classId}`)
    .digest("hex")
    .slice(0, 40);
  return `classroom-${digest}`;
}

export async function livePeople(schoolId: string, classId: string): Promise<LivePerson[]> {
  try {
    return await all<LivePerson>(
      `SELECT lp.user_id, u.name, u.role, u.avatar_color, lp.hand_raised
       FROM live_presence lp
       JOIN users u ON u.id = lp.user_id
       WHERE lp.class_id = ? AND lp.school_id = ?
         AND lp.last_seen > now() - interval '2 minutes'
       ORDER BY lp.hand_raised DESC, lp.last_seen DESC
       LIMIT 200`,
      classId, schoolId
    );
  } catch {
    return [];
  }
}

/** Server-only fan-out through Supabase Realtime Broadcast. */
export async function broadcastLive(topic: string, event: string, payload: unknown): Promise<void> {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("Supabase Realtime is not configured.");
  const res = await fetch(`${url}/realtime/v1/api/broadcast`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messages: [{ topic, event, payload, private: false }],
    }),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Supabase Realtime broadcast failed (${res.status}).`);
}
