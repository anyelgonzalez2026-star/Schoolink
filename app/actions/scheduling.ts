"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, batch, uid, now } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, canAccessClass, type SessionUser } from "@/lib/auth";
import { notify, notifyClass, notifySchool } from "@/lib/notify";
import {
  accessibleClassIds, canManageSchedule, canViewSchedule, eventEnd, occurrenceDates,
  parseMeta, type ScheduleMeta, type ScheduleRecord,
} from "@/components/scheduling/data";

const TYPES = ["event", "meeting", "deadline", "exam", "holiday", "conference", "other"];
const VISIBILITIES = ["private", "class", "school"];

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function schoolOf(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school schedules directly.");
  return user.school_id;
}

function dateValue(value: unknown): string | null {
  const raw = clean(value, 40);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function dateOnly(value: unknown): string {
  const raw = clean(value, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function parseEventForm(formData: FormData): ScheduleMeta & { title: string; body: string; visibility: string } {
  const title = clean(formData.get("title"), 160);
  const type = TYPES.includes(String(formData.get("type"))) ? String(formData.get("type")) : "event";
  const startsAt = dateValue(formData.get("starts_at"));
  const endsAt = dateValue(formData.get("ends_at"));
  const visibility = VISIBILITIES.includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "class";
  const classId = clean(formData.get("class_id"), 80) || null;
  const frequencyRaw = String(formData.get("recurrence") || "none");
  const frequency = ["none", "daily", "weekly"].includes(frequencyRaw) ? frequencyRaw : "none";
  const until = dateOnly(formData.get("recurrence_until"));
  if (!title) throw new Error("Add an event title.");
  if (!startsAt) throw new Error("Choose a valid start date and time.");
  if (endsAt && new Date(endsAt) <= new Date(startsAt)) throw new Error("The end time must be after the start time.");
  if (visibility === "class" && !classId) throw new Error("Choose a class for a class event.");
  if (frequency !== "none" && until && until < startsAt.slice(0, 10)) throw new Error("The repeat end date must be after the start date.");
  return {
    title,
    body: clean(formData.get("body"), 6000),
    visibility,
    type,
    starts_at: startsAt,
    ends_at: endsAt || new Date(new Date(startsAt).getTime() + 3600000).toISOString(),
    timezone: clean(formData.get("timezone"), 80) || "School time",
    location: clean(formData.get("location"), 240) || undefined,
    class_id: visibility === "class" ? classId : null,
    recurrence: { frequency: frequency as "none" | "daily" | "weekly", until: until || undefined },
  };
}

async function conflicts(schoolId: string, meta: ScheduleMeta, excludeId = ""): Promise<string[]> {
  if (!meta.starts_at) return [];
  const start = new Date(meta.starts_at);
  const end = eventEnd(meta) || new Date(start.getTime() + 3600000);
  const recurring = meta.recurrence?.frequency === "daily" || meta.recurrence?.frequency === "weekly";
  const horizon = new Date(start.getTime() + 90 * 86400000);
  const until = meta.recurrence?.until ? new Date(`${meta.recurrence.until}T23:59:59`) : horizon;
  const rangeEnd = recurring ? new Date(Math.min(horizon.getTime(), until.getTime())) : new Date(end.getTime() + 86400000);
  const from = new Date(start.getTime() - 86400000);
  const rows = await all<ScheduleRecord>(
    `SELECT * FROM records WHERE app = 'schedule_event' AND school_id = ? AND status != 'cancelled'
     AND id != ? AND meta::jsonb ->> 'starts_at' IS NOT NULL
     AND (meta::jsonb ->> 'starts_at')::timestamptz < ? AND (meta::jsonb ->> 'starts_at')::timestamptz >= ?`,
    schoolId, excludeId, rangeEnd.toISOString(), from.toISOString()
  );
  const names: string[] = [];
  const duration = end.getTime() - start.getTime();
  const newStarts = occurrenceDates(meta, from, rangeEnd);
  for (const row of rows) {
    const other = parseMeta(row.meta);
    if (meta.class_id && other.class_id && meta.class_id !== other.class_id) continue;
    if (!meta.class_id && other.class_id) continue;
    const otherStart = new Date(other.starts_at || "");
    if (Number.isNaN(otherStart.getTime())) continue;
    const otherEnd = eventEnd(other) || new Date(otherStart.getTime() + 3600000);
    const otherDuration = otherEnd.getTime() - otherStart.getTime();
    const otherStarts = occurrenceDates(other, from, rangeEnd);
    const clash = newStarts.some((a) => otherStarts.some((b) => a < new Date(b.getTime() + otherDuration) && new Date(a.getTime() + duration) > b));
    if (clash && !names.includes(row.title)) names.push(row.title);
  }
  return names.slice(0, 3);
}

async function notifyAudience(user: SessionUser, meta: ScheduleMeta, title: string, body: string, link: string) {
  if (!user.school_id || meta.visibility === "private") return;
  const input = { category: "scheduling", title, body, link, priority: "normal" as const };
  if (meta.class_id) await notifyClass(meta.class_id, input, user.id);
  else await notifySchool(user.school_id, input, user.id);
}

async function notifyAdmins(schoolId: string, title: string, body: string, link: string) {
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal')", schoolId
  );
  await notify(admins.map((a) => a.id), { category: "scheduling", title, body, link, priority: "high" });
}

async function requestEvent(user: SessionUser, formData: FormData, reason: string) {
  const schoolId = schoolOf(user);
  const meta = parseEventForm(formData);
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) throw new Error("You cannot request an event for that class.");
  const id = uid("sreq_");
  const requestMeta: ScheduleMeta = {
    ...meta,
    requester_id: user.id,
    requester_name: user.name,
    requester_role: user.role,
  };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "schedule_request", user.id, meta.title, reason, meta.body || null, "pending", meta.visibility, JSON.stringify(requestMeta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.request", id, JSON.stringify({ type: meta.type, class_id: meta.class_id || null }), now()],
    },
  ]);
  await notifyAdmins(schoolId, "New schedule request", `${user.name} requested “${meta.title}”.`, "/scheduling?tab=requests");
  revalidatePath("/scheduling");
  redirect("/scheduling?requested=1#requests");
}

