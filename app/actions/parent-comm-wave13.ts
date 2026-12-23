"use server";

import { checkbox, cleanText } from "@/lib/wave13-form";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { issueParentActivation } from "@/lib/parent-activation";
import { canUseStudent, verifiedGuardianIds } from "@/app/(app)/(member)/connect/families/family-data";
import {
  decisionFrom,
  labelsFrom,
  parseFamilyMeta,
  uniqueIds,
  type FamilyCommMeta,
} from "@/lib/parent-comm-tools";

type Row = {
  id: string; school_id: string; app: string; owner_id: string; title: string;
  subtitle: string | null; body: string | null; status: string; meta: string | null;
  created_at: string; updated_at: string;
};

const clean = (value: unknown, max = 2000) => cleanText(value, max);

const bool = checkbox;

function dateValue(value: unknown): string {
  const raw = clean(value, 30);
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : "";
}

function fail(tab: string, message: string, recordId = ""): never {
  const params = new URLSearchParams({ tab, error: message });
  if (recordId) params.set("record", recordId);
  redirect(`/connect/families/communication?${params.toString()}`);
}

function done(tab: string, recordId: string, saved: string): never {
  redirect(`/connect/families/communication?tab=${tab}&record=${recordId}&saved=${saved}`);
}

async function staffSchool(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) throw new Error("Only school staff can manage family communication.");
  return user as SessionUser & { school_id: string };
}

function requireAdmin(user: SessionUser): void {
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can do this.");
}

async function rowFor(app: string, id: string, schoolId: string): Promise<Row | undefined> {
  return one<Row>("SELECT * FROM records WHERE id = ? AND app = ? AND school_id = ?", id, app, schoolId);
}

function owned(user: SessionUser, row: Row): boolean {
  return isSchoolAdmin(user) || row.owner_id === user.id;
}

