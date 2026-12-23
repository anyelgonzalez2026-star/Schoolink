"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";

type AssignmentRow = {
  id: string; class_id: string; school_id: string; title: string; teacher_id: string;
};
type GroupRow = {
  id: string; school_id: string; owner_id: string; title: string; status: string;
  visibility: string; meta: string | null; created_at: string; updated_at: string;
};
type GroupMeta = {
  assignment_id?: string; class_id?: string; member_ids?: string[];
  reviewed_by?: string; reviewed_by_name?: string; reviewed_at?: string; review_note?: string;
};

function text(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function parseMeta(value: string | null): GroupMeta {
  try { return JSON.parse(value || "{}") as GroupMeta; } catch { return {}; }
}

async function assignmentFor(user: SessionUser, assignmentId: string): Promise<AssignmentRow> {
  const assignment = await one<AssignmentRow>(
    `SELECT a.id, a.class_id, a.school_id, a.title, c.teacher_id
     FROM assignments a JOIN classes c ON c.id = a.class_id WHERE a.id = ?`,
    assignmentId
  );
  if (!assignment || !user.school_id || assignment.school_id !== user.school_id) {
    throw new Error("Assignment not found in your school.");
  }
  if (assignment.teacher_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the class teacher or a school administrator can manage group assignments.");
  }
  return assignment;
}

async function groupsFor(assignmentId: string, schoolId: string): Promise<GroupRow[]> {
  return all<GroupRow>(
    `SELECT id, school_id, owner_id, title, status, visibility, meta, created_at, updated_at
     FROM records WHERE app = 'assignment_group' AND school_id = ?
       AND (meta::jsonb ->> 'assignment_id') = ? ORDER BY created_at`,
    schoolId, assignmentId
  );
}

async function rosterIds(classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT user_id AS id FROM enrollments WHERE class_id = ? AND role = 'student' AND status = 'enrolled'",
    classId
  );
  return rows.map((row) => row.id);
}

function cleanMembers(ids: string[], roster: Set<string>): string[] {
  return [...new Set(ids)].filter((id) => roster.has(id)).sort();
}

async function assertUniqueName(assignmentId: string, schoolId: string, name: string, exceptId = "") {
  const existing = await all<{ id: string; title: string }>(
    `SELECT id, title FROM records WHERE app = 'assignment_group' AND school_id = ?
       AND (meta::jsonb ->> 'assignment_id') = ?`,
    schoolId, assignmentId
  );
  if (existing.some((row) => row.id !== exceptId && row.title.toLowerCase() === name.toLowerCase())) {
    throw new Error("A group with that name already exists for this assignment.");
  }
}

function groupPath(assignmentId: string): string {
  return `/assignments/${assignmentId}/groups`;
}

export async function createAssignmentGroupAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const assignment = await assignmentFor(user, assignmentId);
  const name = text(formData.get("name"), 100);
  if (!name) redirect(`${groupPath(assignmentId)}?error=Group+name+is+required`);
  await assertUniqueName(assignment.id, assignment.school_id, name);
  const roster = new Set(await rosterIds(assignment.class_id));
  const members = cleanMembers(formData.getAll("members").map(String), roster);
  if (!members.length) redirect(`${groupPath(assignmentId)}?error=Choose+at+least+one+enrolled+student`);
  const id = uid("agrp_");
  const stamp = now();
  const meta: GroupMeta = { assignment_id: assignment.id, class_id: assignment.class_id, member_ids: members };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, assignment.school_id, "assignment_group", user.id, name, assignment.title, null, "draft", "staff", JSON.stringify(meta), stamp, stamp);
  await logAudit(user.id, user.school_id, "assignment.group.create", assignment.id, { groupId: id, members: members.length, title: name });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=created`);
}

export async function updateAssignmentGroupAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const groupId = text(formData.get("group_id"), 80);
  const group = await one<GroupRow>(
    "SELECT * FROM records WHERE id = ? AND app = 'assignment_group' AND school_id = ?",
    groupId, user.school_id || ""
  );
  const assignment = await assignmentFor(user, assignmentId);
  if (!group || parseMeta(group.meta).assignment_id !== assignment.id) throw new Error("Group not found for this assignment.");
  const name = text(formData.get("name"), 100);
  if (!name) redirect(`${groupPath(assignmentId)}?error=Group+name+is+required`);
  await assertUniqueName(assignment.id, assignment.school_id, name, group.id);
  const roster = new Set(await rosterIds(assignment.class_id));
  const members = cleanMembers(formData.getAll("members").map(String), roster);
  if (!members.length) redirect(`${groupPath(assignmentId)}?error=Choose+at+least+one+enrolled+student`);
  const previous = parseMeta(group.meta);
  const meta: GroupMeta = { ...previous, assignment_id: assignment.id, class_id: assignment.class_id, member_ids: members };
  await db.prepare("UPDATE records SET title = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(name, JSON.stringify(meta), now(), group.id, assignment.school_id);
  await logAudit(user.id, user.school_id, "assignment.group.edit", assignment.id, { groupId: group.id, title: name, members: members.length });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=edited`);
}

export async function autoSplitAssignmentGroupsAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const assignment = await assignmentFor(user, assignmentId);
  const requestedSize = Number(formData.get("group_size") || 4);
  const size = Number.isFinite(requestedSize) ? Math.min(8, Math.max(2, Math.trunc(requestedSize))) : 4;
  const existing = await groupsFor(assignment.id, assignment.school_id);
  if (existing.some((group) => group.status === "published")) {
    redirect(`${groupPath(assignmentId)}?error=Published+groups+cannot+be+replaced.+Edit+them+individually`);
  }
  const roster = await rosterIds(assignment.class_id);
  if (!roster.length) redirect(`${groupPath(assignmentId)}?error=No+enrolled+students+to+group`);
  for (const group of existing) {
    await db.prepare("DELETE FROM records WHERE id = ? AND app = 'assignment_group' AND school_id = ?")
      .run(group.id, assignment.school_id);
  }
  const shuffled = [...roster];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const count = Math.ceil(shuffled.length / size);
  for (let index = 0; index < count; index++) {
    const id = uid("agrp_");
    const stamp = now();
    const members = shuffled.slice(index * size, index * size + size);
    const meta: GroupMeta = { assignment_id: assignment.id, class_id: assignment.class_id, member_ids: members };
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(id, assignment.school_id, "assignment_group", user.id, `Group ${index + 1}`, assignment.title, null, "draft", "staff", JSON.stringify(meta), stamp, stamp);
  }
  await logAudit(user.id, user.school_id, "assignment.group.organize", assignment.id, { groups: count, students: shuffled.length, size });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=organized`);
}

export async function shareAssignmentGroupsAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const assignment = await assignmentFor(user, assignmentId);
  const groups = await groupsFor(assignment.id, assignment.school_id);
  if (!groups.length) redirect(`${groupPath(assignmentId)}?error=Create+groups+before+sharing`);
  const roster = new Set(await rosterIds(assignment.class_id));
  const seen = new Set<string>();
  for (const group of groups) {
    const members = parseMeta(group.meta).member_ids || [];
    if (!members.length) redirect(`${groupPath(assignmentId)}?error=Every+group+needs+at+least+one+member`);
    for (const member of members) {
      if (!roster.has(member)) redirect(`${groupPath(assignmentId)}?error=A+group+has+a+student+outside+this+class`);
      if (seen.has(member)) redirect(`${groupPath(assignmentId)}?error=A+student+is+in+more+than+one+group`);
      seen.add(member);
    }
  }
  if (seen.size !== roster.size) redirect(`${groupPath(assignmentId)}?error=Put+every+enrolled+student+in+exactly+one+group`);
  const stamp = now();
  for (const group of groups) {
    const meta = { ...parseMeta(group.meta), shared_at: stamp, shared_by: user.id };
    await db.prepare("UPDATE records SET status = 'published', visibility = 'class', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
      .run(JSON.stringify(meta), stamp, group.id, assignment.school_id);
  }
  await logAudit(user.id, user.school_id, "assignment.group.share", assignment.id, { groups: groups.length, students: seen.size });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=shared`);
}

export async function reviewAssignmentGroupsAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const assignment = await assignmentFor(user, assignmentId);
  const note = text(formData.get("review_note"), 1000);
  if (!note) redirect(`${groupPath(assignmentId)}?error=Add+a+review+note`);
  const groups = await groupsFor(assignment.id, assignment.school_id);
  if (!groups.length || groups.some((group) => group.status !== "published")) {
    redirect(`${groupPath(assignmentId)}?error=Share+the+groups+before+reviewing+them`);
  }
  const stamp = now();
  for (const group of groups) {
    const meta = {
      ...parseMeta(group.meta), reviewed_by: user.id, reviewed_by_name: user.name,
      reviewed_at: stamp, review_note: note,
    };
    await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
      .run(JSON.stringify(meta), stamp, group.id, assignment.school_id);
  }
  await logAudit(user.id, user.school_id, "assignment.group.review", assignment.id, { groups: groups.length, note });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=reviewed`);
}

const TEMPLATE_APP = "assignment_template";
type TemplateMeta = {
  type?: string; points?: number; rubric?: string; shared_with?: string[];
  review_note?: string; reviewed_by?: string; reviewed_at?: string; created_from?: string;
};
function templateMeta(value: string | null): TemplateMeta {
  try { return JSON.parse(value || "{}") as TemplateMeta; } catch { return {}; }
}
function staffRole(role: string): boolean {
  return ["teacher", "assistant", "substitute", "admin", "principal", "it_admin"].includes(role);
}
async function templateFor(user: SessionUser, templateId: string) {
  const row = await one<Record<string, string>>(
    "SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", templateId, TEMPLATE_APP, user.school_id || ""
  );
  if (!row) throw new Error("Template not found in your school.");
  const meta = templateMeta(row.meta || null);
  const shared = meta.shared_with || [];
  if (row.owner_id !== user.id && !isSchoolAdmin(user) && !shared.includes(user.id)) throw new Error("This template is not shared with you.");
  return { row, meta, canManage: row.owner_id === user.id || isSchoolAdmin(user) };
}

// ------------------------------------------------------------ Assignment templates

export async function createAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  if (!staffRole(user.role) || !user.school_id) redirect("/assignments/templates?error=Staff+access+is+required");
  let title = text(formData.get("title"), 180);
  let body = text(formData.get("instructions"), 8000);
  let type = text(formData.get("type"), 40) || "homework";
  let points = Math.min(1000, Math.max(1, Number(formData.get("points") || 100) || 100));
  let rubric = text(formData.get("rubric"), 4000);
  const sourceId = text(formData.get("assignment_id"), 80);
  if (sourceId) {
    const source = await one<{ title: string; instructions: string; type: string; points: number; rubric: string | null }>(
      "SELECT title, instructions, type, points, rubric FROM assignments WHERE id = ? AND school_id = ?", sourceId, user.school_id
    );
    if (!source) redirect(`/assignments/templates?error=${encodeURIComponent("Source assignment not found.")}`);
    title = title || source.title;
    body = body || source.instructions || "";
    type = source.type;
    points = source.points;
    rubric = rubric || source.rubric || "";
  }
  if (!title) redirect(`/assignments/templates?error=${encodeURIComponent("Add a template title.")}`);
  const id = uid("atpl_");
  const stamp = now();
  const meta: TemplateMeta = { type, points, rubric, shared_with: [], review_note: "", created_from: sourceId || "" };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, TEMPLATE_APP, user.id, title, type, body, "draft", "private", JSON.stringify(meta), stamp, stamp);
  await logAudit(user.id, user.school_id, "assignment.template.create", id, { title, type, points });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${id}&created=1`);
}

export async function updateAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const { row, canManage } = await templateFor(user, templateId);
  if (!canManage) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the owner or an administrator can edit this template.")}`);
  const title = text(formData.get("title"), 180);
  const body = text(formData.get("instructions"), 8000);
  const type = text(formData.get("type"), 40) || "homework";
  const points = Math.min(1000, Math.max(1, Number(formData.get("points") || 100) || 100));
  const rubric = text(formData.get("rubric"), 4000);
  if (!title) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Add a template title.")}`);
  const meta = templateMeta(row.meta || null);
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(title, type, body, JSON.stringify({ ...meta, type, points, rubric, review_note: row.status === "published" ? "" : meta.review_note || "" }), now(), templateId, user.school_id || "");
  await logAudit(user.id, user.school_id, "assignment.template.edit", templateId, { title, type, points });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${templateId}&updated=1`);
}

export async function organizeAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const { row, meta, canManage } = await templateFor(user, templateId);
  if (!canManage) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the owner or an administrator can duplicate this template.")}`);
  const id = uid("atpl_");
  const stamp = now();
  const copy: TemplateMeta = { ...meta, shared_with: [], review_note: "", created_from: row.id };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id || "", TEMPLATE_APP, user.id, `${row.title} copy`.slice(0, 180), row.subtitle, row.body, "draft", "private", JSON.stringify(copy), stamp, stamp);
  await logAudit(user.id, user.school_id, "assignment.template.organize", templateId, { duplicate: id });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${id}&organized=1`);
}

export async function shareAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const { meta, canManage } = await templateFor(user, templateId);
  if (!canManage) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the owner or an administrator can share this template.")}`);
  const requested = formData.getAll("staff_ids").map(String).filter(Boolean);
  const shared = requested.length
    ? (await all<{ id: string }>(
      `SELECT id FROM users WHERE school_id = ? AND id IN (${requested.map(() => "?").join(",")}) AND role IN ('teacher','assistant','substitute','admin','principal','it_admin')`,
      user.school_id, ...requested
    )).map((row) => row.id)
    : [];
  await db.prepare("UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(shared.length ? "staff" : "private", JSON.stringify({ ...meta, shared_with: shared }), now(), templateId, user.school_id || "");
  await logAudit(user.id, user.school_id, "assignment.template.share", templateId, { recipients: shared.length });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${templateId}&shared=1`);
}

export async function reviewAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const { meta, canManage } = await templateFor(user, templateId);
  if (!canManage) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the owner or an administrator can review this template.")}`);
  const decision = String(formData.get("decision")) === "publish" ? "published" : "draft";
  const note = text(formData.get("review_note"), 1000);
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(decision, JSON.stringify({ ...meta, review_note: note, reviewed_by: user.id, reviewed_at: now() }), now(), templateId, user.school_id || "");
  await logAudit(user.id, user.school_id, "assignment.template.review", templateId, { decision, note: note.slice(0, 200) });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${templateId}&reviewed=1`);
}

export async function notifyAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const { row, meta, canManage } = await templateFor(user, templateId);
  if (!canManage) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the owner or an administrator can notify staff.")}`);
  if (row.status !== "published") redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Publish the template before notifying staff.")}`);
  const targets = (meta.shared_with || []).filter((id) => id !== user.id);
  if (!targets.length) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Share the template with staff before notifying them.")}`);
  await notify(targets, {
    category: "assignments", title: `Assignment template: ${row.title}`,
    body: `${row.subtitle || "Template"} · ${row.body.slice(0, 140)}`, priority: "normal",
    link: `/assignments/templates?template=${templateId}`,
  });
  await logAudit(user.id, user.school_id, "assignment.template.notify", templateId, { recipients: targets.length });
  revalidatePath("/assignments/templates");
  redirect(`/assignments/templates?template=${templateId}&notified=${targets.length}`);
}

