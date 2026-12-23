import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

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
    return NextResponse.json({ error: "A school account is required for a sharing report." }, { status: 403 });
  }
  const rows = await all<{
    file_name: string; owner_name: string; recipient_name: string; recipient_email: string;
    permission: string; file_visibility: string; created_at: string;
  }>(
    `SELECT f.name AS file_name, owner.name AS owner_name, recipient.name AS recipient_name,
       recipient.email AS recipient_email, fs.permission, f.visibility AS file_visibility, fs.created_at
     FROM file_shares fs
     JOIN files f ON f.id = fs.file_id
     JOIN users owner ON owner.id = f.owner_id
     JOIN users recipient ON recipient.id = fs.user_id
     WHERE f.school_id = ? ${isSchoolAdmin(user) ? "" : "AND f.owner_id = ?"}
     ORDER BY fs.created_at DESC LIMIT 1000`,
    ...(isSchoolAdmin(user) ? [user.school_id] : [user.school_id, user.id])
  );
  const header = ["File", "Owner", "Recipient", "Recipient email", "Permission", "File access", "Shared"];
  const csvRows = rows.map((row) => [
    row.file_name, row.owner_name, row.recipient_name, row.recipient_email,
    row.permission, row.file_visibility, row.created_at,
  ]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "file.share.report.export", "csv", { rows: csvRows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-shares-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
