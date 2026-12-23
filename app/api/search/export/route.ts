import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { parseSearchCategory, searchCategoryLabel, searchForUser } from "@/app/(app)/search/search-data";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.status !== "active") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
  const category = parseSearchCategory(url.searchParams.get("category") || undefined);
  if (q.length < 2) return NextResponse.json({ error: "Enter at least two characters." }, { status: 400 });

  const results = await searchForUser(user, q, category);
  const header = ["Group", "Title", "Detail", "Link"];
  const rows = results.map((result) => [result.group, result.title, result.sub, result.href]);
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
  const safeCategory = category === "all" ? "all" : category;
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-search-${safeCategory}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Search-Scope": searchCategoryLabel(category),
    },
  });
}
