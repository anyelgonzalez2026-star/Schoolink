import { NextResponse } from "next/server";
import { getCurrentUser, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

type Rec = { id: string; title: string; subtitle: string | null; status: string; visibility: string; meta: string | null; updated_at: string };

function parse(value: string | null): unknown {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required." }, { status: 403 });
  }
  const preferences = await one<Rec>(
    "SELECT id, title, subtitle, status, visibility, meta, updated_at FROM records WHERE app = 'workspace_pref' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const dashboard = await one<Rec>(
    "SELECT id, title, subtitle, status, visibility, meta, updated_at FROM records WHERE app = 'role_dashboard' AND school_id = ? AND title = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 1",
    user.school_id, user.role
  );
  const brand = await one<Rec>(
    "SELECT id, title, subtitle, status, visibility, meta, updated_at FROM records WHERE app = 'school_brand' AND school_id = ? AND visibility = 'school' ORDER BY updated_at DESC LIMIT 1",
    user.school_id
  );
  const listings = await all<{ id: string; title: string; status: string; visibility: string }>(
    "SELECT id, title, status, visibility FROM records WHERE app = 'marketplace_listing' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 100",
    user.id, user.school_id
  );
  const body = {
    format: "schoolink-workspace-setup",
    version: 1,
    generated_at: new Date().toISOString(),
    account: { id: user.id, name: user.name, role: user.role, school_id: user.school_id },
    preferences: preferences ? { title: preferences.title, meta: parse(preferences.meta), updated_at: preferences.updated_at } : null,
    role_dashboard: dashboard ? { title: dashboard.title, meta: parse(dashboard.meta), updated_at: dashboard.updated_at } : null,
    school_brand: brand ? { title: brand.title, meta: parse(brand.meta), updated_at: brand.updated_at } : null,
    own_listings: listings,
    note: "This setup export contains only the signed-in account's workspace preferences and published dashboard or brand settings. It excludes other users, sessions, credentials and private messages. Made By Anyel Gonzalez.",
  };
  await logAudit(user.id, user.school_id, "customize.export", "workspace_setup", { listings: listings.length });
  const filename = `schoolink-workspace-${new Date().toISOString().slice(0, 10)}.json`;
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
