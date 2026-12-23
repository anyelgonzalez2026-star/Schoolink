"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, now } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { canReadDoc, type DocRow } from "@/components/productivity/access";

type CommentRow = { id: string; owner_id: string; school_id: string | null; body: string | null; status: string; meta: string | null };

function text(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function parseMeta(value: string | null): Record<string, unknown> {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

async function loadDoc(docId: string): Promise<DocRow> {
  const doc = await one<DocRow>(
    "SELECT id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at FROM docs WHERE id = ?",
    docId
  );
  if (!doc) throw new Error("Document not found.");
  return doc;
}

function canManage(user: SessionUser, doc: DocRow): boolean {
  return doc.owner_id === user.id || (!!user.school_id && doc.school_id === user.school_id && isSchoolAdmin(user));
}

async function requireManager(docId: string) {
  const user = await requireUser();
  const doc = await loadDoc(docId);
  if (!user.school_id || doc.school_id !== user.school_id) throw new Error("You do not have access to this school.");
  if (!canManage(user, doc)) throw new Error("Only the document owner or a school administrator can do this.");
  return { user, doc };
}

async function loadComment(commentId: string, docId: string): Promise<CommentRow> {
  const row = await one<CommentRow>(
    "SELECT id, owner_id, school_id, body, status, meta FROM records WHERE id = ? AND app = 'doc_comment'",
    commentId
  );
  if (!row) throw new Error("Comment not found.");
  const meta = parseMeta(row.meta);
  if (meta.doc_id !== docId) throw new Error("Comment does not belong to this document.");
  return row;
}

export async function editDocCommentAction(formData: FormData) {
  const user = await requireUser();
  const docId = text(formData.get("doc_id"), 90);
  const commentId = text(formData.get("comment_id"), 90);
  const body = text(formData.get("body"), 2000);
  if (!body) redirect(`/docs/${docId}?error=Write+a+comment#comments`);
  const doc = await loadDoc(docId);
  if (!user.school_id || doc.school_id !== user.school_id) throw new Error("You do not have access to this school.");
  if (!await canReadDoc(user, doc)) throw new Error("You cannot comment on this document.");
  const comment = await loadComment(commentId, docId);
  if (comment.school_id !== doc.school_id) throw new Error("Comment does not belong to this school.");
  if (comment.owner_id !== user.id) throw new Error("You can only edit your own comment.");
  const stamp = now();
  const meta = { ...parseMeta(comment.meta), edited_at: stamp };
  await db.prepare("UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(body, JSON.stringify(meta), stamp, comment.id);
  await logAudit(user.id, user.school_id, "doc.comment.edit", comment.id, { doc_id: docId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=comment-edited#comments`);
}

export async function pinDocCommentAction(formData: FormData) {
  const docId = text(formData.get("doc_id"), 90);
  const commentId = text(formData.get("comment_id"), 90);
  const { user, doc } = await requireManager(docId);
  const comment = await loadComment(commentId, docId);
  if (comment.school_id !== doc.school_id) throw new Error("Comment does not belong to this school.");
  const meta = parseMeta(comment.meta);
  const next = !meta.pinned;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...meta, pinned: next }), now(), comment.id);
  await logAudit(user.id, user.school_id, next ? "doc.comment.pin" : "doc.comment.unpin", comment.id, { doc_id: docId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=comment-organized#comments`);
}

export async function reviewDocCommentAction(formData: FormData) {
  const docId = text(formData.get("doc_id"), 90);
  const commentId = text(formData.get("comment_id"), 90);
  const note = text(formData.get("review_note"), 800);
  if (!note) redirect(`/docs/${docId}?error=Write+a+review+note#comments`);
  const { user, doc } = await requireManager(docId);
  const comment = await loadComment(commentId, docId);
  if (comment.school_id !== doc.school_id) throw new Error("Comment does not belong to this school.");
  const stamp = now();
  const meta = { ...parseMeta(comment.meta), review_note: note, reviewed_by: user.id, reviewed_at: stamp };
  await db.prepare("UPDATE records SET status = 'reviewed', meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), stamp, comment.id);
  await logAudit(user.id, user.school_id, "doc.comment.review", comment.id, { doc_id: docId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=comment-reviewed#comments`);
}

export async function shareDocCommentAction(formData: FormData) {
  const docId = text(formData.get("doc_id"), 90);
  const commentId = text(formData.get("comment_id"), 90);
  const targetId = text(formData.get("target_user_id"), 90);
  const { user, doc } = await requireManager(docId);
  const comment = await loadComment(commentId, docId);
  if (comment.school_id !== doc.school_id) throw new Error("Comment does not belong to this school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    targetId, doc.school_id
  );
  if (!target) redirect(`/docs/${docId}?error=Choose+an+active+staff+member#comments`);
  const meta = parseMeta(comment.meta);
  const sharedWith = [...new Set([...(Array.isArray(meta.shared_with) ? meta.shared_with as string[] : []), target.id])];
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...meta, shared_with: sharedWith, shared_at: now() }), now(), comment.id);
  await notify([target.id], {
    category: "docs",
    title: `Comment shared: ${doc.title}`,
    body: `${user.name} shared a review comment on ${doc.title}.`,
    link: `/docs/${docId}#comments`,
  });
  await logAudit(user.id, user.school_id, "doc.comment.share", comment.id, { doc_id: docId, target_id: target.id });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=comment-shared#comments`);
}

export async function updateDocSharePermissionAction(formData: FormData) {
  const docId = text(formData.get("doc_id"), 90);
  const shareId = text(formData.get("share_id"), 90);
  const permission = text(formData.get("permission"), 10) === "edit" ? "edit" : "view";
  const { user, doc } = await requireManager(docId);
  const share = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE id = ? AND app = 'doc_share' AND school_id = ? AND status = 'active'",
    shareId, doc.school_id
  );
  if (!share) throw new Error("Share not found.");
  const meta = parseMeta(share.meta);
  if (meta.doc_id !== docId) throw new Error("Share does not belong to this document.");
  const targetId = String(meta.user_id || "");
  const target = targetId ? await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'", targetId, doc.school_id
  ) : undefined;
  await db.prepare("UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(permission, JSON.stringify({ ...meta, permission }), now(), share.id);
  if (target) {
    await notify([target.id], {
      category: "docs",
      title: `Document access updated: ${doc.title}`,
      body: `${user.name} changed your access to ${permission}.`,
      link: `/docs/${docId}`,
    });
  }
  await logAudit(user.id, user.school_id, "doc.share.update", docId, { share_id: share.id, permission, target: targetId });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=share-updated`);
}