export async function createScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (!isStaff(user)) await requestEvent(user, formData, "Student or family request");
  const meta = parseEventForm(formData);
  if (meta.visibility === "school" && !isSchoolAdmin(user)) {
    await requestEvent(user, formData, "School-wide request needs administrator approval");
  }
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) throw new Error("You cannot create an event for that class.");
  const clash = await conflicts(schoolId, meta);
  if (clash.length) redirect(`/scheduling?error=${encodeURIComponent(`Time conflict with ${clash.join(", ")}`)}`);
  const id = uid("sev_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "schedule_event", user.id, meta.title, meta.type || "event", meta.body || null, "scheduled", meta.visibility, JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.event.create", id, JSON.stringify({ type: meta.type, class_id: meta.class_id || null, recurrence: meta.recurrence?.frequency }), now()],
    },
  ]);
  await notifyAudience(user, meta, `New ${meta.type || "event"}: ${meta.title}`, `${new Date(meta.starts_at || "").toLocaleString("en-US")} · ${meta.location || "School"}`, `/scheduling/${id}`);
  revalidatePath("/scheduling");
  redirect(`/scheduling/${id}?created=1`);
}

export async function requestScheduleEvent(formData: FormData) {
  const user = await requireUser();
  await requestEvent(user, formData, "Requested from the scheduling page");
}

