"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser } from "@/lib/auth";

const REPORT_TYPES = ["school", "attendance", "grades", "assessments"] as const;
const FREQUENCIES = ["weekly", "monthly"] as const;

type Meta = {
  report_type?: string;
  frequency?: string;
  note?: string;
  filters?: { range?: string; term?: string; class_id?: string };
  last_generated?: string | null;
};

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function parseMeta(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

/** Edit a saved report schedule while keeping its saved filters. */
export async function updateReportSchedule(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id || !isStaff(user)) throw new Error("Report schedules are available to school staff.");
  const id = clean(formData.get("schedule_id"), 100);
  const row = await one<{ id: string; owner_id: string; school_id: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, meta FROM records WHERE id = ? AND app = 'report_schedule'",
    id
  );
  if (!row || row.school_id !== user.school_id) throw new Error("Report schedule not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can edit this schedule.");
  const reportType = clean(formData.get("report_type"), 30);
  const frequency = clean(formData.get("frequency"), 20);
  if (!REPORT_TYPES.includes(reportType as (typeof REPORT_TYPES)[number])) throw new Error("Choose a supported report type.");
  if (!FREQUENCIES.includes(frequency as (typeof FREQUENCIES)[number])) throw new Error("Choose weekly or monthly.");
  const meta = parseMeta(row.meta);
  const next: Meta = {
    ...meta,
    report_type: reportType,
    frequency,
    note: clean(formData.get("note"), 500),
  };
  const stamp = now();
  await db.prepare("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(`${reportType} report · ${frequency}`, next.note || null, JSON.stringify(next), stamp, row.id, row.school_id);
  await logAudit(user.id, user.school_id, "report.schedule.update", row.id, {
    reportType,
    frequency,
    previousType: meta.report_type,
    previousFrequency: meta.frequency,
  });
  revalidatePath("/reports");
  redirect("/reports?updated=1");
}
