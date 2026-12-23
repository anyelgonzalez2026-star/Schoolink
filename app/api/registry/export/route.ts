import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all } from "@/lib/db";

function esc(v: unknown) {
  let s = String(v ?? "");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || !["admin", "principal", "it_admin"].includes(user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const url = new URL(request.url);
  const category = url.searchParams.get("category") || "";
  const status = url.searchParams.get("status") || "";
  const q = url.searchParams.get("q") || "";
  const clauses = ["1=1"];
  const params: unknown[] = [];
  if (category) { clauses.push("category = ?"); params.push(category); }
  if (status) { clauses.push("status = ?"); params.push(status); }
  if (q) { clauses.push("(lower(id) LIKE ? OR lower(title) LIKE ? OR lower(description) LIKE ?)"); params.push(`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`); }
  const rows = await all<Record<string, string>>(`SELECT id, category, title, description, roles, status, evidence, updated_at FROM registry WHERE ${clauses.join(" AND ")} ORDER BY id`, ...params);
  const header = ["ID", "Category", "Feature", "Description", "Roles", "Status", "Evidence", "Updated"];
  const csv = [header.map(esc).join(","), ...rows.map((r) => [r.id, r.category, r.title, r.description, r.roles, r.status, r.evidence || "", r.updated_at].map(esc).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="schoolink-feature-registry.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
