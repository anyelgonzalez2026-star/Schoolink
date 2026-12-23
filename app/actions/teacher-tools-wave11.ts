"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { canAccessClass, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  canManageTeacherRecord,
  canReadTeacherRecord,
  isTeacherToolApp,
  parseTeacherMeta,
  safeTeacherReturn,
  WORKSPACE_LAYOUTS,
  WORKSPACE_WIDGETS,
  type TeacherRecordLike,
  type TeacherToolApp,
} from "@/lib/teacher-workspace";

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function requireStaff(user: SessionUser): string {
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") {
    throw new Error("Teacher Tools is available to school staff only.");
  }
  return user.school_id;
}

function redirectError(returnTo: string, message: string): never {
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}

function parseMode(value: unknown): "pin" | "unpin" | "archive" | "restore" | "labels" {
  const mode = String(value || "pin");
  if (mode === "unpin" || mode === "archive" || mode === "restore" || mode === "labels") return mode;
  return "pin";
}

async function loadRecord(user: SessionUser, app: TeacherToolApp, recordId: string): Promise<TeacherRecordLike> {
  const schoolId = requireStaff(user);
  const rec = await one<TeacherRecordLike>(
    "SELECT id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ? AND school_id = ?",
    recordId, app, schoolId
  );
  if (!rec) throw new Error("That teacher record is not available in your school.");
  return rec;
}

async function assertManage(user: SessionUser, rec: TeacherRecordLike): Promise<void> {
  if (!canManageTeacherRecord(user, rec)) throw new Error("Only the owner or a school administrator can change this record.");
}

function auditStatement(user: SessionUser, action: string, target: string, meta: unknown, stamp: string) {
  return {
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), user.school_id, user.id, action, target, meta ? JSON.stringify(meta) : null, stamp],
  };
}

async function validStaffIds(user: SessionUser, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, 40);
  if (!unique.length || !user.school_id) return [];
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${unique.map(() => "?").join(",")})`,
    user.school_id, ...unique
  );
  return rows.map((row) => row.id);
}

async function classStaff(user: SessionUser, classId: string): Promise<string[]> {
  if (!classId || !user.school_id) return [];
  const rows = await all<{ id: string }>(
    `SELECT c.teacher_id AS id FROM classes c WHERE c.id = ? AND c.school_id = ?
     UNION
     SELECT e.user_id AS id FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE e.class_id = ? AND c.school_id = ? AND e.role IN ('teacher','co_teacher')`,
    classId, user.school_id, classId, user.school_id
  );
  return rows.map((row) => row.id).filter(Boolean);
}

function workspaceWidgets(formData: FormData): string[] {
  return formData.getAll("widgets").map(String).filter((widget) => (WORKSPACE_WIDGETS as readonly string[]).includes(widget));
}

function quickLinks(value: unknown): Array<{ label: string; url: string }> {
  return clean(value, 6000)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((line) => {
      const [label, ...rest] = line.split("|");
      const rawUrl = rest.join("|").trim();
      let url = "";
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === "https:") url = parsed.toString();
      } catch {
        if (rawUrl.startsWith("/") && !rawUrl.startsWith("//")) url = rawUrl.slice(0, 400);
      }
      return { label: label.trim().slice(0, 80), url };
    })
    .filter((link) => link.label && link.url);
}

function workspaceLayout(value: unknown): (typeof WORKSPACE_LAYOUTS)[number] {
  const layout = String(value || "board");
  return (WORKSPACE_LAYOUTS as readonly string[]).includes(layout) ? (layout as (typeof WORKSPACE_LAYOUTS)[number]) : "board";
}

/* --------------------------- Organize / share / review --------------------------- */

export async function organizeTeacherRecordAction(formData: FormData) {
  const user = await requireUser();
  const app = String(formData.get("app"));
  if (!isTeacherToolApp(app)) throw new Error("Unknown teacher record type.");
  const recordId = clean(formData.get("record_id"), 80);
  const returnTo = safeTeacherReturn(formData.get("return_to"), `/teacher-tools?tab=${app === "teacher_report" ? "reporting" : "plans"}`);
  const rec = await loadRecord(user, app, recordId);
  await assertManage(user, rec);
  const mode = parseMode(formData.get("mode"));
  const meta = parseTeacherMeta(rec.meta);
  const stamp = now();
  const next: Record<string, unknown> = { ...meta };
  let nextStatus = rec.status;
  if (mode === "pin") next.pinned = true;
  if (mode === "unpin") next.pinned = false;
  if (mode === "labels") {
    next.labels = clean(formData.get("labels"), 400)
      .split(",")
      .map((label) => label.trim())
      .filter(Boolean)
      .slice(0, 10);
  }
  if (mode === "archive") {
    next.archived_from = rec.status;
    next.archived_at = stamp;
    nextStatus = "archived";
  }
  if (mode === "restore") {
    nextStatus = String(meta.archived_from || (app === "lesson_plan" ? "draft" : "active"));
    delete next.archived_at;
    delete next.archived_from;
  }
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [nextStatus, JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, `${app}.organize`, recordId, { mode, status: nextStatus, labels: next.labels || [] }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}saved=organized`);
}

