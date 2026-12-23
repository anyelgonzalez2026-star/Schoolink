"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

const TICKET_CATEGORIES = ["account", "classroom", "technical", "privacy", "accessibility", "other"];
const TICKET_URGENCIES = ["normal", "high", "urgent"];
const TICKET_STATUSES = ["open", "in_progress", "resolved", "closed"];

async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator or principal can do this.");
  return user as SessionUser & { school_id: string };
}

function safeText(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

async function schoolAdmins(schoolId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal')",
    schoolId
  );
  return rows.map((row) => row.id);
}

export async function createSupportTicket(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school account is required to contact support.");
  const subject = safeText(formData.get("subject"), 160);
  const details = safeText(formData.get("details"), 6000);
  const categoryValue = safeText(formData.get("category"), 30);
  const urgencyValue = safeText(formData.get("urgency"), 20);
  const category = TICKET_CATEGORIES.includes(categoryValue) ? categoryValue : "other";
  const urgency = TICKET_URGENCIES.includes(urgencyValue) ? urgencyValue : "normal";
  if (!subject || !details) redirect("/help?error=Subject+and+details+are+required");
  const id = uid("ticket_");
  const meta = JSON.stringify({ urgency, category, requester_name: user.name, requester_role: user.role });
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "support_ticket", user.id, subject, category, details, "open", "school", meta, now(), now());
  const admins = (await schoolAdmins(user.school_id)).filter((adminId) => adminId !== user.id);
  if (admins.length) {
    await notify(admins, {
      category: "security",
      title: "New school support ticket",
      body: `${user.name}: ${subject}`,
      link: "/admin?tab=support",
      priority: urgency === "urgent" ? "urgent" : urgency === "high" ? "high" : "normal",
    });
  }
  await logAudit(user.id, user.school_id, "support.ticket.create", id, { category, urgency });
  revalidatePath("/help");
  revalidatePath("/admin");
  redirect("/help?created=1");
}

export async function addSupportReply(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school account is required.");
  const ticketId = safeText(formData.get("ticket_id"), 120);
  const body = safeText(formData.get("body"), 6000);
  const fromAdmin = String(formData.get("from_admin") || "") === "1";
  if (!ticketId || !body) redirect("/help?error=Reply+text+is+required");
  const ticket = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string }>(
    "SELECT id, school_id, owner_id, title, status FROM records WHERE id = ? AND app = 'support_ticket'",
    ticketId
  );
  if (!ticket || ticket.school_id !== user.school_id) throw new Error("Support ticket not found in your school.");
  const admin = isSchoolAdmin(user);
  if (ticket.owner_id !== user.id && !admin) throw new Error("You cannot reply to another person's support ticket.");
  if (ticket.status === "closed") throw new Error("This ticket is closed. Ask your school administrator to reopen it.");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(uid("reply_"), user.school_id, "support_reply", user.id, ticket.id, user.role, body, "reply", "school", JSON.stringify({ from_admin: admin }), now(), now());
  if (admin && ticket.owner_id !== user.id) {
    await notify([ticket.owner_id], {
      category: "security",
      title: "Support replied to your ticket",
      body: ticket.title,
      link: "/help",
      priority: "high",
    });
  } else {
    const admins = (await schoolAdmins(user.school_id)).filter((adminId) => adminId !== user.id);
    if (admins.length) {
      await notify(admins, {
        category: "security",
        title: "Support ticket reply",
        body: `${user.name}: ${ticket.title}`,
        link: "/admin?tab=support",
      });
    }
  }
  await logAudit(user.id, user.school_id, "support.ticket.reply", ticket.id, { actor_role: user.role });
  revalidatePath("/help");
  revalidatePath("/admin");
  redirect(admin && fromAdmin ? "/admin?tab=support&replied=1" : "/help?replied=1");
}

