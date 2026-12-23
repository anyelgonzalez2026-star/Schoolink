import { NextResponse } from "next/server";
import { getCurrentUser, isStaff, logAudit } from "@/lib/auth";
import { all } from "@/lib/db";

export const runtime = "nodejs";

type Person = { id: string; name: string; email: string; role: string; grade_level: string | null; subjects: string | null; phone: string | null };

function csvEscape(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!user.school_id || user.role === "district_admin") {
    return NextResponse.json({ error: "A school account is required." }, { status: 403 });
  }
  const people = await all<Person>(
    "SELECT id, name, email, role, grade_level, subjects, phone FROM users WHERE school_id = ? AND status = 'active' ORDER BY role, name",
    user.school_id
  );
  const staffViewer = isStaff(user);
  let classmates = new Set<string>([user.id]);
  if (user.role === "student") {
    const rows = await all<{ user_id: string }>(
      `SELECT DISTINCT e2.user_id FROM enrollments e1
       JOIN enrollments e2 ON e2.class_id = e1.class_id AND e2.role = 'student'
       WHERE e1.user_id = ? AND e1.role = 'student' AND e1.status = 'enrolled' AND e2.status = 'enrolled'`,
      user.id
    );
    classmates = new Set([user.id, ...rows.map((row) => row.user_id)]);
  }
  const visible = people.filter((person) => {
    if (person.id === user.id) return true;
    if (staffViewer) return person.role !== "district_admin";
    if (user.role === "student") return ["teacher", "principal", "admin", "counselor", "librarian", "assistant", "substitute"].includes(person.role) || classmates.has(person.id);
    if (user.role === "parent") return ["teacher", "principal", "admin", "counselor", "assistant", "substitute"].includes(person.role);
    return false;
  });
  const header = ["Name", "Role", "Grade", "Subjects", "Email", "Phone", "Contact scope"];
  const lines = visible.map((person) => {
    const own = person.id === user.id;
    const staffTarget = ["teacher", "principal", "admin", "counselor", "librarian"].includes(person.role);
    const showEmail = staffViewer || own || staffTarget;
    const showPhone = (staffViewer || own) && !!person.phone && person.role !== "student";
    return [
      person.name, person.role, person.grade_level || "", person.subjects || "",
      showEmail ? person.email : "Hidden by directory policy", showPhone ? person.phone : "",
      showEmail ? "School directory" : "Name and role only",
    ];
  });
  const csv = [header.map(csvEscape).join(","), ...lines.map((line) => line.map(csvEscape).join(","))].join("\r\n") + "\r\n";
  await logAudit(user.id, user.school_id, "directory.report.export", "csv", { rows: lines.length });
  return new NextResponse(`\uFEFF${csv}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="schoolink-directory-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