export async function shareTeacherRecordAction(formData: FormData) {
  const user = await requireUser();
  const app = String(formData.get("app"));
  if (!isTeacherToolApp(app)) throw new Error("Unknown teacher record type.");
  const recordId = clean(formData.get("record_id"), 80);
  const returnTo = safeTeacherReturn(formData.get("return_to"), "/teacher-tools");
  const rec = await loadRecord(user, app, recordId);
  await assertManage(user, rec);
  const audience = ["staff", "class", "school"].includes(String(formData.get("audience"))) ? String(formData.get("audience")) : "staff";
  const classId = clean(formData.get("class_id"), 80);
  const staffIds = await validStaffIds(user, formData.getAll("staff_ids").map(String));
  const message = clean(formData.get("message"), 500);
  if (audience === "class") {
    if (!classId) redirectError(returnTo, "Choose a class before sharing with class staff.");
    if (!(await canAccessClass(user, classId))) redirectError(returnTo, "You cannot share with that class.");
  }
  if (audience === "staff" && !staffIds.length) redirectError(returnTo, "Choose at least one staff member to share with.");

  const meta = parseTeacherMeta(rec.meta);
  const next: Record<string, unknown> = {
    ...meta,
    shared_with: audience === "staff" ? staffIds.filter((id) => id !== user.id) : [],
    shared_at: now(),
    shared_by: user.id,
    share_note: message,
  };
  let visibility = "private";
  let nextClass: string | null = typeof meta.class_id === "string" ? meta.class_id : null;
  if (audience === "class") {
    visibility = "class";
    nextClass = classId;
  }
  if (audience === "school") visibility = "school";
  next.class_id = nextClass;

  const recipients = audience === "class" ? await classStaff(user, classId) : staffIds;
  const targetIds = [...new Set(recipients.filter((id) => id !== user.id))];
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [visibility, JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, `${app}.share`, recordId, { audience, class_id: nextClass, recipients: targetIds.length }, stamp),
  ]);
  if (targetIds.length) {
    await notify(targetIds, {
      category: "teacher_tools",
      title: `Shared with you: ${rec.title}`,
      body: message || `${user.name} shared a teacher record with you.`,
      link: app === "lesson_plan" ? `/teacher-tools/plans/${recordId}` : `/teacher-tools?tab=${app === "teacher_report" ? "reporting" : "plans"}`,
      priority: "normal",
    });
  }
  revalidatePath("/teacher-tools");
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}saved=shared`);
}

export async function notifyTeacherRecordAction(formData: FormData) {
  const user = await requireUser();
  const app = String(formData.get("app"));
  if (!isTeacherToolApp(app)) throw new Error("Unknown teacher record type.");
  const recordId = clean(formData.get("record_id"), 80);
  const returnTo = safeTeacherReturn(formData.get("return_to"), "/teacher-tools");
  const rec = await loadRecord(user, app, recordId);
  await assertManage(user, rec);
  const meta = parseTeacherMeta(rec.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  const classId = typeof meta.class_id === "string" ? meta.class_id : "";
  const classUsers = rec.visibility === "class" && classId ? await classStaff(user, classId) : [];
  const recipients = [...new Set([rec.owner_id, ...shared, ...classUsers].filter((id) => id && id !== user.id))];
  if (!recipients.length) redirectError(returnTo, "Share this record with staff before sending a notice.");
  const message = clean(formData.get("message"), 500);
  await notify(recipients, {
    category: "teacher_tools",
    title: `Teacher update: ${rec.title}`,
    body: message || `${user.name} updated a shared teacher record.`,
    link: `/teacher-tools?tab=${app === "teacher_report" ? "reporting" : "plans"}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, `${app}.notify`, recordId, { recipients: recipients.length });
  revalidatePath("/teacher-tools");
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}saved=notified&notified=${recipients.length}`);
}

export async function reviewTeacherRecordAction(formData: FormData) {
  const user = await requireUser();
  const app = String(formData.get("app"));
  if (!isTeacherToolApp(app)) throw new Error("Unknown teacher record type.");
  const recordId = clean(formData.get("record_id"), 80);
  const returnTo = safeTeacherReturn(formData.get("return_to"), "/teacher-tools");
  const rec = await loadRecord(user, app, recordId);
  if (!(await canReadTeacherRecord(user, rec))) throw new Error("You do not have access to review this record.");
  const decision = String(formData.get("decision")) === "changes_requested" ? "changes_requested" : "approved";
  const note = clean(formData.get("note"), 2000);
  const meta = parseTeacherMeta(rec.meta);
  const stamp = now();
  const next = {
    ...meta,
    review: {
      status: decision,
      note,
      reviewer_id: user.id,
      reviewer_name: user.name,
      reviewed_at: stamp,
    },
  };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, `${app}.review`, recordId, { decision, note }, stamp),
  ]);
  if (rec.owner_id !== user.id) {
    await notify([rec.owner_id], {
      category: "teacher_tools",
      title: decision === "approved" ? `Approved: ${rec.title}` : `Changes requested: ${rec.title}`,
      body: note || `${user.name} reviewed your teacher record.`,
      link: `/teacher-tools?tab=${app === "teacher_report" ? "reporting" : "plans"}`,
      priority: "normal",
    });
  }
  revalidatePath("/teacher-tools");
  redirect(`${returnTo}${returnTo.includes("?") ? "&" : "?"}saved=reviewed`);
}

/* ------------------------------- Teacher workspace ------------------------------- */

export async function createTeacherWorkspaceAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  if (!title) redirectError("/teacher-tools?tab=workspace", "Add a workspace name.");
  const visibility = ["private", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const meta = {
    layout: workspaceLayout(formData.get("layout")),
    widgets: workspaceWidgets(formData),
    quick_links: quickLinks(formData.get("quick_links")),
    notes: clean(formData.get("notes"), 2000),
    shared_with: [],
    pinned: false,
    labels: [],
  };
  const id = uid("workspace_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "teacher_workspace", user.id, title, meta.layout, meta.notes || null, "active", visibility, JSON.stringify(meta), stamp, stamp],
    },
    auditStatement(user, "teacher_workspace.create", id, { layout: meta.layout, widgets: meta.widgets.length, visibility }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=workspace&created=1");
}

export async function updateTeacherWorkspaceAction(formData: FormData) {
  const user = await requireUser();
  const recordId = clean(formData.get("record_id"), 80);
  const rec = await loadRecord(user, "teacher_workspace", recordId);
  await assertManage(user, rec);
  const title = clean(formData.get("title"), 160);
  if (!title) redirectError("/teacher-tools?tab=workspace", "Add a workspace name.");
  const visibility = ["private", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "private";
  const meta = parseTeacherMeta(rec.meta);
  const next = {
    ...meta,
    layout: workspaceLayout(formData.get("layout")),
    widgets: workspaceWidgets(formData),
    quick_links: quickLinks(formData.get("quick_links")),
    notes: clean(formData.get("notes"), 2000),
  };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, next.layout, next.notes || null, visibility, JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, "teacher_workspace.update", recordId, { layout: next.layout, widgets: next.widgets.length }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=workspace&saved=1");
}

/* -------------------------------- Teacher reports -------------------------------- */

const REPORT_SCOPES = ["lesson_plan", "teaching_material", "prep_checklist", "differentiation_group", "teacher_task", "teacher_collab", "teacher_workspace"] as const;

function reportScope(value: unknown): string {
  const scope = String(value || "lesson_plan");
  return (REPORT_SCOPES as readonly string[]).includes(scope) ? scope : "lesson_plan";
}

export async function createTeacherReportAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  if (!title) redirectError("/teacher-tools?tab=reporting", "Add a report name.");
  const scope = reportScope(formData.get("scope"));
  const rangeDays = Math.max(7, Math.min(365, Number(formData.get("range_days") || 30)));
  const recipients = await validStaffIds(user, formData.getAll("recipients").map(String));
  const meta = {
    scope,
    range_days: rangeDays,
    recipients,
    shared_with: [],
    note: clean(formData.get("note"), 1000),
    pinned: false,
    labels: [],
    runs: 0,
    last_run_at: null,
    last_count: 0,
  };
  const id = uid("treport_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "teacher_report", user.id, title, scope, meta.note || null, "active", "private", JSON.stringify(meta), stamp, stamp],
    },
    auditStatement(user, "teacher_report.create", id, { scope, range_days: rangeDays, recipients: recipients.length }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=reporting&created=report");
}

export async function updateTeacherReportAction(formData: FormData) {
  const user = await requireUser();
  const recordId = clean(formData.get("record_id"), 80);
  const rec = await loadRecord(user, "teacher_report", recordId);
  await assertManage(user, rec);
  const title = clean(formData.get("title"), 160);
  if (!title) redirectError("/teacher-tools?tab=reporting", "Add a report name.");
  const meta = parseTeacherMeta(rec.meta);
  const next = {
    ...meta,
    scope: reportScope(formData.get("scope")),
    range_days: Math.max(7, Math.min(365, Number(formData.get("range_days") || 30))),
    recipients: await validStaffIds(user, formData.getAll("recipients").map(String)),
    note: clean(formData.get("note"), 1000),
  };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, next.scope, next.note || null, JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, "teacher_report.update", recordId, { scope: next.scope, range_days: next.range_days }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=reporting&saved=1");
}

export async function runTeacherReportAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const recordId = clean(formData.get("record_id"), 80);
  const rec = await loadRecord(user, "teacher_report", recordId);
  const meta = parseTeacherMeta(rec.meta);
  const scope = reportScope(meta.scope);
  const rangeDays = Math.max(7, Math.min(365, Number(meta.range_days || 30)));
  const candidates = await all<TeacherRecordLike>(
    `SELECT id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at
     FROM records WHERE school_id = ? AND app = ? AND created_at >= now() - (? || ' days')::interval
     ORDER BY created_at DESC LIMIT 1000`,
    schoolId, scope, String(rangeDays)
  );
  const readable: TeacherRecordLike[] = [];
  for (const row of candidates) {
    if (await canReadTeacherRecord(user, row)) readable.push(row);
  }
  const byStatus: Record<string, number> = {};
  for (const row of readable) byStatus[row.status] = (byStatus[row.status] || 0) + 1;
  const stamp = now();
  const runId = uid("trun_");
  const summary = `${readable.length} record${readable.length === 1 ? "" : "s"} in ${scope} over ${rangeDays} days`;
  const nextMeta = { ...meta, runs: Number(meta.runs || 0) + 1, last_run_at: stamp, last_count: readable.length };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [runId, schoolId, "teacher_report_run", user.id, `${rec.title} — run`, scope, summary, "complete", "private", JSON.stringify({ report_id: recordId, scope, range_days: rangeDays, count: readable.length, by_status: byStatus, run_at: stamp }), stamp, stamp],
    },
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(nextMeta), stamp, recordId, schoolId] },
    auditStatement(user, "teacher_report.run", recordId, { count: readable.length, scope, range_days: rangeDays }, stamp),
  ]);
  const recipients = [...new Set((Array.isArray(meta.recipients) ? meta.recipients.map(String) : []).filter((id) => id && id !== user.id))];
  if (recipients.length) {
    await notify(recipients, {
      category: "teacher_tools",
      title: `Report ready: ${rec.title}`,
      body: summary,
      link: "/teacher-tools?tab=reporting",
      priority: "normal",
    });
  }
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools?tab=reporting&ran=${readable.length}`);
}

/* ------------------------------ Collaboration edit ------------------------------ */

export async function updateCollabNoteAction(formData: FormData) {
  const user = await requireUser();
  const recordId = clean(formData.get("note_id"), 80);
  const rec = await loadRecord(user, "teacher_collab", recordId);
  await assertManage(user, rec);
  const title = clean(formData.get("title"), 180);
  const body = clean(formData.get("body"), 8000);
  if (!title || !body) redirectError(`/teacher-tools/collab/${recordId}`, "Add a note title and body.");
  const classId = clean(formData.get("class_id"), 80);
  if (classId && !(await canAccessClass(user, classId))) redirectError(`/teacher-tools/collab/${recordId}`, "You cannot use that class.");
  const meta = parseTeacherMeta(rec.meta);
  const next = { ...meta, class_id: classId || null };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, body, classId ? "class" : "private", JSON.stringify(next), stamp, recordId, user.school_id] },
    auditStatement(user, "teacher_collab.update", recordId, { class_id: classId || null }, stamp),
  ]);
  revalidatePath("/teacher-tools");
  revalidatePath(`/teacher-tools/collab/${recordId}`);
  redirect(`/teacher-tools/collab/${recordId}?saved=1`);
}

