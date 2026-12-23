"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type Item = {
  id: string; school_id: string; owner_id: string; title: string; status: string; content: string;
};

type ItemContent = { public?: boolean; body?: string };

function parseContent(raw: string | null): ItemContent {
  try { return JSON.parse(raw || "{}") as ItemContent; } catch { return {}; }
}

function canSeeItem(user: SessionUser & { school_id: string }, item: Item): boolean {
  const content = parseContent(item.content);
  return item.owner_id === user.id || item.school_id === user.school_id || (item.status === "approved" && content.public === true);
}

async function visibleApprovedItem(user: SessionUser, itemId: string): Promise<Item | null> {
  const item = await one<Item>("SELECT id, school_id, owner_id, title, status, content FROM marketplace_items WHERE id = ?", itemId);
  if (!item || item.status !== "approved" || !user.school_id) return null;
  return canSeeItem(user as SessionUser & { school_id: string }, item) ? item : null;
}

/** Approve or reject with a review note. This supplements the older decision action. */
export async function reviewMarketplaceItemAction(formData: FormData) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator can review marketplace resources.");
  const itemId = String(formData.get("item_id") || "");
  const decision = String(formData.get("decision") || "");
  const note = String(formData.get("note") || "").trim().slice(0, 1200);
  if (!["approved", "rejected"].includes(decision)) throw new Error("Choose approve or reject.");
  const item = await one<Item>("SELECT id, school_id, owner_id, title, status, content FROM marketplace_items WHERE id = ?", itemId);
  if (!item || item.school_id !== user.school_id) throw new Error("Resource not found in your school.");
  await db.prepare("UPDATE marketplace_items SET status = ? WHERE id = ? AND school_id = ?").run(decision, itemId, user.school_id);
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(uid("mreview_"), user.school_id, "marketplace_moderation", user.id, itemId, decision, note || null, decision, "school", JSON.stringify({ itemTitle: item.title }), now(), now());
  await notify([item.owner_id], {
    category: "marketplace",
    title: decision === "approved" ? "Resource approved" : "Resource needs changes",
    body: `“${item.title}” was ${decision}${note ? `: ${note.slice(0, 180)}` : "."}`,
    link: `/marketplace?item=${item.id}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, `marketplace.${decision}`, item.id, { title: item.title, note });
  revalidatePath("/marketplace");
  redirect(`/marketplace?item=${item.id}&reviewed=${decision}`);
}

export async function toggleFavoriteMarketplaceItem(formData: FormData) {
  const user = await requireUser();
  const item = await visibleApprovedItem(user, String(formData.get("item_id") || ""));
  if (!item || !user.school_id) redirect("/marketplace?error=This+resource+is+not+available");
  const existing = await one<{ id: string; status: string }>(
    "SELECT id, status FROM records WHERE app = 'marketplace_favorite' AND owner_id = ? AND title = ?",
    user.id, item.id
  );
  if (existing) {
    await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?")
      .run(existing.status === "active" ? "removed" : "active", now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("mfav_"), user.school_id, "marketplace_favorite", user.id, item.id, item.title, null, "active", "private", "{}", now(), now());
  }
  await logAudit(user.id, user.school_id, "marketplace.favorite.toggle", item.id, { title: item.title });
  revalidatePath("/marketplace");
  redirect(`/marketplace?item=${item.id}`);
}

/** One review per user per resource, with a 1-5 star rating. */
export async function rateMarketplaceItemAction(formData: FormData) {
  const user = await requireUser();
  const item = await visibleApprovedItem(user, String(formData.get("item_id") || ""));
  if (!item || !user.school_id) redirect("/marketplace?error=This+resource+is+not+available");
  if (item.owner_id === user.id) redirect("/marketplace?error=You+cannot+review+your+own+resource");
  const rating = Math.max(1, Math.min(5, Math.round(Number(formData.get("rating") || 0))));
  const body = String(formData.get("review") || "").trim().slice(0, 1500);
  if (!rating) redirect(`/marketplace?item=${item.id}&error=Choose+a+rating`);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'marketplace_rating' AND owner_id = ? AND title = ?",
    user.id, item.id
  );
  const meta = JSON.stringify({ item_id: item.id, rating });
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, meta = ?, status = 'active', updated_at = ? WHERE id = ?")
      .run(body || null, meta, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("mrate_"), user.school_id, "marketplace_rating", user.id, item.id, item.title, body || null, "active", "school", meta, now(), now());
  }
  await notify([item.owner_id], {
    category: "marketplace",
    title: "New resource review",
    body: `${user.name} rated “${item.title}” ${rating}/5.`,
    link: `/marketplace?item=${item.id}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "marketplace.rating.save", item.id, { rating });
  revalidatePath("/marketplace");
  redirect(`/marketplace?item=${item.id}&rated=1`);
}

export async function reportMarketplaceItemAction(formData: FormData) {
  const user = await requireUser();
  const item = await visibleApprovedItem(user, String(formData.get("item_id") || ""));
  if (!item || !user.school_id) redirect("/marketplace?error=This+resource+is+not+available");
  const reason = String(formData.get("reason") || "").trim().slice(0, 1200);
  if (!reason) redirect(`/marketplace?item=${item.id}&error=Describe+the+problem+before+reporting`);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'marketplace_report' AND owner_id = ? AND title = ? AND status = 'open'",
    user.id, item.id
  );
  if (existing) redirect(`/marketplace?item=${item.id}&error=You+already+reported+this+resource`);
  const id = uid("mreport_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "marketplace_report", user.id, item.id, item.title, reason, "open", "school", JSON.stringify({ itemTitle: item.title }), now(), now());
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'",
    item.school_id
  );
  await notify(admins.map((admin) => admin.id), {
    category: "marketplace",
    title: "Marketplace resource reported",
    body: `${user.name} reported “${item.title}”.`,
    link: `/marketplace?item=${item.id}`,
    priority: "high",
  });
  await logAudit(user.id, user.school_id, "marketplace.report", item.id, { reportId: id });
  revalidatePath("/marketplace");
  redirect(`/marketplace?item=${item.id}&reported=1`);
}

export async function archiveMarketplaceItemAction(formData: FormData) {
  const user = await requireUser();
  const item = await one<Item>("SELECT id, school_id, owner_id, title, status, content FROM marketplace_items WHERE id = ?", String(formData.get("item_id") || ""));
  if (!item || !user.school_id || item.school_id !== user.school_id) throw new Error("Resource not found in your school.");
  if (item.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can archive this resource.");
  await db.prepare("UPDATE marketplace_items SET status = 'archived' WHERE id = ? AND school_id = ?").run(item.id, item.school_id);
  await logAudit(user.id, user.school_id, "marketplace.archive", item.id, { title: item.title });
  revalidatePath("/marketplace");
  redirect("/marketplace?archived=1");
}
