import { NextResponse } from "next/server";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { CUSTOMIZE_KINDS, CUSTOMIZE_KIND_KEYS, type CustomizeKind } from "@/lib/customize-wave13";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) {
    return NextResponse.json({ error: "Only a school administrator can export this report." }, { status: 403 });
  }
  const url = new URL(request.url);
  const kind = (url.searchParams.get("kind") || "workspace_custom") as CustomizeKind;
  if (!CUSTOMIZE_KIND_KEYS.includes(kind)) {
    return NextResponse.json({ error: "Unknown customization type." }, { status: 400 });
  }
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80);
  const rows = await all<{
    id: string; title: string; subtitle: string | null; body: string | null; status: string;
    visibility: string; owner_name: string | null; meta: string | null; created_at: string; updated_at: string;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ?
       AND (? = '' OR r.title ILIKE ? OR COALESCE(r.subtitle,'') ILIKE ?)
     ORDER BY r.updated_at DESC`,
    kind, user.school_id, q, `%${q}%`, `%${q}%`
  );
  const header = ["id", "title", "summary", "status", "visibility", "owner", "labels", "shared_with", "created_at", "updated_at"];
  const lines = [header.join(",")];
  for (const row of rows) {
    let meta: { labels?: string[]; shared_with?: string[] } = {};
    try { meta = JSON.parse(row.meta || "{}"); } catch {}
    lines.push([
      csvCell(row.id), csvCell(row.title), csvCell(row.subtitle), csvCell(row.status), csvCell(row.visibility),
      csvCell(row.owner_name), csvCell((meta.labels || []).join("; ")), csvCell(String((meta.shared_with || []).length)),
      csvCell(row.created_at), csvCell(row.updated_at),
    ].join(","));
  }
  const slug = CUSTOMIZE_KINDS[kind].label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return new NextResponse(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${slug}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
