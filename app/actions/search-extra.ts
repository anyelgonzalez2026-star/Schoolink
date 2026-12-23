"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import { parseSearchCategory } from "@/app/(app)/search/search-data";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function searchHref(q: string, category: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (category && category !== "all") params.set("category", category);
  for (const [key, value] of Object.entries(extra || {})) params.set(key, value);
  const query = params.toString();
  return query ? `/search?${query}` : "/search";
}

/** Save the current query and category as a private shortcut for this user. */
export async function saveSearchAction(formData: FormData) {
  const user = await requireUser();
  const q = clean(formData.get("q"), 120);
  const category = parseSearchCategory(clean(formData.get("category"), 30));
  const title = clean(formData.get("name"), 90) || `Search: ${q}`;
  if (q.length < 2) redirect(searchHref(q, category, { error: "Enter at least two characters before saving a search." }));
  if (!user.school_id) throw new Error("A school membership is required to save a search.");

  const duplicate = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'saved_search' AND owner_id = ? AND status = 'active' AND lower(title) = lower(?) LIMIT 1",
    user.id, title
  );
  if (duplicate) redirect(searchHref(q, category, { saved: "exists" }));

  const id = uid("saved_search_");
  const meta = JSON.stringify({ q, category });
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "saved_search", user.id, title, q, category, "active", "private", meta, stamp, stamp);
  await logAudit(user.id, user.school_id, "search.saved.create", id, { q, category, title });
  revalidatePath("/search");
  redirect(searchHref(q, category, { saved: "1" }));
}

/** Remove one of the signed-in user's own saved searches. */
export async function deleteSavedSearchAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("saved_search_id"), 120);
  const q = clean(formData.get("q"), 120);
  const category = parseSearchCategory(clean(formData.get("category"), 30));
  const row = await one<{ id: string; owner_id: string }>(
    "SELECT id, owner_id FROM records WHERE id = ? AND app = 'saved_search'",
    id
  );
  if (!row || row.owner_id !== user.id) throw new Error("Saved search not found.");
  await db.prepare("DELETE FROM records WHERE id = ? AND app = 'saved_search' AND owner_id = ?").run(id, user.id);
  await logAudit(user.id, user.school_id, "search.saved.delete", id, { q, category });
  revalidatePath("/search");
  redirect(searchHref(q, category, { saved: "deleted" }));
}
