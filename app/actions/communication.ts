"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now, batch } from "@/lib/db";
import {
  requireUser, canMessage, canAccessClass, isSchoolAdmin, isStaff, logAudit,
  ROLE_LABELS, type SessionUser,
} from "@/lib/auth";
import { notify, notifyClass, notifySchool } from "@/lib/notify";

const STAFF_ROLES = ["teacher", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"];

function isStaffRole(role: string) {
  return STAFF_ROLES.includes(role);
}

function sameSchool(user: SessionUser, schoolId: string | null | undefined) {
  return !!user.school_id && user.school_id === schoolId;
}

async function teachesStudent(staffId: string, studentId: string): Promise<boolean> {
  const row = await one(
    `SELECT 1 FROM enrollments es JOIN classes c ON c.id = es.class_id
     WHERE es.user_id = ? AND es.role = 'student'
       AND (c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments et WHERE et.class_id = c.id AND et.user_id = ? AND et.role = 'co_teacher'))
     LIMIT 1`,
    studentId, staffId, staffId
  );
  return !!row;
}

async function teachesParent(staffId: string, parentId: string): Promise<boolean> {
  const row = await one(
    `SELECT 1 FROM parent_links pl
     JOIN enrollments es ON es.user_id = pl.student_id AND es.role = 'student'
     JOIN classes c ON c.id = es.class_id
     WHERE pl.parent_id = ? AND pl.status = 'verified'
       AND (c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments et WHERE et.class_id = c.id AND et.user_id = ? AND et.role = 'co_teacher'))
     LIMIT 1`,
    parentId, staffId, staffId
  );
  return !!row;
}

async function sharesClass(studentA: string, studentB: string): Promise<boolean> {
  return !!(await one(
    `SELECT 1 FROM enrollments a JOIN enrollments b ON a.class_id = b.class_id
     WHERE a.user_id = ? AND b.user_id = ? AND a.role = 'student' AND b.role = 'student' LIMIT 1`,
    studentA, studentB
  ));
}

type Person = { id: string; name: string; email: string; role: string; avatar_color: string; status: string; school_id: string | null };

async function canStartConversation(user: SessionUser, otherId: string): Promise<boolean> {
  const other = await one<Person>("SELECT id, name, email, role, avatar_color, status, school_id FROM users WHERE id = ?", otherId);
  if (!other || other.status !== "active" || !sameSchool(user, other.school_id) || other.id === user.id) return false;
  if (["admin", "principal"].includes(user.role)) return true;
  if (["teacher", "assistant", "substitute"].includes(user.role)) {
    if (isStaffRole(other.role)) return true;
    if (other.role === "student") return teachesStudent(user.id, other.id);
    if (other.role === "parent") return teachesParent(user.id, other.id);
    return false;
  }
  if (user.role === "student") {
    if (["admin", "principal", "counselor"].includes(other.role)) return true;
    if (isStaffRole(other.role)) return teachesStudent(other.id, user.id);
    if (other.role === "student") return sharesClass(user.id, other.id);
    return false;
  }
  if (user.role === "parent") {
    if (["admin", "principal", "counselor"].includes(other.role)) return true;
    if (isStaffRole(other.role)) return teachesParent(other.id, user.id);
    return false;
  }
  if (user.role === "counselor") {
    if (["student", "parent"].includes(other.role)) return true;
    return isStaffRole(other.role);
  }
  if (user.role === "it_admin") return isStaffRole(other.role);
  if (user.role === "librarian") return isStaffRole(other.role);
  return isStaffRole(other.role);
}

export async function contactOptions() {
  const user = await requireUser();
  if (!user.school_id) return [];
  const candidates = await all<Person>(
    "SELECT id, name, email, role, avatar_color, status, school_id FROM users WHERE school_id = ? AND status = 'active' AND id != ? ORDER BY role, name",
    user.school_id, user.id
  );
  const ids = (rows: Array<{ id: string }>) => new Set(rows.map((r) => r.id));
  let taughtStudentIds = new Set<string>();
  let taughtParentIds = new Set<string>();
  let studentStaffIds = new Set<string>();
  let classmateIds = new Set<string>();
  let parentStaffIds = new Set<string>();

  if (["teacher", "assistant", "substitute"].includes(user.role)) {
    taughtStudentIds = ids(await all<{ id: string }>(
      `SELECT DISTINCT e.user_id AS id FROM enrollments e JOIN classes c ON c.id = e.class_id
       WHERE e.role = 'student' AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'))`,
      user.id, user.id
    ));
    taughtParentIds = ids(await all<{ id: string }>(
      `SELECT DISTINCT pl.parent_id AS id FROM parent_links pl
       WHERE pl.status = 'verified' AND pl.student_id IN (
         SELECT e.user_id FROM enrollments e JOIN classes c ON c.id = e.class_id
         WHERE e.role = 'student' AND (c.teacher_id = ? OR EXISTS (
           SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher')))`,
      user.id, user.id
    ));
  } else if (user.role === "student") {
    studentStaffIds = ids(await all<{ id: string }>(
      `SELECT DISTINCT c.teacher_id AS id FROM enrollments e JOIN classes c ON c.id = e.class_id
       WHERE e.user_id = ? AND e.role = 'student'
       UNION SELECT DISTINCT t.user_id AS id FROM enrollments e
       JOIN enrollments t ON t.class_id = e.class_id AND t.role = 'co_teacher'
       WHERE e.user_id = ? AND e.role = 'student'`,
      user.id, user.id
    ));
    classmateIds = ids(await all<{ id: string }>(
      `SELECT DISTINCT e2.user_id AS id FROM enrollments e1
       JOIN enrollments e2 ON e2.class_id = e1.class_id AND e2.role = 'student'
       WHERE e1.user_id = ? AND e1.role = 'student' AND e2.user_id != ?`,
      user.id, user.id
    ));
  } else if (user.role === "parent") {
    parentStaffIds = ids(await all<{ id: string }>(
      `SELECT DISTINCT c.teacher_id AS id FROM parent_links pl
       JOIN enrollments e ON e.user_id = pl.student_id AND e.role = 'student'
       JOIN classes c ON c.id = e.class_id WHERE pl.parent_id = ? AND pl.status = 'verified'
       UNION SELECT DISTINCT t.user_id AS id FROM parent_links pl
       JOIN enrollments e ON e.user_id = pl.student_id AND e.role = 'student'
       JOIN enrollments t ON t.class_id = e.class_id AND t.role = 'co_teacher'
       WHERE pl.parent_id = ? AND pl.status = 'verified'`,
      user.id, user.id
    ));
  }

  const allowed = candidates.filter((p) => {
    if (["admin", "principal"].includes(user.role)) return true;
    if (["teacher", "assistant", "substitute"].includes(user.role)) {
      if (isStaffRole(p.role)) return true;
      if (p.role === "student") return taughtStudentIds.has(p.id);
      if (p.role === "parent") return taughtParentIds.has(p.id);
      return false;
    }
    if (user.role === "student") {
      if (["admin", "principal", "counselor"].includes(p.role)) return true;
      if (isStaffRole(p.role)) return studentStaffIds.has(p.id);
      if (p.role === "student") return classmateIds.has(p.id);
      return false;
    }
    if (user.role === "parent") {
      if (["admin", "principal", "counselor"].includes(p.role)) return true;
      if (isStaffRole(p.role)) return parentStaffIds.has(p.id);
      return false;
    }
    if (user.role === "counselor") return ["student", "parent"].includes(p.role) || isStaffRole(p.role);
    return isStaffRole(p.role);
  });
  return allowed.map((p) => ({ id: p.id, name: p.name, role: p.role, roleLabel: ROLE_LABELS[p.role] || p.role, avatarColor: p.avatar_color }));
}

async function fileLinkIfAllowed(user: SessionUser, fileId: string): Promise<{ name: string; url: string } | null> {
  if (!fileId) return null;
  const file = await one<{ id: string; name: string; owner_id: string; school_id: string; visibility: string; class_id: string | null }>(
    "SELECT id, name, owner_id, school_id, visibility, class_id FROM files WHERE id = ? AND deleted_at IS NULL", fileId
  );
  if (!file || !sameSchool(user, file.school_id)) return null;
  let allowed = file.owner_id === user.id || isSchoolAdmin(user) || user.role === "it_admin" || file.visibility === "school";
  if (!allowed && file.class_id) allowed = await canAccessClass(user, file.class_id);
  if (!allowed) {
    allowed = !!(await one("SELECT 1 FROM file_shares WHERE file_id = ? AND user_id = ?", file.id, user.id));
  }
  return allowed ? { name: file.name, url: `/api/files/${file.id}` } : null;
}

type Thread = { id: string; school_id: string; subject: string; type: string; class_id: string | null; created_by: string | null; created_at: string };

async function threadFor(user: SessionUser, threadId: string): Promise<Thread | null> {
  const thread = await one<Thread>("SELECT * FROM threads WHERE id = ?", threadId);
  if (!thread || !sameSchool(user, thread.school_id)) return null;
  const member = await one("SELECT 1 FROM thread_members WHERE thread_id = ? AND user_id = ?", threadId, user.id);
  if (!member) return null;
  return thread;
}

export async function createThread(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const subject = String(formData.get("subject") || "").trim();
  const body = String(formData.get("body") || "").trim();
  const recipientIds = formData.getAll("recipients").map(String).filter(Boolean);
  const fileId = String(formData.get("file_id") || "");
  if (!subject) redirect("/connect?error=Add+a+subject");
  if (!body) redirect("/connect?error=Write+a+message");
  if (!recipientIds.length) redirect("/connect?error=Choose+at+least+one+recipient");
  const permissions = await Promise.all(recipientIds.map((id) => canStartConversation(user, id)));
  if (permissions.some((ok) => !ok)) {
    redirect("/connect?error=One+or+more+recipients+are+not+authorized");
  }
  const id = uid("t_");
  const created = now();
  await db.prepare("INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, user.school_id, subject, recipientIds.length > 1 ? "group" : "direct", null, user.id, created);
  const member = db.prepare("INSERT INTO thread_members (thread_id, user_id, last_read_at) VALUES (?,?,?) ON CONFLICT DO NOTHING");
  await member.run(id, user.id, created);
  for (const rid of recipientIds) await member.run(id, rid, null);
  const attachment = await fileLinkIfAllowed(user, fileId);
  const finalBody = attachment ? `${body}\n\n📎 ${attachment.name}\n${attachment.url}` : body;
  await db.prepare("INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (?,?,?,?,?)")
    .run(uid("m_"), id, user.id, finalBody, created);
  await notify(recipientIds, {
    category: "messages", title: `New message from ${user.name}`,
    body: `${subject}: ${body.slice(0, 120)}`, link: `/connect/${id}`,
  });
  await logAudit(user.id, user.school_id, "message.thread.create", id, { recipients: recipientIds.length });
  revalidatePath("/connect");
  redirect(`/connect/${id}`);
}

export async function createAnnouncement(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  const title = String(formData.get("title") || "").trim();
  const body = String(formData.get("body") || "").trim();
  const audience = String(formData.get("audience") || "school");
  const classId = String(formData.get("class_id") || "");
  const priority = String(formData.get("priority") || "normal");
  const requireAck = formData.get("require_ack") ? 1 : 0;
  if (!title || !body) redirect("/connect?error=Add+a+title+and+message");
  if (audience === "school" && !isSchoolAdmin(user)) redirect("/connect?error=Only+school+administrators+can+post+school-wide");
  if (audience === "class") {
    if (!classId) redirect("/connect?error=Choose+a+class+you+can+access");
    const cls = await one<{ teacher_id: string; school_id: string }>("SELECT teacher_id, school_id FROM classes WHERE id = ?", classId);
    if (!cls || !sameSchool(user, cls.school_id)) redirect("/connect?error=Class+not+found");
    if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) redirect("/connect?error=Only+the+class+teacher+can+announce+to+this+class");
  }
  const id = uid("t_");
  const created = now();
  const recipients = audience === "school"
    ? (await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", user.school_id)).map((r) => r.id)
    : (await all<{ id: string }>(
      `SELECT user_id as id FROM enrollments WHERE class_id = ?
       UNION SELECT pl.parent_id FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id AND pl.status = 'verified' WHERE e.class_id = ?
       UNION SELECT teacher_id FROM classes WHERE id = ?`,
      classId, classId, classId
    )).map((r) => r.id);
  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: "INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [id, user.school_id, title, "announcement", audience === "class" ? classId : null, user.id, created],
  }];
  for (const rid of new Set([...recipients, user.id])) {
    statements.push({
      sql: "INSERT INTO thread_members (thread_id, user_id, last_read_at) VALUES (?,?,?) ON CONFLICT DO NOTHING",
      params: [id, rid, rid === user.id ? created : null],
    });
  }
  statements.push({
    sql: "INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (?,?,?,?,?)",
    params: [uid("m_"), id, user.id, body, created],
  });
  if (requireAck) {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("rec_"), user.school_id, "announcement_meta", user.id, id, "Acknowledgement required", null,
        "ack_required", audience === "class" ? "class" : "school",
        JSON.stringify({ thread_id: id, author_id: user.id, audience, class_id: classId || null, require_ack: true }), created, created,
      ],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), user.school_id, user.id, "announcement.create", id, JSON.stringify({ audience, classId: classId || null, priority, requireAck }), created],
  });
  await batch(statements);
  if (audience === "school") {
    await notifySchool(user.school_id, {
      category: "announcements", title, body: body.slice(0, 160), link: `/connect/${id}`,
      priority: priority === "urgent" ? "urgent" : priority === "high" ? "high" : "normal",
    }, user.id);
  } else {
    await notifyClass(classId, {
      category: "announcements", title, body: body.slice(0, 160), link: `/connect/${id}`,
      priority: priority === "urgent" ? "urgent" : priority === "high" ? "high" : "normal",
    }, user.id);
  }
  revalidatePath("/connect");
  redirect(`/connect/${id}`);
}

