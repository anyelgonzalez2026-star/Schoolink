import { createHmac } from "node:crypto";

export function notificationRealtimeConfigured(): boolean {
  return !!(
    (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL) &&
    (process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) &&
    process.env.SUPABASE_SERVICE_ROLE_KEY &&
    process.env.SCHOOLINK_SECRET
  );
}

/** Unguessable per-user topic. The user id never appears in the public topic. */
export function notificationTopic(userId: string): string {
  const digest = createHmac("sha256", process.env.SCHOOLINK_SECRET || "")
    .update(`schoolink-notifications-v1.${userId}`)
    .digest("hex")
    .slice(0, 40);
  return `notifications-${digest}`;
}

export function publicNotificationRealtimeConfig(): { url: string; anonKey: string } {
  return {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "",
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "",
  };
}

/** Server-only fan-out. The client gets only its own topic and the public anon key. */
export async function broadcastNotifications(
  userIds: string[],
  event: "notification" | "refresh" = "notification"
): Promise<void> {
  if (!notificationRealtimeConfigured()) return;
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const unique = [...new Set(userIds.filter(Boolean))].slice(0, 200);
  if (!url || !key || !unique.length) return;
  for (let index = 0; index < unique.length; index += 80) {
    const messages = unique.slice(index, index + 80).map((userId) => ({
      topic: notificationTopic(userId),
      event,
      payload: { at: new Date().toISOString() },
      private: false,
    }));
    try {
      await fetch(`${url}/realtime/v1/api/broadcast`, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ messages }),
        cache: "no-store",
      });
    } catch {
      // Realtime is an acceleration layer. The database inbox remains the source of truth.
    }
  }
}
