"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { one, run, now, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser } from "@/lib/auth";
import { notifyClass } from "@/lib/notify";

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

export async function saveClassSettings(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ? AND archived = 0",
    classId
  );
  if (!cls || !user.school_id || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the class teacher or a school administrator can change class settings.");
  }

  const syllabus = clean(formData.get("syllabus"), 4000);
  const gradingPolicy = clean(formData.get("grading_policy"), 2000);
  const latePolicy = ["accept", "penalty", "not_accepted"].includes(clean(formData.get("late_policy"), 20))
    ? clean(formData.get("late_policy"), 20)
    : "accept";
  const familyNote = clean(formData.get("family_note"), 1200);
  const shareGuide = formData.get("share_guide") === "on";
  const notify = formData.get("notify_class") === "on";
  const stamp = now();
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'class_settings' AND school_id = ?
       AND (meta::jsonb ->> 'class_id') = ? ORDER BY updated_at DESC LIMIT 1`,
    cls.school_id, cls.id
  );
  const id = existing?.id || uid("cs_");
  const meta = JSON.stringify({
    class_id: cls.id,
    syllabus,
    grading_policy: gradingPolicy,
    late_policy: latePolicy,
    family_note: familyNote,
    share_guide: shareGuide,
    updated_by: user.id,
    updated_by_name: user.name,
    updated_at: stamp,
  });
  const action = existing ? "class.settings.update" : "class.settings.create";
  if (existing) {
    await run(
      `UPDATE records SET title = ?, subtitle = ?, body = ?, status = 'active', visibility = 'school',
         meta = ?, updated_at = ? WHERE id = ? AND school_id = ?`,
      `Class settings · ${cls.name}`, "Class guide", syllabus || null, meta, stamp, id, cls.school_id
    );
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, cls.school_id, "class_settings", user.id, `Class settings · ${cls.name}`, "Class guide",
      syllabus || null, "active", "school", meta, stamp, stamp
    );
  }
  await logAudit(user.id, cls.school_id, action, cls.id, { settings_id: id, share_guide: shareGuide });
  if (notify) {
    await notifyClass(cls.id, {
      category: "classroom",
      title: `${cls.name} class guide updated`,
      body: `Your teacher updated the class guide.${syllabus ? ` Overview: ${syllabus.slice(0, 160)}` : " Open the class to read the syllabus, grading policy, and late-work policy."}`,
      link: `/classroom/${cls.id}`,
      priority: "normal",
    }, user.id);
    await logAudit(user.id, cls.school_id, "class.settings.notify", cls.id, { settings_id: id });
  }
  revalidatePath(`/classroom/${cls.id}`);
  revalidatePath("/classroom");
  redirect(`/classroom/${cls.id}?tab=settings&saved=settings`);
}

