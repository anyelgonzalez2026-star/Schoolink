import { all } from "@/lib/db";
import { isSchoolAdmin, requireUser } from "@/lib/auth";

function cell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

export async function GET(request: Request) {
  const user = await requireUser();
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") === "school" ? "school" : "me";
  if (scope === "school" && !isSchoolAdmin(user)) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!user.school_id) return new Response("A school membership is required.", { status: 403 });
  const rows = scope === "school"
    ? await all<Record<string, string>>(
      `SELECT n.*, u.name AS user_name FROM notifications n JOIN users u ON u.id = n.user_id
       WHERE u.school_id = ? ORDER BY n.created_at DESC LIMIT 5000`, user.school_id
    )
    : await all<Record<string, string>>(
      "SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 5000", user.id
    );
  const body: unknown[][] = [
    ["Schoolink notification export", scope === "school" ? "School monitoring" : "My inbox", new Date().toISOString()],
    ["id", "user_id", "user_name", "category", "title", "body", "link", "priority", "read_at", "archived_at", "created_at"],
    ...rows.map((row) => [
      row.id, row.user_id, row.user_name || "", row.category, row.title, row.body || "",
      row.link || "", row.priority, row.read_at || "", row.archived_at || "", row.created_at,
    ]),
  ];
  return new Response(csv(body), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-notifications-${scope}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
