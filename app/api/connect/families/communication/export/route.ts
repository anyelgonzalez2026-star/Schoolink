import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";
import { TOPICS, parseFamilyMeta, topicByKey } from "@/lib/parent-comm-tools";

export const dynamic = "force-dynamic";

type Row = { id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; created_at: string; updated_at: string };

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isStaff(user)) return NextResponse.json({ error: "Only school staff can export family communication." }, { status: 403 });
  const key = topicByKey(String(request.nextUrl.searchParams.get("tab") || "parent_account"));
  if (!TOPICS.some((topic) => topic.key === key.key)) return NextResponse.json({ error: "Unknown topic" }, { status: 400 });
  if ((key.key === "announcement" || key.key === "family_link") && !isSchoolAdmin(user)) {
    return NextResponse.json({ error: "Only a school administrator can export this report." }, { status: 403 });
  }

  let rows: Row[] = [];
  if (key.key === "announcement") {
    rows = (await all<Row>(
      `SELECT t.id, t.subject AS title, CASE WHEN t.class_id IS NULL THEN 'School-wide' ELSE 'Class' END AS subtitle,
         (SELECT m.body FROM messages m WHERE m.thread_id = t.id ORDER BY m.created_at DESC LIMIT 1) AS body,
         'published' AS status, '{}' AS meta, t.created_at, t.created_at AS updated_at
       FROM threads t WHERE t.school_id = ? AND t.type = 'announcement' ORDER BY t.created_at DESC LIMIT 500`,
      user.school_id
    ));
  } else if (key.key === "family_link") {
    rows = await all<Row>(
      `SELECT pl.id, (p.name || ' to ' || s.name) AS title, p.email AS subtitle, NULL AS body, pl.status AS status,
         json_build_object('parent_user_id', pl.parent_id, 'student_id', pl.student_id)::text AS meta,
         pl.created_at, pl.created_at AS updated_at
       FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
       WHERE pl.status = 'verified' AND p.school_id = ? AND s.school_id = ? ORDER BY pl.created_at DESC LIMIT 500`,
      user.school_id, user.school_id
    );
  } else {
    rows = await all<Row>(
      `SELECT id, title, subtitle, body, status, meta, created_at, updated_at
       FROM records WHERE school_id = ? AND app = ? ORDER BY updated_at DESC LIMIT 500`,
      user.school_id, key.app
    );
  }

  const header = ["Title", "Type", "Status", "Student", "Labels", "Review", "Shared with", "Created", "Updated", "Body"];
  const lines = [header.map(cell).join(",")];
  for (const row of rows) {
    const meta = parseFamilyMeta(row.meta);
    const values = [
      row.title, row.subtitle || key.label, row.status, String(meta.student_id || ""),
      (meta.labels || []).join(" "), String(meta.review?.status || ""), String((meta.shared_with || []).length),
      row.created_at, row.updated_at, row.body || "",
    ];
    lines.push(values.map(cell).join(","));
  }

  await logAudit(user.id, user.school_id, "family.communication.export", key.app, { rows: rows.length, topic: key.key });
  return new NextResponse(lines.join("\r\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="family-${key.key}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
