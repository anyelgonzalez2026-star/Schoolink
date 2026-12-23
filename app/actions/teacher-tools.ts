"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, batch, uid, now } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, canAccessClass, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { canReadTemplate } from "@/lib/teaching-templates";

type Rec = {
  id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};

type SharedMeta = { class_id?: string | null; shared_with?: string[]; [key: string]: unknown };

function parseMeta<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function safeHttps(value: unknown): string {
  const raw = clean(value, 700);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : "";
  } catch { return ""; }
}

function requireStaff(user: SessionUser): string {
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") {
    throw new Error("Teacher Tools is available to school staff only.");
  }
  return user.school_id;
}

async function getRecord(id: string, app: string): Promise<Rec | undefined> {
  return one<Rec>("SELECT * FROM records WHERE id = ? AND app = ?", id, app);
}

function canManage(user: SessionUser, rec: Rec): boolean {
  return !!user.school_id && rec.school_id === user.school_id && (rec.owner_id === user.id || isSchoolAdmin(user));
}

async function assertClass(user: SessionUser, classId: string): Promise<void> {
  if (!classId) return;
  if (!(await canAccessClass(user, classId))) throw new Error("You cannot use that class.");
}

async function validStaffIds(user: SessionUser, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.filter(Boolean))].slice(0, 30);
  if (!unique.length || !user.school_id) return [];
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${unique.map(() => "?").join(",")})`,
    user.school_id, ...unique
  );
  return rows.map((r) => r.id);
}

function sharedIds(formData: FormData): string[] {
  return formData.getAll("shared_with").map(String).filter(Boolean);
}

function visibility(value: unknown, fallback = "private"): string {
  const v = String(value || fallback);
  return ["private", "class", "school"].includes(v) ? v : fallback;
}

function status(value: unknown, allowed: string[], fallback: string): string {
  const v = String(value || fallback);
  return allowed.includes(v) ? v : fallback;
}

function lines(value: unknown, max = 40): string[] {
  return clean(value, 8000).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, max);
}

async function notifyStaff(ids: string[], title: string, body: string, link: string) {
  if (!ids.length) return;
  await notify(ids, { category: "teacher_tools", title, body, link, priority: "normal" });
}

/* ------------------------------- Lesson plans ------------------------------- */

export async function createLessonPlan(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  const classId = clean(formData.get("class_id"), 80);
  if (!title) redirect("/teacher-tools?tab=plans&error=Add+a+lesson+plan+title");
  await assertClass(user, classId);
  const shared = await validStaffIds(user, sharedIds(formData));
  const vis = visibility(formData.get("visibility"), classId ? "class" : "private");
  if (vis === "class" && !classId) redirect("/teacher-tools?tab=plans&error=Choose+a+class+for+class+visibility");
  const id = uid("lesson_");
  const meta = {
    class_id: classId || null,
    objectives: clean(formData.get("objectives"), 4000),
    standards: clean(formData.get("standards"), 2000),
    materials: clean(formData.get("materials"), 3000),
    differentiation: clean(formData.get("differentiation"), 3000),
    assessment: clean(formData.get("assessment"), 3000),
    shared_with: shared,
    version: 1,
  };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "lesson_plan", user.id, title, meta.objectives.slice(0, 160) || "Lesson plan", clean(formData.get("body"), 12000), status(formData.get("status"), ["draft", "active", "archived"], "draft"), vis, JSON.stringify(meta), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "lesson_plan.create", id, JSON.stringify({ classId: classId || null, shared: shared.length }), stamp],
    },
  ]);
  await notifyStaff(shared, `Lesson plan shared: ${title}`, `${user.name} shared a lesson plan with you.`, `/teacher-tools/plans/${id}`);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/plans/${id}`);
}

