import { NextResponse } from "next/server";
import { getCurrentUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { all, one } from "@/lib/db";

export const runtime = "nodejs";

type MemberRow = {
  id: string; name: string; email: string; role: string; status: string;
  grade_level: string | null; subjects: string | null; created_at: string; verified_at: string | null;
};
type ClassRow = { id: string; name: string; subject: string | null; section: string | null; teacher_id: string; archived: number; created_at: string };
type EnrollmentRow = { class_id: string; user_id: string; role: string; status: string };
type LinkRow = { id: string; parent_id: string; student_id: string; status: string; verified_by: string | null; created_at: string };

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.status !== "active" || !isSchoolAdmin(user) || !user.school_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const school = await one<{ id: string; name: string; city: string | null; country: string | null; timezone: string; grade_scale: string; created_at: string }>(
    "SELECT id, name, city, country, timezone, grade_scale, created_at FROM schools WHERE id = ?",
    user.school_id
  );
  if (!school) return NextResponse.json({ error: "School not found" }, { status: 404 });

  const members = await all<MemberRow>(
    `SELECT id, name, email, role, status, grade_level, subjects, created_at, verified_at
     FROM users WHERE school_id = ? ORDER BY role, name`,
    user.school_id
  );
  const classes = await all<ClassRow>(
    "SELECT id, name, subject, section, teacher_id, archived, created_at FROM classes WHERE school_id = ? ORDER BY name",
    user.school_id
  );
  const enrollments = await all<EnrollmentRow>(
    `SELECT e.class_id, e.user_id, e.role, e.status
     FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE c.school_id = ? ORDER BY e.class_id, e.role, e.user_id`,
    user.school_id
  );
  const links = await all<LinkRow>(
    `SELECT pl.id, pl.parent_id, pl.student_id, pl.status, pl.verified_by, pl.created_at
     FROM parent_links pl JOIN users p ON p.id = pl.parent_id
     WHERE p.school_id = ? ORDER BY pl.created_at`,
    user.school_id
  );
  const counts = await one<{ tickets: number; audit_entries: number; files: number }>(
    `SELECT
       (SELECT COUNT(*) FROM records WHERE school_id = ? AND app = 'support_ticket') AS tickets,
       (SELECT COUNT(*) FROM audit_logs WHERE school_id = ?) AS audit_entries,
       (SELECT COUNT(*) FROM files WHERE school_id = ?) AS files`,
    user.school_id, user.school_id, user.school_id
  );

  const body = {
    format: "schoolink-school-data-inventory",
    version: 1,
    generated_at: new Date().toISOString(),
    generated_by: { id: user.id, name: user.name, role: user.role },
    school,
    counts: {
      members: members.length,
      classes: classes.length,
      enrollments: enrollments.length,
      family_links: links.length,
      support_tickets: Number(counts?.tickets || 0),
      audit_entries: Number(counts?.audit_entries || 0),
      file_records: Number(counts?.files || 0),
    },
    members,
    classes,
    enrollments,
    family_links: links,
    note: "This inventory excludes passwords, session tokens, private messages, grades and file contents. Made By Anyel Gonzalez.",
  };

  await logAudit(user.id, user.school_id, "privacy.export", "school_data_inventory", {
    members: members.length,
    classes: classes.length,
    family_links: links.length,
  });
  const filename = `schoolink-privacy-${school.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "school"}-${new Date().toISOString().slice(0, 10)}.json`;
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
