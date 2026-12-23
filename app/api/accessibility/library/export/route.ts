import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseLibraryMeta, topicByKey } from "@/lib/accessibility-library";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(cell).join(","), ...rows.map((row) => row.map(cell).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "A school account is required" }, { status: 403 });
  if (!isStaff(user) || user.role === "district_admin") {
    return NextResponse.json({ error: "Staff access is required for an accessibility report" }, { status: 403 });
  }
  const topic = topicByKey(new URL(request.url).searchParams.get("topic"));
  const admin = isSchoolAdmin(user) || user.role === "counselor";
  const scope = admin
    ? "1=1"
    : `(r.owner_id = ? OR r.visibility IN ('staff','school') OR r.meta::jsonb -> 'shared_with' @> jsonb_build_array(?::text))`;
  const rows = await all<{
    id: string; title: string; status: string; visibility: string; meta: string | null;
    updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.status, r.visibility, r.meta, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? AND ${scope}
     ORDER BY r.updated_at DESC LIMIT 1000`,
    topic.app, user.school_id, ...(admin ? [] : [user.id, user.id])
  );
  const out = rows.map((row) => {
    const meta = parseLibraryMeta(row.meta);
    return [
      row.title,
      topic.label,
      row.status,
      row.visibility,
      row.owner_name || "",
      (meta.shared_with || []).length,
      meta.pinned ? "yes" : "no",
      meta.archived ? "yes" : "no",
      meta.reviewed_by_name || "",
      meta.review_note || "",
      row.updated_at,
    ];
  });
  await logAudit(user.id, user.school_id, "accessibility.library.report", topic.key, { rows: out.length });
  return csvResponse(
    ["Title", "Topic", "Status", "Visibility", "Owner", "Shared with", "Pinned", "Archived", "Reviewer", "Review note", "Updated"],
    out,
    `schoolink-accessibility-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv`
  );
}