export async function acknowledgeAnnouncement(formData: FormData) {
  const user = await requireUser();
  const threadId = String(formData.get("thread_id") || "");
  const thread = await threadFor(user, threadId);
  if (!thread || thread.type !== "announcement") throw new Error("Announcement not found or access denied.");
  const meta = await one<{ id: string; status: string }>(
    "SELECT id, status FROM records WHERE app = 'announcement_meta' AND title = ? AND school_id = ?",
    threadId, user.school_id
  );
  if (!meta || meta.status !== "ack_required") redirect(`/connect/${threadId}?error=Acknowledgement+is+not+required`);
  const existing = await one("SELECT 1 FROM record_responses WHERE record_id = ? AND user_id = ?", meta.id, user.id);
  if (!existing) {
    await db.prepare("INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)")
      .run(uid("resp_"), meta.id, user.id, JSON.stringify({ name: user.name, role: user.role, acknowledged_at: now() }), now());
    await logAudit(user.id, user.school_id, "announcement.acknowledge", threadId, {});
  }
  revalidatePath(`/connect/${threadId}`);
  redirect(`/connect/${threadId}?ack=1`);
}

/* ------------------------- Parent conferences ------------------------- */

type ConferenceSlot = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string;
};

type ConferenceMeta = {
  class_id?: string | null; teacher_id?: string; teacher_name?: string; starts_at?: string;
  duration_min?: number; location?: string | null; capacity?: number;
};

