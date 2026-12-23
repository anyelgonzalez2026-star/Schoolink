"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, now, uid } from "@/lib/db";
import { requireUser, canAccessClass, isSchoolAdmin, logAudit, type SessionUser } from "@/lib/auth";
import { notifyClass, notifySchool } from "@/lib/notify";

type EventRecord = {
  id: string; school_id: string; class_id: string | null; title: string; description: string | null;
  starts_at: string; ends_at: string | null; location: string | null; type: string; audience: string; created_by: string | null;
};

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

async function eventFor(user: SessionUser, eventId: string): Promise<EventRecord> {
  const event = await one<EventRecord>(
    "SELECT id, school_id, class_id, title, description, starts_at, ends_at, location, type, audience, created_by FROM events WHERE id = ?",
    eventId
  );
  if (!event || !user.school_id || event.school_id !== user.school_id || user.role === "district_admin") {
    throw new Error("Event not found in your school.");
  }
  if (event.created_by !== user.id && !isSchoolAdmin(user) && !["principal", "counselor", "it_admin"].includes(user.role)) {
    if (event.audience !== "school" && (!event.class_id || !(await canAccessClass(user, event.class_id)))) {
      throw new Error("You cannot access this event.");
    }
  }
  return event;
}

async function metaFor(eventId: string, schoolId: string) {
  return one<{ id: string; status: string; body: string | null; meta: string | null }>(
    "SELECT id, status, body, meta FROM records WHERE app = 'event_meta' AND title = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    eventId, schoolId
  );
}

async function notifyEvent(event: EventRecord, title: string, body: string, priority: "normal" | "high" | "urgent" = "normal") {
  const message = { category: "events", title, body, link: `/events/${event.id}`, priority } as const;
  if (event.class_id) await notifyClass(event.class_id, message);
  else await notifySchool(event.school_id, message);
}

export async function updateEventDetailsAction(formData: FormData) {
  const user = await requireUser();
  const eventId = clean(formData.get("event_id"), 80);
  const event = await eventFor(user, eventId);
  if (event.created_by !== user.id && !isSchoolAdmin(user) && !["principal", "it_admin"].includes(user.role)) {
    throw new Error("Only the event host or a school administrator can edit this event.");
  }
  const title = clean(formData.get("title"), 180);
  const description = clean(formData.get("description"), 4000);
  const location = clean(formData.get("location"), 220);
  const starts = new Date(clean(formData.get("starts_at"), 40));
  const endsRaw = clean(formData.get("ends_at"), 40);
  const ends = endsRaw ? new Date(endsRaw) : null;
  if (!title) redirect(`/events/${event.id}?error=Add+an+event+title`);
  if (Number.isNaN(starts.getTime())) redirect(`/events/${event.id}?error=Choose+a+valid+start+time`);
  if (ends && (Number.isNaN(ends.getTime()) || ends <= starts)) redirect(`/events/${event.id}?error=End+time+must+be+after+the+start`);
  await db.prepare("UPDATE events SET title = ?, description = ?, starts_at = ?, ends_at = ?, location = ? WHERE id = ? AND school_id = ?")
    .run(title, description || null, starts.toISOString(), ends ? ends.toISOString() : null, location || null, event.id, event.school_id);
  await logAudit(user.id, user.school_id, "event.update", event.id, { title, starts_at: starts.toISOString(), ends_at: ends?.toISOString() || null });
  revalidatePath(`/events/${event.id}`);
  revalidatePath("/events");
  redirect(`/events/${event.id}?saved=details`);
}

export async function cancelEventAction(formData: FormData) {
  const user = await requireUser();
  const eventId = clean(formData.get("event_id"), 80);
  const reason = clean(formData.get("reason"), 1000);
  const event = await eventFor(user, eventId);
  if (event.created_by !== user.id && !isSchoolAdmin(user) && !["principal", "it_admin"].includes(user.role)) {
    throw new Error("Only the event host or a school administrator can cancel this event.");
  }
  const existing = await metaFor(event.id, event.school_id);
  const meta = JSON.stringify({ reason, cancelled_by: user.name, cancelled_at: now() });
  if (existing) {
    await db.prepare("UPDATE records SET status = 'cancelled', body = ?, meta = ?, updated_at = ? WHERE id = ?")
      .run(reason || "Cancelled by the host.", meta, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("evmeta_"), event.school_id, "event_meta", user.id, event.id, event.title, reason || "Cancelled by the host.", "cancelled", "school", meta, now(), now());
  }
  await notifyEvent(event, `Event cancelled: ${event.title}`, reason || "The host cancelled this event.", "high");
  await logAudit(user.id, user.school_id, "event.cancel", event.id, { reason });
  revalidatePath(`/events/${event.id}`);
  revalidatePath("/events");
  redirect(`/events/${event.id}?saved=cancelled`);
}

export async function setEventAttendanceAction(formData: FormData) {
  const user = await requireUser();
  const eventId = clean(formData.get("event_id"), 80);
  const attendeeId = clean(formData.get("attendee_id"), 80);
  const status = String(formData.get("status") || "") === "absent" ? "absent" : "present";
  const event = await eventFor(user, eventId);
  if (event.created_by !== user.id && !isSchoolAdmin(user) && !["principal", "it_admin"].includes(user.role)) {
    throw new Error("Only the event host or a school administrator can record attendance.");
  }
  const attendee = await one<{ id: string; name: string; school_id: string; role: string }>(
    "SELECT id, name, school_id, role FROM users WHERE id = ? AND status = 'active'", attendeeId
  );
  if (!attendee || attendee.school_id !== event.school_id) throw new Error("Attendee is not active in this school.");
  if (event.class_id && attendee.id !== event.created_by) {
    const enrolled = await one("SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", event.class_id, attendee.id);
    if (!enrolled) throw new Error("Attendee is not enrolled in this class.");
  }
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'event-attendance' AND title = ? AND owner_id = ? ORDER BY created_at DESC LIMIT 1",
    event.id, attendee.id
  );
  const meta = JSON.stringify({ event_id: event.id, attendee_name: attendee.name, recorded_by: user.id, recorded_at: now() });
  if (existing) {
    await db.prepare("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?").run(status, meta, now(), existing.id);
  } else {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("att_"), event.school_id, "event-attendance", attendee.id, event.id, attendee.name, null, status, "school", meta, now(), now());
  }
  await logAudit(user.id, user.school_id, "event.attendance", event.id, { attendeeId, status });
  revalidatePath(`/events/${event.id}`);
  redirect(`/events/${event.id}?saved=attendance#attendance`);
}
