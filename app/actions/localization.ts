"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { logAudit, requireUser } from "@/lib/auth";
import {
  CALENDAR_SYSTEMS, DATE_FORMATS, GRADE_SCALES, LOCALIZATION_LOCALES,
  NUMBER_FORMATS, isValidTimeZone, localizationFromMeta, metaFromLocalization,
} from "@/lib/localization";

function pick<T extends string>(value: FormDataEntryValue | null, allowed: readonly T[], fallback: T): T {
  const text = String(value || "");
  return (allowed as readonly string[]).includes(text) ? text as T : fallback;
}

export async function saveLocalizationAction(formData: FormData) {
  const user = await requireUser();
  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'localization_pref' AND owner_id = ? AND school_id IS NOT DISTINCT FROM ? ORDER BY updated_at DESC LIMIT 1",
    user.id, user.school_id
  );
  const current = localizationFromMeta(existing?.meta, user.locale, user.school_timezone || "America/New_York");
  const locale = pick(formData.get("locale"), LOCALIZATION_LOCALES, current.locale as (typeof LOCALIZATION_LOCALES)[number]);
  const timeZone = String(formData.get("time_zone") || "").trim();
  if (!isValidTimeZone(timeZone)) {
    redirect("/settings?tab=language&error=Choose+a+valid+time+zone");
  }
  const pref = {
    locale,
    timeZone,
    dateFormat: pick(formData.get("date_format"), DATE_FORMATS, current.dateFormat),
    numberFormat: pick(formData.get("number_format"), NUMBER_FORMATS, current.numberFormat),
    calendarSystem: pick(formData.get("calendar_system"), CALENDAR_SYSTEMS, current.calendarSystem),
    firstDayOfWeek: String(formData.get("first_day_of_week") || "") === "1" ? 1 as const : 0 as const,
    gradeScale: pick(formData.get("grade_scale"), GRADE_SCALES, current.gradeScale),
  };
  const meta = JSON.stringify(metaFromLocalization(pref));
  const stamp = now();
  if (existing) {
    await db.prepare("UPDATE records SET subtitle = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(`${locale} · ${timeZone}`, meta, stamp, existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("loc_"), user.school_id, "localization_pref", user.id, "Localization preferences", `${locale} · ${timeZone}`, null, "active", "private", meta, stamp, stamp);
  }
  await db.prepare("UPDATE users SET locale = ? WHERE id = ?").run(locale, user.id);
  await logAudit(user.id, user.school_id, "localization.pref.save", user.id, {
    locale, timeZone, dateFormat: pref.dateFormat, calendarSystem: pref.calendarSystem,
  });
  revalidatePath("/settings");
  redirect("/settings?tab=language&saved=localization");
}
