import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a folder report." }, { status: 403 });
  }
  const school = await one<{ name: string }>("SELECT name FROM schools WHERE id = ?", user.school_id);
  const rows = await all<{
    name: string; owner_name: string; parent_name: string | null; files: number; bytes: number;
    shares: number; created_at: string;
  }>(
    `SELECT fo.name, u.name AS owner_name, parent.name AS parent_name,
       (SELECT COUNT(*)::int FROM files f WHERE f.folder_id = fo.id AND f.deleted_at IS NULL) AS files,
       (SELECT COALESCE(SUM(f.size),0)::bigint FROM files f WHERE f.folder_id = fo.id AND f.deleted_at IS NULL) AS bytes,
       (SELECT COUNT(*)::int FROM records r WHERE r.app = 'folder_share' AND r.status = 'active'
          AND (r.meta::jsonb ->> 'folder_id') = fo.id) AS shares,
       fo.created_at
     FROM folders fo JOIN users u ON u.id = fo.owner_id
     LEFT JOIN folders parent ON parent.id = fo.parent_id
     WHERE fo.school_id = ? ${isSchoolAdmin(user) ? "" : "AND fo.owner_id = ?"}
     ORDER BY fo.name`,
    ...(isSchoolAdmin(user) ? [user.school_id] : [user.school_id, user.id])
  );
  const header = ["Folder", "Owner", "Parent", "Files", "Bytes", "Active shares", "Created"];
  const csvRows = rows.map((row) => [row.name, row.owner_name, row.parent_name || "", row.files, row.bytes, row.shares, row.created_at]);
  const csv = [
    `Schoolink folder report,${csvEscape(school?.name || "")}`,
    header.map(csvEscape).join(","),
    ...csvRows.map((row) => row.map(csvEscape).join(",")),
  ].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "folder.report.export", "csv", { rows: csvRows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-folders-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
