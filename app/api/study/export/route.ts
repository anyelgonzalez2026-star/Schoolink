import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

function csvEscape(value: unknown): string {
  let s = String(value ?? "");
  // Prevent spreadsheet formula injection from user-supplied names.
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvResponse(header: string[], rows: Array<Array<string | number>>, filename: string) {
  const csv = [header.map(csvEscape).join(","), ...rows.map((row) => row.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

type Row = {
  learner: string;
  set_title: string;
  subject: string | null;
  reviews: number;
  learners: number;
  average: number | null;
  accuracy: number | null;
  last_review: string | null;
};

const SELECT = `
  SELECT %LEARNER% AS learner, ss.title AS set_title, ss.subject,
    COUNT(cr.id)::int AS reviews,
    COUNT(DISTINCT cr.user_id)::int AS learners,
    ROUND(AVG(cr.rating)::numeric, 2)::float AS average,
    ROUND(100.0 * SUM(CASE WHEN cr.rating >= 3 THEN 1 ELSE 0 END) / NULLIF(COUNT(cr.id), 0))::int AS accuracy,
    MAX(cr.created_at) AS last_review
  FROM card_reviews cr
  JOIN cards c ON c.id = cr.card_id
  JOIN study_sets ss ON ss.id = c.set_id
  %JOIN%
  WHERE %WHERE%
  GROUP BY %GROUP%
  ORDER BY reviews DESC, ss.title
  LIMIT 500
`;

function queryFor(learner: string, join: string, where: string, group: string) {
  return SELECT.replace("%LEARNER%", learner).replace("%JOIN%", join).replace("%WHERE%", where).replace("%GROUP%", group);
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required for a study report" }, { status: 403 });
  }

  const header = ["Learner or owner", "Study set", "Subject", "Reviews", "Learners", "Average rating", "Accuracy %", "Last review"];
  let result: Row[] = [];

  if (user.role === "student") {
    result = await all<Row>(
      queryFor(
        "u.name",
        "JOIN users u ON u.id = cr.user_id",
        "cr.user_id = ? AND ss.school_id = ?",
        "u.name, ss.id, ss.title, ss.subject"
      ),
      user.id, user.school_id
    );
  } else if (user.role === "parent") {
    const children = await all<{ id: string }>(
      "SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'",
      user.id
    );
    if (!children.length) return csvResponse(header, [], `schoolink-study-report-${new Date().toISOString().slice(0, 10)}.csv`);
    result = await all<Row>(
      queryFor(
        "u.name",
        "JOIN users u ON u.id = cr.user_id",
        `cr.user_id IN (${children.map(() => "?").join(",")}) AND ss.school_id = ?`,
        "u.name, ss.id, ss.title, ss.subject"
      ),
      ...children.map((child) => child.id), user.school_id
    );
  } else if (isStaff(user)) {
    const ownOnly = !isSchoolAdmin(user);
    result = await all<Row>(
      queryFor(
        "owner.name",
        "JOIN users owner ON owner.id = ss.owner_id",
        `ss.school_id = ?${ownOnly ? " AND ss.owner_id = ?" : ""}`,
        "owner.name, ss.id, ss.title, ss.subject"
      ),
      ...(ownOnly ? [user.school_id, user.id] : [user.school_id])
    );
  } else {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const rows = result.map((row) => [
    row.learner,
    row.set_title,
    row.subject || "",
    Number(row.reviews),
    Number(row.learners),
    row.average ?? "",
    row.accuracy ?? "",
    row.last_review || "",
  ]);

  await logAudit(user.id, user.school_id, "study.report.export", "csv", { rows: rows.length });
  return csvResponse(header, rows, `schoolink-study-report-${new Date().toISOString().slice(0, 10)}.csv`);
}
