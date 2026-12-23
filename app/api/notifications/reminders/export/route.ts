import { NextRequest } from "next/server";
import { all } from "@/lib/db";
import { isSchoolAdmin, requireUser } from "@/lib/auth";
import { parseJson, parseReminderRecurrence, type ReminderMeta } from "@/lib/notifications";

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await requireUser();
  if (!user.school_id) return new Response("A school membership is required.", { status: 403 });
  const admin = isSchoolAdmin(user);
  const q = (request.nextUrl.searchParams.get("q") || "").trim().slice(0, 120);
  const rows = await all<{
    id: string; title: string; subtitle: string; body: string | null; status: string;
    meta: string | null; created_at: string; owner_name: string;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'notification_reminder' AND r.school_id = ? AND (r.owner_id = ? OR ? = 1)
       AND (? = '' OR r.title ILIKE ? OR r.body ILIKE ? OR r.subtitle ILIKE ?)
     ORDER BY r.created_at DESC LIMIT 5000`,
    user.school_id, user.id, admin ? 1 : 0, q, `%${q}%`, `%${q}%`, `%${q}%`
  );
  const lines = [
    ["id", "title", "category", "status", "due_at", "recurrence", "audience", "recipients", "sent_count", "owner", "body"].map(cell).join(","),
    ...rows.map((row) => {
      const meta = parseJson<ReminderMeta>(row.meta, {});
      return [
        row.id, row.title, row.subtitle, row.status, meta.due_at || "",
        parseReminderRecurrence(meta.recurrence), meta.audience || "self",
        meta.recipient_count || 0, meta.sent_count || 0, row.owner_name, row.body || "",
      ].map(cell).join(",");
    }),
  ];
  return new Response(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-reminders-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
