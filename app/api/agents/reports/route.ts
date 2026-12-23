import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { parseJson } from "@/lib/agents-extra";

const STAFF = ["teacher", "assistant", "substitute", "counselor", "librarian", "principal", "admin", "it_admin"];
const TYPES: Record<string, string> = {
  plans: "agent_plan",
  coordination: "agent_coordination",
  models: "agent_model",
  safety: "agent_safety_rule",
};

function cell(value: unknown): string {
  const text = String(value ?? "");
  return /[\",\n]/.test(text) ? `"${text.replace(/\"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!user.school_id || !STAFF.includes(user.role)) return NextResponse.json({ error: "Staff access is required." }, { status: 403 });
  const type = new URL(request.url).searchParams.get("type") || "plans";
  const app = TYPES[type];
  if (!app) return NextResponse.json({ error: "Unknown report type." }, { status: 400 });
  const rows = await all<{ title: string; subtitle: string | null; status: string; meta: string | null; owner_name: string | null; updated_at: string }>(
    `SELECT r.title, r.subtitle, r.status, r.meta, u.name AS owner_name, r.updated_at
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    app, user.school_id
  );
  const header = ["Title", "Subtitle", "Status", "Owner", "Severity", "Pinned", "Shared with", "Review note", "Updated"];
  const body = rows.map((row) => {
    const meta = parseJson<{ severity?: string; pinned?: boolean; shared_with?: string[]; review_note?: string }>(row.meta, {});
    return [
      row.title, row.subtitle || "", row.status, row.owner_name || "", meta.severity || "",
      meta.pinned ? "yes" : "no", (meta.shared_with || []).join("; "), meta.review_note || "", row.updated_at,
    ];
  });
  const csv = [header, ...body].map((line) => line.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="agent-${type}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
