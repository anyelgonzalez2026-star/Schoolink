"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import {
  CLASSROOM_ROUTINE_APP,
  parseRoutineMeta,
  routineAudience,
  routineCategory,
  routineStatus,
  type ClassroomRoutine,
} from "@/lib/classroom-routines";

type ClassRow = { id: string; school_id: string; teacher_id: string; name: string };

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function failure(classId: string, message: string, routineId = ""): never {
  const params = new URLSearchParams({ error: message });
  if (routineId) params.set("routine", routineId);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?${params.toString()}`);
}

async function classContext(user: SessionUser, classId: string): Promise<{ cls: ClassRow; canManage: boolean }> {
  if (!user.school_id) throw new Error("A verified school is required.");
  const cls = await one<ClassRow>("SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?", classId);
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id);
  return { cls, canManage: cls.teacher_id === user.id || !!coTeacher || isSchoolAdmin(user) };
}

async function routineFor(user: SessionUser, classId: string, routineId: string): Promise<{ routine: ClassroomRoutine; cls: ClassRow }> {
  const { cls, canManage } = await classContext(user, classId);
  if (!canManage) throw new Error("Only the class teacher, a co-teacher or a school administrator can manage routines.");
  const routine = await one<ClassroomRoutine>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?",
    routineId, CLASSROOM_ROUTINE_APP, user.school_id
  );
  if (!routine) throw new Error("Routine not found.");
  const meta = parseRoutineMeta(routine.meta);
  if (meta.class_id !== classId) throw new Error("This routine belongs to another class.");
  return { routine, cls };
}

async function familyRecipients(classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id
       FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
      WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'`,
    classId
  );
  return rows.map((row) => row.id);
}

async function staffRecipients(cls: ClassRow): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT ?::text AS id UNION
     SELECT user_id AS id FROM enrollments WHERE class_id = ? AND role = 'co_teacher'`,
    cls.teacher_id, cls.id
  );
  return rows.map((row) => row.id);
}

export async function createClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const { cls, canManage } = await classContext(user, classId);
  if (!canManage) failure(classId, "Only the class teacher, a co-teacher or a school administrator can create routines.");
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 8000);
  const category = routineCategory(formData.get("category"));
  const schedule = clean(formData.get("schedule"), 160);
  const audience = routineAudience(formData.get("audience"));
  const pinned = !!formData.get("pinned");
  if (!title) failure(classId, "Add a routine title.");
  if (!body) failure(classId, "Add routine instructions.");
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id || "", CLASSROOM_ROUTINE_APP, user.id, title, category, body, "draft", audience,
    JSON.stringify({
      class_id: classId, class_name: cls.name, category, schedule: schedule || null,
      audience, pinned, review_note: "", reviewed_by: "", reviewed_at: "", updated_by: user.id,
    }), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "classroom_routine.create", id, { classId, category, audience });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(id)}&created=1`);
}

export async function updateClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const routineId = clean(formData.get("routine_id"), 80);
  const { routine, cls } = await routineFor(user, classId, routineId);
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 8000);
  const category = routineCategory(formData.get("category"));
  const schedule = clean(formData.get("schedule"), 160);
  const audience = routineAudience(formData.get("audience"));
  const pinned = !!formData.get("pinned");
  if (!title || !body) failure(classId, "Add a title and instructions.", routineId);
  const current = parseRoutineMeta(routine.meta);
  const needsReview = routine.status === "published";
  const meta = {
    ...current,
    class_id: cls.id,
    class_name: cls.name,
    category,
    schedule: schedule || null,
    audience,
    pinned,
    review_note: needsReview ? "" : current.review_note || "",
    reviewed_at: needsReview ? "" : current.reviewed_at || "",
    reviewed_by: needsReview ? "" : current.reviewed_by || "",
    updated_by: user.id,
  };
  await db.prepare(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?"
  ).run(
    title, category, body, needsReview ? "draft" : routine.status, audience, JSON.stringify(meta),
    now(), routine.id, user.school_id || ""
  );
  await logAudit(user.id, user.school_id, "classroom_routine.update", routine.id, {
    classId, previous_status: routine.status, returned_to_draft: needsReview,
  });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}&updated=1`);
}

export async function organizeClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const routineId = clean(formData.get("routine_id"), 80);
  const { routine } = await routineFor(user, classId, routineId);
  const meta = parseRoutineMeta(routine.meta);
  const pinned = !meta.pinned;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, pinned, updated_by: user.id }), now(), routine.id, user.school_id || "");
  await logAudit(user.id, user.school_id, "classroom_routine.organize", routine.id, { classId, pinned });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}&organized=1`);
}

