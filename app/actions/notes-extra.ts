"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type NoteRow = {
  id: string; school_id: string; owner_id: string; title: string; body: string | null;
  meta: string | null; status: string;
};

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

async function ownedNote(userId: string, schoolId: string | null, noteId: string): Promise<NoteRow> {
  if (!schoolId) throw new Error("A school membership is required.");
  const note = await one<NoteRow>(
    "SELECT id, school_id, owner_id, title, body, meta, status FROM records WHERE id = ? AND app = 'notes' AND status = 'active'",
    noteId
  );
  if (!note || note.school_id !== schoolId) throw new Error("Note not found in your school.");
  if (note.owner_id !== userId) throw new Error("Only the note owner can change this note.");
  return note;
}

/** Save the owner's note and keep the previous version as a private snapshot. */
export async function saveNoteWithRevisionAction(formData: FormData) {
  const user = await requireUser();
  const noteId = clean(formData.get("note_id"), 100);
  const note = await ownedNote(user.id, user.school_id, noteId);
  let meta: { pinned?: boolean; color?: string } = {};
  try { meta = JSON.parse(note.meta || "{}") as typeof meta; } catch {}
  const title = clean(formData.get("title"), 160) || "Untitled note";
  const body = String(formData.get("body") || "").slice(0, 40000);
  const color = clean(formData.get("color"), 20) || "#ffffff";
  const pinned = formData.get("pinned") ? true : false;
  if (note.title !== title || (note.body || "") !== body) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("nrev_"), note.school_id, "note_revision", user.id, note.id, note.title, note.body || "",
      "snapshot", "private", JSON.stringify({ note_id: note.id, saved_title: note.title, saved_at: now() }), now(), now()
    );
  }
  await db.prepare("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(title, body, JSON.stringify({ ...meta, pinned, color }), now(), note.id);
  await logAudit(user.id, user.school_id, "note.update", note.id, { title, revision: note.title !== title || (note.body || "") !== body });
  revalidatePath("/notes");
  redirect(`/notes?note=${note.id}&saved=1`);
}

/** Share one note read-only with an active member of the same school. */
export async function shareNoteAction(formData: FormData) {
  const user = await requireUser();
  const noteId = clean(formData.get("note_id"), 100);
  const targetId = clean(formData.get("user_id"), 100);
  const note = await ownedNote(user.id, user.school_id, noteId);
  if (!targetId || targetId === user.id) throw new Error("Choose another school member.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    targetId, note.school_id
  );
  if (!target) throw new Error("That member is not active in your school.");
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'note_share' AND school_id = ? AND status = 'active'
       AND title = ? AND (meta::jsonb ->> 'user_id') = ?`,
    note.school_id, note.id, target.id
  );
  if (!existing) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("nshare_"), note.school_id, "note_share", user.id, note.id, target.name, null,
      "active", "private", JSON.stringify({ note_id: note.id, user_id: target.id, shared_by: user.name, permission: "view" }), now(), now()
    );
    await notify([target.id], {
      category: "docs",
      title: `Note shared: ${note.title}`,
      body: `${user.name} shared a read-only note with you.`,
      link: `/notes?note=${note.id}`,
    });
    await logAudit(user.id, user.school_id, "note.share", note.id, { target: target.id });
  }
  revalidatePath("/notes");
  redirect(`/notes?note=${note.id}&shared=1`);
}

/** Revoke one previously created note share. */
export async function revokeNoteShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = clean(formData.get("share_id"), 100);
  const share = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string }>(
    "SELECT id, school_id, owner_id, title, status FROM records WHERE id = ? AND app = 'note_share'",
    shareId
  );
  if (!share || !user.school_id || share.school_id !== user.school_id) throw new Error("Share not found in your school.");
  if (share.owner_id !== user.id) throw new Error("Only the person who shared this note can revoke it.");
  await db.prepare("UPDATE records SET status = 'revoked', updated_at = ? WHERE id = ?").run(now(), share.id);
  await logAudit(user.id, user.school_id, "note.share.revoke", share.title, { share: share.id });
  revalidatePath("/notes");
  redirect(`/notes?note=${share.title}&revoked=1`);
}

/** Delete a note and all of its private share and revision rows. */
export async function deleteNoteWithSharesAction(formData: FormData) {
  const user = await requireUser();
  const noteId = clean(formData.get("note_id"), 100);
  const note = await ownedNote(user.id, user.school_id, noteId);
  await db.prepare("DELETE FROM records WHERE app IN ('note_share','note_revision') AND title = ?").run(note.id);
  await db.prepare("DELETE FROM records WHERE id = ? AND app = 'notes'").run(note.id);
  await logAudit(user.id, user.school_id, "note.delete", note.id, { title: note.title });
  revalidatePath("/notes");
  redirect("/notes?deleted=1");
}

/** Remove a private snapshot from the owner's history. */
export async function deleteNoteRevisionAction(formData: FormData) {
  const user = await requireUser();
  const revisionId = clean(formData.get("revision_id"), 100);
  const revision = await one<{ id: string; school_id: string; owner_id: string; title: string }>(
    "SELECT id, school_id, owner_id, title FROM records WHERE id = ? AND app = 'note_revision'",
    revisionId
  );
  if (!revision || !user.school_id || revision.school_id !== user.school_id || revision.owner_id !== user.id) {
    throw new Error("Revision not found.");
  }
  await db.prepare("DELETE FROM records WHERE id = ?").run(revision.id);
  revalidatePath("/notes");
  redirect(`/notes?note=${revision.title}&revision=deleted`);
}