export async function updateLessonPlan(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("lesson_id"), 80);
  const rec = await getRecord(id, "lesson_plan");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this lesson plan.");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const shared = await validStaffIds(user, sharedIds(formData));
  const meta = parseMeta<SharedMeta>(rec.meta, {});
  const nextMeta = {
    ...meta,
    class_id: classId || null,
    objectives: clean(formData.get("objectives"), 4000),
    standards: clean(formData.get("standards"), 2000),
    materials: clean(formData.get("materials"), 3000),
    differentiation: clean(formData.get("differentiation"), 3000),
    assessment: clean(formData.get("assessment"), 3000),
    shared_with: shared,
    version: Number(meta.version || 1) + 1,
  };
  const vis = visibility(formData.get("visibility"), classId ? "class" : "private");
  if (vis === "class" && !classId) redirect(`/teacher-tools/plans/${id}?error=Choose+a+class+for+class+visibility`);
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
      params: [clean(formData.get("title"), 160) || rec.title, String(nextMeta.objectives).slice(0, 160) || rec.subtitle, clean(formData.get("body"), 12000), status(formData.get("status"), ["draft", "active", "archived"], rec.status), vis, JSON.stringify(nextMeta), stamp, id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), rec.school_id, user.id, "lesson_plan.update", id, JSON.stringify({ version: nextMeta.version }), stamp],
    },
  ]);
  await notifyStaff(shared, `Lesson plan updated: ${rec.title}`, `${user.name} updated a shared lesson plan.`, `/teacher-tools/plans/${id}`);
  revalidatePath("/teacher-tools");
  revalidatePath(`/teacher-tools/plans/${id}`);
  redirect(`/teacher-tools/plans/${id}?saved=1`);
}

export async function deleteLessonPlan(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("lesson_id"), 80);
  const rec = await getRecord(id, "lesson_plan");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this lesson plan.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "lesson_plan.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=plans&deleted=1");
}

/* ----------------------------- Teaching materials ---------------------------- */

export async function createMaterial(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/teacher-tools?tab=materials&error=Add+a+material+title");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const url = safeHttps(formData.get("url"));
  if (formData.get("url") && !url) redirect("/teacher-tools?tab=materials&error=Use+a+valid+https+link");
  const fileId = clean(formData.get("file_id"), 80);
  let fileName = "";
  if (fileId) {
    const file = await one<{ name: string }>("SELECT name FROM files WHERE id = ? AND school_id = ? AND deleted_at IS NULL", fileId, schoolId);
    if (!file) redirect("/teacher-tools?tab=materials&error=That+file+is+not+available+in+your+school");
    fileName = file.name;
  }
  const vis = visibility(formData.get("visibility"), classId ? "class" : "private");
  if (vis === "class" && !classId) redirect("/teacher-tools?tab=materials&error=Choose+a+class+for+class+visibility");
  const id = uid("material_");
  const meta = {
    class_id: classId || null,
    kind: ["link", "file", "note"].includes(String(formData.get("kind"))) ? String(formData.get("kind")) : "link",
    url,
    file_id: fileId || null,
    file_name: fileName || null,
    tags: clean(formData.get("tags"), 300).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12),
  };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "teaching_material", user.id, title, fileName || meta.kind, clean(formData.get("description"), 6000), "active", vis, JSON.stringify(meta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teaching_material.create", id, JSON.stringify({ kind: meta.kind, classId: classId || null }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/materials/${id}`);
}

export async function updateMaterial(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("material_id"), 80);
  const rec = await getRecord(id, "teaching_material");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this material.");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const url = safeHttps(formData.get("url"));
  if (formData.get("url") && !url) redirect(`/teacher-tools/materials/${id}?error=Use+a+valid+https+link`);
  const fileId = clean(formData.get("file_id"), 80);
  let fileName = "";
  if (fileId) {
    const file = await one<{ name: string }>("SELECT name FROM files WHERE id = ? AND school_id = ? AND deleted_at IS NULL", fileId, rec.school_id);
    if (!file) redirect(`/teacher-tools/materials/${id}?error=That+file+is+not+available+in+your+school`);
    fileName = file.name;
  }
  const meta = parseMeta<Record<string, unknown>>(rec.meta, {});
  const nextMeta = { ...meta, class_id: classId || null, url, file_id: fileId || null, file_name: fileName || null, tags: clean(formData.get("tags"), 300).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12) };
  const vis = visibility(formData.get("visibility"), classId ? "class" : "private");
  if (vis === "class" && !classId) redirect(`/teacher-tools/materials/${id}?error=Choose+a+class+for+class+visibility`);
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || rec.title, fileName || String(meta.kind || "link"), clean(formData.get("description"), 6000), vis, JSON.stringify(nextMeta), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teaching_material.update", id, null, stamp] },
  ]);
  revalidatePath("/teacher-tools");
  revalidatePath(`/teacher-tools/materials/${id}`);
  redirect(`/teacher-tools/materials/${id}?saved=1`);
}

