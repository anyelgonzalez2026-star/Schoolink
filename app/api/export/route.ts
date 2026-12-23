import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { logAudit } from "@/lib/auth";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const safeUser = { ...user } as Record<string, unknown>;
  delete safeUser.password_hash;
  const data = {
    exported_at: new Date().toISOString(),
    creator: "Made By Anyel Gonzalez",
    product: "Schoolink",
    account: safeUser,
    school: user.school_id ? await one("SELECT id, name, city, country, timezone FROM schools WHERE id = ?", user.school_id) : null,
    classes: await all("SELECT id, name, subject, section, term FROM classes WHERE teacher_id = ? OR id IN (SELECT class_id FROM enrollments WHERE user_id = ?)", user.id, user.id),
    submissions: await all("SELECT id, assignment_id, content, status, grade, feedback, submitted_at FROM submissions WHERE student_id = ?", user.id),
    notifications: await all("SELECT id, category, title, body, created_at, read_at FROM notifications WHERE user_id = ?", user.id),
    files: await all("SELECT id, name, mime, size, created_at FROM files WHERE owner_id = ?", user.id),
    parent_links: user.role === "parent" ? await all("SELECT student_id, status, created_at FROM parent_links WHERE parent_id = ?", user.id) : [],
    audit: user.school_id ? await all("SELECT action, target, created_at FROM audit_logs WHERE actor_id = ? ORDER BY created_at DESC LIMIT 200", user.id) : [],
  };
  await logAudit(user.id, user.school_id, "data.export", user.id, {});
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="schoolink-export-${user.id}.json"`,
      "Cache-Control": "private, no-store",
    },
  });
}