type BookingMeta = {
  slot_id?: string; parent_id?: string; parent_name?: string; student_id?: string; student_name?: string;
  teacher_id?: string; teacher_name?: string; class_id?: string | null; starts_at?: string;
};

function parseConferenceMeta(value: string | null): ConferenceMeta {
  try { return JSON.parse(value || "{}") as ConferenceMeta; } catch { return {}; }
}

function parseBookingMeta(value: string | null): BookingMeta {
  try { return JSON.parse(value || "{}") as BookingMeta; } catch { return {}; }
}

export async function createConferenceSlot(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  if (!isStaff(user)) throw new Error("Only school staff can create conference slots.");
  const classId = String(formData.get("class_id") || "");
  const startsRaw = String(formData.get("starts_at") || "");
  const duration = Math.max(10, Math.min(120, Number(formData.get("duration") || 20)));
  const location = String(formData.get("location") || "").trim().slice(0, 200);
  const notes = String(formData.get("notes") || "").trim().slice(0, 2000);
  const failure = (message: string): never => {
    redirect(`/connect?tab=conferences&error=${encodeURIComponent(message)}#conferences`);
    throw new Error(message);
  };
  if (!classId && !isSchoolAdmin(user) && user.role !== "counselor") { failure("Choose a class for your conference slot"); return; }
  if (classId) {
    if (!(await canAccessClass(user, classId))) { failure("You cannot create a slot for that class"); return; }
    const cls = await one<{ teacher_id: string; school_id: string }>("SELECT teacher_id, school_id FROM classes WHERE id = ?", classId);
    if (!cls || cls.school_id !== user.school_id) { failure("Class not found"); return; }
    if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) { failure("Only the class teacher can create conference slots for this class"); return; }
  }
  const starts = new Date(startsRaw);
  if (Number.isNaN(starts.getTime()) || starts.getTime() < Date.now() - 300000) { failure("Choose a future date and time"); return; }
  if (starts.getTime() > Date.now() + 365 * 86400000) { failure("Choose a date within the next year"); return; }
  const id = uid("rec_");
  const stamp = now();
  const meta = {
    class_id: classId || null, teacher_id: user.id, teacher_name: user.name,
    starts_at: starts.toISOString(), duration_min: duration, location: location || null, capacity: 1,
  };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, "conference_slot", user.id, `${user.name} conference`, location || "Schoolink conference",
    notes || null, "open", classId ? "class" : "school", JSON.stringify(meta), stamp, stamp
  );
  if (classId) {
    await notifyClass(classId, {
      category: "conferences", title: `Conference slots open with ${user.name}`,
      body: `${starts.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${duration} minutes`,
      link: "/connect?tab=conferences#conferences", priority: "normal",
    }, user.id);
  }
  await logAudit(user.id, user.school_id, "conference.slot.create", id, { classId: classId || null, starts_at: meta.starts_at });
  revalidatePath("/connect");
  redirect(`/connect?tab=conferences&created=1#conferences`);
}

