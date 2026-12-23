import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";

function csvCell(value: unknown): string {
  let text = String(value ?? "");
  // Prevent spreadsheet formula injection from user-supplied answers.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const form = await one<{ id: string; title: string; school_id: string; owner_id: string; meta: string | null }>(
    "SELECT id, title, school_id, owner_id, meta FROM records WHERE id = ? AND app = 'forms'", id
  );
  if (!form) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!user.school_id || user.school_id !== form.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (form.owner_id !== user.id && !isSchoolAdmin(user)) return NextResponse.json({ error: "Only the form owner or a school administrator can export responses." }, { status: 403 });
  let labels: string[] = [];
  try {
    const meta = JSON.parse(form.meta || "{}") as { fields?: Array<{ label: string }> };
    labels = (meta.fields || []).map((f) => f.label);
  } catch {}
  const rows = await all<{ name: string; email: string; created_at: string; data: string }>(
    `SELECT u.name, u.email, rr.created_at, rr.data FROM record_responses rr
     LEFT JOIN users u ON u.id = rr.user_id WHERE rr.record_id = ? ORDER BY rr.created_at`, form.id
  );
  const header = ["Name", "Email", "Submitted", ...labels].map(csvCell).join(",");
  const body = rows.map((r) => {
    let data: Record<string, string> = {};
    try { data = JSON.parse(r.data); } catch {}
    return [r.name || "", r.email || "", r.created_at, ...labels.map((l) => data[l] || "")].map(csvCell).join(",");
  }).join("\r\n");
  const safeName = form.title.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 50);
  return new NextResponse(`\uFEFF${header}\r\n${body}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${safeName || "form"}-responses.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