export async function deleteMaterial(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("material_id"), 80);
  const rec = await getRecord(id, "teaching_material");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this material.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teaching_material.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=materials&deleted=1");
}

/* ------------------------------ Prep checklists ----------------------------- */

export async function createPrepChecklist(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/teacher-tools?tab=prep&error=Add+a+checklist+title");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const items = lines(formData.get("items")).map((label) => ({ id: uid("item_"), label }));
  if (!items.length) redirect("/teacher-tools?tab=prep&error=Add+at+least+one+checklist+item");
  const shared = await validStaffIds(user, sharedIds(formData));
  const id = uid("prep_");
  const meta = { class_id: classId || null, due_date: clean(formData.get("due_date"), 20), items, shared_with: shared };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "prep_checklist", user.id, title, `${items.length} item${items.length === 1 ? "" : "s"}`, clean(formData.get("notes"), 4000), "open", classId ? "class" : "private", JSON.stringify(meta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "prep_checklist.create", id, JSON.stringify({ items: items.length, shared: shared.length }), stamp] },
  ]);
  await notifyStaff(shared, `Prep checklist shared: ${title}`, `${user.name} shared a classroom preparation checklist.`, `/teacher-tools/prep/${id}`);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/prep/${id}`);
}

export async function updatePrepChecklist(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("checklist_id"), 80);
  const rec = await getRecord(id, "prep_checklist");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this checklist.");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const oldMeta = parseMeta<{ items?: Array<{ id: string; label: string }> }>(rec.meta, {});
  const oldByLabel = new Map((oldMeta.items || []).map((item) => [item.label, item.id]));
  const items = lines(formData.get("items")).map((label) => ({ id: oldByLabel.get(label) || uid("item_"), label }));
  if (!items.length) redirect(`/teacher-tools/prep/${id}?error=Add+at+least+one+checklist+item`);
  const shared = await validStaffIds(user, sharedIds(formData));
  const meta = { class_id: classId || null, due_date: clean(formData.get("due_date"), 20), items, shared_with: shared };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || rec.title, `${items.length} item${items.length === 1 ? "" : "s"}`, clean(formData.get("notes"), 4000), classId ? "class" : "private", JSON.stringify(meta), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "prep_checklist.update", id, JSON.stringify({ items: items.length }), stamp] },
  ]);
  await notifyStaff(shared, `Prep checklist updated: ${rec.title}`, `${user.name} updated a shared checklist.`, `/teacher-tools/prep/${id}`);
  revalidatePath(`/teacher-tools/prep/${id}`);
  redirect(`/teacher-tools/prep/${id}?saved=1`);
}

export async function togglePrepItem(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("checklist_id"), 80);
  const itemId = clean(formData.get("item_id"), 80);
  const rec = await getRecord(id, "prep_checklist");
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Checklist not found in your school.");
  const meta = parseMeta<{ items?: Array<{ id: string }>; class_id?: string; shared_with?: string[] }>(rec.meta, {});
  if (!meta.items?.some((item) => item.id === itemId)) throw new Error("Checklist item not found.");
  const response = await one<{ id: string; data: string | null }>("SELECT id, data FROM record_responses WHERE record_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", id, user.id);
  const data = parseMeta<{ completed?: string[] }>(response?.data, {});
  const completed = new Set(Array.isArray(data.completed) ? data.completed : []);
  if (completed.has(itemId)) completed.delete(itemId); else completed.add(itemId);
  const stamp = now();
  if (response) {
    await batch([{ sql: "UPDATE record_responses SET data = ? WHERE id = ?", params: [JSON.stringify({ completed: [...completed] }), response.id] }]);
  } else {
    await batch([{ sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)", params: [uid("resp_"), id, user.id, JSON.stringify({ completed: [...completed] }), stamp] }]);
  }
  await logAudit(user.id, rec.school_id, "prep_checklist.toggle", id, { itemId, completed: completed.has(itemId) });
  revalidatePath(`/teacher-tools/prep/${id}`);
}

export async function deletePrepChecklist(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("checklist_id"), 80);
  const rec = await getRecord(id, "prep_checklist");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this checklist.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "prep_checklist.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=prep&deleted=1");
}

/* --------------------------- Differentiation groups -------------------------- */

export async function createDifferentiationGroup(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  const classId = clean(formData.get("class_id"), 80);
  if (!title || !classId) redirect("/teacher-tools?tab=groups&error=Add+a+group+name+and+class");
  await assertClass(user, classId);
  const ids = formData.getAll("student_ids").map(String).filter(Boolean).slice(0, 60);
  if (!ids.length) redirect("/teacher-tools?tab=groups&error=Choose+at+least+one+student");
  const enrolled = await all<{ user_id: string; name: string }>(
    `SELECT e.user_id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.role = 'student' AND e.user_id IN (${ids.map(() => "?").join(",")})`,
    classId, ...ids
  );
  if (enrolled.length !== ids.length) redirect("/teacher-tools?tab=groups&error=One+or+more+students+are+not+enrolled+in+that+class");
  const id = uid("diff_");
  const meta = {
    class_id: classId,
    tier: clean(formData.get("tier"), 80) || "Targeted support",
    strategy: clean(formData.get("strategy"), 4000),
    students: enrolled.map((s) => ({ id: s.user_id, name: s.name })),
  };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "differentiation_group", user.id, title, meta.tier, clean(formData.get("notes"), 6000), "active", "class", JSON.stringify(meta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "differentiation_group.create", id, JSON.stringify({ classId, students: enrolled.length }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/groups/${id}`);
}

