import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { one } from "@/lib/db";
import {
  accessibleClassIds, canViewSchedule, eventEnd, icsStamp, icsText, parseMeta, type ScheduleRecord,
} from "@/components/scheduling/data";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", id);
  if (!event || !user.school_id) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const classIds = await accessibleClassIds(user);
  if (!canViewSchedule(user, event, classIds)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const meta = parseMeta(event.meta);
  const start = meta.starts_at ? new Date(meta.starts_at) : null;
  if (!start || Number.isNaN(start.getTime())) return NextResponse.json({ error: "Event has no valid start time" }, { status: 422 });
  const end = eventEnd(meta) || new Date(start.getTime() + 3600000);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Schoolink//Scheduling//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Schoolink schedule",
    "BEGIN:VEVENT",
    `UID:${icsText(event.id)}@schoolink`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    `SUMMARY:${icsText(event.title)}`,
    `DESCRIPTION:${icsText(`${event.body || "Schoolink event"}\nAudience: ${event.visibility}`)}`,
    `LOCATION:${icsText(meta.location || "School")}`,
    `STATUS:${event.status === "cancelled" ? "CANCELLED" : "CONFIRMED"}`,
  ];
  if (meta.recurrence?.frequency === "daily" || meta.recurrence?.frequency === "weekly") {
    const until = meta.recurrence.until ? new Date(`${meta.recurrence.until}T23:59:59Z`) : null;
    lines.push(`RRULE:FREQ=${meta.recurrence.frequency.toUpperCase()}${until ? `;UNTIL=${icsStamp(until)}` : ""}`);
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="schedule-${event.id}.ics"`,
      "Cache-Control": "private, no-store",
    },
  });
}
