"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, logAudit, requireUser } from "@/lib/auth";
import { notify, notifyClass, notifySchool } from "@/lib/notify";
import { canReadDoc, type DocRow } from "@/components/productivity/access";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function requireSchool(user: { school_id: string | null }): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  return user.school_id;
}

export async function duplicateDocAction(formData: FormData) {
  const user = await requireUser();
  const docId = clean(formData.get("doc_id"), 80);
  const doc = await one<DocRow>(`SELECT d.*, u.name AS owner_name FROM docs d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`, docId);
  if (!doc || !(await canReadDoc(user, doc))) throw new Error("You do not have access to this document.");
  const schoolId = requireSchool(user);
  const id = uid("doc_");
  const stamp = now();
  const title = `${doc.title} (copy)`.slice(0, 180);
  await db.prepare(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, schoolId, user.id, title, doc.content, "private", null, stamp, stamp);
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), id, title, doc.content, user.id, stamp);
  await logAudit(user.id, user.school_id, "doc.duplicate", id, { source: doc.id, title });
  revalidatePath("/docs");
  redirect(`/docs/${id}?saved=duplicate`);
}

export async function notifyDocAction(formData: FormData) {
  const user = await requireUser();
  const docId = clean(formData.get("doc_id"), 80);
  const doc = await one<{ id: string; owner_id: string; school_id: string; title: string; visibility: string; class_id: string | null }>(
    "SELECT id, owner_id, school_id, title, visibility, class_id FROM docs WHERE id = ?", docId
  );
  if (!doc) throw new Error("Document not found.");
  requireSchool(user);
  if (user.school_id !== doc.school_id || (doc.owner_id !== user.id && !isSchoolAdmin(user))) {
    throw new Error("Only the owner or a school administrator can notify this document.");
  }
  const shared = await all<{ user_id: string }>(
    `SELECT (meta::jsonb ->> 'user_id') AS user_id FROM records
     WHERE app = 'doc_share' AND school_id = ? AND status = 'active' AND (meta::jsonb ->> 'doc_id') = ?`,
    doc.school_id, doc.id
  );
  const recipients = new Set(shared.map((row) => row.user_id).filter(Boolean));
  if (doc.visibility === "class" && doc.class_id) {
    const classUsers = await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e WHERE e.class_id = ? AND e.status = 'enrolled'
       UNION SELECT pl.parent_id AS id FROM enrollments e
         JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       WHERE e.class_id = ? AND e.role = 'student'`,
      doc.class_id, doc.class_id
    );
    for (const row of classUsers) recipients.add(row.id);
  }
  const message = { category: "docs", title: `Document updated: ${doc.title}`, body: "Open the document to read the latest version.", link: `/docs/${doc.id}` };
  let sent = 0;
  if (recipients.size) {
    sent += (await notify([...recipients], message)).length;
  } else if (doc.visibility === "school") {
    sent += (await notifySchool(doc.school_id, message, user.id)).length;
  }
  if (!sent) throw new Error("Share the document with a person or a class before sending a notification.");
  await logAudit(user.id, user.school_id, "doc.notify", doc.id, { recipients: sent });
  revalidatePath(`/docs/${doc.id}`);
  redirect(`/docs/${doc.id}?saved=notified`);
}

export async function updateDeckAccessAction(formData: FormData) {
  const user = await requireUser();
  const deckId = clean(formData.get("deck_id"), 80);
  const deck = await one<{ id: string; owner_id: string; school_id: string; title: string }>(
    "SELECT id, owner_id, school_id, title FROM decks WHERE id = ?", deckId
  );
  if (!deck) throw new Error("Presentation not found.");
  requireSchool(user);
  if (user.school_id !== deck.school_id || (deck.owner_id !== user.id && !isSchoolAdmin(user))) {
    throw new Error("Only the owner or a school administrator can change presentation access.");
  }
  const visibility = ["private", "class", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const classId = visibility === "class" ? clean(formData.get("class_id"), 80) || null : null;
  if (visibility === "class" && !classId) throw new Error("Choose a class for class access.");
  if (classId) {
    const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
    if (!cls || cls.school_id !== deck.school_id || !(await canAccessClass(user, classId))) {
      throw new Error("You cannot share this presentation with that class.");
    }
  }
  await db.prepare("UPDATE decks SET visibility = ?, class_id = ?, updated_at = ? WHERE id = ?")
    .run(visibility, classId, now(), deck.id);
  const wantsNotify = String(formData.get("notify") || "") === "on";
  if (wantsNotify && visibility === "private") throw new Error("Choose class or school access before notifying.");
  let notified = 0;
  if (wantsNotify) {
    const message = { category: "slides", title: `Presentation shared: ${deck.title}`, body: "Open the presentation to view the latest slides.", link: `/slides/${deck.id}` };
    if (visibility === "class" && classId) notified = (await notifyClass(classId, message, user.id)).length;
    else if (visibility === "school") notified = (await notifySchool(deck.school_id, message, user.id)).length;
  }
  await logAudit(user.id, user.school_id, "deck.share", deck.id, { visibility, classId, notified });
  revalidatePath(`/slides/${deck.id}`);
  revalidatePath("/slides");
  redirect(`/slides/${deck.id}?saved=access`);
}

export async function duplicateDeckAction(formData: FormData) {
  const user = await requireUser();
  const deckId = clean(formData.get("deck_id"), 80);
  const deck = await one<{
    id: string; owner_id: string; school_id: string; title: string; theme: string; visibility: string; class_id: string | null;
  }>("SELECT id, owner_id, school_id, title, theme, visibility, class_id FROM decks WHERE id = ?", deckId);
  if (!deck) throw new Error("Presentation not found.");
  const sameSchool = !!user.school_id && user.school_id === deck.school_id;
  const classAllowed = deck.visibility === "class" && deck.class_id ? await canAccessClass(user, deck.class_id) : false;
  const canRead = deck.owner_id === user.id || (sameSchool && (isSchoolAdmin(user) || deck.visibility === "school" || classAllowed));
  if (!canRead) throw new Error("You do not have access to this presentation.");
  const canCopyNotes = deck.owner_id === user.id || (sameSchool && isSchoolAdmin(user));
  const schoolId = requireSchool(user);
  const id = uid("deck_");
  const stamp = now();
  const title = `${deck.title} (copy)`.slice(0, 180);
  await db.prepare("INSERT INTO decks (id, school_id, owner_id, title, theme, visibility, class_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, schoolId, user.id, title, deck.theme, "private", null, stamp, stamp);
  const slides = await all<{ title: string; body: string; notes: string; layout: string; bg: string | null }>(
    "SELECT title, body, notes, layout, bg FROM slides WHERE deck_id = ? ORDER BY position", deck.id
  );
  for (const [index, slide] of slides.entries()) {
    await db.prepare("INSERT INTO slides (id, deck_id, position, title, body, notes, layout, bg, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(uid("sl_"), id, index + 1, slide.title, slide.body, canCopyNotes ? slide.notes : "", slide.layout, slide.bg, stamp);
  }
  await logAudit(user.id, user.school_id, "deck.duplicate", id, { source: deck.id, slides: slides.length });
  revalidatePath("/slides");
  redirect(`/slides/${id}`);
}