export async function bookConferenceSlot(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  if (user.role !== "parent") throw new Error("Only verified guardians can book a conference.");
  const slotId = String(formData.get("slot_id") || "");
  const studentId = String(formData.get("student_id") || "");
  const note = String(formData.get("note") || "").trim().slice(0, 1000);
  const failure = (message: string): never => {
    redirect(`/connect?tab=conferences&error=${encodeURIComponent(message)}#conferences`);
    throw new Error(message);
  };
  const slot = await one<ConferenceSlot>("SELECT * FROM records WHERE id = ? AND app = 'conference_slot'", slotId);
  if (!slot || slot.school_id !== user.school_id) { failure("Conference slot not found"); return; }
  if (slot.status !== "open") { failure("This conference slot is no longer open"); return; }
  const meta = parseConferenceMeta(slot.meta);
  if (!meta.starts_at || new Date(meta.starts_at) <= new Date()) { failure("This conference slot has already passed"); return; }
  const child = await one<{ id: string; name: string; school_id: string }>(
    `SELECT u.id, u.name, u.school_id FROM parent_links pl JOIN users u ON u.id = pl.student_id
     WHERE pl.parent_id = ? AND pl.student_id = ? AND pl.status = 'verified'`, user.id, studentId
  );
  if (!child || child.school_id !== user.school_id) { failure("Choose a verified child from your school"); return; }
  if (meta.class_id) {
    const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student'", meta.class_id, child.id);
    if (!enrolled) { failure("That child is not enrolled in this class"); return; }
  }
  const active = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'conference_booking' AND title = ? AND status = 'booked' ORDER BY created_at DESC LIMIT 1", slotId
  );
  if (active) { failure("This slot has already been booked"); return; }
  const sameTime = await all<{ meta: string | null }>(
    "SELECT meta FROM records WHERE app = 'conference_booking' AND owner_id = ? AND status = 'booked'", user.id
  );
  if (sameTime.some((b) => parseBookingMeta(b.meta).starts_at === meta.starts_at)) {
    failure("You already have a conference at that time");
    return;
  }
  const id = uid("rec_");
  const stamp = now();
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, "conference_booking", user.id, slotId, child.name, note || null, "booked", "school",
    JSON.stringify({
      slot_id: slotId, parent_id: user.id, parent_name: user.name, student_id: child.id, student_name: child.name,
      teacher_id: meta.teacher_id || slot.owner_id, teacher_name: meta.teacher_name || null,
      class_id: meta.class_id || null, starts_at: meta.starts_at,
    }), stamp, stamp
  );
  await db.prepare("UPDATE records SET status = 'booked', updated_at = ? WHERE id = ?").run(stamp, slotId);
  if (meta.teacher_id) {
    await notify([meta.teacher_id], {
      category: "conferences", title: `${user.name} booked a conference`,
      body: `${child.name} · ${new Date(meta.starts_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`,
      link: "/connect?tab=conferences#conferences", priority: "high",
    });
  }
  await logAudit(user.id, user.school_id, "conference.book", id, { slotId, studentId: child.id });
  revalidatePath("/connect");
  redirect(`/connect?tab=conferences&booked=1#conferences`);
}

