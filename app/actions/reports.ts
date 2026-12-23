"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, isStaff, logAudit } from "@/lib/auth";

const REPORT_TYPES = ["school", "attendance", "grades", "assessments"] as const;
const FREQUENCIES = ["weekly", "monthly"] as const;
type ReportType = (typeof REPORT_TYPES)[number];
type Frequency = (typeof FREQUENCIES)[number];

type ScheduleMeta = {
  report_type?: string;
  frequency?: string;
  note?: string;
  filters?: { range?: string; term?: string; class_id?: string };
  last_generated?: string | null;
};

function parseMeta(value: string | null | undefined): ScheduleMeta {
  if (!value) return {};
  try { return JSON.parse(value) as ScheduleMeta; } catch { return {}; }
}

function scheduleUrl(type: string, filters: ScheduleMeta["filters"]): string {
  const params = new URLSearchParams({ type });
  if (filters?.range) params.set("range", filters.range);
  if (filters?.term) params.set("term", filters.term);
  if (filters?.class_id) params.set("class", filters.class_id);
  return `/api/reports/export?${params.toString()}`;
}

export async function createReportSchedule(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) throw new Error("Report schedules are available to school staff.");
  const reportType = String(formData.get("report_type") || "school") as ReportType;
  if (!REPORT_TYPES.includes(reportType)) throw new Error("Choose a supported report type.");
  const frequency = String(formData.get("frequency") || "weekly") as Frequency;
  if (!FREQUENCIES.includes(frequency)) throw new Error("Choose weekly or monthly.");
  const note = String(formData.get("note") || "").trim().slice(0, 500);
  const range = ["30", "90", "term"].includes(String(formData.get("range"))) ? String(formData.get("range")) : "90";
  const term = String(formData.get("term") || "").trim().slice(0, 80);
  const classId = String(formData.get("class_id") || "").trim().slice(0, 80);
  if (classId) {
    const cls = await one<{ id: string; school_id: string; teacher_id: string }>(
      "SELECT id, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", classId
    );
    if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
    const coTeacher = await one(
      "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role IN ('co_teacher','teacher')", classId, user.id
    );
    if (!isSchoolAdmin(user) && cls.teacher_id !== user.id && !coTeacher) {
      throw new Error("Choose a class you teach or co-teach.");
    }
  }
  const id = uid("schedule_");
  const stamp = now();
  const meta: ScheduleMeta = {
    report_type: reportType,
    frequency,
    note,
    filters: { range, term, class_id: classId },
    last_generated: null,
  };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(
    id, user.school_id, "report_schedule", user.id,
    `${reportType} report · ${frequency}`, "In-app report schedule", note || null,
    "active", "private", JSON.stringify(meta), stamp, stamp
  );
  await logAudit(user.id, user.school_id, "report.schedule.create", id, { reportType, frequency, filters: meta.filters });
  revalidatePath("/reports");
  redirect("/reports?scheduled=1");
}

export async function deleteReportSchedule(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("schedule_id") || "");
  const row = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM records WHERE id = ? AND app = 'report_schedule'", id
  );
  if (!row) throw new Error("Report schedule not found.");
  if (!user.school_id || row.school_id !== user.school_id) throw new Error("School access denied.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this schedule.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "report.schedule.delete", id, {});
  revalidatePath("/reports");
  redirect("/reports?deleted=1");
}

export async function generateReportSchedule(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("schedule_id") || "");
  const row = await one<{ id: string; owner_id: string; school_id: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, meta FROM records WHERE id = ? AND app = 'report_schedule'", id
  );
  if (!row) throw new Error("Report schedule not found.");
  if (!user.school_id || row.school_id !== user.school_id) throw new Error("School access denied.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can generate this schedule.");
  const meta = parseMeta(row.meta);
  const reportType = REPORT_TYPES.includes(meta.report_type as ReportType) ? String(meta.report_type) : "school";
  const stamp = now();
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify({ ...meta, last_generated: stamp }), stamp, id);
  await logAudit(user.id, user.school_id, "report.schedule.generate", id, { reportType, filters: meta.filters });
  revalidatePath("/reports");
  redirect(scheduleUrl(reportType, meta.filters));
}
