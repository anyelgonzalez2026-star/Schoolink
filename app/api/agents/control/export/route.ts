import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { CONTROL_KINDS, controlKind, controlMeta } from "@/lib/agent-controls";

const STAFF = ["teacher", "assistant", "substitute", "counselor", "librarian", "principal", "admin", "it_admin"];

function cell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  if (!user.school_id || !STAFF.includes(user.role)) return NextResponse.json({ error: "Staff access is required." }, { status: 403 });
  const tab = controlKind(new URL(request.url).searchParams.get("tab") || "profile");
  if (CONTROL_KINDS[tab].adminOnly && !isSchoolAdmin(user) && user.role !== "it_admin") {
    return NextResponse.json({ error: "Administrator access is required." }, { status: 403 });
  }

  const header = ["Type", "Name", "Status", "Detail", "Labels", "Pinned", "Shared with", "Review", "Notices", "Updated"];
  let rows: string[][] = [];

  if (tab === "profile" || tab === "instruction" || tab === "tool") {
    const agents = await all<{ id: string; name: string; description: string | null; instructions: string | null; tools: string | null; status: string; visibility: string }>(
      "SELECT id, name, description, instructions, tools, status, visibility FROM agents WHERE school_id = ? ORDER BY name",
      user.school_id
    );
    const controls = agents.length
      ? await all<{ title: string; meta: string | null; updated_at: string }>(
          `SELECT title, meta, updated_at FROM records WHERE app = 'agent_control' AND school_id = ?
             AND (meta::jsonb ->> 'kind') = ? AND (meta::jsonb ->> 'agent_id') IN (${agents.map(() => "?").join(",")})`,
          user.school_id, tab, ...agents.map((a) => a.id)
        )
      : [];
    const byAgent = new Map(controls.map((c) => [controlMeta(c.meta).agent_id || "", c]));
    rows = agents.map((agent) => {
      const control = byAgent.get(agent.id);
      const meta = controlMeta(control?.meta);
      const detail = tab === "instruction" ? agent.instructions : tab === "tool" ? agent.tools : agent.description;
      return [
        CONTROL_KINDS[tab].label, agent.name, agent.status, detail || "",
        (meta.labels || []).join("; "), meta.pinned ? "yes" : "no", (meta.shared_with || []).join("; "),
        meta.review?.status || "", String(meta.notified || 0), control?.updated_at || "",
      ];
    });
  } else {
    const records = await all<{ title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; updated_at: string }>(
      "SELECT title, subtitle, body, status, meta, updated_at FROM records WHERE app = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 500",
      CONTROL_KINDS[tab].app, user.school_id
    );
    rows = records.map((rec) => {
      const meta = controlMeta(rec.meta);
      return [
        CONTROL_KINDS[tab].label, rec.title, rec.status, rec.body || rec.subtitle || "",
        (meta.labels || []).join("; "), meta.pinned ? "yes" : "no", (meta.shared_with || []).join("; "),
        meta.review?.status || "", String(meta.notified || 0), rec.updated_at,
      ];
    });
  }

  const csv = [header, ...rows].map((line) => line.map(cell).join(",")).join("\n") + "\n";
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="agent-controls-${tab}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
