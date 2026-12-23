import { NextRequest, NextResponse } from "next/server";
import { all } from "@/lib/db";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import {
  RESOURCE_CATEGORIES,
  RESOURCE_STATUSES,
  SCHOOL_RESOURCE_APP,
  audienceLabel,
  resourceMeta,
  resourceStatus,
} from "@/lib/school-resources";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) {
    return NextResponse.json({ error: "School administrator access required." }, { status: 403 });
  }
  const q = (request.nextUrl.searchParams.get("q") || "").trim();
  const rawCategory = request.nextUrl.searchParams.get("category") || "";
  const category = RESOURCE_CATEGORIES.includes(rawCategory as (typeof RESOURCE_CATEGORIES)[number]) ? rawCategory : "";
  const rawStatus = request.nextUrl.searchParams.get("status") || "";
  const status = RESOURCE_STATUSES.includes(rawStatus as (typeof RESOURCE_STATUSES)[number])
    ? resourceStatus(rawStatus)
    : "";
  const clauses = ["r.app = ?", "r.school_id = ?"];
  const args: unknown[] = [SCHOOL_RESOURCE_APP, user.school_id];
  if (q) {
    clauses.push("(lower(r.title) LIKE ? OR lower(r.body) LIKE ? OR lower(COALESCE(r.meta,'')) LIKE ?)");
    const like = `%${q.toLowerCase()}%`;
    args.push(like, like, like);
  }
  if (category) { clauses.push("(r.subtitle = ? OR r.meta::jsonb ->> 'category' = ?)"); args.push(category, category); }
  if (status) { clauses.push("r.status = ?"); args.push(status); }

  const rows = await all<{
    id: string; title: string; subtitle: string | null; body: string | null; status: string;
    visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at,
       u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC
     LIMIT 5000`,
    ...args
  );

  const lines = [
    ["id", "title", "category", "audience", "status", "tags", "pinned", "owner", "updated_at", "summary"].map(csvCell).join(","),
    ...rows.map((row) => {
      const meta = resourceMeta(row.meta);
      return [
        row.id,
        row.title,
        meta.category || row.subtitle || "General",
        audienceLabel(row.visibility),
        row.status,
        (meta.tags || []).join(" | "),
        meta.pinned ? "yes" : "no",
        row.owner_name || "Unknown",
        row.updated_at,
        (row.body || "").replace(/\s+/g, " ").slice(0, 240),
      ].map(csvCell).join(",");
    }),
  ];
  return new NextResponse(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="school-resources-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
