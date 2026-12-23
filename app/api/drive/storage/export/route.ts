import { NextResponse } from "next/server";
import { requireUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseStorageMeta, storageStrings, storageTopic } from "@/lib/storage-wave13";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""').slice(0, 2000)}"`;
}

export async function GET(request: Request) {
  const user = await requireUser();
  const url = new URL(request.url);
  let topic;
  try {
    topic = storageTopic(url.searchParams.get("topic") || "preview");
  } catch {
    return NextResponse.json({ error: "Unknown storage area." }, { status: 400 });
  }
  if (!topic.verbs.includes("report")) return NextResponse.json({ error: "This area has no report." }, { status: 400 });
  if (!isStaff(user) || !user.school_id) return NextResponse.json({ error: "Staff only." }, { status: 403 });

  const rows = await all<{
    id: string; owner_id: string; title: string; body: string | null; status: string;
    visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string;
  }>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    topic.app,
    user.school_id
  );

  const visible = rows.filter((row) => {
    if (row.owner_id === user.id || isSchoolAdmin(user) || row.visibility === "school") return true;
    return storageStrings(parseStorageMeta(row.meta).shared_with).includes(user.id);
  });

  const fieldNames = topic.fields.map((field) => field.name);
  const header = ["id", "title", "owner", "status", "visibility", ...fieldNames, "review", "review_note", "created_at", "updated_at"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of visible) {
    const meta = parseStorageMeta(row.meta);
    const review = meta.review && typeof meta.review === "object" ? (meta.review as Record<string, unknown>) : null;
    lines.push([
      row.id, row.title, row.owner_name, row.status, row.visibility,
      ...fieldNames.map((name) => meta[name] ?? ""),
      review?.status || "", review?.note || "", row.created_at, row.updated_at,
    ].map(csvCell).join(","));
  }
  await logAudit(user.id, user.school_id, `${topic.audit}.export`, topic.app, { rows: visible.length });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-storage-${topic.key}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
