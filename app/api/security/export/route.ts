import { getCurrentUser, isSchoolAdmin, sessionReference } from "@/lib/auth";
import { all } from "@/lib/db";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}
function csv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  return [columns.map(cell).join(","), ...rows.map((row) => columns.map((column) => cell(row[column])).join(","))].join("\n");
}
function metaOf(value: unknown): Record<string, unknown> {
  try { return JSON.parse(String(value || "{}")) as Record<string, unknown>; } catch { return {}; }
}
function response(body: string, filename: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store, private",
    },
  });
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Sign in required.", { status: 401 });
  const type = new URL(request.url).searchParams.get("type") || "privacy";
  if (!user.school_id) return new Response("A school account is required.", { status: 403 });

  if (type === "privacy") {
    const consents = await all<Record<string, unknown>>(
      "SELECT id, title, subtitle, status, meta, created_at, updated_at FROM records WHERE app = 'privacy_consent' AND owner_id = ? ORDER BY updated_at DESC",
      user.id
    );
    const requests = await all<Record<string, unknown>>(
      "SELECT id, title, subtitle, body, status, meta, created_at, updated_at FROM records WHERE app = 'privacy_request' AND owner_id = ? ORDER BY created_at DESC",
      user.id
    );
    const rows = [
      ...consents.map((row) => {
        const meta = metaOf(row.meta);
        return {
          kind: "consent", id: row.id, title: row.title, status: row.status,
          analytics: meta.analytics ? "yes" : "no", directory: meta.directory ? "yes" : "no",
          research: meta.research ? "yes" : "no", communications: meta.communications ? "yes" : "no",
          detail: "", created_at: row.created_at, updated_at: row.updated_at,
        };
      }),
      ...requests.map((row) => ({
        kind: "request", id: row.id, title: row.title, status: row.status,
        analytics: "", directory: "", research: "", communications: "",
        detail: row.body, created_at: row.created_at, updated_at: row.updated_at,
      })),
    ];
    return response(csv(rows, ["kind", "id", "title", "status", "analytics", "directory", "research", "communications", "detail", "created_at", "updated_at"]), `schoolink-privacy-${user.id}.csv`);
  }

  if (type === "sessions") {
    const sessions = await all<{ token: string; created_at: string; expires_at: string; user_agent: string | null }>(
      "SELECT token, created_at, expires_at, user_agent FROM sessions WHERE user_id = ? ORDER BY created_at DESC",
      user.id
    );
    const notes = await all<{ title: string; meta: string | null }>(
      "SELECT title, meta FROM records WHERE app = 'session_note' AND owner_id = ?",
      user.id
    );
    const noteMap = new Map(notes.map((note) => [note.title, metaOf(note.meta)]));
    const rows = sessions.map((session) => {
      const ref = sessionReference(session.token);
      const meta = noteMap.get(ref) || {};
      return {
        reference: ref, label: meta.label || "", user_agent: session.user_agent || "",
        created_at: session.created_at, expires_at: session.expires_at,
        reviewed_by: meta.reviewed_by || "", review_note: meta.review_note || "",
      };
    });
    return response(csv(rows, ["reference", "label", "user_agent", "created_at", "expires_at", "reviewed_by", "review_note"]), `schoolink-sessions-${user.id}.csv`);
  }

  if (!isSchoolAdmin(user)) return new Response("Administrator access required.", { status: 403 });

  if (type === "permissions") {
    const rows = await all<Record<string, unknown>>(
      "SELECT title, subtitle, body, status, meta, created_at, updated_at FROM records WHERE app = 'permission_rule' AND school_id = ? ORDER BY updated_at DESC",
      user.school_id
    );
    const out = rows.map((row) => {
      const meta = metaOf(row.meta);
      return {
        role: meta.role || row.subtitle, area: meta.area || "", can_view: meta.can_view ? "yes" : "no",
        can_edit: meta.can_edit ? "yes" : "no", can_manage: meta.can_manage ? "yes" : "no",
        status: row.status, note: row.body || "", created_at: row.created_at, updated_at: row.updated_at,
      };
    });
    return response(csv(out, ["role", "area", "can_view", "can_edit", "can_manage", "status", "note", "created_at", "updated_at"]), "schoolink-permission-review.csv");
  }

  if (type === "governance") {
    const rows = await all<Record<string, unknown>>(
      "SELECT title, subtitle, body, status, meta, created_at, updated_at FROM records WHERE app = 'governance_policy' AND school_id = ? ORDER BY updated_at DESC",
      user.school_id
    );
    const out = rows.map((row) => {
      const meta = metaOf(row.meta);
      return {
        title: row.title, status: row.status, retention_days: meta.retention_days ?? "",
        session_days: meta.session_days ?? "", guardian_visibility: meta.guardian_visibility ?? "",
        export_approval: meta.export_approval ? "required" : "not required",
        review_cadence: meta.review_cadence ?? "", notes: row.body || "",
        created_at: row.created_at, updated_at: row.updated_at,
      };
    });
    return response(csv(out, ["title", "status", "retention_days", "session_days", "guardian_visibility", "export_approval", "review_cadence", "notes", "created_at", "updated_at"]), "schoolink-governance.csv");
  }

  return new Response("Unknown export type.", { status: 400 });
}
