import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { canReadFile, type FileRow } from "@/components/productivity/access";

export const runtime = "nodejs";

type DriveRow = FileRow & { owner_name: string; version_count: number; folder_name: string | null };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a Drive report." }, { status: 403 });
  }
  const shares = (await all<{ file_id: string }>("SELECT file_id FROM file_shares WHERE user_id = ?", user.id)).map((row) => row.file_id);
  const rows = await all<DriveRow>(
    `SELECT f.*, u.name AS owner_name, fo.name AS folder_name,
       (SELECT COUNT(*)::int FROM file_versions fv WHERE fv.file_id = f.id) AS version_count
     FROM files f JOIN users u ON u.id = f.owner_id
     LEFT JOIN folders fo ON fo.id = f.folder_id
     WHERE f.school_id = ? ORDER BY f.created_at DESC LIMIT 300`,
    user.school_id
  );
  const visible: DriveRow[] = [];
  for (const row of rows) if (await canReadFile(user, row, shares)) visible.push(row);
  const header = ["Name", "Owner", "Access", "Class", "Folder", "MIME type", "Bytes", "Versions", "Status", "Created", "Deleted"];
  const csvRows = visible.map((row) => [
    row.name, row.owner_name, row.visibility, row.class_id || "", row.folder_name || "", row.mime,
    row.size, row.version_count, row.deleted_at ? "Recycle bin" : "Active", row.created_at, row.deleted_at || "",
  ]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "file.report.export", "csv", { rows: csvRows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-drive-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