export async function updateDifferentiationGroup(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("group_id"), 80);
  const rec = await getRecord(id, "differentiation_group");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this group.");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const ids = formData.getAll("student_ids").map(String).filter(Boolean).slice(0, 60);
  const enrolled = ids.length ? await all<{ user_id: string; name: string }>(
    `SELECT e.user_id, u.name FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.role = 'student' AND e.user_id IN (${ids.map(() => "?").join(",")})`,
    classId, ...ids
  ) : [];
  const meta = parseMeta<Record<string, unknown>>(rec.meta, {});
  const nextMeta = { ...meta, class_id: classId, tier: clean(formData.get("tier"), 80) || "Targeted support", strategy: clean(formData.get("strategy"), 4000), students: enrolled.map((s) => ({ id: s.user_id, name: s.name })) };
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || rec.title, nextMeta.tier, clean(formData.get("notes"), 6000), JSON.stringify(nextMeta), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "differentiation_group.update", id, null, stamp] },
  ]);
  revalidatePath("/teacher-tools");
  revalidatePath(`/teacher-tools/groups/${id}`);
  redirect(`/teacher-tools/groups/${id}?saved=1`);
}

export async function deleteDifferentiationGroup(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("group_id"), 80);
  const rec = await getRecord(id, "differentiation_group");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this group.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "differentiation_group.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=groups&deleted=1");
}

/* -------------------------------- Teacher tasks ------------------------------ */

export async function createTeacherTask(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 180);
  if (!title) redirect("/teacher-tools?tab=tasks&error=Add+a+task+title");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const id = uid("task_");
  const meta = { class_id: classId || null, due_date: clean(formData.get("due_date"), 20), notes: clean(formData.get("notes"), 3000) };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "teacher_task", user.id, title, clean(formData.get("priority"), 20) || "normal", clean(formData.get("notes"), 3000), "open", "private", JSON.stringify(meta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_task.create", id, JSON.stringify({ priority: clean(formData.get("priority"), 20) || "normal" }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=tasks&created=1");
}

