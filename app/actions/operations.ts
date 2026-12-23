"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now } from "@/lib/db";
import { requireUser, isTeacher, isSchoolAdmin, isStaff, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { escapeHtml } from "@/lib/utils";

const REGISTRY_STATUS = ["Planned", "In Development", "Implemented", "Tested", "Passed", "Blocked"];

async function registryEditor() {
  const user = await requireUser();
  if (!["admin", "principal", "it_admin"].includes(user.role)) throw new Error("Only a school administrator or IT administrator can update the registry.");
  return user;
}

export async function updateRegistryEntry(formData: FormData) {
  const user = await registryEditor();
  const id = String(formData.get("id") || "");
  const status = String(formData.get("status") || "");
  const evidence = String(formData.get("evidence") || "").trim();
  if (!REGISTRY_STATUS.includes(status)) throw new Error("Unknown registry status.");
  if ((status === "Passed" || status === "Tested") && evidence.length < 5) throw new Error("Add test evidence before marking an entry Tested or Passed.");
  const entry = await one<{ id: string }>("SELECT id FROM registry WHERE id = ?", id);
  if (!entry) throw new Error("Registry entry not found.");
  await db.prepare("UPDATE registry SET status = ?, evidence = ?, updated_at = ? WHERE id = ?")
    .run(status, evidence || null, now(), id);
  await logAudit(user.id, user.school_id, "registry.update", id, { status, evidence: evidence.slice(0, 300) });
  revalidatePath("/registry");
  redirect(`/registry?entry=${encodeURIComponent(id)}&saved=1`);
}

// ---------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------

type MarketplaceContent = { body?: string; public?: boolean; subject?: string; grade?: string };

async function marketplaceViewer() {
  const user = await requireUser();
  if (!user.school_id) throw new Error("Marketplace is only available inside a school.");
  return user;
}

export async function createMarketplaceItem(formData: FormData) {
  const user = await marketplaceViewer();
  if (!isTeacher(user) && !isSchoolAdmin(user) && user.role !== "librarian" && user.role !== "counselor") {
    throw new Error("Only teachers and school staff can publish resources.");
  }
  const title = String(formData.get("title") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const body = String(formData.get("body") || "").trim();
  const type = String(formData.get("type") || "template");
  if (!title) throw new Error("A title is required.");
  if (!description) throw new Error("A short description is required.");
  if (!["template", "resource", "worksheet", "activity", "agent", "design"].includes(type)) throw new Error("Choose a valid resource type.");
  const isPublic = formData.get("public") ? true : false;
  const content: MarketplaceContent = {
    body, public: isPublic,
    subject: String(formData.get("subject") || "") || undefined,
    grade: String(formData.get("grade") || "") || undefined,
  };
  const id = uid("mk_");
  await db.prepare(
    "INSERT INTO marketplace_items (id, school_id, owner_id, title, type, description, content, status, version, downloads, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, user.school_id, user.id, title, type, description, JSON.stringify(content), "pending", "1.0", 0, now());
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", user.school_id
  );
  await notify(admins.map((a) => a.id), {
    category: "marketplace", title: "Resource awaiting approval", body: `${user.name} submitted “${title}” to the school library.`, link: `/marketplace?item=${id}`, priority: "normal",
  });
  await logAudit(user.id, user.school_id, "marketplace.submit", id, { title, type, public: isPublic });
  redirect(`/marketplace?item=${id}&submitted=1`);
}

export async function decideMarketplaceItem(formData: FormData) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator can approve resources.");
  const id = String(formData.get("item_id") || "");
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const item = await one<{ id: string; owner_id: string; title: string; school_id: string }>(
    "SELECT id, owner_id, title, school_id FROM marketplace_items WHERE id = ?", id
  );
  if (!item || item.school_id !== user.school_id) throw new Error("Item not found in your school library.");
  await db.prepare("UPDATE marketplace_items SET status = ? WHERE id = ?").run(decision, id);
  await notify([item.owner_id], {
    category: "marketplace", title: decision === "approved" ? "Resource approved" : "Resource needs changes",
    body: `“${item.title}” was ${decision} by ${user.name}.`, link: `/marketplace?item=${id}`, priority: "normal",
  });
  await logAudit(user.id, user.school_id, `marketplace.${decision}`, id, { title: item.title });
  revalidatePath("/marketplace");
}

export async function reviseMarketplaceItem(formData: FormData) {
  const user = await marketplaceViewer();
  const id = String(formData.get("item_id") || "");
  const item = await one<{ id: string; owner_id: string; school_id: string; version: string; content: string }>(
    "SELECT id, owner_id, school_id, version, content FROM marketplace_items WHERE id = ?", id
  );
  if (!item || item.school_id !== user.school_id) throw new Error("Item not found.");
  if (item.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the author or an administrator can revise this item.");
  let content: MarketplaceContent = {};
  try { content = JSON.parse(item.content || "{}"); } catch {}
  const title = String(formData.get("title") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const body = String(formData.get("body") || "").trim();
  if (!title) throw new Error("A title is required.");
  const major = Number(String(item.version).split(".")[0]) || 1;
  const minor = (Number(String(item.version).split(".")[1]) || 0) + 1;
  const nextContent: MarketplaceContent = { ...content, body, public: formData.get("public") ? true : false };
  await db.prepare("UPDATE marketplace_items SET title = ?, description = ?, content = ?, version = ?, status = 'pending' WHERE id = ?")
    .run(title, description, JSON.stringify(nextContent), `${major}.${minor}`, id);
  await logAudit(user.id, user.school_id, "marketplace.revise", id, { version: `${major}.${minor}` });
  redirect(`/marketplace?item=${id}&revised=1`);
}

export async function installMarketplaceItem(formData: FormData) {
  const user = await marketplaceViewer();
  const id = String(formData.get("item_id") || "");
  const item = await one<{ id: string; title: string; type: string; description: string; content: string; status: string; school_id: string; owner_id: string }>(
    "SELECT id, title, type, description, content, status, school_id, owner_id FROM marketplace_items WHERE id = ?", id
  );
  if (!item || item.status !== "approved") throw new Error("This resource is not approved for use.");
  let content: MarketplaceContent = {};
  try { content = JSON.parse(item.content || "{}"); } catch {}
  const allowed = item.school_id === user.school_id || content.public === true;
  if (!allowed) throw new Error("This resource is not shared with your school.");
  const body = content.body || item.description || "";
  const paragraphs = body.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
  const docId = uid("doc_");
  await db.prepare("INSERT INTO docs (id, school_id, owner_id, title, content, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .run(docId, user.school_id, user.id, `${item.title} (copy)`, `<h1>${escapeHtml(item.title)}</h1>${paragraphs}`, "private", now(), now());
  await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("rev_"), docId, `${item.title} (copy)`, `<h1>${escapeHtml(item.title)}</h1>${paragraphs}`, user.id, now());
  await db.prepare("UPDATE marketplace_items SET downloads = downloads + 1 WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "marketplace.install", id, { title: item.title, docId });
  revalidatePath("/marketplace");
  redirect(`/docs/${docId}`);
}

// ---------------------------------------------------------------------------
// Attendance grid (the shared core action redirects to the classroom workspace)
// ---------------------------------------------------------------------------

export async function saveAttendanceGrid(formData: FormData) {
  const user = await requireUser();
  if (!isStaff(user)) throw new Error("Only school staff can mark attendance.");
  const classId = String(formData.get("class_id") || "");
  const date = String(formData.get("date") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose a valid date.");
  if (date > new Date().toISOString().slice(0, 10)) throw new Error("Attendance cannot be recorded for a future date.");
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?", classId
  );
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id);
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) throw new Error("You can only mark attendance for classes you teach.");
  const roster = await all<{ user_id: string }>(
    "SELECT user_id FROM enrollments WHERE class_id = ? AND role = 'student' AND status = 'enrolled'", classId
  );
  let marked = 0;
  for (const r of roster) {
    const status = String(formData.get(`status_${r.user_id}`) || "present");
    if (!["present", "absent", "late", "excused"].includes(status)) continue;
    await db.prepare(
      `INSERT INTO attendance (id, class_id, student_id, date, status, marked_by, created_at)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(class_id, student_id, date) DO UPDATE SET status = excluded.status, marked_by = excluded.marked_by`
    ).run(uid("att_"), classId, r.user_id, date, status, user.id, now());
    marked++;
  }
  await logAudit(user.id, user.school_id, "attendance.mark", classId, { date, marked });
  revalidatePath("/attendance");
  redirect(`/attendance?classId=${encodeURIComponent(classId)}&date=${date}&saved=${marked}`);
}

// ---------------------------------------------------------------------------
// Attendance reports and absence notifications
// ---------------------------------------------------------------------------

async function attendanceClassFor(user: SessionUser, classId: string) {
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can manage attendance.");
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ? AND archived = 0", classId
  );
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id);
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) throw new Error("You can only manage attendance for classes you teach.");
  return cls;
}

