import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { verifiedFamilyLinks } from "@/app/(app)/(member)/connect/families/family-data";

export const dynamic = "force-dynamic";

function cell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || !isSchoolAdmin(user) || user.status !== "active") {
    return NextResponse.json({ error: "Only a school administrator can export this report." }, { status: 403 });
  }
  const type = ["parents", "links", "profile"].includes(String(request.nextUrl.searchParams.get("type") || ""))
    ? String(request.nextUrl.searchParams.get("type"))
    : "parents";

  let header: string[];
  const lines: string[][] = [];
  if (type === "parents") {
    header = ["Name", "Email", "Status", "Account created", "Verified family links"];
    const parents = await all<{ name: string; email: string; status: string; created_at: string; link_count: number }>(
      `SELECT u.name, u.email, u.status, u.created_at,
         (SELECT COUNT(*)::int FROM parent_links pl WHERE pl.parent_id = u.id AND pl.status = 'verified') AS link_count
       FROM users u WHERE u.school_id = ? AND u.role = 'parent' ORDER BY u.name`,
      user.school_id
    );
    for (const parent of parents) lines.push([parent.name, parent.email, parent.status, parent.created_at, String(parent.link_count)]);
  } else if (type === "links") {
    header = ["Parent", "Parent email", "Student", "Status", "Linked since"];
    const links = await verifiedFamilyLinks(user.school_id);
    for (const link of links) lines.push([link.parent_name, link.parent_email, link.student_name, link.status, link.created_at]);
  } else {
    header = ["Field", "Value"];
    const school = await one<{ name: string; city: string | null; country: string | null; timezone: string; grade_scale: string; storage_limit_mb: number; created_at: string }>(
      "SELECT name, city, country, timezone, grade_scale, storage_limit_mb, created_at FROM schools WHERE id = ?",
      user.school_id
    );
    const counts = await one<{ students: number; staff: number; parents: number; classes: number; verified_links: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM users WHERE school_id = ? AND role = 'student' AND status = 'active') AS students,
         (SELECT COUNT(*)::int FROM users WHERE school_id = ? AND role NOT IN ('student','parent') AND status = 'active') AS staff,
         (SELECT COUNT(*)::int FROM users WHERE school_id = ? AND role = 'parent' AND status = 'active') AS parents,
         (SELECT COUNT(*)::int FROM classes WHERE school_id = ? AND archived = 0) AS classes,
         (SELECT COUNT(*)::int FROM parent_links pl JOIN users p ON p.id = pl.parent_id WHERE p.school_id = ? AND pl.status = 'verified') AS verified_links`,
      user.school_id, user.school_id, user.school_id, user.school_id, user.school_id
    );
    lines.push(
      ["School name", school?.name || ""],
      ["City", school?.city || ""],
      ["Country", school?.country || ""],
      ["Time zone", school?.timezone || ""],
      ["Grade scale", school?.grade_scale || ""],
      ["Storage allocation MB", String(school?.storage_limit_mb || "")],
      ["Active students", String(counts?.students ?? 0)],
      ["Active staff", String(counts?.staff ?? 0)],
      ["Active parents", String(counts?.parents ?? 0)],
      ["Active classes", String(counts?.classes ?? 0)],
      ["Verified family links", String(counts?.verified_links ?? 0)],
      ["School created", school?.created_at || ""]
    );
  }

  await logAudit(user.id, user.school_id, "admin.family_report", type, { rows: lines.length });
  const csv = [header.map(cell).join(","), ...lines.map((line) => line.map(cell).join(","))].join("\r\n");
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="school-${type}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
