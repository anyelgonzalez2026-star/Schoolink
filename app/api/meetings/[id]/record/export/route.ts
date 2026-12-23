import { NextResponse } from "next/server";
import { getCurrentUser, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { getAttendance, isMeetingHost, parseJson, type MeetingRow } from "@/lib/meetings";

export const runtime = "nodejs";

type ExportRow = {
  section: string; item: string; person: string; status: string; due: string; detail: string; timestamp: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function dateOnly(value: unknown): string {
  const text = String(value || "");
  return text ? text.slice(0, 10) : "";
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const meeting = await one<MeetingRow & { host_name: string | null }>(
    `SELECT e.*, u.name AS host_name FROM events e LEFT JOIN users u ON u.id = e.created_by
     WHERE e.id = ? AND e.type = 'meeting'`,
    id
  );
  if (!meeting || !user.school_id || meeting.school_id !== user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (!isMeetingHost(user, meeting)) {
    return NextResponse.json({ error: "Only the host or a school administrator can export the meeting record." }, { status: 403 });
  }

  const [agenda, coordination, responses, decisions, actions, attendance, notes] = await Promise.all([
    all<{ title: string; subtitle: string | null; body: string | null; meta: string | null; created_at: string }>(
      "SELECT title, subtitle, body, meta, created_at FROM records WHERE app = 'meeting_agenda' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? AND status = 'active'",
      meeting.id, meeting.school_id
    ),
    all<{ id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string }>(
      "SELECT id, title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    all<{ title: string; subtitle: string | null; body: string | null; updated_at: string; owner_name: string | null }>(
      `SELECT r.title, r.subtitle, r.body, r.updated_at, u.name AS owner_name
       FROM records r LEFT JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'meeting_coordination_response' AND r.school_id = ?
         AND r.title IN (SELECT id FROM records WHERE app = 'meeting_coordination' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ?)
       ORDER BY r.updated_at ASC`,
      meeting.school_id, meeting.id, meeting.school_id
    ),
    all<{ title: string; subtitle: string | null; body: string | null; created_at: string }>(
      "SELECT title, subtitle, body, created_at FROM records WHERE app = 'meeting_decision' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    all<{ title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string }>(
      "SELECT title, subtitle, body, status, meta, created_at FROM records WHERE app = 'meeting_action' AND meta::jsonb ->> 'meeting_id' = ? AND school_id = ? ORDER BY created_at ASC",
      meeting.id, meeting.school_id
    ),
    getAttendance(meeting.id),
    all<{ subtitle: string | null; body: string | null; updated_at: string }>(
      "SELECT subtitle, body, updated_at FROM records WHERE app = 'meeting-note' AND title = ? ORDER BY updated_at ASC",
      meeting.id
    ),
  ]);

  const rows: ExportRow[] = [];
  const orderedAgenda = agenda.map((item) => {
    const meta = parseJson<{ position?: number; presenter_name?: string }>(item.meta, {});
    return { ...item, position: Number(meta.position) || 0, presenter: meta.presenter_name || item.subtitle || "" };
  }).sort((a, b) => a.position - b.position);
  orderedAgenda.forEach((item, index) => rows.push({
    section: "Agenda", item: `${index + 1}. ${item.title}`, person: item.presenter,
    status: "active", due: "", detail: item.body || "", timestamp: item.created_at,
  }));

  const coordinationById = new Map(coordination.map((item) => [item.id, item]));
  for (const item of coordination) {
    const meta = parseJson<{ due_at?: string; kind?: string }>(item.meta, {});
    rows.push({
      section: "Coordination", item: item.title, person: "Host", status: item.status,
      due: dateOnly(meta.due_at), detail: `${meta.kind || item.subtitle || "task"}: ${item.body || ""}`.trim(), timestamp: item.created_at,
    });
  }
  for (const response of responses) {
    const parent = coordinationById.get(response.title);
    rows.push({
      section: "Coordination response", item: parent?.title || "Coordination item",
      person: response.owner_name || "Member", status: response.subtitle || "response",
      due: "", detail: response.body || "", timestamp: response.updated_at,
    });
  }

  for (const decision of decisions) {
    rows.push({
      section: "Decision", item: decision.title, person: decision.subtitle || "Host", status: "decided",
      due: "", detail: decision.body || "", timestamp: decision.created_at,
    });
  }
  for (const action of actions) {
    const meta = parseJson<{ due_at?: string; assignee_name?: string }>(action.meta, {});
    rows.push({
      section: "Action item", item: action.title, person: meta.assignee_name || action.subtitle || "Unassigned",
      status: action.status, due: dateOnly(meta.due_at), detail: action.body || "", timestamp: action.created_at,
    });
  }
  for (const row of attendance) {
    const meta = parseJson<{ role?: string; joined_at?: string }>(row.meta, {});
    const role = meta.role || "participant";
    rows.push({
      section: "Attendance", item: row.subtitle || "Participant",
      person: ROLE_LABELS[role as keyof typeof ROLE_LABELS] || role.replace("_", " "),
      status: "joined", due: "", detail: "", timestamp: meta.joined_at || row.created_at,
    });
  }
  for (const note of notes) {
    rows.push({
      section: "Shared note", item: note.subtitle || "Participant", person: note.subtitle || "Participant",
      status: "saved", due: "", detail: note.body || "", timestamp: note.updated_at,
    });
  }

  const header = ["Section", "Item", "Person", "Status", "Due", "Detail", "Timestamp"];
  const csv = [
    header.map(csvEscape).join(","),
    ...rows.map((row) => [row.section, row.item, row.person, row.status, row.due, row.detail, row.timestamp].map(csvEscape).join(",")),
  ].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="meeting-record-${meeting.id}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
