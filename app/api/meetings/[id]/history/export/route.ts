import { NextResponse } from "next/server";
import { getCurrentUser, ROLE_LABELS } from "@/lib/auth";
import { one } from "@/lib/db";
import { getAttendance, isMeetingHost, parseJson } from "@/lib/meetings";

export const runtime = "nodejs";

type MeetingRow = {
  id: string; school_id: string; title: string; description: string | null; starts_at: string; ends_at: string | null;
  class_id: string | null; location: string | null; type: string; audience: string;
  created_by: string | null; created_at: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await one<MeetingRow>(
    "SELECT id, school_id, title, description, starts_at, ends_at, class_id, location, type, audience, created_by, created_at FROM events WHERE id = ? AND type = 'meeting'",
    id
  );
  if (!meeting || !user.school_id || meeting.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!isMeetingHost(user, meeting)) {
    return NextResponse.json({ error: "Only the host or a school administrator can export meeting history." }, { status: 403 });
  }
  const attendance = await getAttendance(meeting.id);
  const rows = attendance.map((row) => {
    const meta = parseJson<{ role?: string; joined_at?: string }>(row.meta, {});
    const role = meta.role || "participant";
    return [meeting.title, row.subtitle || "Participant", ROLE_LABELS[role as keyof typeof ROLE_LABELS] || role.replace("_", " "), meta.joined_at || row.created_at];
  });
  const header = ["Meeting", "Participant", "Role", "Joined at"];
  const csv = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="meeting-history-${meeting.id}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
