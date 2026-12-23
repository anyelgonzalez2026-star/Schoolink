"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { batch, one, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";
import {
  classMetrics, districtMetrics, parentChildren, parseFilters, parseScheduleMeta,
  schoolMetrics, studentMetrics, type AnalyticsFilters, type ScheduleMeta,
} from "@/components/analytics/data";

const REPORT_TYPES = ["overview", "attendance", "grades", "assessments", "engagement", "trend"] as const;
const FREQUENCIES = ["weekly", "monthly"] as const;

function clean(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for analytics.");
  return user.school_id;
}

function filtersFrom(formData: FormData): AnalyticsFilters {
  return parseFilters({
    range: clean(formData.get("range"), 10),
    class: clean(formData.get("class_id"), 80),
    term: clean(formData.get("term"), 80),
    child: clean(formData.get("child_id"), 80),
  });
}

async function buildSnapshot(user: SessionUser, filters: AnalyticsFilters) {
  if (user.role === "student") {
    return { scope: "student", metrics: await studentMetrics(user.id, filters) };
  }
  if (user.role === "parent") {
    const children = await parentChildren(user);
    const rows = await Promise.all(children.map(async (child) => ({ child, metrics: await studentMetrics(child.id, filters) })));
    return { scope: "family", children: rows };
  }
  if (user.role === "district_admin") {
    return { scope: "district", schools: await districtMetrics(user, filters) };
  }
  const classes = await classMetrics(user, filters);
  const school = isSchoolAdmin(user) ? await schoolMetrics(user, filters) : null;
  return { scope: isSchoolAdmin(user) ? "school" : "classes", classes, school };
}

function snapshotTitle(scope: string): string {
  return `Analytics snapshot · ${scope} · ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
}

export async function createAnalyticsSchedule(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can save analytics schedules.");
  const reportType = clean(formData.get("report_type"), 30);
  if (!REPORT_TYPES.includes(reportType as (typeof REPORT_TYPES)[number])) throw new Error("Choose a supported report type.");
  const frequency = clean(formData.get("frequency"), 20);
  if (!FREQUENCIES.includes(frequency as (typeof FREQUENCIES)[number])) throw new Error("Choose weekly or monthly.");
  const filters = filtersFrom(formData);
  if (filters.classId) {
    const allowed = await one(
      `SELECT 1 FROM classes c WHERE c.id = ? AND c.school_id = ? AND c.archived = 0 AND (
         ? = 1 OR c.teacher_id = ? OR EXISTS (
           SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ? AND e.role IN ('co_teacher','teacher')))`,
      filters.classId, schoolId, isSchoolAdmin(user) ? 1 : 0, user.id, user.id
    );
    if (!allowed) throw new Error("Choose a class you can access.");
  }
  const note = clean(formData.get("note"), 500);
  const id = uid("schedule_");
  const stamp = now();
  const meta: ScheduleMeta = {
    report_type: reportType,
    frequency,
    note,
    filters: { range: filters.range, class_id: filters.classId, term: filters.term },
    last_generated: null,
    runs: [],
  };
  await batch([{
    sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    params: [id, schoolId, "report_schedule", user.id, `${reportType} analytics · ${frequency}`, "In-app analytics schedule", note || null, "active", "private", JSON.stringify(meta), stamp, stamp],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.schedule.create", id, JSON.stringify({ reportType, frequency, filters: meta.filters }), stamp],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?scheduled=1");
}

export async function runAnalyticsSchedule(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("schedule_id"), 80);
  const row = await one<{ id: string; owner_id: string; school_id: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, meta FROM records WHERE id = ? AND app = 'report_schedule'", id
  );
  if (!row || row.school_id !== schoolId) throw new Error("Analytics schedule not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can run this schedule.");
  const meta = parseScheduleMeta(row.meta);
  const filters = parseFilters({
    range: meta.filters?.range,
    class: meta.filters?.class_id,
    term: meta.filters?.term,
  });
  const snapshot = await buildSnapshot(user, filters);
  const snapshotId = uid("snap_");
  const stamp = now();
  const runs = [{ at: stamp, by: user.name, snapshot_id: snapshotId }, ...(meta.runs || [])].slice(0, 20);
  const nextMeta: ScheduleMeta = { ...meta, last_generated: stamp, runs };
  await batch([{
    sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    params: [snapshotId, schoolId, "analytics_snapshot", user.id, snapshotTitle(snapshot.scope), "Generated from a saved schedule", meta.note || null, "active", "private", JSON.stringify({ filters, snapshot }), stamp, stamp],
  }, {
    sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?",
    params: [JSON.stringify(nextMeta), stamp, id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.schedule.run", id, JSON.stringify({ snapshotId, filters }), stamp],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?ran=1");
}

export async function deleteAnalyticsSchedule(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("schedule_id"), 80);
  const row = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM records WHERE id = ? AND app = 'report_schedule'", id
  );
  if (!row || row.school_id !== schoolId) throw new Error("Analytics schedule not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this schedule.");
  await batch([{
    sql: "DELETE FROM records WHERE id = ?", params: [id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.schedule.delete", id, null, now()],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?deleted=1");
}

export async function saveAnalyticsSnapshot(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can save analytics snapshots.");
  const filters = filtersFrom(formData);
  const snapshot = await buildSnapshot(user, filters);
  const id = uid("snap_");
  const stamp = now();
  const visibility = clean(formData.get("visibility"), 20) === "school" ? "school" : "private";
  await batch([{
    sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    params: [id, schoolId, "analytics_snapshot", user.id, clean(formData.get("title"), 140) || snapshotTitle(snapshot.scope), "Saved analytics snapshot", clean(formData.get("note"), 1000) || null, "active", visibility, JSON.stringify({ filters, snapshot }), stamp, stamp],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.snapshot.save", id, JSON.stringify({ filters, visibility }), stamp],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?saved=1");
}

export async function deleteAnalyticsSnapshot(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("snapshot_id"), 80);
  const row = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM records WHERE id = ? AND app = 'analytics_snapshot'", id
  );
  if (!row || row.school_id !== schoolId) throw new Error("Snapshot not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this snapshot.");
  await batch([{
    sql: "DELETE FROM records WHERE id = ?", params: [id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.snapshot.delete", id, null, now()],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?deleted=1");
}

export async function saveAnalyticsNote(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const title = clean(formData.get("title"), 140);
  const body = clean(formData.get("body"), 4000);
  if (!title || !body) redirect("/analytics?error=Add+a+title+and+note");
  const visibility = clean(formData.get("visibility"), 20) === "school" && isStaff(user) ? "school" : "private";
  const id = uid("note_");
  const stamp = now();
  await batch([{
    sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    params: [id, schoolId, "analytics_note", user.id, title, "Analytics note", body, "active", visibility, JSON.stringify({ tags: clean(formData.get("tags"), 240).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8) }), stamp, stamp],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.note.save", id, JSON.stringify({ visibility }), stamp],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?noted=1");
}

export async function deleteAnalyticsNote(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("note_id"), 80);
  const row = await one<{ id: string; owner_id: string; school_id: string }>(
    "SELECT id, owner_id, school_id FROM records WHERE id = ? AND app = 'analytics_note'", id
  );
  if (!row || row.school_id !== schoolId) throw new Error("Note not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can remove this note.");
  await batch([{
    sql: "DELETE FROM records WHERE id = ?", params: [id],
  }, {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "analytics.note.delete", id, null, now()],
  }]);
  revalidatePath("/analytics");
  redirect("/analytics?deleted=1");
}