export async function saveAttendanceReport(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("class_id") || "");
  const date = String(formData.get("report_date") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose a valid report date.");
  const q = String(formData.get("q") || "").trim().slice(0, 80);
  const sort = ["name", "rate_desc", "rate_asc"].includes(String(formData.get("sort"))) ? String(formData.get("sort")) : "name";
  const title = String(formData.get("report_title") || "").trim().slice(0, 80);
  if (!title) throw new Error("Give this report view a name.");
  const cls = await attendanceClassFor(user, classId);
  const id = uid("rec_");
  const meta = JSON.stringify({ classId, date, q, sort });
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, user.school_id, "attendance_report", user.id, title, cls.name, `Attendance view for ${date}${q ? ` matching ${q}` : ""}`, "active", "private", meta, now(), now());
  await logAudit(user.id, user.school_id, "attendance.report_create", classId, { title, date, q, sort });
  revalidatePath("/attendance");
  redirect(`/attendance?classId=${encodeURIComponent(classId)}&date=${encodeURIComponent(date)}&savedReport=1`);
}

export async function updateAttendanceReport(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("report_id") || "");
  const title = String(formData.get("report_title") || "").trim().slice(0, 80);
  const visibility = String(formData.get("visibility")) === "school" ? "school" : "private";
  if (!title) throw new Error("Give this report view a name.");
  const report = await one<{ id: string; owner_id: string; meta: string }>(
    "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'attendance_report' AND owner_id = ?", id, user.id
  );
  if (!report) throw new Error("Report view not found.");
  await db.prepare("UPDATE records SET title = ?, visibility = ?, updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(title, visibility, now(), id, user.id);
  let meta: { classId?: string; date?: string } = {};
  try { meta = JSON.parse(report.meta || "{}"); } catch {}
  await logAudit(user.id, user.school_id, "attendance.report_update", String(meta.classId || ""), { title, visibility });
  revalidatePath("/attendance");
  redirect(`/attendance?classId=${encodeURIComponent(meta.classId || "")}&date=${encodeURIComponent(meta.date || "")}`);
}

