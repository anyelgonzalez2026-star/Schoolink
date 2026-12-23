"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { one, run, uid, now } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";

/** Reset the current user's workspace appearance and widgets to the product defaults. */
export async function resetWorkspacePreferencesAction() {
  const user = await requireUser();
  if (!user.school_id || user.role === "district_admin") throw new Error("A school account is required.");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'workspace_pref' AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  if (existing) {
    await run("UPDATE records SET meta = ?, status = 'active', updated_at = ? WHERE id = ? AND owner_id = ?", "{}", now(), existing.id, user.id);
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid("pref_"), user.school_id, "workspace_pref", user.id, "Workspace preferences", "Default appearance", null, "active", "private", "{}", now(), now()
    );
  }
  await logAudit(user.id, user.school_id, "customize.preferences.reset", user.id, {});
  revalidatePath("/customize");
  redirect("/customize?tab=appearance&saved=preferences");
}