export async function decideScheduleRequest(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator or principal can decide schedule requests.");
  const requestId = clean(formData.get("request_id"), 80);
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const request = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_request'", requestId);
  if (!request || request.school_id !== schoolId) throw new Error("Request not found in your school.");
  if (request.status !== "pending") throw new Error("This request was already decided.");
  const meta = parseMeta(request.meta);
  const note = clean(formData.get("note"), 1000);
  const stamp = now();
  if (decision === "approved") {
    const clash = await conflicts(schoolId, meta);
    if (clash.length) redirect(`/scheduling?tab=requests&error=${encodeURIComponent(`Time conflict with ${clash.join(", ")}`)}#requests`);
    const eventId = uid("sev_");
    const eventMeta: ScheduleMeta = {
      ...meta,
      requester_id: request.owner_id,
      requester_name: meta.requester_name || request.subtitle || "Requester",
      decided_by: user.id,
      decided_at: stamp,
      decision_note: note || undefined,
    };
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [eventId, schoolId, "schedule_event", request.owner_id, request.title, meta.type || "event", request.body, "scheduled", request.visibility, JSON.stringify(eventMeta), stamp, stamp],
      },
      {
        sql: "UPDATE records SET status = 'approved', meta = ?, updated_at = ? WHERE id = ?",
        params: [JSON.stringify({ ...meta, event_id: eventId, decided_by: user.id, decided_at: stamp, decision_note: note || undefined }), stamp, requestId],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), schoolId, user.id, "schedule.request.approve", requestId, JSON.stringify({ event_id: eventId }), stamp],
      },
    ]);
    await notify([request.owner_id], {
      category: "scheduling", title: "Schedule request approved",
      body: `“${request.title}” was approved.`, link: `/scheduling/${eventId}`, priority: "high",
    });
    await notifyAudience(user, meta, `Schedule added: ${request.title}`, `${meta.starts_at ? new Date(meta.starts_at).toLocaleString("en-US") : "See details"}`, `/scheduling/${eventId}`);
    revalidatePath("/scheduling");
    redirect(`/scheduling/${eventId}?approved=1`);
  }
  await batch([
    {
      sql: "UPDATE records SET status = 'rejected', meta = ?, updated_at = ? WHERE id = ?",
      params: [JSON.stringify({ ...meta, decided_by: user.id, decided_at: stamp, decision_note: note || undefined }), stamp, requestId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.request.reject", requestId, JSON.stringify({ note }), stamp],
    },
  ]);
  await notify([request.owner_id], {
    category: "scheduling", title: "Schedule request not approved",
    body: note || `“${request.title}” was not approved.`, link: "/scheduling?tab=requests", priority: "high",
  });
  revalidatePath("/scheduling");
  redirect("/scheduling?decided=rejected#requests");
}

export async function updateScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  const eventId = clean(formData.get("event_id"), 80);
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || event.school_id !== schoolId || !canManageSchedule(user, event)) throw new Error("Only the event owner or a school administrator can edit this event.");
  const meta = parseEventForm(formData);
  if (meta.visibility === "school" && !isSchoolAdmin(user)) throw new Error("Whole-school events need administrator approval.");
  if (meta.class_id && !(await canAccessClass(user, meta.class_id))) throw new Error("You cannot move this event to that class.");
  const clash = await conflicts(schoolId, meta, eventId);
  if (clash.length) redirect(`/scheduling/${eventId}?error=${encodeURIComponent(`Time conflict with ${clash.join(", ")}`)}`);
  await batch([
    {
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
      params: [meta.title, meta.type || "event", meta.body || null, meta.visibility, JSON.stringify(meta), now(), eventId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.event.update", eventId, JSON.stringify({ visibility: meta.visibility }), now()],
    },
  ]);
  await notifyAudience(user, meta, `Schedule updated: ${meta.title}`, `${meta.starts_at ? new Date(meta.starts_at).toLocaleString("en-US") : "See details"}`, `/scheduling/${eventId}`);
  revalidatePath("/scheduling");
  revalidatePath(`/scheduling/${eventId}`);
  redirect(`/scheduling/${eventId}?saved=1`);
}

