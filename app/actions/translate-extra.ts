"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

const LANGS = ["en", "es", "fr"];

type TranslationRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
};

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function parseMeta(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function ownedTranslation(id: string, ownerId: string): Promise<TranslationRow> {
  const row = await one<TranslationRow>(
    "SELECT id, school_id, owner_id, title, body, status, visibility, meta FROM records WHERE id = ? AND app = 'translation_saved'",
    id
  );
  if (!row || row.owner_id !== ownerId) throw new Error("Saved translation not found for this owner.");
  return row;
}

/** Save one reviewed school phrase or message for later reuse. */
export async function saveTranslationAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const title = clean(formData.get("title"), 120) || "Saved school translation";
  const sourceText = clean(formData.get("source_text"), 4000);
  const translatedText = clean(formData.get("translated_text"), 4000);
  const sourceLanguage = LANGS.includes(clean(formData.get("source_language"), 5)) ? clean(formData.get("source_language"), 5) : "en";
  const targetLanguage = LANGS.includes(clean(formData.get("target_language"), 5)) ? clean(formData.get("target_language"), 5) : "es";
  const context = clean(formData.get("context"), 600);
  if (!sourceText || !translatedText) redirect("/translate?error=Enter+the+original+and+translated+text");
  if (sourceLanguage === targetLanguage) redirect("/translate?error=Choose+two+different+languages");
  const id = uid("translation_");
  const meta = JSON.stringify({
    source_language: sourceLanguage,
    target_language: targetLanguage,
    translated_text: translatedText,
    context,
    shared_with: [] as string[],
    created_by_name: user.name,
  });
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    user.school_id,
    "translation_saved",
    user.id,
    title,
    `${sourceLanguage.toUpperCase()} → ${targetLanguage.toUpperCase()}`,
    sourceText,
    "active",
    "private",
    meta,
    now(),
    now()
  );
  await logAudit(user.id, user.school_id, "translation.save.create", id, { title, sourceLanguage, targetLanguage });
  revalidatePath("/translate");
  redirect("/translate?saved=created");
}

/** Correct a saved translation without creating a duplicate row. */
export async function updateTranslationAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("translation_id"), 100);
  const row = await ownedTranslation(id, user.id);
  const title = clean(formData.get("title"), 120) || row.title;
  const sourceText = clean(formData.get("source_text"), 4000);
  const translatedText = clean(formData.get("translated_text"), 4000);
  const sourceLanguage = LANGS.includes(clean(formData.get("source_language"), 5)) ? clean(formData.get("source_language"), 5) : "en";
  const targetLanguage = LANGS.includes(clean(formData.get("target_language"), 5)) ? clean(formData.get("target_language"), 5) : "es";
  if (!sourceText || !translatedText) redirect("/translate?error=Enter+the+original+and+translated+text");
  if (sourceLanguage === targetLanguage) redirect("/translate?error=Choose+two+different+languages");
  const meta = parseMeta(row.meta);
  meta.source_language = sourceLanguage;
  meta.target_language = targetLanguage;
  meta.translated_text = translatedText;
  meta.context = clean(formData.get("context"), 600);
  meta.updated_by_name = user.name;
  await db.prepare(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND school_id = ?"
  ).run(
    title,
    `${sourceLanguage.toUpperCase()} → ${targetLanguage.toUpperCase()}`,
    sourceText,
    JSON.stringify(meta),
    now(),
    row.id,
    user.id,
    user.school_id
  );
  await logAudit(user.id, user.school_id, "translation.save.update", row.id, { title, sourceLanguage, targetLanguage });
  revalidatePath("/translate");
  redirect("/translate?saved=updated");
}

/** Share a saved phrase with one active member of the same school. */
export async function shareTranslationAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const id = clean(formData.get("translation_id"), 100);
  const email = clean(formData.get("email"), 160).toLowerCase();
  const row = await ownedTranslation(id, user.id);
  if (row.school_id !== user.school_id) throw new Error("Saved translation not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE lower(email) = ? AND school_id = ? AND status = 'active' AND id != ?",
    email,
    user.school_id,
    user.id
  );
  if (!target) throw new Error("No other active member with that email is in your school.");
  const meta = parseMeta(row.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  if (!shared.includes(target.id)) shared.push(target.id);
  meta.shared_with = shared;
  await db.prepare("UPDATE records SET meta = ?, visibility = 'school', updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(JSON.stringify(meta), now(), row.id, user.id);
  await notify([target.id], {
    category: "family",
    title: `Translation shared: ${row.title}`,
    body: `${user.name} shared a reviewed school translation with you.`,
    link: "/translate",
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "translation.save.share", row.id, { target: target.id });
  revalidatePath("/translate");
  redirect("/translate?saved=shared");
}

/** Archive or restore a saved translation; shared readers lose access while archived. */
export async function setTranslationArchivedAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("translation_id"), 100);
  const archive = clean(formData.get("archive"), 1) === "1";
  const row = await ownedTranslation(id, user.id);
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(archive ? "archived" : "active", now(), row.id, user.id);
  await logAudit(user.id, user.school_id, archive ? "translation.save.archive" : "translation.save.restore", row.id, {
    title: row.title,
  });
  revalidatePath("/translate");
  redirect(`/translate?saved=${archive ? "archived" : "restored"}`);
}
