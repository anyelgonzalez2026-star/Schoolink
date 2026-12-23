import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { parseJson } from "@/lib/notifications";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const prefs = await one<{ quiet_start: string | null; quiet_end: string | null; browser: number | null; categories: string | null }>(
    "SELECT quiet_start, quiet_end, browser, categories FROM notification_prefs WHERE user_id = ?",
    user.id
  );
  const enabled = prefs?.categories ? parseJson<string[]>(prefs.categories, []) : null;
  const args: unknown[] = [user.id];
  let categoryFilter = "";
  if (enabled && enabled.length) {
    categoryFilter = ` AND (category IN (${enabled.map(() => "?").join(",")}) OR priority = 'urgent')`;
    args.push(...enabled);
  } else if (enabled) {
    categoryFilter = " AND priority = 'urgent'";
  }
  const notifications = await all<{
    id: string; title: string; body: string; link: string; priority: string; created_at: string;
  }>(
    `SELECT id, title, body, link, priority, created_at FROM notifications
     WHERE user_id = ? AND read_at IS NULL AND archived_at IS NULL${categoryFilter}
     ORDER BY created_at DESC LIMIT 8`,
    ...args
  );
  return NextResponse.json(
    {
      notifications,
      browser: prefs?.browser !== 0,
      quiet_start: prefs?.quiet_start || "21:00",
      quiet_end: prefs?.quiet_end || "07:00",
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
