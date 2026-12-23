"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, now, uid } from "@/lib/db";
import { requireUser, logAudit } from "@/lib/auth";

export async function toggleDirectoryContactAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || user.role === "district_admin") throw new Error("A school account is required.");
  const targetId = String(formData.get("target_id") || "").slice(0, 80);
  if (!targetId || targetId === user.id) redirect("/directory");
  const target = await one<{ id: string; name: string; school_id: string; status: string; role: string }>(
    "SELECT id, name, school_id, status, role FROM users WHERE id = ?", targetId
  );
  if (!target || target.school_id !== user.school_id || target.status !== "active" || target.role === "district_admin") {
    throw new Error("That person is not available in your school directory.");
  }
  const staffRoles = ["teacher", "principal", "admin", "counselor", "librarian", "assistant", "substitute"];
  if (user.role === "parent" && !staffRoles.includes(target.role)) {
    throw new Error("That person is not available in your school directory.");
  }
  if (user.role === "student" && !staffRoles.includes(target.role)) {
    const classmate = await one(
      `SELECT 1 FROM enrollments mine JOIN enrollments theirs ON theirs.class_id = mine.class_id
       WHERE mine.user_id = ? AND theirs.user_id = ? AND mine.role = 'student' AND theirs.role = 'student'
         AND mine.status = 'enrolled' AND theirs.status = 'enrolled' LIMIT 1`,
      user.id, target.id
    );
    if (!classmate) throw new Error("That person is not available in your school directory.");
  }
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'directory_contact' AND owner_id = ? AND title = ? LIMIT 1",
    user.id, target.id
  );
  if (existing) {
    await db.prepare("DELETE FROM records WHERE id = ? AND owner_id = ?").run(existing.id, user.id);
    await logAudit(user.id, user.school_id, "directory.contact.remove", target.id, {});
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("contact_"), user.school_id, "directory_contact", user.id, target.id, target.name, null, "saved", "private", JSON.stringify({ target_role: target.role }), now(), now());
    await logAudit(user.id, user.school_id, "directory.contact.save", target.id, {});
  }
  revalidatePath("/directory");
  redirect("/directory?saved=contact");
}
