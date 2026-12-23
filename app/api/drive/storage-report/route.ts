import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function metaDays(meta: string | null): number {
  try {
    const days = Math.floor(Number(JSON.parse(meta || "{}").retention_days));
    return Number.isFinite(days) && days >= 1 ? days : 30;
  } catch {
    return 30;
  }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "A school administrator is required for a storage report." }, { status: 403 });
  }
  const school = await one<{ name: string; storage_limit_mb: number }>(
    "SELECT name, storage_limit_mb FROM schools WHERE id = ?", user.school_id
  );
  const policy = await one<{ meta: string | null }>(
    "SELECT meta FROM records WHERE id = ? AND app = 'storage_policy'", `retention_${user.school_id}`
  );
  const retentionDays = metaDays(policy?.meta || null);
  const totals = await one<{ active: number; active_bytes: number; trashed: number; trashed_bytes: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE deleted_at IS NULL)::int AS active,
       COALESCE(SUM(size) FILTER (WHERE deleted_at IS NULL),0)::bigint AS active_bytes,
       COUNT(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS trashed,
       COALESCE(SUM(size) FILTER (WHERE deleted_at IS NOT NULL),0)::bigint AS trashed_bytes
     FROM files WHERE school_id = ?`, user.school_id
  );
  const owners = await all<{ name: string; email: string; files: number; bytes: number; shared: number }>(
    `SELECT u.name, u.email,
       COUNT(f.id) FILTER (WHERE f.deleted_at IS NULL)::int AS files,
       COALESCE(SUM(f.size) FILTER (WHERE f.deleted_at IS NULL),0)::bigint AS bytes,
       (SELECT COUNT(*)::int FROM file_shares fs JOIN files sf ON sf.id = fs.file_id
          WHERE sf.owner_id = u.id AND sf.deleted_at IS NULL) AS shared
     FROM users u LEFT JOIN files f ON f.owner_id = u.id
     WHERE u.school_id = ? AND u.status = 'active'
     GROUP BY u.id, u.name, u.email ORDER BY bytes DESC, u.name`, user.school_id
  );
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const expired = await one<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM files WHERE school_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?",
    user.school_id, cutoff
  );
  const header = ["Owner", "Email", "Active files", "Bytes", "Current shares"];
  const csv = [
    "Schoolink storage report",
    `School,${csvEscape(school?.name || "")}`,
    `Quota MB,${school?.storage_limit_mb || 0}`,
    `Active files,${totals?.active || 0}`,
    `Active bytes,${totals?.active_bytes || 0}`,
    `Recycle bin files,${totals?.trashed || 0}`,
    `Recycle bin bytes,${totals?.trashed_bytes || 0}`,
    `Retention days,${retentionDays}`,
    `Expired files ready to purge,${expired?.n || 0}`,
    "",
    header.map(csvEscape).join(","),
    ...owners.map((row) => [row.name, row.email, row.files, row.bytes, row.shared].map(csvEscape).join(",")),
  ].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "storage.report.export", "csv", { rows: owners.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-storage-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