export async function cancelConferenceBooking(formData: FormData) {
  const user = await requireUser();
  const bookingId = String(formData.get("booking_id") || "");
  const booking = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string; meta: string | null }>(
    "SELECT id, school_id, owner_id, title, status, meta FROM records WHERE id = ? AND app = 'conference_booking'", bookingId
  );
  if (!booking || booking.school_id !== user.school_id) throw new Error("Booking not found.");
  const slot = await one<ConferenceSlot>("SELECT * FROM records WHERE id = ? AND app = 'conference_slot'", booking.title);
  if (!slot) throw new Error("Conference slot not found.");
  const meta = parseBookingMeta(booking.meta);
  const teacher = meta.teacher_id === user.id || slot.owner_id === user.id || isSchoolAdmin(user);
  if (booking.owner_id !== user.id && !teacher) throw new Error("You cannot cancel this booking.");
  if (booking.status !== "booked") redirect(`/connect?tab=conferences#conferences`);
  const stamp = now();
  await db.prepare("UPDATE records SET status = 'cancelled', updated_at = ? WHERE id = ?").run(stamp, booking.id);
  await db.prepare("UPDATE records SET status = 'open', updated_at = ? WHERE id = ? AND status = 'booked'").run(stamp, slot.id);
  const recipients = teacher ? [booking.owner_id] : [meta.teacher_id || slot.owner_id];
  await notify(recipients, {
    category: "conferences", title: "Conference booking cancelled",
    body: `${meta.student_name || "Student"} · ${meta.starts_at ? new Date(meta.starts_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "scheduled time"}`,
    link: "/connect?tab=conferences#conferences", priority: "normal",
  });
  await logAudit(user.id, user.school_id, "conference.cancel", booking.id, { slotId: slot.id });
  revalidatePath("/connect");
  redirect(`/connect?tab=conferences&cancelled=1#conferences`);
}

