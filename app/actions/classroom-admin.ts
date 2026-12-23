"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";

type ClassRow = { id: string; name: string; school_id: string; teacher_id: string };
type RecordRow = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};
type Meta = {
  class_id?: string; pinned?: boolean; locked?: boolean; archived?: boolean;
  review_note?: string; reviewed_by?: string; reviewed_at?: string;
  kind?: string; location?: string; capacity?: number;
};

const TOPIC_APP = "class_discussion_topic";
const POST_APP = "class_discussion_post";
const SPACE_APP = "class_space";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

function metaOf(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}

function fail(path: string, message: string, extra: Record<string, string> = {}): never {
  const params = new URLSearchParams({ error: message, ...extra });
  redirect(`${path}?${params.toString()}`);
}

async function classContext(user: SessionUser, classId: string): Promise<{ cls: ClassRow; canManage: boolean; canParticipate: boolean }> {
  if (!user.school_id) throw new Error("A verified school is required.");
  const cls = await one<ClassRow>("SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", classId);
  if (!cls || cls.school_id !== user.school_id) throw new Error("Class not found in your school.");
  const member = await one<{ role: string }>(
    "SELECT role FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'",
    classId, user.id
  );
  const canManage = cls.teacher_id === user.id || member?.role === "co_teacher" || member?.role === "teacher" || isSchoolAdmin(user);
  const canParticipate = canManage || member?.role === "student";
  return { cls, canManage, canParticipate };
}

async function recordFor(user: SessionUser, app: string, id: string, classId: string, manage: boolean): Promise<{ row: RecordRow; cls: ClassRow }> {
  if (!user.school_id) throw new Error("A verified school is required.");
  const row = await one<RecordRow>("SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", id, app, user.school_id);
  if (!row || metaOf(row.meta).class_id !== classId) throw new Error("Record not found for this class.");
  const context = await classContext(user, classId);
  if (manage && !context.canManage) throw new Error("Only the class teacher, a co-teacher or a school administrator can change this.");
  return { row, cls: context.cls };
}

async function familyRecipients(classId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT pl.parent_id AS id FROM enrollments e
     JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'`, classId
  );
  return rows.map((row) => row.id);
}

async function staffRecipients(cls: ClassRow): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT ?::text AS id UNION SELECT user_id AS id FROM enrollments WHERE class_id = ? AND role = 'co_teacher'`,
    cls.teacher_id, cls.id
  );
  return rows.map((row) => row.id);
}

async function sendAudience(user: SessionUser, cls: ClassRow, audience: string, payload: { category: string; title: string; body: string; link: string }): Promise<number> {
  if (audience === "class") {
    await notifyClass(cls.id, payload, user.id);
    const rows = await all<{ id: string }>(
      `SELECT user_id AS id FROM enrollments WHERE class_id = ? AND status = 'enrolled'
       UNION SELECT pl.parent_id AS id FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified'
       WHERE e.class_id = ? AND e.role = 'student'`, cls.id, cls.id
    );
    return new Set(rows.map((row) => row.id)).size;
  }
  const targets = (audience === "families" ? await familyRecipients(cls.id) : await staffRecipients(cls)).filter((id) => id !== user.id);
  if (targets.length) await notify(targets, payload);
  return targets.length;
}

function audienceValue(value: FormDataEntryValue | null): string {
  return ["class", "families", "staff"].includes(String(value)) ? String(value) : "class";
}

// ------------------------------------------------------------ Discussion topics

export async function createDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let context;
  try { context = await classContext(user, classId); } catch { fail(path, "Class not found."); }
  if (!context.canManage) fail(path, "Only class staff can start a discussion.");
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 6000);
  if (!title || !body) fail(path, "Add a discussion title and prompt.");
  const id = uid("disc_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id || "", TOPIC_APP, user.id, title, clean(formData.get("category"), 60) || "General",
    body, "draft", "class", JSON.stringify({ class_id: classId, pinned: false, locked: false, archived: false, review_note: "" }), stamp, stamp);
  await logAudit(user.id, user.school_id, "class_discussion.create", id, { classId, title });
  revalidatePath(path);
  redirect(`${path}?topic=${id}&created=1`);
}

export async function updateDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let found; try { found = await recordFor(user, TOPIC_APP, topicId, classId, true); } catch { fail(path, "Discussion not found."); }
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 6000);
  if (!title || !body) fail(path, "Add a discussion title and prompt.", { topic: topicId });
  const current = metaOf(found.row.meta);
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(title, clean(formData.get("category"), 60) || "General", body,
      JSON.stringify({ ...current, class_id: classId, review_note: found.row.status === "published" ? "" : current.review_note || "" }),
      now(), topicId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_discussion.edit", topicId, { classId, title });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&updated=1`);
}

