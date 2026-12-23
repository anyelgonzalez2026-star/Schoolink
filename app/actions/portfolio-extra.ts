"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

export async function sharePortfolioItemAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const itemId = clean(formData.get("item_id"), 80);
  const staffId = clean(formData.get("staff_id"), 80);
  const item = await one<{ id: string; school_id: string; owner_id: string; title: string; visibility: string }>(
    "SELECT id, school_id, owner_id, title, visibility FROM records WHERE id = ? AND app = 'portfolio'",
    itemId
  );
  if (!item || item.school_id !== user.school_id || item.owner_id !== user.id) {
    throw new Error("You can only share your own portfolio item.");
  }
  if (staffId === user.id) throw new Error("Choose another staff member.");
  const staff = await one<{ id: string; name: string; role: string }>(
    `SELECT id, name, role FROM users WHERE id = ? AND school_id = ? AND status = 'active'
       AND role IN ('teacher','counselor','librarian','assistant','substitute','admin','principal','it_admin')`,
    staffId, user.school_id
  );
  if (!staff) throw new Error("Choose an active staff member in your school.");
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'portfolio_share' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'item_id') = ? AND (meta::jsonb ->> 'user_id') = ? LIMIT 1`,
    user.school_id, item.id, staff.id
  );
  if (!existing) {
    const meta = JSON.stringify({ item_id: item.id, user_id: staff.id, owner_id: user.id, staff_name: staff.name });
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("pshare_"), user.school_id, "portfolio_share", user.id, item.title, staff.name, null, "active", "private", meta, now(), now());
    await notify([staff.id], {
      category: "portfolio",
      title: `Portfolio item shared: ${item.title}`,
      body: `${user.name} shared a portfolio item with you.`,
      link: "/portfolio",
      priority: "normal",
    });
  }
  await logAudit(user.id, user.school_id, "portfolio.share", item.id, { staffId: staff.id, alreadyShared: !!existing });
  revalidatePath("/portfolio");
  redirect("/portfolio?shared=1");
}

export async function revokePortfolioShareAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const shareId = clean(formData.get("share_id"), 80);
  const share = await one<{ id: string; owner_id: string; meta: string }>(
    "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'portfolio_share' AND school_id = ?",
    shareId, user.school_id
  );
  if (!share || share.owner_id !== user.id) throw new Error("Portfolio share not found.");
  let meta: { item_id?: string; user_id?: string } = {};
  try { meta = JSON.parse(share.meta || "{}"); } catch {}
  await db.prepare("UPDATE records SET status = 'revoked', updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(now(), share.id, user.id);
  await logAudit(user.id, user.school_id, "portfolio.share.revoke", meta.item_id || share.id, { staffId: meta.user_id || "" });
  revalidatePath("/portfolio");
  redirect("/portfolio?revoked=1");
}