export async function closeConferenceSlot(formData: FormData) {
  const user = await requireUser();
  const slotId = String(formData.get("slot_id") || "");
  const slot = await one<ConferenceSlot>("SELECT * FROM records WHERE id = ? AND app = 'conference_slot'", slotId);
  if (!slot || slot.school_id !== user.school_id) throw new Error("Conference slot not found.");
  if (slot.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the slot owner or a school administrator can close it.");
  const next = slot.status === "closed" ? "open" : "closed";
  if (next === "closed") {
    const active = await one("SELECT 1 FROM records WHERE app = 'conference_booking' AND title = ? AND status = 'booked'", slotId);
    if (active) redirect("/connect?tab=conferences&error=Cancel+the+booking+before+closing+this+slot#conferences");
  }
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").run(next, now(), slotId);
  await logAudit(user.id, user.school_id, next === "closed" ? "conference.slot.close" : "conference.slot.reopen", slotId, {});
  revalidatePath("/connect");
  redirect(`/connect?tab=conferences#conferences`);
}

export async function sendMessage(formData: FormData) {
  const user = await requireUser();
  const threadId = String(formData.get("thread_id") || "");
  const body = String(formData.get("body") || "").trim();
  const fileId = String(formData.get("file_id") || "");
  const thread = await threadFor(user, threadId);
  if (!thread) throw new Error("Conversation not found or access denied.");
  if (!body) redirect(`/connect/${threadId}?error=Write+a+message`);
  if (thread.type === "announcement" && !isStaff(user)) {
    redirect(`/connect/${threadId}?error=This+announcement+is+read-only`);
  }
  if (thread.type === "direct" || thread.type === "group") {
    const others = await all<{ user_id: string }>("SELECT user_id FROM thread_members WHERE thread_id = ? AND user_id != ?", threadId, user.id);
    for (const o of others) {
      if (!(await canMessage(user, o.user_id))) throw new Error("This conversation is not permitted by school safeguarding rules.");
    }
  }
  const attachment = await fileLinkIfAllowed(user, fileId);
  const finalBody = attachment ? `${body}\n\n📎 ${attachment.name}\n${attachment.url}` : body;
  await db.prepare("INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (?,?,?,?,?)")
    .run(uid("m_"), threadId, user.id, finalBody, now());
  await db.prepare("UPDATE thread_members SET last_read_at = ? WHERE thread_id = ? AND user_id = ?").run(now(), threadId, user.id);
  const recipients = (await all<{ user_id: string }>("SELECT user_id FROM thread_members WHERE thread_id = ? AND user_id != ?", threadId, user.id)).map((r) => r.user_id);
  await notify(recipients, {
    category: "messages", title: `New message from ${user.name}`,
    body: `${thread.subject}: ${body.slice(0, 120)}`, link: `/connect/${threadId}`,
  });
  await logAudit(user.id, user.school_id, "message.send", threadId, {});
  revalidatePath(`/connect/${threadId}`);
  redirect(`/connect/${threadId}`);
}

export async function markThreadReadAction(threadId: string) {
  const user = await requireUser();
  if (!(await threadFor(user, threadId))) return { ok: false };
  await db.prepare("UPDATE thread_members SET last_read_at = ? WHERE thread_id = ? AND user_id = ?").run(now(), threadId, user.id);
  return { ok: true };
}

export async function flagMessage(formData: FormData) {
  const user = await requireUser();
  const messageId = String(formData.get("message_id") || "");
  const message = await one<{ id: string; thread_id: string; sender_id: string }>("SELECT id, thread_id, sender_id FROM messages WHERE id = ?", messageId);
  if (!message) throw new Error("Message not found.");
  const thread = await threadFor(user, message.thread_id);
  if (!thread) throw new Error("Access denied.");
  await db.prepare("UPDATE messages SET flagged = 1 WHERE id = ?").run(messageId);
  const contacts = (await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", user.school_id
  )).map((r) => r.id);
  await notify(contacts, {
    category: "security", title: "Message reported for review",
    body: `${user.name} flagged a message in “${thread.subject}”.`, link: `/connect/${thread.id}`, priority: "high",
  });
  await logAudit(user.id, user.school_id, "message.flag", messageId, { threadId: thread.id });
  redirect(`/connect/${thread.id}?flagged=1`);
}

export async function moderateMessage(formData: FormData) {
  const user = await requireUser();
  const messageId = String(formData.get("message_id") || "");
  const action = String(formData.get("action") || "remove");
  const message = await one<{ id: string; thread_id: string; sender_id: string }>("SELECT id, thread_id, sender_id FROM messages WHERE id = ?", messageId);
  if (!message) throw new Error("Message not found.");
  const thread = await threadFor(user, message.thread_id);
  if (!thread) throw new Error("Access denied.");
  const cls = thread.class_id ? await one<{ teacher_id: string }>("SELECT teacher_id FROM classes WHERE id = ?", thread.class_id) : undefined;
  const allowed = isSchoolAdmin(user) || thread.created_by === user.id || (cls?.teacher_id === user.id);
  if (!allowed) throw new Error("You cannot moderate this conversation.");
  if (action === "clear") {
    await db.prepare("UPDATE messages SET flagged = 0 WHERE id = ?").run(messageId);
  } else {
    await db.prepare("UPDATE messages SET body = '[Message removed by a school moderator]', flagged = 0 WHERE id = ?").run(messageId);
    await notify([message.sender_id], {
      category: "security", title: "A message was removed by a moderator",
      body: `A message you sent in “${thread.subject}” was removed under school policy.`, link: `/connect/${thread.id}`, priority: "high",
    });
  }
  await logAudit(user.id, user.school_id, action === "clear" ? "message.flag.clear" : "message.moderate", messageId, { threadId: thread.id });
  revalidatePath(`/connect/${thread.id}`);
}

