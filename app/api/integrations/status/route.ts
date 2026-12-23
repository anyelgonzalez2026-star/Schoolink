import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { all, one, run, now } from "@/lib/db";
import { parseMeta, type ApiKeyMeta, type IntegrationMeta } from "@/lib/integrations";

export const dynamic = "force-dynamic";

type KeyRow = {
  id: string;
  school_id: string;
  title: string;
  status: string;
  meta: string | null;
};

type IntegrationRow = {
  id: string;
  title: string;
  status: string;
  meta: string | null;
};

export async function GET(request: Request) {
  const header = request.headers.get("authorization") || "";
  const raw = header.replace(/^Bearer\s+/i, "").trim();
  if (!raw.startsWith("sk_schoolink_")) {
    return NextResponse.json({ ok: false, error: "A Schoolink API key is required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const hash = createHash("sha256").update(raw).digest("hex");
  const key = await one<KeyRow>(
    "SELECT id, school_id, title, status, meta FROM records WHERE app = 'api_key' AND status = 'active' AND meta::jsonb ->> 'hash' = ? LIMIT 1",
    hash
  );
  if (!key) {
    return NextResponse.json({ ok: false, error: "Invalid or revoked API key." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const meta = parseMeta<ApiKeyMeta>(key.meta, {});
  await run(
    "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
    JSON.stringify({ ...meta, last_used_at: now() }), now(), key.id
  );
  const integrations = await all<IntegrationRow>(
    "SELECT id, title, status, meta FROM records WHERE app = 'integration' AND school_id = ? ORDER BY title",
    key.school_id
  );
  return NextResponse.json({
    ok: true,
    school_id: key.school_id,
    key_label: key.title,
    scopes: meta.scopes || [],
    integrations: integrations.map((integration) => {
      const integrationMeta = parseMeta<IntegrationMeta>(integration.meta, {});
      return {
        provider: integrationMeta.provider || integration.id,
        name: integration.title,
        enabled: !!integrationMeta.enabled,
        status: integration.status,
        permissions: integrationMeta.permissions || [],
        last_sync: integrationMeta.last_sync || null,
      };
    }),
  }, { headers: { "Cache-Control": "no-store" } });
}
