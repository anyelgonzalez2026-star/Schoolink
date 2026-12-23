import { NextRequest, NextResponse } from "next/server";
import { all } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser } from "@/lib/auth";
import { GOVERNANCE_KINDS, governanceKind, parseObject } from "@/lib/admin-tools";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

const EXTRA_APPS: Record<string, { app: string; label: string }> = {
  policy: { app: "policy", label: "policy" },
  request: { app: "school_request", label: "operations request" },
};

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "School administrator access required." }, { status: 403 });
  }
  const raw = request.nextUrl.searchParams.get("kind") || "profile";
  const extra = EXTRA_APPS[raw];
  const kind = governanceKind(raw);
  const app = extra ? extra.app : GOVERNANCE_KINDS[kind].app;
  const q = (request.nextUrl.searchParams.get("q") || "").trim().toLowerCase();

  const rows = await all<{
    id: string; title: string; subtitle: string | null; status: string; visibility: string;
    meta: string | null; created_at: string; updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.status, r.visibility, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ?
       AND (? = '' OR lower(r.title) LIKE ? OR lower(COALESCE(r.body,'')) LIKE ? OR lower(COALESCE(r.meta,'')) LIKE ?)
     ORDER BY r.updated_at DESC LIMIT 5000`,
    app, user.school_id, q, `%${q}%`, `%${q}%`, `%${q}%`
  );

  const lines = [
    ["id", "kind", "title", "category", "priority", "status", "visibility", "shared_with", "pinned", "archived", "review_status", "review_note", "owner", "linked_audit", "updated_at"].map(csvCell).join(","),
    ...rows.map((row) => {
      const meta = parseObject(row.meta);
      const review = meta.review && typeof meta.review === "object" ? (meta.review as Record<string, unknown>) : {};
      const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
      return [
        row.id, raw, row.title, row.subtitle || "", String(meta.priority || ""), row.status, row.visibility,
        meta.shared_all === true ? "all staff" : String(shared.length),
        meta.pinned === true ? "yes" : "no",
        meta.archived === true ? "yes" : "no",
        String(review.status || ""), String(review.note || ""),
        row.owner_name || "", String(meta.audit_id || ""), row.updated_at,
      ].map(csvCell).join(",");
    }),
  ];

  await logAudit(user.id, user.school_id, "admin.governance.export", kind, { rows: rows.length, app });
  return new NextResponse(lines.join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="school-${raw}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
