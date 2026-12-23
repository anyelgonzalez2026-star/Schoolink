import { NextRequest } from "next/server";
import { all } from "@/lib/db";
import { getCurrentUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { parseJson } from "@/lib/notifications";

const APPS: Record<string, { app: string; adminOnly: boolean }> = {
  category: { app: "notification_category", adminOnly: false },
  channel: { app: "notification_channel", adminOnly: false },
  push: { app: "notification_push", adminOnly: false },
  email: { app: "notification_email", adminOnly: false },
  action: { app: "notification_action_template", adminOnly: false },
  prefs: { app: "notification_prefs_template", adminOnly: false },
  monitor: { app: "notification_monitor", adminOnly: false },
  alert: { app: "notification_alert", adminOnly: true },
};

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in is required.", { status: 401 });
  const kind = (request.nextUrl.searchParams.get("kind") || "").trim();
  if (kind === "shares") {
    if (!isStaff(user) || !user.school_id) return new Response("Staff access is required.", { status: 403 });
    const rows = await all<{
      id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; created_at: string;
    }>(
      `SELECT id, title, subtitle, body, meta, created_at FROM records
       WHERE app = 'notification_center_share' AND school_id = ?
         AND (owner_id = ? OR (meta::jsonb ->> 'recipient_id') = ?)
       ORDER BY created_at DESC LIMIT 5000`,
      user.school_id, user.id, user.id
    );
    const lines = [
      ["id", "notification", "recipient", "note", "item", "when"].map(cell).join(","),
      ...rows.map((row) => {
        const meta = parseJson<Record<string, unknown>>(row.meta, {});
        return [row.id, row.title, row.subtitle || "", row.body || "", String(meta.item_title || ""), row.created_at].map(cell).join(",");
      }),
    ];
    return csv(lines, "notification-shares");
  }
  const config = APPS[kind];
  if (!config) return new Response("Unknown report type.", { status: 400 });
  if (!isStaff(user) || !user.school_id) return new Response("Staff access is required.", { status: 403 });
  if (config.adminOnly && !isSchoolAdmin(user)) return new Response("Administrator access is required.", { status: 403 });
  const admin = isSchoolAdmin(user);
  const rows = await all<{
    id: string; title: string; subtitle: string | null; body: string | null; status: string;
    visibility: string; meta: string | null; created_at: string; updated_at: string; owner_name: string | null;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id
     WHERE r.app = ? AND r.school_id = ?
       AND (? = 1 OR r.owner_id = ? OR r.visibility = 'school' OR EXISTS (
         SELECT 1 FROM jsonb_array_elements_text(r.meta::jsonb -> 'shared_with') entry WHERE entry = ?
       ))
     ORDER BY r.updated_at DESC LIMIT 5000`,
    config.app, user.school_id, admin ? 1 : 0, user.id, user.id
  );
  const lines = [
    ["id", "name", "key_or_provider", "status", "owner", "review_status", "pinned", "shared_with", "updated_at", "body"].map(cell).join(","),
    ...rows.map((row) => {
      const meta = parseJson<Record<string, unknown>>(row.meta, {});
      const shared = Array.isArray(meta.shared_with) ? (meta.shared_with as string[]) : [];
      return [
        row.id, row.title, row.subtitle || "", row.status, row.owner_name || "",
        String(meta.review_status || ""), meta.pinned === true ? "yes" : "no",
        shared.length, row.updated_at, row.body || "",
      ].map(cell).join(",");
    }),
  ];
  return csv(lines, `notification-${kind}`);
}

function csv(lines: string[], name: string): Response {
  return new Response(`\ufeff${lines.join("\r\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-${name}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
