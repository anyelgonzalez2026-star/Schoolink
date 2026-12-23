"use server";

import { redirect } from "next/navigation";
import { db, all } from "@/lib/db";
import { requireUser, logAudit, createSession, sessionReference } from "@/lib/auth";
import { signInWithPassword, adminSetPassword } from "@/lib/supabase-auth";

export async function updateProfileAction(formData: FormData) {
  const user = await requireUser();
  const name = String(formData.get("name") || "").trim();
  if (!name) redirect("/settings?error=Name+is+required");
  await db.prepare(
    "UPDATE users SET name = ?, phone = ?, grade_level = ?, subjects = ?, grades_taught = ?, bio = ?, locale = ? WHERE id = ?"
  ).run(
    name,
    String(formData.get("phone") || "") || null,
    String(formData.get("grade_level") || "") || null,
    String(formData.get("subjects") || "") || null,
    String(formData.get("grades_taught") || "") || null,
    String(formData.get("bio") || "") || null,
    String(formData.get("locale") || "en"),
    user.id
  );
  await logAudit(user.id, user.school_id, "profile.update", user.id, {});
  redirect("/settings?saved=profile");
}

export async function updateAppearanceAction(formData: FormData) {
  const user = await requireUser();
  const theme = String(formData.get("theme") || "light") === "dark" ? "dark" : "light";
  const textSize = Math.min(140, Math.max(90, Number(formData.get("text_size") || 100)));
  const reduced = formData.get("reduced_motion") ? 1 : 0;
  await db.prepare("UPDATE users SET theme = ?, text_size = ?, reduced_motion = ? WHERE id = ?").run(theme, textSize, reduced, user.id);
  redirect("/settings?saved=appearance");
}

export async function changePasswordAction(formData: FormData) {
  const user = await requireUser();
  const current = String(formData.get("current") || "");
  const next = String(formData.get("next") || "");
  const confirm = String(formData.get("confirm") || "");
  if (next.length < 8) redirect("/settings?error=New+password+must+have+at+least+8+characters");
  if (next !== confirm) redirect("/settings?error=New+passwords+do+not+match");
  if (!user.auth_user_id) redirect("/settings?error=This+account+has+no+Supabase+Auth+identity");

  // Verify the current password through Supabase Auth, then update it there.
  const verified = await signInWithPassword(user.email, current);
  if (verified.error || !verified.data?.user) redirect("/settings?error=Current+password+is+incorrect");

  const updated = await adminSetPassword(user.auth_user_id, next);
  if (updated.error) redirect(`/settings?error=${encodeURIComponent(updated.error)}`);

  await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  await createSession(user.id);
  await logAudit(user.id, user.school_id, "account.password.change", user.id, { provider: "supabase" });
  redirect("/settings?saved=password");
}

export async function revokeSessionAction(formData: FormData) {
  const user = await requireUser();
  const ref = String(formData.get("ref") || "");
  if (!ref) redirect("/settings?error=Session+not+found");
  const rows = await all<{ token: string }>("SELECT token FROM sessions WHERE user_id = ?", user.id);
  const match = rows.find((row) => sessionReference(row.token) === ref);
  if (!match) redirect("/settings?error=Session+not+found");
  await db.prepare("DELETE FROM sessions WHERE token = ? AND user_id = ?").run(match.token, user.id);
  await logAudit(user.id, user.school_id, "session.revoke", user.id, {});
  redirect("/settings?saved=sessions");
}

export async function revokeOtherSessionsAction() {
  const user = await requireUser();
  const { cookies } = await import("next/headers");
  const jar = await cookies();
  const token = jar.get("schoolink_session")?.value || "";
  await db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").run(user.id, token);
  redirect("/settings?saved=sessions");
}

export async function requestDataExportAction() {
  const user = await requireUser();
  await logAudit(user.id, user.school_id, "data.export.request", user.id, {});
  redirect("/api/export");
}
