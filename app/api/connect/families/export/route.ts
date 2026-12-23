import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { canReadFamilyRow, familyAccessFor, metaOf, type FamilyApp, type FamilyRow } from "@/app/(app)/(member)/connect/families/family-data";

export const dynamic = "force-dynamic";

const APPS: Record<string, { app: FamilyApp; title: string }> = {
  records: { app: "comm_record", title: "Communication records" },
  engagement: { app: "family_engagement", title: "Family engagement" },
  preferences: { app: "message_preference", title: "Message preferences" },
};

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "student" || user.role === "parent") {
    return NextResponse.json({ error: "Only school staff can export family records." }, { status: 403 });
  }
  const access = await familyAccessFor(user);
  if (!access.staff) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const type = APPS[String(request.nextUrl.searchParams.get("type") || "records")] ? String(request.nextUrl.searchParams.get("type") || "records") : "records";
  const selected = APPS[type];
  const q = (request.nextUrl.searchParams.get("q") || "").trim().toLowerCase();

  const rows = (await all<FamilyRow>(
    `SELECT id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at
     FROM records WHERE school_id = ? AND app = ? ORDER BY updated_at DESC LIMIT 500`,
    user.school_id, selected.app
  )).filter((row) => canReadFamilyRow(user, access, row));

  const studentIds = [...new Set(rows.map((row) => String(metaOf(row).student_id || "")).filter(Boolean))];
  const guardianIds = [...new Set(rows.map((row) => String(metaOf(row).guardian_id || "")).filter(Boolean))];
  const peopleIds = [...new Set([...studentIds, ...guardianIds])];
  const people = peopleIds.length
    ? await all<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE school_id = ? AND id IN (${peopleIds.map(() => "?").join(",")})`,
      user.school_id, ...peopleIds
    )
    : [];
  const names = new Map(people.map((person) => [person.id, person.name]));

  const filtered = q
    ? rows.filter((row) => {
      const meta = metaOf(row);
      return row.title.toLowerCase().includes(q) || (row.body || "").toLowerCase().includes(q) ||
        (names.get(String(meta.student_id || "")) || "").toLowerCase().includes(q);
    })
    : rows;

  const header = type === "records"
    ? ["Student", "Guardian", "Contact type", "Channel", "Direction", "Subject", "Summary", "Status", "Occurred", "Follow-up", "Created"]
    : type === "engagement"
      ? ["Student", "Guardian", "Activity type", "Title", "Description", "Activity date", "Hours", "Outcome", "Status", "Notified", "Created"]
      : ["Student", "Guardian", "Preferred channel", "Frequency", "Language", "Quiet hours", "Notes", "Status", "Created", "Updated"];

  const lines = [header.map(cell).join(",")];
  for (const row of filtered) {
    const meta = metaOf(row);
    const student = names.get(String(meta.student_id || "")) || "";
    const guardian = names.get(String(meta.guardian_id || "")) || "";
    const values = type === "records"
      ? [student, guardian, row.subtitle || "", String(meta.channel || ""), String(meta.direction || ""), row.title, row.body || "", row.status, String(meta.occurred_at || ""), String(meta.follow_up_at || ""), row.created_at]
      : type === "engagement"
        ? [student, guardian, row.subtitle || "", row.title, row.body || "", String(meta.event_date || ""), String(meta.hours ?? 0), String(meta.outcome || ""), row.status, String(meta.notified_at || ""), row.created_at]
        : [student, guardian, String(meta.preferred_channel || ""), String(meta.frequency || ""), String(meta.language || ""), String(meta.quiet_hours || ""), row.body || "", row.status, row.created_at, row.updated_at];
    lines.push(values.map(cell).join(","));
  }

  await logAudit(user.id, user.school_id, "family.export", selected.app, { rows: filtered.length, type });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="family-${type}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