export async function organizeDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let found; try { found = await recordFor(user, TOPIC_APP, topicId, classId, true); } catch { fail(path, "Discussion not found."); }
  const action = clean(formData.get("organize_action"), 20);
  const meta = metaOf(found.row.meta);
  if (action === "pin") meta.pinned = !meta.pinned;
  else if (action === "lock") meta.locked = !meta.locked;
  else if (action === "archive") meta.archived = !meta.archived;
  else fail(path, "Unknown discussion action.", { topic: topicId });
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, class_id: classId }), now(), topicId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_discussion.organize", topicId, { classId, action });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&organized=1`);
}

export async function shareDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  try { await recordFor(user, TOPIC_APP, topicId, classId, true); } catch { fail(path, "Discussion not found."); }
  const audience = audienceValue(formData.get("audience"));
  await db.prepare("UPDATE records SET visibility = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(audience, now(), topicId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_discussion.share", topicId, { classId, audience });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&shared=1`);
}

export async function reviewDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let found; try { found = await recordFor(user, TOPIC_APP, topicId, classId, true); } catch { fail(path, "Discussion not found."); }
  const decision = String(formData.get("decision")) === "publish" ? "published" : String(formData.get("decision")) === "draft" ? "draft" : "archived";
  const note = clean(formData.get("review_note"), 1000);
  const meta = metaOf(found.row.meta);
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(decision, JSON.stringify({ ...meta, review_note: note, reviewed_by: user.id, reviewed_at: now() }), now(), topicId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_discussion.review", topicId, { classId, decision, note: note.slice(0, 200) });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&reviewed=1`);
}