export async function shareClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const routineId = clean(formData.get("routine_id"), 80);
  const { routine } = await routineFor(user, classId, routineId);
  const audience = routineAudience(formData.get("audience"));
  const needsReview = routine.status === "published";
  const meta = { ...parseRoutineMeta(routine.meta), audience, updated_by: user.id };
  await db.prepare("UPDATE records SET visibility = ?, status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(audience, needsReview ? "draft" : routine.status, JSON.stringify(meta), now(), routine.id, user.school_id || "");
  await logAudit(user.id, user.school_id, "classroom_routine.share", routine.id, {
    classId, audience, returned_to_draft: needsReview,
  });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}&shared=1`);
}

export async function reviewClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const routineId = clean(formData.get("routine_id"), 80);
  const { routine } = await routineFor(user, classId, routineId);
  const status = routineStatus(formData.get("status"));
  const note = clean(formData.get("review_note"), 2000);
  const meta = {
    ...parseRoutineMeta(routine.meta),
    review_note: note,
    reviewed_by: user.id,
    reviewed_at: now(),
    updated_by: user.id,
  };
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(status, JSON.stringify(meta), now(), routine.id, user.school_id || "");
  await logAudit(user.id, user.school_id, "classroom_routine.review", routine.id, {
    classId, previous_status: routine.status, status, note: note.slice(0, 300),
  });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}&reviewed=1`);
}

export async function notifyClassroomRoutine(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const routineId = clean(formData.get("routine_id"), 80);
  const { routine, cls } = await routineFor(user, classId, routineId);
  if (routine.status !== "published") failure(classId, "Publish the routine before notifying the class.", routineId);
  const audience = routineAudience(routine.visibility);
  const title = `Class routine: ${routine.title}`;
  const body = `${cls.name} · ${routine.subtitle || "Routine"}${routine.body ? ` · ${routine.body.slice(0, 140)}` : ""}`;
  let recipients: string[] = [];
  if (audience === "class") {
    recipients = (await all<{ id: string }>(
      `SELECT user_id AS id FROM enrollments WHERE class_id = ? AND status = 'enrolled'
       UNION SELECT pl.parent_id AS id FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       WHERE e.class_id = ? AND e.role = 'student'`, classId, classId
    )).map((row) => row.id);
  } else if (audience === "families") {
    recipients = await familyRecipients(classId);
  } else {
    recipients = await staffRecipients(cls);
  }
  const targets = [...new Set(recipients)].filter((id) => id !== user.id);
  if (!targets.length) failure(classId, "No recipients are available for this audience yet.", routineId);
  if (audience === "class") {
    await notifyClass(classId, {
      category: "classroom", title, body,
      link: `/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}`,
      priority: "normal",
    }, user.id);
  } else {
    await notify(targets, {
      category: "classroom", title, body,
      link: `/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}`,
      priority: "normal",
    });
  }
  await logAudit(user.id, user.school_id, "classroom_routine.notify", routine.id, {
    classId, audience, recipients: targets.length,
  });
  revalidatePath(`/classroom/${classId}/routines`);
  redirect(`/classroom/${encodeURIComponent(classId)}/routines?routine=${encodeURIComponent(routine.id)}&notified=${targets.length}`);
}
