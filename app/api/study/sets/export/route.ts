import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { visibleStudySets } from "@/lib/flashcards";

export const runtime = "nodejs";

function csv(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a study-set report." }, { status: 403 });
  }
  const sets = await visibleStudySets(user);
  const header = ["Title", "Subject", "Owner", "Visibility", "Class", "Cards", "Due", "Created"];
  const lines = [
    header.map(csv).join(","),
    ...sets.map((set) => [set.title, set.subject || "", set.owner_name, set.visibility, set.class_name || "", set.card_count, set.due_count, set.created_at].map(csv).join(",")),
  ];
  await logAudit(user.id, user.school_id, "study.sets.export", "csv", { rows: sets.length, role: user.role });
  return new NextResponse(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-study-sets-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
