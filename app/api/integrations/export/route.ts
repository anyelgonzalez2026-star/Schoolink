import { getCurrentUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { isIntegrationAdmin, parseMeta } from "@/lib/integrations";

type RecordRow = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csv(rows: unknown[][], header: string[]): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n";
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in required.", { status: 401 });
  if (!user.school_id || !isIntegrationAdmin(user.role)) {
    return new Response("Administrator access required.", { status: 403 });
  }
  const type = new URL(request.url).searchParams.get("type") || "webhooks";
  const schoolId = user.school_id;
  let body = "";
  if (type === "webhooks") {
    const rows = await all<RecordRow>("SELECT * FROM records WHERE app = 'webhook' AND school_id = ? ORDER BY created_at DESC", schoolId);
    const deliveries = await all<{ title: string; status: string }>(
      "SELECT title, status FROM records WHERE app = 'webhook_delivery' AND school_id = ?",
      schoolId
    );
    body = csv(rows.map((row) => {
      const meta = parseMeta<Record<string, unknown>>(row.meta, {});
      const own = deliveries.filter((delivery) => delivery.title === row.id);
      return [row.id, row.title, String(meta.url || row.subtitle || ""), row.status, (Array.isArray(meta.events) ? meta.events : []).join(" "), own.length, own.filter((delivery) => delivery.status === "failed").length, String(meta.review_note || ""), row.created_at];
    }), ["ID", "Name", "Endpoint", "Status", "Events", "Deliveries", "Failures", "Review note", "Created"]);
  } else if (type === "sync") {
    const rows = await all<RecordRow>("SELECT * FROM records WHERE app = 'sync_log' AND school_id = ? ORDER BY created_at DESC", schoolId);
    body = csv(rows.map((row) => {
      const meta = parseMeta<Record<string, unknown>>(row.meta, {});
      return [row.id, row.title, row.status, String(meta.provider || ""), String(meta.duration_ms ?? ""), row.body || "", String(meta.note || ""), String(meta.review_note || ""), String(meta.reviewed_by_name || ""), row.created_at];
    }), ["ID", "Integration", "Result", "Provider", "Duration ms", "Summary", "Note", "Review note", "Reviewed by", "Checked"]);
  } else if (type === "keys") {
    const rows = await all<RecordRow>("SELECT * FROM records WHERE app = 'api_key' AND school_id = ? ORDER BY created_at DESC", schoolId);
    body = csv(rows.map((row) => {
      const meta = parseMeta<Record<string, unknown>>(row.meta, {});
      return [row.id, row.title, row.status, (Array.isArray(meta.scopes) ? meta.scopes : []).join(" "), String(meta.last_used_at || ""), String(meta.review_note || ""), String(meta.revoked_at || ""), row.created_at];
    }), ["ID", "Label", "Status", "Scopes", "Last used", "Review note", "Revoked", "Created"]);
  } else if (type === "admin") {
    const rows = await all<RecordRow>("SELECT * FROM records WHERE app = 'integration_policy' AND school_id = ? ORDER BY created_at DESC", schoolId);
    body = csv(rows.map((row) => {
      const meta = parseMeta<Record<string, unknown>>(row.meta, {});
      return [row.id, row.title, row.status, String(meta.owner_name || ""), String(meta.review_cadence || ""), String(meta.notified_at || ""), row.body || "", row.updated_at];
    }), ["ID", "Policy", "Status", "Owner", "Review cadence", "Last notice", "Notes", "Updated"]);
  } else {
    return new Response("Unknown export type.", { status: 400 });
  }
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-integrations-${type}.csv"`,
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
