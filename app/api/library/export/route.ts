import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Row = {
  title: string; author: string | null; genre: string | null; copies: number; digital: number;
  active_loans: number; reservations: number; archived: boolean;
};

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !["librarian", "admin", "principal"].includes(user.role)) {
    return NextResponse.json({ error: "Library staff access is required." }, { status: 403 });
  }
  const rows = await all<Row>(
    `SELECT b.title, b.author, b.genre, b.copies, b.digital,
       (SELECT COUNT(*)::int FROM loans l WHERE l.book_id = b.id AND l.returned_at IS NULL) AS active_loans,
       (SELECT COUNT(*)::int FROM records r WHERE r.app = 'library_reservation' AND r.title = b.id AND r.status = 'active') AS reservations,
       EXISTS (SELECT 1 FROM records a WHERE a.app = 'library_book_archive' AND a.title = b.id AND a.school_id = b.school_id AND a.status = 'active') AS archived
     FROM books b WHERE b.school_id = ? ORDER BY b.title`,
    user.school_id
  );
  const header = ["Title", "Author", "Genre", "Copies", "Active loans", "Reservations", "Digital", "Archived"];
  const lines = [header.join(","), ...rows.map((row) => [
    row.title, row.author || "", row.genre || "", row.copies, row.active_loans, row.reservations, row.digital ? "yes" : "no", row.archived ? "yes" : "no",
  ].map(csvEscape).join(","))];
  await logAudit(user.id, user.school_id, "library.report.export", "csv", { rows: rows.length });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-library-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
