import { NextResponse } from "next/server";
import { getCurrentUser, canAccessClass } from "@/lib/auth";
import { one } from "@/lib/db";
import { appOrigin } from "@/lib/origin";

export const runtime = "nodejs";

type EventRow = {
  id: string;
  school_id: string;
  class_id: string | null;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  audience: string;
  type: string;
  created_by: string | null;
};

function icsStamp(value: Date): string {
  return value.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function icsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const event = await one<EventRow>(
    `SELECT id, school_id, class_id, title, description, starts_at, ends_at, location, audience, type, created_by
     FROM events WHERE id = ?`,
    id
  );
  if (!event || !user.school_id || event.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const staffView = ["admin", "principal", "counselor", "it_admin"].includes(user.role);
  const allowed = staffView || event.audience === "school" || (event.class_id ? await canAccessClass(user, event.class_id) : false);
  if (!allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const start = new Date(event.starts_at);
  if (Number.isNaN(start.getTime())) return NextResponse.json({ error: "Event has no valid start time" }, { status: 422 });
  const end = event.ends_at ? new Date(event.ends_at) : new Date(start.getTime() + 60 * 60000);
  const origin = await appOrigin();
  const link = event.type === "meeting" ? `${origin}/meetings/${event.id}` : `${origin}/events`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Schoolink//Events//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Schoolink events",
    "BEGIN:VEVENT",
    `UID:${icsText(event.id)}@schoolink`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    `SUMMARY:${icsText(event.title)}`,
    `DESCRIPTION:${icsText(`${event.description || "Schoolink event"}\nOpen in Schoolink: ${link}`)}`,
    `LOCATION:${icsText(event.location || (event.type === "meeting" ? "Schoolink Meetings" : "School"))}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="event-${event.id}.ics"`,
      "Cache-Control": "private, no-store",
    },
  });
}
