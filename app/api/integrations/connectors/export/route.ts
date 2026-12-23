import { NextResponse } from "next/server";
import { logAudit, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  connectorLabels,
  connectorScopes,
  connectorShared,
  connectorTopic,
  isConnectorAdmin,
  parseConnectorMeta,
} from "@/lib/integration-connectors";

export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""').slice(0, 2000)}"`;
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!user.school_id) return NextResponse.json({ error: "A school membership is required." }, { status: 403 });
  if (!isConnectorAdmin(user.role)) return NextResponse.json({ error: "Administrators only." }, { status: 403 });
  const url = new URL(request.url);
  const topic = connectorTopic(url.searchParams.get("topic") || "");
  if (url.searchParams.get("topic") && !topic) return NextResponse.json({ error: "Unknown connector topic." }, { status: 400 });

  const rows = await all<{
    id: string; title: string; subtitle: string | null; body: string | null; status: string;
    meta: string | null; created_at: string; updated_at: string; owner_name: string;
  }>(
    `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.meta, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'integration_connector' AND r.school_id = ? ORDER BY r.updated_at DESC LIMIT 500`,
    user.school_id
  );
  const scoped = rows.filter((row) => {
    if (!topic) return true;
    return parseConnectorMeta(row.meta).topic === topic.key;
  });

  const header = ["id", "topic", "name", "provider", "status", "endpoint_or_account", "scopes", "cadence", "secret_reference", "labels", "shared_with", "owner", "review", "review_note", "created_at", "updated_at"];
  const lines = [header.map(csvCell).join(",")];
  for (const row of scoped) {
    const meta = parseConnectorMeta(row.meta);
    lines.push([
      row.id,
      connectorTopic(meta.topic)?.label || meta.topic || "",
      row.title,
      meta.provider || "",
      row.status,
      row.subtitle || "",
      connectorScopes(meta).join(" "),
      meta.cadence || "",
      meta.secret_ref || "",
      connectorLabels(meta).join(" "),
      connectorShared(meta).join(" "),
      row.owner_name,
      meta.review?.status || "",
      meta.review?.note || "",
      row.created_at,
      row.updated_at,
    ].map(csvCell).join(","));
  }
  await logAudit(user.id, user.school_id, "integration.connector.export", topic?.key || "all", { rows: scoped.length });
  const name = topic ? topic.key : "all";
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-connectors-${name}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