// ---------------- Meetings ----------------

type Meeting = {
  id: string; school_id: string; class_id: string | null; title: string; description: string | null;
  starts_at: string; ends_at: string | null; location: string | null; type: string; audience: string;
  created_by: string | null; created_at: string;
};

async function meetingAccess(user: SessionUser, id: string): Promise<Meeting | null> {
  if (!user.school_id || user.role === "district_admin") return null;
  const event = await one<Meeting>("SELECT * FROM events WHERE id = ? AND type = 'meeting'", id);
  if (!event || event.school_id !== user.school_id) return null;
  if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return event;
  if (event.class_id && (await canAccessClass(user, event.class_id))) return event;
  if (!event.class_id && event.audience === "school") return event;
  return null;
}

export async function createMeeting(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  if (!isStaff(user)) throw new Error("Only staff can schedule meetings.");
  const title = String(formData.get("title") || "").trim();
  const startsRaw = String(formData.get("starts_at") || "");
  const duration = Math.min(480, Math.max(15, Number(formData.get("duration") || 30)));
  const classId = String(formData.get("class_id") || "");
  const description = String(formData.get("description") || "").trim();
  if (!title) redirect("/meetings?error=Add+a+meeting+title");
  const starts = new Date(startsRaw);
  if (Number.isNaN(starts.getTime())) redirect("/meetings?error=Choose+a+valid+start+time");
  if (classId) {
    if (!(await canAccessClass(user, classId))) redirect("/meetings?error=You+cannot+schedule+for+that+class");
    const cls = await one<{ teacher_id: string; school_id: string }>("SELECT teacher_id, school_id FROM classes WHERE id = ?", classId);
    if (!cls || cls.school_id !== user.school_id) redirect("/meetings?error=Class+not+found");
    if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) redirect("/meetings?error=Only+the+class+teacher+can+schedule+this+meeting");
  } else if (!isSchoolAdmin(user)) {
    redirect("/meetings?error=Choose+a+class+for+your+meeting");
  }
  const id = uid("e_");
  await db.prepare(
    `INSERT INTO events (id, school_id, class_id, title, description, starts_at, ends_at, location, type, audience, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, classId || null, title, description || null, starts.toISOString(),
    new Date(starts.getTime() + duration * 60000).toISOString(), "Schoolink Meetings", "meeting",
    classId ? "class" : "school", user.id, now()
  );
  if (classId) await notifyClass(classId, {
    category: "meetings", title: `Meeting scheduled: ${title}`,
    body: `${starts.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · online`,
    link: `/meetings/${id}`, priority: "high",
  }, user.id);
  else await notifySchool(user.school_id, {
    category: "meetings", title: `Meeting scheduled: ${title}`,
    body: `${starts.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · online`,
    link: `/meetings/${id}`, priority: "high",
  }, user.id);
  await logAudit(user.id, user.school_id, "meeting.create", id, { classId: classId || null });
  revalidatePath("/meetings");
  redirect(`/meetings/${id}`);
}

export async function joinMeeting(formData: FormData) {
  const user = await requireUser();
  const meetingId = String(formData.get("meeting_id") || "");
  const event = await meetingAccess(user, meetingId);
  if (!event) throw new Error("Meeting not found or access denied.");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-attendance' AND title = ? AND owner_id = ?", meetingId, user.id
  );
  if (!existing) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("rec_"), user.school_id, "meeting-attendance", user.id, meetingId, user.name, null, "joined", "school",
      JSON.stringify({ meeting_id: meetingId, name: user.name, role: user.role, joined_at: now() }), now(), now()
    );
  }
  await logAudit(user.id, user.school_id, "meeting.join", meetingId, {});
  redirect(`/meetings/${meetingId}?joined=1`);
}

export async function removeMeetingMessage(formData: FormData) {
  const user = await requireUser();
  const recordId = String(formData.get("record_id") || "");
  const rec = await one<{ id: string; title: string; owner_id: string; app: string }>("SELECT id, title, owner_id, app FROM records WHERE id = ?", recordId);
  if (!rec || rec.app !== "meeting-chat") throw new Error("Message not found.");
  const event = await meetingAccess(user, rec.title);
  if (!event) throw new Error("Meeting access denied.");
  if (event.created_by !== user.id && !isSchoolAdmin(user)) throw new Error("Only the host or a school administrator can remove chat messages.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(recordId);
  await logAudit(user.id, user.school_id, "meeting.chat.remove", recordId, { meetingId: rec.title });
  revalidatePath(`/meetings/${rec.title}`);
}

export async function saveMeetingNote(formData: FormData) {
  const user = await requireUser();
  const meetingId = String(formData.get("meeting_id") || "");
  const body = String(formData.get("body") || "").trim();
  if (!(await meetingAccess(user, meetingId))) throw new Error("Meeting access denied.");
  if (!body) redirect(`/meetings/${meetingId}?joined=1`);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'meeting-note' AND title = ? AND owner_id = ?", meetingId, user.id
  );
  if (existing) {
    await db.prepare("UPDATE records SET body = ?, updated_at = ? WHERE id = ?").run(body, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("rec_"), user.school_id, "meeting-note", user.id, meetingId, user.name, body, "active", "school",
      JSON.stringify({ meeting_id: meetingId, name: user.name }), now(), now()
    );
  }
  revalidatePath(`/meetings/${meetingId}`);
  redirect(`/meetings/${meetingId}?joined=1#notes`);
}

// ---------------- Events and calendar ----------------

async function eventAccess(user: SessionUser, eventId: string) {
  if (!user.school_id || user.role === "district_admin") return null;
  const event = await one<{ id: string; school_id: string; class_id: string | null; audience: string; created_by: string | null; type: string }>(
    "SELECT id, school_id, class_id, audience, created_by, type FROM events WHERE id = ?", eventId
  );
  if (!event || event.school_id !== user.school_id) return null;
  if (["admin", "principal", "counselor", "it_admin"].includes(user.role)) return event;
  if (event.audience === "school") return event;
  if (event.class_id && (await canAccessClass(user, event.class_id))) return event;
  return null;
}

export async function createEvent(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("No school membership.");
  if (!isStaff(user) && user.role !== "teacher") throw new Error("Only staff can create events.");
  const title = String(formData.get("title") || "").trim();
  const startsRaw = String(formData.get("starts_at") || "");
  const endsRaw = String(formData.get("ends_at") || "");
  const classId = String(formData.get("class_id") || "");
  const location = String(formData.get("location") || "").trim();
  const description = String(formData.get("description") || "").trim();
  const returnTo = String(formData.get("return_to") || "/events") === "/calendar" ? "/calendar" : "/events";
  if (!title) redirect(`${returnTo}?error=Add+an+event+title`);
  const starts = new Date(startsRaw);
  if (Number.isNaN(starts.getTime())) redirect(`${returnTo}?error=Choose+a+valid+start+time`);
  const ends = endsRaw ? new Date(endsRaw) : new Date(starts.getTime() + 3600000);
  if (Number.isNaN(ends.getTime()) || ends <= starts) redirect(`${returnTo}?error=End+time+must+be+after+start+time`);
  if (classId) {
    if (!(await canAccessClass(user, classId))) redirect(`${returnTo}?error=You+cannot+create+an+event+for+that+class`);
    const cls = await one<{ teacher_id: string; school_id: string }>("SELECT teacher_id, school_id FROM classes WHERE id = ?", classId);
    if (!cls || cls.school_id !== user.school_id) redirect(`${returnTo}?error=Class+not+found`);
    if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) redirect(`${returnTo}?error=Only+the+class+teacher+can+add+class+events`);
  } else if (!isSchoolAdmin(user) && user.role !== "counselor") {
    redirect(`${returnTo}?error=Only+school+administrators+can+create+school-wide+events`);
  }
  const id = uid("e_");
  await db.prepare(
    `INSERT INTO events (id, school_id, class_id, title, description, starts_at, ends_at, location, type, audience, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, user.school_id, classId || null, title, description || null, starts.toISOString(), ends.toISOString(),
    location || null, "event", classId ? "class" : "school", user.id, now()
  );
  if (classId) await notifyClass(classId, { category: "events", title: `New event: ${title}`, body: starts.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }), link: `/events`, priority: "normal" }, user.id);
  else await notifySchool(user.school_id, { category: "events", title: `New event: ${title}`, body: starts.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }), link: `/events`, priority: "normal" }, user.id);
  await logAudit(user.id, user.school_id, "event.create", id, { classId: classId || null });
  revalidatePath("/events");
  revalidatePath("/calendar");
  redirect(returnTo === "/calendar" ? "/calendar?created=1" : "/events");
}

export async function rsvpEvent(formData: FormData) {
  const user = await requireUser();
  const eventId = String(formData.get("event_id") || "");
  const status = String(formData.get("status") || "going");
  const event = await eventAccess(user, eventId);
  if (!event) throw new Error("Event not found or access denied.");
  if (!["going", "maybe", "declined"].includes(status)) throw new Error("Invalid RSVP.");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'event-rsvp' AND title = ? AND owner_id = ?", eventId, user.id
  );
  if (existing) {
    await db.prepare("UPDATE records SET status = ?, updated_at = ?, meta = ? WHERE id = ?")
      .run(status, now(), JSON.stringify({ event_id: eventId, status, name: user.name }), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid("rec_"), user.school_id, "event-rsvp", user.id, eventId, user.name, null, status, "school",
      JSON.stringify({ event_id: eventId, status, name: user.name }), now(), now()
    );
  }
  revalidatePath("/events");
  redirect("/events?rsvp=1");
}