export async function notifyDiscussionTopic(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let found; try { found = await recordFor(user, TOPIC_APP, topicId, classId, true); } catch { fail(path, "Discussion not found."); }
  if (found.row.status !== "published") fail(path, "Publish the discussion before notifying the class.", { topic: topicId });
  const recipients = await sendAudience(user, found.cls, audienceValue(found.row.visibility), {
    category: "classroom", title: `Class discussion: ${found.row.title}`,
    body: `${found.cls.name} · ${found.row.subtitle || "Discussion"} · ${(found.row.body || "").slice(0, 140)}`,
    link: `${path}?topic=${topicId}`,
  });
  if (!recipients) fail(path, "No recipients are available for this audience.", { topic: topicId });
  await logAudit(user.id, user.school_id, "class_discussion.notify", topicId, { classId, recipients });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&notified=${recipients}`);
}

export async function createDiscussionPost(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const topicId = clean(formData.get("topic_id"), 80);
  const path = `/classroom/${classId}/discussion`;
  let found, context;
  try { found = await recordFor(user, TOPIC_APP, topicId, classId, false); context = await classContext(user, classId); } catch { fail(path, "Discussion not found."); }
  if (!context.canParticipate) fail(path, "Only class members can reply.", { topic: topicId });
  const meta = metaOf(found.row.meta);
  if (found.row.status !== "published" || meta.locked || meta.archived) fail(path, "This discussion is not open for replies.", { topic: topicId });
  const body = clean(formData.get("body"), 5000);
  if (!body) fail(path, "Write a reply before sending.", { topic: topicId });
  const id = uid("post_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id || "", POST_APP, user.id, "Reply", null, body, "published", "class",
    JSON.stringify({ class_id: classId, topic_id: topicId }), stamp, stamp);
  await logAudit(user.id, user.school_id, "class_discussion.reply", topicId, { classId, postId: id });
  revalidatePath(path);
  redirect(`${path}?topic=${topicId}&posted=1`);
}

// ------------------------------------------------------------ Classroom spaces

export async function createClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  let context;
  try { context = await classContext(user, classId); } catch { fail(path, "Class not found."); }
  if (!context.canManage) fail(path, "Only class staff can create spaces.");
  const name = clean(formData.get("name"), 120);
  if (!name) fail(path, "Add a space name.");
  const capacity = Math.min(500, Math.max(0, Number(formData.get("capacity") || 0) || 0));
  const id = uid("space_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id || "", SPACE_APP, user.id, name, clean(formData.get("kind"), 60) || "Learning space",
    clean(formData.get("notes"), 3000), "draft", "class",
    JSON.stringify({ class_id: classId, location: clean(formData.get("location"), 160), capacity, archived: false, review_note: "" }), stamp, stamp);
  await logAudit(user.id, user.school_id, "class_space.create", id, { classId, name });
  revalidatePath(path);
  redirect(`${path}?space=${id}&created=1`);
}

export async function updateClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const spaceId = clean(formData.get("space_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  let found; try { found = await recordFor(user, SPACE_APP, spaceId, classId, true); } catch { fail(path, "Space not found."); }
  const name = clean(formData.get("name"), 120);
  if (!name) fail(path, "Add a space name.", { space: spaceId });
  const capacity = Math.min(500, Math.max(0, Number(formData.get("capacity") || 0) || 0));
  const meta = metaOf(found.row.meta);
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(name, clean(formData.get("kind"), 60) || "Learning space", clean(formData.get("notes"), 3000),
      JSON.stringify({ ...meta, class_id: classId, location: clean(formData.get("location"), 160), capacity }), now(), spaceId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_space.edit", spaceId, { classId, name });
  revalidatePath(path);
  redirect(`${path}?space=${spaceId}&updated=1`);
}

export async function organizeClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const spaceId = clean(formData.get("space_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  let found; try { found = await recordFor(user, SPACE_APP, spaceId, classId, true); } catch { fail(path, "Space not found."); }
  const meta = metaOf(found.row.meta);
  meta.archived = !meta.archived;
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(JSON.stringify({ ...meta, class_id: classId }), now(), spaceId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_space.organize", spaceId, { classId, archived: meta.archived });
  revalidatePath(path);
  redirect(`${path}?space=${spaceId}&organized=1`);
}

export async function shareClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const spaceId = clean(formData.get("space_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  try { await recordFor(user, SPACE_APP, spaceId, classId, true); } catch { fail(path, "Space not found."); }
  await db.prepare("UPDATE records SET visibility = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(audienceValue(formData.get("audience")), now(), spaceId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_space.share", spaceId, { classId, audience: audienceValue(formData.get("audience")) });
  revalidatePath(path);
  redirect(`${path}?space=${spaceId}&shared=1`);
}

export async function reviewClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const spaceId = clean(formData.get("space_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  let found; try { found = await recordFor(user, SPACE_APP, spaceId, classId, true); } catch { fail(path, "Space not found."); }
  const decision = String(formData.get("decision")) === "publish" ? "published" : "draft";
  const note = clean(formData.get("review_note"), 1000);
  const meta = metaOf(found.row.meta);
  await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?")
    .run(decision, JSON.stringify({ ...meta, review_note: note, reviewed_by: user.id, reviewed_at: now() }), now(), spaceId, user.school_id || "");
  await logAudit(user.id, user.school_id, "class_space.review", spaceId, { classId, decision, note: note.slice(0, 200) });
  revalidatePath(path);
  redirect(`${path}?space=${spaceId}&reviewed=1`);
}

export async function notifyClassSpace(formData: FormData) {
  const user = await requireUser();
  const classId = clean(formData.get("class_id"), 80);
  const spaceId = clean(formData.get("space_id"), 80);
  const path = `/classroom/${classId}/spaces`;
  let found; try { found = await recordFor(user, SPACE_APP, spaceId, classId, true); } catch { fail(path, "Space not found."); }
  if (found.row.status !== "published") fail(path, "Publish the space before notifying the class.", { space: spaceId });
  const meta = metaOf(found.row.meta);
  const recipients = await sendAudience(user, found.cls, audienceValue(found.row.visibility), {
    category: "classroom", title: `Class space: ${found.row.title}`,
    body: `${found.cls.name} · ${found.row.subtitle || "Learning space"}${meta.location ? ` · ${meta.location}` : ""}`,
    link: `${path}?space=${spaceId}`,
  });
  if (!recipients) fail(path, "No recipients are available for this audience.", { space: spaceId });
  await logAudit(user.id, user.school_id, "class_space.notify", spaceId, { classId, recipients });
  revalidatePath(path);
  redirect(`${path}?space=${spaceId}&notified=${recipients}`);
}
