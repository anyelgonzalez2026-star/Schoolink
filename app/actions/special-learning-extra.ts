"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";

const STAFF_ROLES = ["teacher", "assistant", "counselor", "admin", "principal"];

type SupportNote = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  meta: string | null;
};

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

async function editableNote(user: SessionUser, noteId: string): Promise<SupportNote> {
  if (!STAFF_ROLES.includes(user.role) || !user.school_id) {
    throw new Error("Only authorized school staff can change support notes.");
  }
  const note = await one<SupportNote>(
    `SELECT id, school_id, owner_id, title, subtitle, body, status, meta
     FROM records WHERE id = ? AND app = 'special' AND school_id = ?`,
    noteId, user.school_id
  );
  if (!note) throw new Error("Support note not found in your school.");
  if (note.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the note owner or a school administrator can change this note.");
  }
  return note;
}

export async function updateSupportNoteAction(formData: FormData) {
  const user = await requireUser();
  const noteId = clean(formData.get("note_id"), 100);
  const note = await editableNote(user, noteId);
  const category = clean(formData.get("category"), 60) || "General";
  const detail = clean(formData.get("detail"), 4000);
  if (!detail) redirect("/special-learning?error=Describe+the+support+that+is+needed");
  let meta: Record<string, unknown> = {};
  try { meta = JSON.parse(note.meta || "{}") as Record<string, unknown>; } catch {}
  meta.category = category;
  meta.staff_only = true;
  await db.prepare(
    "UPDATE records SET subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?"
  ).run(category, detail, JSON.stringify(meta), now(), note.id, note.school_id);
  await logAudit(user.id, user.school_id, "special.note.update", note.id, {
    previousCategory: note.subtitle,
    category,
  });
  revalidatePath("/special-learning");
  redirect("/special-learning?saved=updated");
}

export async function setSupportNoteStatusAction(formData: FormData) {
  const user = await requireUser();
  const noteId = clean(formData.get("note_id"), 100);
  const status = String(formData.get("status") || "") === "archived" ? "archived" : "active";
  const note = await editableNote(user, noteId);
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(status, now(), note.id, note.school_id);
  await logAudit(user.id, user.school_id, status === "archived" ? "special.note.archive" : "special.note.restore", note.id, {
    previousStatus: note.status,
    status,
  });
  revalidatePath("/special-learning");
  redirect(status === "archived" ? "/special-learning?saved=archived" : "/special-learning?saved=restored");
}