export async function updateTeacherTask(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("task_id"), 80);
  const rec = await getRecord(id, "teacher_task");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can update this task.");
  const nextStatus = status(formData.get("status"), ["open", "doing", "done"], rec.status);
  const meta = parseMeta<Record<string, unknown>>(rec.meta, {});
  const nextTitle = formData.has("title") ? clean(formData.get("title"), 180) || rec.title : rec.title;
  const nextPriority = formData.has("priority") ? clean(formData.get("priority"), 20) || rec.subtitle || "normal" : rec.subtitle || "normal";
  const nextNotes = formData.has("notes") ? clean(formData.get("notes"), 3000) : rec.body || "";
  const nextDue = formData.has("due_date") ? clean(formData.get("due_date"), 20) : String(meta.due_date || "");
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [nextTitle, nextPriority, nextNotes, nextStatus, JSON.stringify({ ...meta, due_date: nextDue }), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_task.update", id, JSON.stringify({ status: nextStatus }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=tasks&saved=1");
}

export async function deleteTeacherTask(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("task_id"), 80);
  const rec = await getRecord(id, "teacher_task");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this task.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_task.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=tasks&deleted=1");
}

/* -------------------------------- Feedback bank ------------------------------ */

export async function createFeedbackItem(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const label = clean(formData.get("label"), 120);
  const text = clean(formData.get("text"), 3000);
  if (!label || !text) redirect("/teacher-tools?tab=feedback&error=Add+a+label+and+feedback+text");
  const id = uid("feedback_");
  const vis = visibility(formData.get("visibility"), "private");
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "feedback_bank", user.id, label, clean(formData.get("category"), 80) || "General", text, "active", vis, JSON.stringify({ category: clean(formData.get("category"), 80) || "General" }), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "feedback_bank.create", id, JSON.stringify({ visibility: vis }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=feedback&created=1");
}

export async function updateFeedbackItem(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("feedback_id"), 80);
  const rec = await getRecord(id, "feedback_bank");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this feedback item.");
  const label = clean(formData.get("label"), 120);
  const text = clean(formData.get("text"), 3000);
  if (!label || !text) redirect("/teacher-tools?tab=feedback&error=Add+a+label+and+feedback+text");
  const vis = visibility(formData.get("visibility"), "private");
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [label, clean(formData.get("category"), 80) || "General", text, vis, JSON.stringify({ category: clean(formData.get("category"), 80) || "General" }), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "feedback_bank.update", id, JSON.stringify({ visibility: vis }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=feedback&saved=1");
}

export async function deleteFeedbackItem(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("feedback_id"), 80);
  const rec = await getRecord(id, "feedback_bank");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this feedback item.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "feedback_bank.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=feedback&deleted=1");
}

/* ------------------------------ Collaboration -------------------------------- */