export async function deleteScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  const eventId = clean(formData.get("event_id"), 80);
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || event.school_id !== schoolId || !canManageSchedule(user, event)) throw new Error("Only the event owner or a school administrator can delete this event.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [eventId] },
    { sql: "DELETE FROM records WHERE app = 'schedule_share' AND title = ?", params: [eventId] },
    { sql: "DELETE FROM records WHERE id = ?", params: [eventId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.event.delete", eventId, JSON.stringify({ title: event.title }), now()],
    },
  ]);
  revalidatePath("/scheduling");
  redirect("/scheduling?deleted=1");
}

export async function shareScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  const eventId = clean(formData.get("event_id"), 80);
  const visibility = VISIBILITIES.includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : "school";
  const classId = clean(formData.get("class_id"), 80) || null;
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || event.school_id !== schoolId || !canManageSchedule(user, event)) throw new Error("Only the event owner or a school administrator can share this event.");
  if (visibility === "school" && !isSchoolAdmin(user)) throw new Error("Whole-school sharing needs administrator approval.");
  if (visibility === "class") {
    if (!classId) throw new Error("Choose a class to share with.");
    if (!(await canAccessClass(user, classId))) throw new Error("You cannot share with that class.");
  }
  const meta = { ...parseMeta(event.meta), visibility, class_id: visibility === "class" ? classId : null };
  const shareId = uid("ssh_");
  const sharedName = visibility === "class" ? (await one<{ name: string }>("SELECT name FROM classes WHERE id = ?", classId))?.name || "Class" : visibility === "school" ? "Whole school" : "Only me";
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [visibility, JSON.stringify(meta), now(), eventId] },
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [shareId, schoolId, "schedule_share", user.id, eventId, sharedName, null, "active", "private", JSON.stringify({ event_id: eventId, shared_with_type: visibility, shared_with_id: classId, shared_with_name: sharedName, permission: "view" }), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.event.share", eventId, JSON.stringify({ visibility, class_id: classId }), now()],
    },
  ]);
  await notifyAudience(user, meta, `Schedule shared: ${event.title}`, `Now visible to ${sharedName}.`, `/scheduling/${eventId}`);
  revalidatePath("/scheduling");
  revalidatePath(`/scheduling/${eventId}`);
  redirect(`/scheduling/${eventId}?shared=1`);
}

export async function rsvpScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const eventId = clean(formData.get("event_id"), 80);
  const status = ["going", "maybe", "declined"].includes(String(formData.get("status"))) ? String(formData.get("status")) : "going";
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || !user.school_id) throw new Error("Event not found.");
  if (event.status !== "scheduled") throw new Error("This event is not open for responses.");
  const classIds = await accessibleClassIds(user);
  if (!canViewSchedule(user, event, classIds)) throw new Error("You cannot respond to this event.");
  const existing = await one<{ id: string }>("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ?", eventId, user.id);
  const data = JSON.stringify({ status, name: user.name, role: user.role, responded_at: now() });
  if (existing) await batch([{ sql: "UPDATE record_responses SET data = ?, created_at = ? WHERE id = ?", params: [data, now(), existing.id] }]);
  else await batch([{ sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)", params: [uid("resp_"), eventId, user.id, data, now()] }]);
  if (event.owner_id !== user.id) {
    await notify([event.owner_id], {
      category: "scheduling", title: `${user.name} responded to ${event.title}`,
      body: `Response: ${status}.`, link: `/scheduling/${eventId}`, priority: "normal",
    });
  }
  revalidatePath(`/scheduling/${eventId}`);
  redirect(`/scheduling/${eventId}?rsvp=1`);
}

export async function createAcademicTerm(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator or principal can add academic terms.");
  const title = clean(formData.get("title"), 140);
  const start = dateOnly(formData.get("start_date"));
  const end = dateOnly(formData.get("end_date"));
  const termType = clean(formData.get("term_type"), 40) || "Term";
  if (!title || !start || !end) redirect("/scheduling?error=Add+a+term+name,+start+date+and+end+date");
  if (end < start) redirect("/scheduling?error=The+term+end+date+must+be+after+the+start+date");
  const id = uid("term_");
  const meta: ScheduleMeta = { term_type: termType, start_date: start, end_date: end };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "academic_term", user.id, title, `${start} to ${end}`, clean(formData.get("body"), 2000) || null, "active", "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.term.create", id, JSON.stringify({ start, end, termType }), now()],
    },
  ]);
  revalidatePath("/scheduling");
  redirect("/scheduling?term=1#terms");
}

