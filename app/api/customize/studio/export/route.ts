import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Rec = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; updated_at: string; owner_name: string | null };
const KINDS: Record<string, { app: string; label: string }> = {
  themes: { app: "custom_theme", label: "Theme" },
  brands: { app: "brand_version", label: "Brand version" },
  policies: { app: "marketplace_policy", label: "Marketplace policy" },
};
function cell(value: unknown): string {
  const raw = String(value ?? "").replace(/\r?\n/g, " ").slice(0, 500);
  return `"${raw.replaceAll('"', '""')}"`;
}
function meta(value: string | null): Record<string, unknown> {
  try { const parsed = JSON.parse(value || "{}"); return parsed && typeof parsed === "object" ? parsed : {}; } catch { return {}; }
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isSchoolAdmin(user) || user.role === "district_admin") {
    return NextResponse.json({ error: "Only a school administrator can export customization records." }, { status: 403 });
  }
  const kind = new URL(request.url).searchParams.get("kind") || "themes";
  const config = KINDS[kind];
  if (!config) return NextResponse.json({ error: "Unknown export kind." }, { status: 400 });
  const rows = await all<Rec>(
    `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app = ? ORDER BY r.updated_at DESC LIMIT 1000`,
    user.school_id, config.app
  );
  const lines = ["Type,Title,Status,Version,Category,Note,Review,Shared,Owner,Updated"];
  for (const row of rows) {
    const m = meta(row.meta);
    lines.push([
      cell(config.label), cell(row.title), cell(row.status), cell(m.version || 1),
      cell(m.category || row.subtitle), cell(row.body), cell(m.review && typeof m.review === "object" ? (m.review as Record<string, unknown>).status : ""),
      cell(Array.isArray(m.shared_with) ? m.shared_with.length : 0), cell(row.owner_name), cell(row.updated_at),
    ].join(","));
  }
  await logAudit(user.id, user.school_id, "customize.studio.export", kind, { rows: rows.length });
  return new NextResponse(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="schoolink-${kind}.csv"`,
      "cache-control": "no-store",
    },
  });
}
