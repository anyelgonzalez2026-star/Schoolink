import { NextRequest, NextResponse } from "next/server";
import { all } from "@/lib/db";
import { isStaff, requireUser } from "@/lib/auth";
import {
  TEACHING_TEMPLATE_APP,
  TEMPLATE_CATEGORIES,
  TEMPLATE_STATUSES,
  templateCategory,
  templateMeta,
  templateStatus,
  templateStatusLabel,
  type TeachingTemplateRow,
} from "@/lib/teaching-templates";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "School staff access required." }, { status: 403 });
  }
  const q = (request.nextUrl.searchParams.get("q") || "").trim();
  const rawCategory = request.nextUrl.searchParams.get("category") || "";
  const category = (TEMPLATE_CATEGORIES as readonly string[]).includes(rawCategory) ? templateCategory(rawCategory) : "";
  const rawStatus = request.nextUrl.searchParams.get("status") || "";
  const status = (TEMPLATE_STATUSES as readonly string[]).includes(rawStatus) ? templateStatus(rawStatus) : "";
  const admin = ["admin", "principal"].includes(user.role);
  const where = ["r.app = ?", "r.school_id = ?"];
  const args: unknown[] = [TEACHING_TEMPLATE_APP, user.school_id];
  if (!admin) {
    where.push(`(r.owner_id = ? OR (r.status IN ('published','active') AND (
      r.visibility = 'school' OR jsonb_exists(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb), ?)
    )))`);
    args.push(user.id, user.id);
  }
  if (q) {
    where.push("(r.title ILIKE ? OR r.body ILIKE ? OR COALESCE(r.meta,'') ILIKE ? OR COALESCE(u.name,'') ILIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) { where.push("COALESCE(r.meta::jsonb ->> 'category','') = ?"); args.push(category); }
  if (status) { where.push("r.status = ?"); args.push(status); }
  const rows = await all<TeachingTemplateRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE ${where.join(" AND ")} ORDER BY r.updated_at DESC LIMIT 5000`,
    ...args
  );
  const header = ["id", "title", "kind", "category", "status", "visibility", "owner", "tags", "pinned", "shared_with", "updated_at"];
  const lines = [header.map(cell).join(",")];
  for (const row of rows) {
    const meta = templateMeta(row.meta);
    lines.push([
      row.id,
      row.title,
      meta.kind || "lesson",
      templateCategory(meta.category),
      templateStatusLabel(row.status),
      row.visibility,
      row.owner_name || "",
      (meta.tags || []).join(" | "),
      meta.pinned ? "yes" : "no",
      (meta.shared_with || []).length,
      row.updated_at,
    ].map(cell).join(","));
  }
  return new NextResponse(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="teaching-templates-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