export async function applyAssignmentTemplateAction(formData: FormData) {
  const user = await requireUser();
  const templateId = text(formData.get("template_id"), 80);
  const classId = text(formData.get("class_id"), 80);
  const { row, meta } = await templateFor(user, templateId);
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ? AND archived = 0", classId
  );
  if (!cls || cls.school_id !== user.school_id) redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Choose a class in your school.")}`);
  const coTeacher = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher'", classId, user.id);
  if (cls.teacher_id !== user.id && !coTeacher && !isSchoolAdmin(user)) {
    redirect(`/assignments/templates?template=${templateId}&error=${encodeURIComponent("Only the class teacher, a co-teacher or an administrator can add work to that class.")}`);
  }
  const assignmentId = uid("asg_");
  const due = text(formData.get("due_at"), 40);
  await db.prepare(
    `INSERT INTO assignments (id, school_id, class_id, title, instructions, type, points, due_at, rubric, status, allow_late, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(assignmentId, user.school_id || "", classId, row.title.slice(0, 180), row.body, meta.type || row.subtitle || "homework",
    meta.points || 100, due ? new Date(due).toISOString() : null, meta.rubric || null, "published", 1, now());
  await notifyClass(classId, {
    category: "assignments", title: `New assignment: ${row.title}`, body: `${cls.name} · from a teaching template`,
    priority: "normal", link: `/assignments/${assignmentId}`,
  }, user.id);
  await logAudit(user.id, user.school_id, "assignment.template.apply", assignmentId, { templateId, classId });
  revalidatePath("/assignments");
  redirect(`/assignments/${assignmentId}?saved=duplicate`);
}

export async function notifyAssignmentGroupsAction(formData: FormData) {
  const user = await requireUser();
  const assignmentId = text(formData.get("assignment_id"), 80);
  const assignment = await assignmentFor(user, assignmentId);
  const groups = await groupsFor(assignment.id, assignment.school_id);
  if (!groups.length || groups.some((group) => group.status !== "published")) {
    redirect(`${groupPath(assignmentId)}?error=Share+the+groups+before+notifying`);
  }
  const members = new Set<string>();
  for (const group of groups) for (const id of parseMeta(group.meta).member_ids || []) members.add(id);
  const parents = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id FROM parent_links pl
     JOIN enrollments e ON e.user_id = pl.student_id AND e.class_id = ? AND e.status = 'enrolled'
     WHERE pl.status = 'verified'`,
    assignment.class_id
  );
  const recipients = [...new Set([...members, ...parents.map((row) => row.id)])];
  const delivered = recipients.length ? await notify(recipients, {
    category: "assignments",
    title: `Group assignment: ${assignment.title}`,
    body: "Your group is ready. Open the assignment to see your group members.",
    link: groupPath(assignment.id),
    priority: "normal",
  }) : [];
  await logAudit(user.id, user.school_id, "assignment.group.notify", assignment.id, { groups: groups.length, recipients: delivered.length });
  revalidatePath(groupPath(assignmentId));
  redirect(`${groupPath(assignmentId)}?saved=notified`);
}