export async function createCollabNote(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 180);
  if (!title) redirect("/teacher-tools?tab=collab&error=Add+a+note+title");
  const classId = clean(formData.get("class_id"), 80);
  await assertClass(user, classId);
  const shared = await validStaffIds(user, sharedIds(formData));
  const id = uid("collab_");
  const meta = { class_id: classId || null, shared_with: shared };
  const stamp = now();
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "teacher_collab", user.id, title, classId ? "Class collaboration" : "Staff collaboration", clean(formData.get("body"), 8000), "open", "private", JSON.stringify(meta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_collab.create", id, JSON.stringify({ shared: shared.length }), stamp] },
  ]);
  await notifyStaff(shared, `Collaboration note: ${title}`, `${user.name} shared a teacher collaboration note.`, `/teacher-tools/collab/${id}`);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/collab/${id}`);
}

export async function addCollabReply(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("note_id"), 80);
  const body = clean(formData.get("body"), 5000);
  const rec = await getRecord(id, "teacher_collab");
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Collaboration note not found in your school.");
  const meta = parseMeta<SharedMeta>(rec.meta, {});
  const allowed = rec.owner_id === user.id || isSchoolAdmin(user) || (meta.shared_with || []).includes(user.id);
  if (!allowed) throw new Error("You do not have access to this collaboration note.");
  if (!body) redirect(`/teacher-tools/collab/${id}?error=Write+a+reply`);
  const stamp = now();
  await batch([
    { sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)", params: [uid("resp_"), id, user.id, JSON.stringify({ body, author_id: user.id, author_name: user.name, created_at: stamp }), stamp] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_collab.reply", id, null, stamp] },
  ]);
  const recipients = [rec.owner_id, ...(meta.shared_with || [])].filter((uidValue) => uidValue && uidValue !== user.id);
  await notifyStaff([...new Set(recipients)], `New reply: ${rec.title}`, `${user.name} replied to a collaboration note.`, `/teacher-tools/collab/${id}`);
  revalidatePath(`/teacher-tools/collab/${id}`);
  redirect(`/teacher-tools/collab/${id}?replied=1`);
}

export async function resolveCollabNote(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("note_id"), 80);
  const rec = await getRecord(id, "teacher_collab");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can resolve this note.");
  const next = rec.status === "resolved" ? "open" : "resolved";
  await batch([
    { sql: "UPDATE records SET status = ?, updated_at = ? WHERE id = ?", params: [next, now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_collab.status", id, JSON.stringify({ status: next }), now()] },
  ]);
  revalidatePath(`/teacher-tools/collab/${id}`);
  redirect(`/teacher-tools/collab/${id}?saved=1`);
}

export async function deleteCollabNote(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("note_id"), 80);
  const rec = await getRecord(id, "teacher_collab");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this note.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_collab.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=collab&deleted=1");
}

/* --------------------------------- Templates --------------------------------- */

export async function createTeacherTemplate(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/teacher-tools?tab=templates&error=Add+a+template+title");
  const kind = ["lesson", "prep", "task", "feedback"].includes(String(formData.get("kind"))) ? String(formData.get("kind")) : "lesson";
  const id = uid("template_");
  const meta = {
    kind,
    objectives: clean(formData.get("objectives"), 4000),
    standards: clean(formData.get("standards"), 2000),
    materials: clean(formData.get("materials"), 3000),
    differentiation: clean(formData.get("differentiation"), 3000),
    assessment: clean(formData.get("assessment"), 3000),
    items: lines(formData.get("items")),
    priority: clean(formData.get("priority"), 20) || "normal",
    feedback_text: clean(formData.get("feedback_text"), 3000),
  };
  const stamp = now();
  const reviewMeta = { ...meta, category: "Other", tags: [], pinned: false, shared_with: [], review_note: "", reviewed_by: "", reviewed_at: "", published_at: null };
  await batch([
    {
      sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      params: [id, schoolId, "teacher_template", user.id, title, kind, clean(formData.get("description"), 3000), "draft", visibility(formData.get("visibility"), "private"), JSON.stringify(reviewMeta), stamp, stamp],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_template.create", id, JSON.stringify({ kind, visibility: "private", status: "draft" }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  revalidatePath("/teacher-tools/templates");
  redirect(`/teacher-tools/templates?template=${encodeURIComponent(id)}&created=1`);
}

export async function updateTeacherTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("template_id"), 80);
  const rec = await getRecord(id, "teacher_template");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can edit this template.");
  const meta = parseMeta<Record<string, unknown>>(rec.meta, {});
  const nextMeta = {
    ...meta,
    objectives: clean(formData.get("objectives"), 4000),
    standards: clean(formData.get("standards"), 2000),
    materials: clean(formData.get("materials"), 3000),
    differentiation: clean(formData.get("differentiation"), 3000),
    assessment: clean(formData.get("assessment"), 3000),
    items: lines(formData.get("items")),
    priority: clean(formData.get("priority"), 20) || "normal",
    feedback_text: clean(formData.get("feedback_text"), 3000),
  };
  const wasPublished = ["published", "active"].includes(rec.status);
  const vis = wasPublished ? "private" : visibility(formData.get("visibility"), "private");
  const stamp = now();
  await batch([
    { sql: "UPDATE records SET title = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || rec.title, clean(formData.get("description"), 3000), wasPublished ? "draft" : rec.status, vis, JSON.stringify(wasPublished ? { ...nextMeta, shared_with: [], review_note: "", reviewed_by: "", reviewed_at: "", published_at: null } : nextMeta), stamp, id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_template.update", id, wasPublished ? JSON.stringify({ returned_to_draft: true }) : null, stamp] },
  ]);
  revalidatePath("/teacher-tools");
  revalidatePath("/teacher-tools/templates");
  redirect(`/teacher-tools/templates?template=${encodeURIComponent(id)}&saved=1`);
}

export async function applyTeacherTemplate(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireStaff(user);
  const id = clean(formData.get("template_id"), 80);
  const rec = await getRecord(id, "teacher_template");
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Template not found in your school.");
  if (!canReadTemplate(user, rec)) throw new Error("This teaching template is not shared with you.");
  const meta = parseMeta<SharedMeta>(rec.meta, {});
  const kind = String(meta.kind || "lesson");
  const newId = uid(kind === "prep" ? "prep_" : kind === "task" ? "task_" : kind === "feedback" ? "feedback_" : "lesson_");
  const stamp = now();
  if (kind === "prep") {
    const items = Array.isArray(meta.items) ? (meta.items as string[]).map((label) => ({ id: uid("item_"), label: String(label) })) : [];
    await batch([
      { sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", params: [newId, schoolId, "prep_checklist", user.id, `From template: ${rec.title}`, `${items.length} items`, rec.body, "open", "private", JSON.stringify({ class_id: null, items, shared_with: [] }), stamp, stamp] },
      { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_template.apply", newId, JSON.stringify({ template: id, kind }), stamp] },
    ]);
    revalidatePath("/teacher-tools");
    redirect(`/teacher-tools/prep/${newId}`);
  }
  if (kind === "task") {
    await batch([
      { sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", params: [newId, schoolId, "teacher_task", user.id, `From template: ${rec.title}`, String(meta.priority || "normal"), rec.body, "open", "private", JSON.stringify({ class_id: null, due_date: "", notes: rec.body }), stamp, stamp] },
      { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_template.apply", newId, JSON.stringify({ template: id, kind }), stamp] },
    ]);
    revalidatePath("/teacher-tools");
    redirect("/teacher-tools?tab=tasks&created=1");
  }
  if (kind === "feedback") {
    await batch([
      { sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", params: [newId, schoolId, "feedback_bank", user.id, `From template: ${rec.title}`, "Template", String(meta.feedback_text || rec.body || ""), "active", "private", JSON.stringify({ category: "Template" }), stamp, stamp] },
      { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_template.apply", newId, JSON.stringify({ template: id, kind }), stamp] },
    ]);
    revalidatePath("/teacher-tools");
    redirect("/teacher-tools?tab=feedback&created=1");
  }
  await batch([
    { sql: "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", params: [newId, schoolId, "lesson_plan", user.id, `From template: ${rec.title}`, String(meta.objectives || "").slice(0, 160) || "Lesson plan", rec.body, "draft", "private", JSON.stringify({ class_id: null, objectives: meta.objectives || "", standards: meta.standards || "", materials: meta.materials || "", differentiation: meta.differentiation || "", assessment: meta.assessment || "", shared_with: [], version: 1 }), stamp, stamp] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "teacher_template.apply", newId, JSON.stringify({ template: id, kind: "lesson" }), stamp] },
  ]);
  revalidatePath("/teacher-tools");
  redirect(`/teacher-tools/plans/${newId}`);
}

export async function deleteTeacherTemplate(formData: FormData) {
  const user = await requireUser();
  requireStaff(user);
  const id = clean(formData.get("template_id"), 80);
  const rec = await getRecord(id, "teacher_template");
  if (!rec || !canManage(user, rec)) throw new Error("Only the owner or a school administrator can delete this template.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), rec.school_id, user.id, "teacher_template.delete", id, null, now()] },
  ]);
  revalidatePath("/teacher-tools");
  redirect("/teacher-tools?tab=templates&deleted=1");
}
