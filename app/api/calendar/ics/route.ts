import { NextResponse } from "next/server";
import { getCurrentUser, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { assignmentsFor } from "@/lib/queries";
import { accessibleClassIds, canViewSchedule, eventEnd, occurrenceDates, parseMeta, type ScheduleRecord } from "@/components/scheduling/data";

function icsDate(value: string): string {
  const d = new Date(value);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}T${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}${String(d.getUTCSeconds()).padStart(2, "0")}Z`;
}

function esc(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Schoolink//School All in One Link//EN",
    `X-WR-CALNAME:${esc(`Schoolink - ${user.name}`)}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  if (user.school_id && user.role !== "district_admin") {
    const rawEvents = await all<{ id: string; title: string; description: string | null; starts_at: string; ends_at: string | null; location: string | null; class_id: string | null; audience: string; type: string }>(
      "SELECT id, title, description, starts_at, ends_at, location, class_id, audience, type FROM events WHERE school_id = ? ORDER BY starts_at ASC",
      user.school_id
    );
    const events = (
      await Promise.all(rawEvents.map(async (e) => {
        if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return e;
        if (e.audience === "school") return e;
        if (e.class_id && (await canAccessClass(user, e.class_id))) return e;
        return null;
      }))
    ).filter((e): e is (typeof rawEvents)[number] => e !== null);
    for (const e of events) {
      const start = icsDate(e.starts_at);
      const end = e.ends_at ? icsDate(e.ends_at) : icsDate(new Date(new Date(e.starts_at).getTime() + 3600000).toISOString());
      lines.push(
        "BEGIN:VEVENT",
        `UID:${e.id}@schoolink`,
        `DTSTAMP:${icsDate(new Date().toISOString())}`,
        `DTSTART:${start}`,
        `DTEND:${end}`,
        `SUMMARY:${esc(e.title)}`,
        `DESCRIPTION:${esc(e.description || (e.type === "meeting" ? "Schoolink online meeting" : "Schoolink event"))}`,
        `LOCATION:${esc(e.location || "Schoolink")}`,
        "END:VEVENT"
      );
    }
    const schedule = await all<ScheduleRecord>(
      "SELECT * FROM records WHERE app = 'schedule_event' AND school_id = ? AND status != 'cancelled'",
      user.school_id
    );
    const classIds = await accessibleClassIds(user);
    const feedEnd = new Date(Date.now() + 365 * 86400000);
    for (const rec of schedule) {
      if (!canViewSchedule(user, rec, classIds)) continue;
      const meta = parseMeta(rec.meta);
      const startMs = new Date(meta.starts_at || 0).getTime();
      const duration = Math.max(0, (eventEnd(meta)?.getTime() || startMs + 3600000) - startMs);
      for (const occurrence of occurrenceDates(meta, new Date(), feedEnd)) {
        lines.push(
          "BEGIN:VEVENT",
          `UID:${rec.id}-${occurrence.getTime()}@schoolink`,
          `DTSTAMP:${icsDate(new Date().toISOString())}`,
          `DTSTART:${icsDate(occurrence.toISOString())}`,
          `DTEND:${icsDate(new Date(occurrence.getTime() + Math.max(0, duration)).toISOString())}`,
          `SUMMARY:${esc(rec.title)}`,
          `DESCRIPTION:${esc(rec.body || "Schoolink scheduled event")}`,
          `LOCATION:${esc(meta.location || "Schoolink")}`,
          "END:VEVENT"
        );
      }
    }
  }
  const due = (await assignmentsFor(user, 300)).filter((a) => a.due_at);
  for (const a of due) {
    const start = icsDate(a.due_at as string);
    const end = icsDate(new Date(new Date(a.due_at as string).getTime() + 1800000).toISOString());
    lines.push(
      "BEGIN:VEVENT",
      `UID:assignment-${a.id}@schoolink`,
      `DTSTAMP:${icsDate(new Date().toISOString())}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${esc(`Due: ${a.title}`)}`,
      `DESCRIPTION:${esc(`${a.class_name} assignment · ${a.points} points`)}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="schoolink-calendar.ics"',
      "Cache-Control": "private, no-store",
    },
  });
}
