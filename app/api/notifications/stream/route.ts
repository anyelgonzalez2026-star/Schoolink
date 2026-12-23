import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import {
  notificationRealtimeConfigured,
  notificationTopic,
  publicNotificationRealtimeConfig,
} from "@/lib/notification-realtime";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.status !== "active") {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  if (!notificationRealtimeConfigured()) {
    return NextResponse.json({ error: "Notification Realtime is not configured." }, { status: 503 });
  }
  return NextResponse.json(
    {
      topic: notificationTopic(user.id),
      ...publicNotificationRealtimeConfig(),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
