import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { getAttendance, isMeetingHost, meetingAccess, parseJson } from "@/lib/meetings";

function cell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in required.", { status: 401 });
  const { id } = await context.params;
  const meeting = await meetingAccess(user, id);
  if (!meeting) return NextResponse.json({ error: "Meeting not found." }, { status: 404 });
  if (!isMeetingHost(user, meeting)) return NextResponse.json({ error: "Only the host can export this report." }, { status: 403 });
  const type = new URL(request.url).searchParams.get("type") || "participants";
  const rows: Array<Array<unknown>> = [];
  let filename = `meeting-${id}-participants.csv`;
  if (type === "participants") {
    rows.push(["Participant", "Room role", "Muted", "Hand raised", "Review note", "Updated"]);
    const controls = await all<{ owner_id: string; subtitle: string | null; meta: string | null; updated_at: string }>(
      "SELECT owner_id, subtitle, meta, updated_at FROM records WHERE app = 'meeting_control' AND title = ? ORDER BY subtitle",
      id
    );
    const controlByUser = new Map(controls.map((row) => [row.owner_id, row]));
    const attendance = await getAttendance(id);
    for (const attendee of attendance) {
      const control = controlByUser.get(attendee.owner_id);
      const meta = parseJson<{ muted?: boolean; hand_raised?: boolean; room_role?: string; review_note?: string }>(control?.meta, {});
      rows.push([attendee.subtitle || "Participant", meta.room_role || "participant", meta.muted ? "yes" : "no", meta.hand_raised ? "yes" : "no", meta.review_note || "", control?.updated_at || attendee.created_at]);
    }
  } else if (type === "breakouts") {
    filename = `meeting-${id}-breakouts.csv`;
    rows.push(["Room", "Status", "Members", "Review note", "Updated"]);
    const breakouts = await all<{ subtitle: string | null; status: string; meta: string | null; updated_at: string }>(
      "SELECT subtitle, status, meta, updated_at FROM records WHERE app = 'breakout_room' AND title = ? ORDER BY subtitle",
      id
    );
    const memberIds = [...new Set(breakouts.flatMap((room) => parseJson<{ members?: string[] }>(room.meta, {}).members || []))];
    const memberRows = memberIds.length
      ? await all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id IN (${memberIds.map(() => "?").join(",")})`, ...memberIds)
      : [];
    const memberName = new Map(memberRows.map((member) => [member.id, member.name]));
    for (const room of breakouts) {
      const meta = parseJson<{ members?: string[]; review_note?: string }>(room.meta, {});
      rows.push([room.subtitle || "Breakout room", room.status, (meta.members || []).map((member) => memberName.get(member) || member).join("; "), meta.review_note || "", room.updated_at]);
    }
  } else if (type === "chat") {
    filename = `meeting-${id}-chat.csv`;
    rows.push(["Sender", "Message", "Status", "Pinned", "Edited", "Created"]);
    const messages = await all<{ subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string }>(
      "SELECT subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting-chat' AND title = ? ORDER BY created_at",
      id
    );
    for (const message of messages) {
      const meta = parseJson<{ pinned?: boolean; edited_at?: string }>(message.meta, {});
      rows.push([message.subtitle || "Participant", message.body || "", message.status, meta.pinned ? "yes" : "no", meta.edited_at ? "yes" : "no", message.created_at]);
    }
    const review = await one<{ body: string | null }>(
      "SELECT body FROM records WHERE app = 'meeting_chat_review' AND title = ? ORDER BY updated_at DESC LIMIT 1",
      id
    );
    if (review?.body) rows.push([], ["Moderation review", review.body]);
  } else if (type === "minutes") {
    filename = `meeting-${id}-minutes.csv`;
    rows.push(["Title", "Status", "Pinned", "Shared with", "Review note", "Body", "Updated"]);
    const minutes = await all<{ subtitle: string | null; status: string; meta: string | null; body: string | null; updated_at: string }>(
      "SELECT subtitle, status, meta, body, updated_at FROM records WHERE app = 'meeting_minutes' AND title = ? ORDER BY updated_at",
      id
    );
    for (const minute of minutes) {
      const meta = parseJson<{ pinned?: boolean; shared_with?: string[]; review_note?: string }>(minute.meta, {});
      rows.push([minute.subtitle || "Minutes", minute.status, meta.pinned ? "yes" : "no", (meta.shared_with || []).join("; "), meta.review_note || "", minute.body || "", minute.updated_at]);
    }
  } else if (type === "safety") {
    filename = `meeting-${id}-safety.csv`;
    rows.push(["Title", "Severity", "Status", "Details", "Review note", "Notified", "Created"]);
    const incidents = await all<{ title: string; subtitle: string | null; status: string; body: string | null; meta: string | null; created_at: string }>(
      "SELECT title, subtitle, status, body, meta, created_at FROM records WHERE app = 'meeting_safety_incident' AND meta::jsonb->>'meeting_id' = ? ORDER BY created_at",
      id
    );
    for (const incident of incidents) {
      const meta = parseJson<{ review_note?: string; notified_at?: string; severity?: string }>(incident.meta, {});
      rows.push([incident.title, meta.severity || incident.subtitle || "medium", incident.status, incident.body || "", meta.review_note || "", meta.notified_at ? "yes" : "no", incident.created_at]);
    }
  } else {
    return NextResponse.json({ error: "Unknown report type." }, { status: 400 });
  }
  const csv = rows.map((row) => row.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
