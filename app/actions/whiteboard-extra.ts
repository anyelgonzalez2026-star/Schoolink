"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

async function ownedBoard(userId: string, schoolId: string | null, boardId: string) {
  if (!schoolId) throw new Error("A school membership is required.");
  const board = await one<{ id: string; school_id: string; owner_id: string; title: string }>(
    "SELECT id, school_id, owner_id, title FROM records WHERE id = ? AND app = 'whiteboard' AND status = 'active'",
    boardId
  );
  if (!board || board.school_id !== schoolId) throw new Error("Board not found in your school.");
  if (board.owner_id !== userId) throw new Error("Only the board owner can change sharing.");
  return board;
}

/** Share a board read-only with an active school member. */
export async function shareWhiteboardAction(formData: FormData) {
  const user = await requireUser();
  const boardId = clean(formData.get("board_id"), 100);
  const targetId = clean(formData.get("user_id"), 100);
  const board = await ownedBoard(user.id, user.school_id, boardId);
  if (!targetId || targetId === user.id) throw new Error("Choose another school member.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    targetId, board.school_id
  );
  if (!target) throw new Error("That member is not active in your school.");
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'whiteboard_share' AND school_id = ? AND status = 'active'
       AND title = ? AND (meta::jsonb ->> 'user_id') = ?`,
    board.school_id, board.id, target.id
  );
  if (!existing) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("bshare_"), board.school_id, "whiteboard_share", user.id, board.id, target.name, null,
      "active", "private", JSON.stringify({ board_id: board.id, user_id: target.id, shared_by: user.name, permission: "view" }), now(), now()
    );
    await notify([target.id], {
      category: "docs",
      title: `Whiteboard shared: ${board.title}`,
      body: `${user.name} shared a read-only board with you.`,
      link: `/whiteboard/view/${board.id}`,
    });
    await logAudit(user.id, user.school_id, "whiteboard.share", board.id, { target: target.id });
  }
  revalidatePath("/whiteboard");
  redirect(`/whiteboard?board=${board.id}&shared=1`);
}

/** Revoke one board share. */
export async function revokeWhiteboardShareAction(formData: FormData) {
  const user = await requireUser();
  const shareId = clean(formData.get("share_id"), 100);
  const share = await one<{ id: string; school_id: string; owner_id: string; title: string }>(
    "SELECT id, school_id, owner_id, title FROM records WHERE id = ? AND app = 'whiteboard_share'",
    shareId
  );
  if (!share || !user.school_id || share.school_id !== user.school_id) throw new Error("Share not found in your school.");
  if (share.owner_id !== user.id) throw new Error("Only the board owner can revoke this share.");
  await db.prepare("UPDATE records SET status = 'revoked', updated_at = ? WHERE id = ?").run(now(), share.id);
  await logAudit(user.id, user.school_id, "whiteboard.share.revoke", share.title, { share: share.id });
  revalidatePath("/whiteboard");
  redirect(`/whiteboard?board=${share.title}&revoked=1`);
}