export async function archiveAcademicTerm(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator or principal can archive academic terms.");
  const termId = clean(formData.get("term_id"), 80);
  const term = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'academic_term'", termId);
  if (!term || term.school_id !== schoolId) throw new Error("Term not found in your school.");
  await batch([
    { sql: "UPDATE records SET status = 'archived', updated_at = ? WHERE id = ?", params: [now(), termId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.term.archive", termId, JSON.stringify({ title: term.title }), now()],
    },
  ]);
  revalidatePath("/scheduling");
  redirect("/scheduling?term=archived#terms");
}

export async function planAssignmentDeadline(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  const assignmentId = clean(formData.get("assignment_id"), 80);
  const assignment = await one<{ id: string; class_id: string; title: string; due_at: string | null }>(
    "SELECT id, class_id, title, due_at FROM assignments WHERE id = ? AND school_id = ?", assignmentId, schoolId
  );
  if (!assignment) throw new Error("Assignment not found in your school.");
  if (!(await canAccessClass(user, assignment.class_id))) throw new Error("You cannot plan for that class.");
  const due = assignment.due_at ? new Date(assignment.due_at) : new Date(Date.now() + 86400000);
  const start = new Date(Math.max(Date.now() + 3600000, due.getTime() - 86400000));
  const meta: ScheduleMeta = {
    type: "deadline",
    starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + 3600000).toISOString(),
    timezone: "School time",
    location: "Independent study",
    class_id: assignment.class_id,
    recurrence: { frequency: "none" },
  };
  const id = uid("sev_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "schedule_event", user.id, `Prep: ${assignment.title}`, "deadline", `Personal planning block for ${assignment.title}.`, "scheduled", "private", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.deadline.plan", id, JSON.stringify({ assignment_id: assignment.id }), now()],
    },
  ]);
  revalidatePath("/scheduling");
  redirect(`/scheduling/${id}?planned=1`);
}

export async function cancelScheduleEvent(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  const eventId = clean(formData.get("event_id"), 80);
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || event.school_id !== schoolId || !canManageSchedule(user, event)) throw new Error("Only the event owner or a school administrator can cancel this event.");
  await batch([
    { sql: "UPDATE records SET status = 'cancelled', updated_at = ? WHERE id = ?", params: [now(), eventId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "schedule.event.cancel", eventId, JSON.stringify({ title: event.title }), now()],
    },
  ]);
  await notifyAudience(user, parseMeta(event.meta), `Event cancelled: ${event.title}`, "Check the schedule for details.", `/scheduling/${eventId}`);
  revalidatePath("/scheduling");
  revalidatePath(`/scheduling/${eventId}`);
  redirect(`/scheduling/${eventId}?cancelled=1`);
}

export async function getScheduleOccurrences(eventId: string, fromIso: string, toIso: string) {
  const user = await requireUser();
  const event = await one<ScheduleRecord>("SELECT * FROM records WHERE id = ? AND app = 'schedule_event'", eventId);
  if (!event || !user.school_id) return [];
  const classIds = await accessibleClassIds(user);
  if (!canViewSchedule(user, event, classIds)) return [];
  return occurrenceDates(parseMeta(event.meta), new Date(fromIso), new Date(toIso)).map((d) => d.toISOString());
}