export async function notifyAttendanceAbsences(formData: FormData) {
  const user = await requireUser();
  const classId = String(formData.get("notify_class") || "");
  const date = String(formData.get("notify_date") || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Choose a valid date.");
  const cls = await attendanceClassFor(user, classId);
  const absent = await all<{ name: string }>(
    `SELECT u.name FROM attendance a JOIN users u ON u.id = a.student_id
     WHERE a.class_id = ? AND a.date = ? AND a.status = 'absent' ORDER BY u.name`, classId, date
  );
  let guardians: Array<{ guardian_id: string }> = [];
  if (absent.length) {
    guardians = await all<{ guardian_id: string }>(
      `SELECT DISTINCT pl.parent_id AS guardian_id FROM attendance a
       JOIN parent_links pl ON pl.student_id = a.student_id AND pl.status = 'verified'
       WHERE a.class_id = ? AND a.date = ? AND a.status = 'absent'`, classId, date
    );
    const title = `Absence in ${cls.name} on ${date}`;
    await notify(guardians.map((g) => g.guardian_id), {
      category: "attendance",
      title,
      body: `${absent.map((a) => a.name).join(", ")} marked absent. Review the attendance record or contact the school.`,
      link: "/progress",
      priority: "high",
    });
    await logAudit(user.id, user.school_id, "attendance.notify_absences", classId, { date, students: absent.length, guardians: guardians.length });
  }
  revalidatePath("/attendance");
  redirect(`/attendance?classId=${encodeURIComponent(classId)}&date=${encodeURIComponent(date)}&notified=${absent.length}&guardians=${guardians.length}`);
}

// ---------------------------------------------------------------------------
// Planner tasks (records app = 'task')
// ---------------------------------------------------------------------------

export async function createPlannerTask(formData: FormData) {
  const user = await requireUser();
  const title = String(formData.get("title") || "").trim();
  if (!title) throw new Error("A task needs a title.");
  const due = String(formData.get("due") || "");
  const priority = ["low", "normal", "high"].includes(String(formData.get("priority"))) ? String(formData.get("priority")) : "normal";
  const notes = String(formData.get("notes") || "").trim();
  const id = uid("rec_");
  const meta = { due: due || null, priority, done: false, notes };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, user.school_id, "task", user.id, title, due ? `Due ${due}` : "No due date", notes || null, "active", "private", JSON.stringify(meta), now(), now());
  revalidatePath("/planner");
  redirect("/planner?created=1");
}

export async function togglePlannerTask(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("task_id") || "");
  const task = await one<{ id: string; meta: string; status: string }>(
    "SELECT id, meta, status FROM records WHERE id = ? AND owner_id = ? AND app = 'task'", id, user.id
  );
  if (!task) throw new Error("Task not found.");
  let meta: { done?: boolean; due?: string | null; priority?: string; notes?: string } = {};
  try { meta = JSON.parse(task.meta || "{}"); } catch {}
  meta.done = !meta.done;
  await db.prepare("UPDATE records SET meta = ?, status = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), meta.done ? "done" : "active", now(), id);
  revalidatePath("/planner");
}

export async function deletePlannerTask(formData: FormData) {
  const user = await requireUser();
  await db.prepare("DELETE FROM records WHERE id = ? AND owner_id = ? AND app = 'task'").run(String(formData.get("task_id") || ""), user.id);
  revalidatePath("/planner");
}
