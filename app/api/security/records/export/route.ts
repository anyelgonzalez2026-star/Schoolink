import { requireUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, uid } from "@/lib/db";
import { isSecurityKind, parseSecurityMeta, securityApp, securityKind } from "@/lib/security-wave13";

function cell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) {
    return new Response("Forbidden", { status: 403 });
  }
  const url = new URL(request.url);
  const requested = url.searchParams.get("kind") || "";
  if (!isSecurityKind(requested)) return new Response("Unknown control type", { status: 400 });
  const q = (url.searchParams.get("q") || "").trim().slice(0, 80).toLowerCase();
  const rows = await all<{ id: string; title: string; body: string | null; status: string; meta: string | null; created_at: string }>(
    `SELECT id, title, body, status, meta, created_at FROM records
     WHERE app = ? AND school_id = ? AND meta::jsonb ->> 'kind' = ? ORDER BY created_at DESC LIMIT 500`,
    securityApp, user.school_id, requested
  );
  const filtered = rows.filter((row) => {
    if (!q) return true;
    const meta = parseSecurityMeta(row.meta);
    return [row.title, row.body, row.status, meta.subject, meta.note].join(" ").toLowerCase().includes(q);
  });
  const header = ["category", "title", "subject", "note", "status", "labels", "shared_with", "review", "review_note", "created_at"];
  const lines = [header.join(",")];
  for (const row of filtered) {
    const meta = parseSecurityMeta(row.meta);
    lines.push([
      securityKind(requested).label, row.title, meta.subject || "", meta.note || row.body || "", row.status,
      (meta.labels || []).join(" | "), (meta.shared_with || []).join(" | "),
      meta.review?.status || "", meta.review?.note || "", row.created_at,
    ].map(cell).join(","));
  }
  await logAudit(user.id, user.school_id, "security13.export", uid("export_"), {
    kind: requested, rows: filtered.length, format: "csv",
  }).catch(() => {});
  return new Response("\uFEFF" + lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="security-controls-${requested}.csv"`,
      "cache-control": "private, no-store",
    },
  });
}
