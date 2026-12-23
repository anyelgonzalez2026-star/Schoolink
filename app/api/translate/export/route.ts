import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  id: string; owner_id: string; title: string; body: string | null; status: string; meta: string | null; updated_at: string;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function meta(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a translation report." }, { status: 403 });
  }
  const rows = await all<Row>(
    "SELECT id, owner_id, title, body, status, meta, updated_at FROM records WHERE app = 'translation_saved' AND school_id = ? ORDER BY updated_at DESC LIMIT 500",
    user.school_id
  );
  const visible = rows.filter((row) => {
    const data = meta(row.meta);
    const shared = Array.isArray(data.shared_with) && data.shared_with.map(String).includes(user.id);
    return row.owner_id === user.id || (row.status === "active" && shared);
  });
  const header = ["Title", "Source language", "Target language", "Source text", "Translated text", "Context", "Status", "Updated"];
  const lines = visible.map((row) => {
    const data = meta(row.meta);
    return [
      row.title,
      String(data.source_language || ""),
      String(data.target_language || ""),
      row.body || "",
      String(data.translated_text || ""),
      String(data.context || ""),
      row.status,
      row.updated_at,
    ].map(csvEscape).join(",");
  });
  await logAudit(user.id, user.school_id, "translation.report.export", "csv", { rows: visible.length });
  return new NextResponse(`\uFEFF${[header.map(csvEscape).join(","), ...lines].join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-translations-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
