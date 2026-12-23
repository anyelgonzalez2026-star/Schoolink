import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { REGISTRY_STATUSES, STATUS_GUIDE, roleFocusCategories, roleFocusLabel } from "@/app/(app)/(member)/registry/filters";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!["admin", "principal", "it_admin"].includes(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
  const category = (url.searchParams.get("category") || "").trim().slice(0, 120);
  const statusParam = (url.searchParams.get("status") || "").trim();
  const status = REGISTRY_STATUSES.includes(statusParam as (typeof REGISTRY_STATUSES)[number]) ? statusParam : "";
  const role = url.searchParams.get("role") || "";
  const roleCategories = roleFocusCategories(role);

  const clauses = ["1=1"];
  const params: unknown[] = [];
  if (q) {
    clauses.push("(lower(id) LIKE ? OR lower(title) LIKE ? OR lower(description) LIKE ?)");
    params.push(`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`);
  }
  if (category) { clauses.push("category = ?"); params.push(category); }
  if (status) { clauses.push("status = ?"); params.push(status); }
  if (roleCategories.length) {
    clauses.push(`category IN (${roleCategories.map(() => "?").join(",")})`);
    params.push(...roleCategories);
  }

  const rows = await all<Record<string, string>>(
    `SELECT id, category, topic, title, description, roles, status, evidence, updated_at FROM registry
     WHERE ${clauses.join(" AND ")} ORDER BY id`,
    ...params
  );
  const header = ["ID", "Category", "Topic", "Feature", "Description", "Roles", "Status", "Status meaning", "Evidence", "Updated"];
  const csv = [
    header,
    ...rows.map((row) => [
      row.id, row.category, row.topic, row.title, row.description, row.roles, row.status,
      STATUS_GUIDE[row.status]?.meaning || "", row.evidence || "", row.updated_at,
    ]),
  ].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";

  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="schoolink-feature-registry.csv"',
      "Cache-Control": "private, no-store",
      "X-Registry-Role-Focus": roleFocusLabel(role),
    },
  });
}