export async function setSupportTicketStatus(formData: FormData) {
  const admin = await requireAdmin();
  const ticketId = safeText(formData.get("ticket_id"), 120);
  const status = safeText(formData.get("status"), 20);
  if (!TICKET_STATUSES.includes(status)) throw new Error("Invalid ticket status.");
  const ticket = await one<{ id: string; owner_id: string; title: string; status: string }>(
    "SELECT id, owner_id, title, status FROM records WHERE id = ? AND app = 'support_ticket' AND school_id = ?",
    ticketId, admin.school_id
  );
  if (!ticket) throw new Error("Support ticket not found in your school.");
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?").run(status, now(), ticket.id, admin.school_id);
  await notify([ticket.owner_id], {
    category: "security",
    title: `Support ticket ${status === "resolved" ? "resolved" : status === "closed" ? "closed" : "updated"}`,
    body: ticket.title,
    link: "/help",
    priority: status === "resolved" || status === "closed" ? "high" : "normal",
  });
  await logAudit(admin.id, admin.school_id, "support.ticket.status", ticket.id, { from: ticket.status, to: status });
  revalidatePath("/help");
  revalidatePath("/admin");
  redirect("/admin?tab=support&saved=status");
}

export async function approveParentLink(formData: FormData) {
  const admin = await requireAdmin();
  const linkId = safeText(formData.get("link_id"), 120);
  const link = await one<{ id: string; parent_id: string; student_id: string; status: string; parent_name: string; student_name: string }>(
    `SELECT pl.id, pl.parent_id, pl.student_id, pl.status, p.name AS parent_name, s.name AS student_name
     FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
     WHERE pl.id = ? AND p.school_id = ? AND s.school_id = ? AND p.role = 'parent'`,
    linkId, admin.school_id, admin.school_id
  );
  if (!link) throw new Error("Family link not found in your school.");
  if (link.status !== "pending") throw new Error("This family link is already decided.");
  await db.prepare("UPDATE parent_links SET status = 'verified', verified_by = ? WHERE id = ?").run(admin.id, link.id);
  await db.prepare("UPDATE users SET status = 'active', verified_at = COALESCE(verified_at, ?) WHERE id = ? AND role = 'parent'").run(now(), link.parent_id);
  await notify([link.parent_id], {
    category: "family",
    title: "Family link verified",
    body: `Your school verified your link to ${link.student_name}. Authorized records are now available.`,
    link: "/progress",
    priority: "high",
  });
  await logAudit(admin.id, admin.school_id, "parent_link.approve", link.id, { studentId: link.student_id, parentId: link.parent_id });
  revalidatePath("/admin");
  redirect("/admin?tab=requests&saved=link");
}

export async function rejectParentLink(formData: FormData) {
  const admin = await requireAdmin();
  const linkId = safeText(formData.get("link_id"), 120);
  const link = await one<{ id: string; parent_id: string; student_id: string; status: string; student_name: string }>(
    `SELECT pl.id, pl.parent_id, pl.student_id, pl.status, s.name AS student_name
     FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
     WHERE pl.id = ? AND p.school_id = ? AND s.school_id = ?`,
    linkId, admin.school_id, admin.school_id
  );
  if (!link) throw new Error("Family link not found in your school.");
  if (link.status !== "pending") throw new Error("This family link is already decided.");
  await db.prepare("UPDATE parent_links SET status = 'rejected', verified_by = ? WHERE id = ?").run(admin.id, link.id);
  await notify([link.parent_id], {
    category: "family",
    title: "Family link not approved",
    body: "Your school did not approve the family link. Contact the school office if you need help.",
    link: "/settings",
    priority: "high",
  });
  await logAudit(admin.id, admin.school_id, "parent_link.reject", link.id, { studentId: link.student_id, parentId: link.parent_id });
  revalidatePath("/admin");
  redirect("/admin?tab=requests&saved=link");
}

export async function updateSchoolLocation(formData: FormData) {
  const admin = await requireAdmin();
  const city = safeText(formData.get("city"), 80);
  const country = safeText(formData.get("country"), 80);
  await db.prepare("UPDATE schools SET city = ?, country = ? WHERE id = ?").run(city || null, country || null, admin.school_id);
  await logAudit(admin.id, admin.school_id, "school.location.update", admin.school_id, { city, country });
  revalidatePath("/admin");
  redirect("/admin?tab=settings&saved=location");
}
