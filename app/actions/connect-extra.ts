"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser } from "@/lib/auth";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

/** Change a conversation subject. Only its creator, the class teacher, or a school administrator may edit it. */
export async function updateThreadSubjectAction(formData: FormData) {
  const user = await requireUser();
  const threadId = clean(formData.get("thread_id"), 80);
  const subject = clean(formData.get("subject"), 160);
  if (!threadId || !subject) redirect("/connect?error=A+conversation+subject+is+required");
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can edit a conversation subject.");
  const thread = await one<{ id: string; school_id: string; subject: string; created_by: string | null; class_id: string | null }>(
    "SELECT id, school_id, subject, created_by, class_id FROM threads WHERE id = ?",
    threadId
  );
  if (!thread || thread.school_id !== user.school_id) throw new Error("Conversation not found in your school.");
  const cls = thread.class_id
    ? await one<{ teacher_id: string }>("SELECT teacher_id FROM classes WHERE id = ? AND school_id = ?", thread.class_id, user.school_id)
    : undefined;
  const allowed = thread.created_by === user.id || isSchoolAdmin(user) || cls?.teacher_id === user.id;
  if (!allowed) throw new Error("You cannot edit this conversation.");
  await db.prepare("UPDATE threads SET subject = ? WHERE id = ? AND school_id = ?").run(subject, thread.id, user.school_id);
  await logAudit(user.id, user.school_id, "connect.thread.subject", thread.id, { from: thread.subject, to: subject });
  revalidatePath("/connect");
  revalidatePath(`/connect/${thread.id}`);
  redirect(`/connect/${thread.id}?saved=subject`);
}
