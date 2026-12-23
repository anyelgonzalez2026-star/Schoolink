import { NextResponse } from "next/server";
import { getCurrentUser, canAccessClass } from "@/lib/auth";
import { one } from "@/lib/db";
import { appOrigin } from "@/lib/origin";

export const runtime = "nodejs";

type MeetingRow = {
  id: string;
  school_id: string;
  class_id: string | null;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  audience: string;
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
  const meeting = await one<MeetingRow>(
    "SELECT id, school_id, class_id, title, description, starts_at, ends_at, location, audience, created_by FROM events WHERE id = ? AND type = 'meeting'",
    id
  );
  if (!meeting || !user.school_id || meeting.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const staffView = ["admin", "principal", "counselor", "it_admin"].includes(user.role);
  const allowed = staffView || (meeting.class_id ? await canAccessClass(user, meeting.class_id) : meeting.audience === "school");
  if (!allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const start = new Date(meeting.starts_at);
  if (Number.isNaN(start.getTime())) return NextResponse.json({ error: "Meeting has no valid start time" }, { status: 422 });
  const end = meeting.ends_at ? new Date(meeting.ends_at) : new Date(start.getTime() + 30 * 60000);
  const origin = await appOrigin();
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Schoolink//Meetings//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${icsText(meeting.id)}@schoolink`,
    `DTSTAMP:${icsStamp(new Date())}`,
    `DTSTART:${icsStamp(start)}`,
    `DTEND:${icsStamp(end)}`,
    `SUMMARY:${icsText(meeting.title)}`,
    `DESCRIPTION:${icsText(`${meeting.description || "Schoolink meeting"}\nJoin: ${origin}/meetings/${meeting.id}`)}`,
    `LOCATION:${icsText(meeting.location || "Schoolink Meetings")}`,
    "STATUS:CONFIRMED",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="meeting-${meeting.id}.ics"`,
      "Cache-Control": "private, no-store",
    },
  });
}