async function staffTargets(schoolId: string, ids: string[]): Promise<string[]> {
  const wanted = uniqueIds(ids);
  if (!wanted.length) return [];
  const marks = wanted.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE school_id = ? AND status = 'active' AND id IN (${marks})
     AND role NOT IN ('student','parent','district_admin')`,
    schoolId, ...wanted
  );
  return rows.map((row) => row.id);
}

async function saveRecord(app: string, user: SessionUser & { school_id: string }, values: {
  id?: string; title: string; subtitle?: string; body?: string; status?: string;
  meta: FamilyCommMeta;
}): Promise<string> {
  if (values.id) {
    await db.prepare(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, status = COALESCE(?, status), meta = ?, updated_at = ? WHERE id = ? AND app = ? AND school_id = ?"
    ).run(values.title, values.subtitle || null, values.body || null, values.status || null, JSON.stringify(values.meta), now(), values.id, app, user.school_id);
    return values.id;
  }
  const id = uid("fh_");
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, app, user.id, values.title, values.subtitle || null, values.body || null, values.status || "draft", "private", JSON.stringify(values.meta), now(), now());
  return id;
}

async function ensureMetaRecord(app: string, title: string, user: SessionUser & { school_id: string }): Promise<Row> {
  const existing = await one<Row>(
    "SELECT * FROM records WHERE app = ? AND school_id = ? AND title = ? ORDER BY updated_at DESC LIMIT 1",
    app, user.school_id, title
  );
  if (existing) return existing;
  const id = await saveRecord(app, user, {
    title, subtitle: "Governance", body: "", status: "active",
    meta: { labels: [], pinned: false, shared_with: [] },
  });
  const created = await rowFor(app, id, user.school_id);
  return created!;
}

// ---------------------------------------------------------------- Parent accounts

export async function createParentAccountAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const name = clean(formData.get("name"), 120);
  const email = clean(formData.get("email"), 160).toLowerCase();
  const studentId = clean(formData.get("student_id"), 80);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("parent_account", "Add a name and a valid email address");
  const duplicate = await one<{ id: string }>("SELECT id FROM users WHERE lower(email) = ? LIMIT 1", email);
  if (duplicate) fail("parent_account", "That email already belongs to an account");
  if (studentId && !await canUseStudent(user, studentId)) fail("parent_account", "You cannot link a student outside your classes");
  const parentId = uid("u_parent_");
  try {
    await db.prepare(
      "INSERT INTO users (id, email, name, role, school_id, status, created_at) VALUES (?,?,?,'parent',?,'pending',?)"
    ).run(parentId, email, name, user.school_id, now());
  } catch {
    fail("parent_account", "Could not create the parent account");
  }
  if (studentId) {
    const linkId = uid("pl_");
    await db.prepare(
      "INSERT INTO parent_links (id, parent_id, student_id, status, created_at) VALUES (?,?,?,'pending',?)"
    ).run(linkId, parentId, studentId, now());
    await logAudit(user.id, user.school_id, "parent_link.request", linkId, { parentId, studentId, source: "parent_account" });
  }
  const id = await saveRecord("family_parent_account", user, {
    title: name, subtitle: email, body: clean(formData.get("notes"), 2000), status: "pending",
    meta: { parent_user_id: parentId, student_id: studentId || undefined, labels: labelsFrom(formData.get("labels")), pinned: false, shared_with: [] },
  });
  const activation = await issueParentActivation({
    parentId, schoolId: user.school_id, email, name, createdBy: user.id,
  });
  await logAudit(user.id, user.school_id, "family_parent_account.create", id, { parentId, email, activation: activation.id });
  revalidatePath("/connect/families/communication");
  const params = new URLSearchParams({
    tab: "parent_account", record: id, saved: "created", activation: activation.token,
  });
  redirect(`/connect/families/communication?${params.toString()}`);
}

export async function editParentAccountAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const row = await rowFor("family_parent_account", id, user.school_id);
  if (!row || !owned(user, row)) fail("parent_account", "Parent account not found", id);
  const meta = parseFamilyMeta(row.meta);
  const parentId = String(meta.parent_user_id || "");
  const name = clean(formData.get("name"), 120) || row.title;
  const email = clean(formData.get("email"), 160).toLowerCase() || row.subtitle || "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("parent_account", "Enter a valid email address", id);
  const clash = await one<{ id: string }>("SELECT id FROM users WHERE lower(email) = ? AND id <> ? LIMIT 1", email, parentId);
  if (clash) fail("parent_account", "That email already belongs to an account", id);
  const parent = await one<{ id: string }>("SELECT id FROM users WHERE id = ? AND school_id = ? AND role = 'parent'", parentId, user.school_id);
  if (!parent) fail("parent_account", "The linked parent account is missing", id);
  await db.prepare("UPDATE users SET name = ?, email = ? WHERE id = ? AND school_id = ?").run(name, email, parentId, user.school_id);
  // Keep a still-pending activation link usable after an administrator corrects the email.
  await db.prepare(
    `UPDATE records SET meta = jsonb_set(COALESCE(meta::jsonb, '{}'::jsonb), '{email}', to_jsonb(?::text)), subtitle = ?, updated_at = ?
     WHERE app = 'parent_activation' AND status = 'pending' AND (meta::jsonb ->> 'parent_user_id') = ?`
  ).run(email, email, now(), parentId);
  await saveRecord("family_parent_account", user, {
    id, title: name, subtitle: email, body: clean(formData.get("notes"), 2000), meta,
  });
  await logAudit(user.id, user.school_id, "family_parent_account.edit", id, { parentId, email });
  revalidatePath("/connect/families/communication");
  done("parent_account", id, "edited");
}

export async function reissueParentActivationAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const row = await rowFor("family_parent_account", id, user.school_id);
  if (!row || !owned(user, row)) fail("parent_account", "Parent account not found", id);
  const meta = parseFamilyMeta(row.meta);
  const parentId = String(meta.parent_user_id || "");
  const parent = await one<{ id: string; name: string; email: string; auth_user_id: string | null }>(
    "SELECT id, name, email, auth_user_id FROM users WHERE id = ? AND school_id = ? AND role = 'parent'",
    parentId, user.school_id
  );
  if (!parent) fail("parent_account", "The linked parent account is missing", id);
  if (parent.auth_user_id) fail("parent_account", "This parent already activated their account", id);
  const activation = await issueParentActivation({
    parentId, schoolId: user.school_id, email: parent.email, name: parent.name, createdBy: user.id,
  });
  await logAudit(user.id, user.school_id, "family_parent_account.reissue_activation", id, { parentId, activation: activation.id });
  revalidatePath("/connect/families/communication");
  const params = new URLSearchParams({
    tab: "parent_account", record: id, saved: "reissued", activation: activation.token,
  });
  redirect(`/connect/families/communication?${params.toString()}`);
}

export async function manageParentAccountAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const op = clean(formData.get("op"), 20);
  const row = await rowFor("family_parent_account", id, user.school_id);
  if (!row || !owned(user, row)) fail("parent_account", "Parent account not found", id);
  const meta = parseFamilyMeta(row.meta);
  if (op === "organize") {
    meta.pinned = !meta.pinned;
    meta.labels = labelsFrom(formData.get("labels")) || (Array.isArray(meta.labels) ? meta.labels : []);
  } else if (op === "share") {
    const targets = await staffTargets(user.school_id, [clean(formData.get("target_user_id"), 80)]);
    if (!targets.length) fail("parent_account", "Choose an active staff member in your school", id);
    meta.shared_with = [...new Set([...(meta.shared_with || []), ...targets])];
    await notify(targets, { category: "family", title: "Shared parent account", body: `${user.name}: ${row.title}`, link: `/connect/families/communication?tab=parent_account&record=${id}` });
  } else if (op === "notify") {
    const parentId = String(meta.parent_user_id || "");
    if (!parentId) fail("parent_account", "This record has no parent account", id);
    await notify([parentId], { category: "family", title: "Your Schoolink parent account", body: `${row.title}, your school created or updated your family account. Sign in to review it.`, link: "/dashboard" });
    meta.notified_at = now();
    meta.notified_count = 1;
  } else if (op === "review") {
    const decision = decisionFrom(formData.get("decision"));
    const note = clean(formData.get("review_note"), 1200);
    meta.review = { status: decision, note, by: user.id, at: now() };
    await saveRecord("family_parent_account", user, { id, title: row.title, subtitle: row.subtitle || "", body: row.body || "", meta });
    await db.prepare("UPDATE records SET status = ? WHERE id = ?").run(decision === "approved" ? "confirmed" : decision, id);
    await logAudit(user.id, user.school_id, "family_parent_account.review", id, { decision });
    revalidatePath("/connect/families/communication");
    done("parent_account", id, "reviewed");
  } else {
    fail("parent_account", "Unknown action", id);
  }
  await saveRecord("family_parent_account", user, { id, title: row.title, subtitle: row.subtitle || "", body: row.body || "", meta });
  await logAudit(user.id, user.school_id, `family_parent_account.${op}`, id, {});
  revalidatePath("/connect/families/communication");
  done("parent_account", id, op === "organize" ? "organized" : op === "share" ? "shared" : "notified");
}

// ---------------------------------------------------------------- Verified family links

async function verifiedLink(linkId: string, schoolId: string) {
  return one<{ id: string; parent_id: string; student_id: string; parent_name: string; parent_email: string; student_name: string }>(
    `SELECT pl.id, pl.parent_id, pl.student_id, p.name AS parent_name, p.email AS parent_email, s.name AS student_name
     FROM parent_links pl JOIN users p ON p.id = pl.parent_id JOIN users s ON s.id = pl.student_id
     WHERE pl.id = ? AND pl.status = 'verified' AND s.school_id = ?`,
    linkId, schoolId
  );
}

export async function organizeFamilyLinkAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const linkId = clean(formData.get("link_id"), 80);
  const link = await verifiedLink(linkId, user.school_id);
  if (!link) fail("family_link", "Verified family link not found");
  const row = await ensureMetaRecord("family_link_meta", linkId, user);
  const meta = parseFamilyMeta(row.meta);
  meta.link_id = linkId;
  meta.student_id = link.student_id;
  meta.pinned = !meta.pinned;
  meta.labels = labelsFrom(formData.get("labels")) || (Array.isArray(meta.labels) ? meta.labels : []);
  await saveRecord("family_link_meta", user, { id: row.id, title: linkId, subtitle: `${link.parent_name} to ${link.student_name}`, body: "", meta });
  await logAudit(user.id, user.school_id, "family_link.organize", linkId, { pinned: meta.pinned === true });
  revalidatePath("/connect/families/communication");
  redirect(`/connect/families/communication?tab=family_link&saved=organized`);
}

export async function shareFamilyLinkAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const linkId = clean(formData.get("link_id"), 80);
  const link = await verifiedLink(linkId, user.school_id);
  if (!link) fail("family_link", "Verified family link not found");
  const targets = await staffTargets(user.school_id, [clean(formData.get("target_user_id"), 80)]);
  if (!targets.length) fail("family_link", "Choose an active staff member in your school");
  const row = await ensureMetaRecord("family_link_meta", linkId, user);
  const meta = parseFamilyMeta(row.meta);
  meta.link_id = linkId;
  meta.student_id = link.student_id;
  meta.shared_with = [...new Set([...(meta.shared_with || []), ...targets])];
  await saveRecord("family_link_meta", user, { id: row.id, title: linkId, subtitle: `${link.parent_name} to ${link.student_name}`, body: "", meta });
  await notify(targets, { category: "family", title: "Shared verified family link", body: `${link.parent_name} is verified for ${link.student_name}.`, link: "/connect/families/communication?tab=family_link" });
  await logAudit(user.id, user.school_id, "family_link.share", linkId, { targets });
  revalidatePath("/connect/families/communication");
  redirect(`/connect/families/communication?tab=family_link&saved=shared`);
}

// ---------------------------------------------------------------- Teacher communication

export async function createTeacherMessageAction(formData: FormData) {
  const user = await staffSchool();
  const studentId = clean(formData.get("student_id"), 80);
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 6000);
  if (!studentId || !title || !body) fail("teacher_message", "Add a student, subject and message");
  if (!await canUseStudent(user, studentId)) fail("teacher_message", "You can only message families of a student you teach");
  const guardians = await verifiedGuardianIds(studentId, user.school_id);
  if (!guardians.length) fail("teacher_message", "No verified guardian is linked to this student");
  const send = bool(formData.get("send_now"));
  const id = await saveRecord("family_teacher_message", user, {
    title, subtitle: "Teacher message", body, status: send ? "sent" : "draft",
    meta: { student_id: studentId, guardian_id: guardians[0], labels: labelsFrom(formData.get("labels")), pinned: false, shared_with: [] },
  });
  if (send) {
    await notify(guardians, { category: "family", title, body: body.slice(0, 200), link: "/connect/families/communication?tab=teacher_message", priority: "high" });
    const row = await rowFor("family_teacher_message", id, user.school_id);
    const meta = parseFamilyMeta(row?.meta || null);
    meta.notified_at = now();
    meta.notified_count = guardians.length;
    await saveRecord("family_teacher_message", user, { id, title, subtitle: "Teacher message", body, meta });
  }
  await logAudit(user.id, user.school_id, "family_teacher_message.create", id, { studentId, sent: send, guardians: guardians.length });
  revalidatePath("/connect/families/communication");
  done("teacher_message", id, send ? "sent" : "created");
}

export async function manageTeacherMessageAction(formData: FormData) {
  const user = await staffSchool();
  const id = clean(formData.get("record_id"), 80);
  const op = clean(formData.get("op"), 20);
  const row = await rowFor("family_teacher_message", id, user.school_id);
  if (!row || !owned(user, row)) fail("teacher_message", "Message not found or not yours", id);
  const meta = parseFamilyMeta(row.meta);
  if (op === "organize") {
    meta.pinned = !meta.pinned;
    meta.labels = labelsFrom(formData.get("labels")) || (Array.isArray(meta.labels) ? meta.labels : []);
  } else if (op === "share") {
    const targets = await staffTargets(user.school_id, [clean(formData.get("target_user_id"), 80)]);
    if (!targets.length) fail("teacher_message", "Choose an active staff member in your school", id);
    meta.shared_with = [...new Set([...(meta.shared_with || []), ...targets])];
    await notify(targets, { category: "family", title: "Shared teacher message", body: `${user.name}: ${row.title}`, link: `/connect/families/communication?tab=teacher_message&record=${id}` });
  } else if (op === "notify") {
    const studentId = String(meta.student_id || "");
    const guardians = await verifiedGuardianIds(studentId, user.school_id);
    if (!guardians.length) fail("teacher_message", "No verified guardian is linked", id);
    await notify(guardians, { category: "family", title: row.title, body: String(row.body || "").slice(0, 200), link: "/connect/families/communication?tab=teacher_message", priority: "high" });
    meta.notified_at = now();
    meta.notified_count = guardians.length;
  } else if (op === "review") {
    requireAdmin(user);
    meta.review = { status: decisionFrom(formData.get("decision")), note: clean(formData.get("review_note"), 1200), by: user.id, at: now() };
  } else {
    fail("teacher_message", "Unknown action", id);
  }
  await saveRecord("family_teacher_message", user, { id, title: row.title, subtitle: row.subtitle || "", body: row.body || "", meta });
  await logAudit(user.id, user.school_id, `family_teacher_message.${op}`, id, {});
  revalidatePath("/connect/families/communication");
  done("teacher_message", id, op === "organize" ? "organized" : op === "share" ? "shared" : op === "notify" ? "notified" : "reviewed");
}

// ---------------------------------------------------------------- School announcements

async function announcementFor(id: string, schoolId: string) {
  return one<{ id: string; subject: string; class_id: string | null; created_by: string; created_at: string }>(
    "SELECT id, subject, class_id, created_by, created_at FROM threads WHERE id = ? AND school_id = ? AND type = 'announcement'",
    id, schoolId
  );
}

export async function editAnnouncementAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const thread = await announcementFor(id, user.school_id);
  if (!thread) fail("announcement", "Announcement not found", id);
  const title = clean(formData.get("title"), 160);
  const body = clean(formData.get("body"), 6000);
  if (!title || !body) fail("announcement", "Add a subject and message", id);
  await db.prepare("UPDATE threads SET subject = ? WHERE id = ? AND school_id = ?").run(title, id, user.school_id);
  const message = await one<{ id: string }>(
    "SELECT id FROM messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1", id
  );
  if (message) await db.prepare("UPDATE messages SET body = ? WHERE id = ?").run(body, message.id);
  await logAudit(user.id, user.school_id, "announcement.edit", id, { title });
  revalidatePath("/connect");
  revalidatePath("/connect/families/communication");
  redirect(`/connect/families/communication?tab=announcement&record=${id}&saved=edited`);
}

export async function manageAnnouncementAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const op = clean(formData.get("op"), 20);
  const thread = await announcementFor(id, user.school_id);
  if (!thread) fail("announcement", "Announcement not found", id);
  const row = await ensureMetaRecord("family_announcement_meta", id, user);
  const meta = parseFamilyMeta(row.meta);
  if (op === "organize") {
    meta.pinned = !meta.pinned;
    meta.labels = labelsFrom(formData.get("labels")) || (Array.isArray(meta.labels) ? meta.labels : []);
  } else if (op === "share") {
    const targets = await staffTargets(user.school_id, [clean(formData.get("target_user_id"), 80)]);
    if (!targets.length) fail("announcement", "Choose an active staff member in your school", id);
    meta.shared_with = [...new Set([...(meta.shared_with || []), ...targets])];
    await notify(targets, { category: "announcements", title: "Shared announcement", body: thread.subject, link: `/connect/${id}` });
  } else {
    fail("announcement", "Unknown action", id);
  }
  await saveRecord("family_announcement_meta", user, { id: row.id, title: id, subtitle: thread.subject, body: "", meta });
  await logAudit(user.id, user.school_id, `announcement.${op}`, id, {});
  revalidatePath("/connect/families/communication");
  redirect(`/connect/families/communication?tab=announcement&saved=${op === "organize" ? "organized" : "shared"}`);
}

// ---------------------------------------------------------------- Translation and accessibility

export async function createTranslationReviewAction(formData: FormData) {
  const user = await staffSchool();
  const title = clean(formData.get("title"), 160);
  const language = clean(formData.get("language"), 40) || "Spanish";
  const source = clean(formData.get("source_text"), 4000);
  const translated = clean(formData.get("translated_text"), 4000);
  if (!title || !source) fail("translation_review", "Add a title and the source text");
  const id = await saveRecord("family_translation_review", user, {
    title, subtitle: language, body: source, status: "draft",
    meta: { language, source_text: source, translated_text: translated, labels: labelsFrom(formData.get("labels")), pinned: false, shared_with: [] },
  });
  await logAudit(user.id, user.school_id, "family_translation_review.create", id, { language });
  revalidatePath("/connect/families/communication");
  done("translation_review", id, "created");
}

export async function reviewTranslationReviewAction(formData: FormData) {
  const user = await staffSchool();
  requireAdmin(user);
  const id = clean(formData.get("record_id"), 80);
  const row = await rowFor("family_translation_review", id, user.school_id);
  if (!row) fail("translation_review", "Review record not found", id);
  const meta = parseFamilyMeta(row.meta);
  const decision = decisionFrom(formData.get("decision"));
  meta.review = { status: decision, note: clean(formData.get("review_note"), 1200), by: user.id, at: now() };
  await saveRecord("family_translation_review", user, {
    id, title: row.title, subtitle: row.subtitle || "", body: row.body || "", status: decision, meta,
  });
  await logAudit(user.id, user.school_id, "family_translation_review.review", id, { decision });
  revalidatePath("/connect/families/communication");
  done("translation_review", id, "reviewed");
}

// ---------------------------------------------------------------- Conference coordination

export async function editConferenceAction(formData: FormData) {
  const user = await staffSchool();
  const id = clean(formData.get("record_id"), 80);
  const row = await rowFor("conference_slot", id, user.school_id);
  if (!row || !owned(user, row)) fail("conference", "Conference slot not found or not yours", id);
  const title = clean(formData.get("title"), 160) || row.title;
  const location = clean(formData.get("location"), 160);
  const starts = dateValue(formData.get("starts_at")) || String(parseFamilyMeta(row.meta).starts_at || "");
  const status = ["open", "closed", "cancelled"].includes(clean(formData.get("status"), 20)) ? clean(formData.get("status"), 20) : row.status;
  const meta = { ...parseFamilyMeta(row.meta), location };
  await saveRecord("conference_slot", user, { id, title, subtitle: location || row.subtitle || "", body: clean(formData.get("body"), 2000), status, meta });
  await logAudit(user.id, user.school_id, "conference.edit", id, { status, starts });
  revalidatePath("/connect/families/communication");
  done("conference", id, "edited");
}

export async function manageConferenceAction(formData: FormData) {
  const user = await staffSchool();
  const id = clean(formData.get("record_id"), 80);
  const op = clean(formData.get("op"), 20);
  const row = await rowFor("conference_slot", id, user.school_id);
  if (!row || !owned(user, row)) fail("conference", "Conference slot not found or not yours", id);
  const meta = parseFamilyMeta(row.meta);
  if (op === "organize") {
    meta.pinned = !meta.pinned;
    meta.labels = labelsFrom(formData.get("labels")) || (Array.isArray(meta.labels) ? meta.labels : []);
  } else if (op === "share") {
    const targets = await staffTargets(user.school_id, [clean(formData.get("target_user_id"), 80)]);
    if (!targets.length) fail("conference", "Choose an active staff member in your school", id);
    meta.shared_with = [...new Set([...(meta.shared_with || []), ...targets])];
    await notify(targets, { category: "conferences", title: "Shared conference slot", body: `${row.title}: ${row.subtitle || "school conference"}`, link: "/connect?tab=conferences" });
  } else if (op === "review") {
    requireAdmin(user);
    meta.review = { status: decisionFrom(formData.get("decision")), note: clean(formData.get("review_note"), 1200), by: user.id, at: now() };
  } else {
    fail("conference", "Unknown action", id);
  }
  await saveRecord("conference_slot", user, { id, title: row.title, subtitle: row.subtitle || "", body: row.body || "", meta });
  await logAudit(user.id, user.school_id, `conference.${op}`, id, {});
  revalidatePath("/connect/families/communication");
  done("conference", id, op === "organize" ? "organized" : op === "share" ? "shared" : "reviewed");
}
