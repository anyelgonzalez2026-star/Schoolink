import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

type EventRow = { id: string; school_id: string; title: string; starts_at: string; class_id: string | null; created_by: string | null };
type AttendanceRow = { title: string; status: string; owner_id: string; attendee_name: string; meta: string | null; updated_at: string };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const event = user.school_id
    ? await one<EventRow>("SELECT id, school_id, title, starts_at, class_id, created_by FROM events WHERE id = ? AND school_id = ?", id, user.school_id)
    : undefined;
  if (!event) return NextResponse.json({ error: "Event not found." }, { status: 404 });
  if (event.created_by !== user.id && !isSchoolAdmin(user) && !["principal", "it_admin"].includes(user.role)) {
    return NextResponse.json({ error: "Only the event host or a school administrator can export attendance." }, { status: 403 });
  }
  const rows = await all<AttendanceRow>(
    `SELECT a.title, a.status, a.owner_id, a.subtitle AS attendee_name, a.meta, a.updated_at
     FROM records a WHERE a.app = 'event-attendance' AND a.title = ? AND a.school_id = ? ORDER BY a.subtitle`,
    event.id, event.school_id
  );
  const header = ["Event", "Starts", "Attendee", "Status", "Recorded at"];
  const lines = rows.map((row) => [event.title, event.starts_at, row.attendee_name, row.status, row.updated_at]);
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "event.attendance.export", event.id, { rows: lines.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="event-attendance-${event.id}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
