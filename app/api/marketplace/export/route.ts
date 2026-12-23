import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  title: string; type: string | null; status: string; version: string | null; downloads: number;
  owner_name: string; url_safe_public: boolean; created_at: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function isPublic(content: string | null): boolean {
  try { return JSON.parse(content || "{}").public === true; } catch { return false; }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id) return NextResponse.json({ error: "A school account is required." }, { status: 403 });
  const admin = isSchoolAdmin(user);
  if (!admin && !["teacher", "librarian", "counselor", "assistant"].includes(user.role)) {
    return NextResponse.json({ error: "Only resource authors and school administrators can export this report." }, { status: 403 });
  }
  const rows = await all<Row & { content: string | null }>(
    `SELECT mi.title, mi.type, mi.status, mi.version, mi.downloads, mi.content, mi.created_at, u.name AS owner_name
     FROM marketplace_items mi JOIN users u ON u.id = mi.owner_id
     WHERE mi.school_id = ? AND (? = 1 OR mi.owner_id = ?)
     ORDER BY mi.created_at DESC LIMIT 1000`,
    user.school_id, admin ? 1 : 0, user.id
  );
  const header = ["Title", "Type", "Status", "Version", "Uses", "Owner", "Public", "Created"];
  const lines = [header.join(","), ...rows.map((row) => [
    row.title, row.type || "", row.status, row.version || "", row.downloads, row.owner_name, isPublic(row.content) ? "yes" : "no", row.created_at,
  ].map(csvEscape).join(","))];
  await logAudit(user.id, user.school_id, "marketplace.report.export", "csv", { rows: rows.length, schoolWide: admin });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-marketplace-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
