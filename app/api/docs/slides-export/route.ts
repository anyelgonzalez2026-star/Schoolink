import { NextResponse } from "next/server";
import { getCurrentUser, canAccessClass, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Deck = {
  id: string; owner_id: string; title: string; theme: string; visibility: string; class_id: string | null;
  updated_at: string; owner_name: string; slide_count: number;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a presentation report." }, { status: 403 });
  }
  const rows = await all<Deck>(
    `SELECT d.id, d.owner_id, d.title, d.theme, d.visibility, d.class_id, d.updated_at, u.name AS owner_name,
       (SELECT COUNT(*)::int FROM slides s WHERE s.deck_id = d.id) AS slide_count
     FROM decks d JOIN users u ON u.id = d.owner_id
     WHERE d.school_id = ? ORDER BY d.updated_at DESC LIMIT 500`,
    user.school_id
  );
  const visible: Deck[] = [];
  for (const deck of rows) {
    if (deck.owner_id === user.id || isSchoolAdmin(user) || deck.visibility === "school") {
      visible.push(deck);
    } else if (deck.visibility === "class" && deck.class_id && await canAccessClass(user, deck.class_id)) {
      visible.push(deck);
    }
  }
  const header = ["Title", "Owner", "Access", "Class", "Slides", "Theme", "Updated"];
  const csvRows = visible.map((deck) => [deck.title, deck.owner_name, deck.visibility, deck.class_id || "", deck.slide_count, deck.theme, deck.updated_at]);
  const csv = [header.map(csvEscape).join(","), ...csvRows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "deck.report.export", "csv", { rows: csvRows.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-slides-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
