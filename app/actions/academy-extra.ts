"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, one } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";

type Course = { id: string; school_id: string; owner_id: string; title: string; published: number };
type Lesson = { id: string; course_id: string; position: number; title: string; content: string; points: number };

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

async function ownedCourse(user: SessionUser, courseId: string): Promise<Course> {
  const course = await one<Course>(
    "SELECT id, school_id, owner_id, title, published FROM courses WHERE id = ?",
    courseId
  );
  if (!course || !user.school_id || course.school_id !== user.school_id) {
    throw new Error("Course not found in your school.");
  }
  if (course.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the course owner or a school administrator can change this course.");
  }
  return course;
}

async function courseLesson(user: SessionUser, lessonId: string): Promise<{ course: Course; lesson: Lesson }> {
  const lesson = await one<Lesson>(
    "SELECT id, course_id, position, title, content, points FROM lessons WHERE id = ?",
    lessonId
  );
  if (!lesson) throw new Error("Lesson not found.");
  const course = await ownedCourse(user, lesson.course_id);
  return { course, lesson };
}

export async function updateCourseAction(formData: FormData) {
  const user = await requireUser();
  const courseId = clean(formData.get("course_id"), 100);
  const course = await ownedCourse(user, courseId);
  const title = clean(formData.get("title"), 180);
  if (!title) redirect(`/academy/${courseId}?error=Course+title+is+required`);
  const description = clean(formData.get("description"), 1200) || null;
  const subject = clean(formData.get("subject"), 100) || null;
  const level = clean(formData.get("level"), 60) || "High school";
  const published = String(formData.get("published") || "") === "0" ? 0 : 1;
  await db.prepare(
    "UPDATE courses SET title = ?, description = ?, subject = ?, level = ?, published = ? WHERE id = ? AND school_id = ?"
  ).run(title, description, subject, level, published, course.id, course.school_id);
  await logAudit(user.id, user.school_id, "course.update", course.id, {
    previousTitle: course.title,
    title,
    published,
  });
  revalidatePath("/academy");
  revalidatePath(`/academy/${course.id}`);
  redirect(`/academy/${course.id}?saved=course`);
}

export async function updateLessonAction(formData: FormData) {
  const user = await requireUser();
  const lessonId = clean(formData.get("lesson_id"), 100);
  const { course, lesson } = await courseLesson(user, lessonId);
  const title = clean(formData.get("title"), 180);
  const content = clean(formData.get("content"), 20000);
  if (!title || !content) redirect(`/academy/${course.id}?lesson=${lesson.id}&error=Lesson+title+and+content+are+required`);
  const points = Math.max(1, Math.min(1000, Number(formData.get("points") || 10)));
  await db.prepare("UPDATE lessons SET title = ?, content = ?, points = ? WHERE id = ?")
    .run(title, content, points, lesson.id);
  await logAudit(user.id, user.school_id, "lesson.update", course.id, {
    lessonId: lesson.id,
    previousTitle: lesson.title,
    title,
    points,
  });
  revalidatePath(`/academy/${course.id}`);
  redirect(`/academy/${course.id}?lesson=${lesson.id}&saved=lesson`);
}

export async function moveLessonAction(formData: FormData) {
  const user = await requireUser();
  const lessonId = clean(formData.get("lesson_id"), 100);
  const direction = String(formData.get("direction") || "");
  if (!["up", "down"].includes(direction)) throw new Error("Choose a valid move direction.");
  const { course, lesson } = await courseLesson(user, lessonId);
  const lessons = await all<Lesson>(
    "SELECT id, course_id, position, title, content, points FROM lessons WHERE course_id = ? ORDER BY position, created_at",
    course.id
  );
  const index = lessons.findIndex((row) => row.id === lesson.id);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || targetIndex < 0 || targetIndex >= lessons.length) {
    redirect(`/academy/${course.id}?lesson=${lesson.id}&error=That+lesson+cannot+move+further`);
  }
  const other = lessons[targetIndex];
  await db.prepare("UPDATE lessons SET position = ? WHERE id = ?").run(other.position, lesson.id);
  await db.prepare("UPDATE lessons SET position = ? WHERE id = ?").run(lesson.position, other.id);
  await logAudit(user.id, user.school_id, "lesson.reorder", course.id, {
    lessonId: lesson.id,
    direction,
    position: targetIndex + 1,
  });
  revalidatePath(`/academy/${course.id}`);
  redirect(`/academy/${course.id}?lesson=${lesson.id}&saved=reordered`);
}

export async function deleteLessonAction(formData: FormData) {
  const user = await requireUser();
  const lessonId = clean(formData.get("lesson_id"), 100);
  const { course, lesson } = await courseLesson(user, lessonId);
  await db.prepare("DELETE FROM lesson_progress WHERE lesson_id = ?").run(lesson.id);
  await db.prepare("DELETE FROM lessons WHERE id = ?").run(lesson.id);
  await logAudit(user.id, user.school_id, "lesson.delete", course.id, {
    lessonId: lesson.id,
    title: lesson.title,
  });
  revalidatePath(`/academy/${course.id}`);
  redirect(`/academy/${course.id}?saved=lesson-deleted`);
}
