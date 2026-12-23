"use server";

import { revalidatePath } from "next/cache";
import { all, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  isSecurityKind, isSecurityStatus, parseSecurityMeta, securityApp, securityKind,
} from "@/lib/security-wave13";

const PATH = "/settings/security/records";
const DECISIONS = ["approved", "denied"] as const;

function text(value: FormDataEntryValue | null, limit = 300): string {
  return String(value || "").trim().slice(0, limit);
}
function labelsOf(value: FormDataEntryValue | null): string[] {
  return String(value || "")
    .split(",")
    .map((label) => label.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 8);
}

async function requireAdmin(): Promise<SessionUser & { school_id: string }> {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator can manage security controls.");
  return user as SessionUser & { school_id: string };
}

async function schoolRecord(id: string, schoolId: string) {
  return one<{ id: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; owner_id: string }>(
    "SELECT id, title, subtitle, body, status, meta, owner_id FROM records WHERE id = ? AND school_id = ? AND app = ?",
    id, schoolId, securityApp
  );
}

async function sameSchoolStaff(schoolId: string, id: string): Promise<string | null> {
  if (!id) return null;
  const row = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    id, schoolId
  );
  return row ? row.id : null;
}

async function schoolAdmins(schoolId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND status = 'active' AND role IN ('admin','principal')",
    schoolId
  );
  return rows.map((row) => row.id);
}

function revalidate() {
  revalidatePath(PATH);
  revalidatePath("/settings/security");
}

export async function createSecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const kind = text(formData.get("kind"), 40);
  if (!isSecurityKind(kind)) throw new Error("Choose a valid security record type.");
  const title = text(formData.get("title"), 160);
  if (!title) throw new Error("A control title is required.");
  const status = text(formData.get("status"), 20);
  const id = uid("sec13_");
  const meta = {
    kind,
    subject: text(formData.get("subject"), 160),
    note: text(formData.get("body"), 2000),
    pin: false,
    labels: [] as string[],
    shared_with: [] as string[],
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,now(),now())`,
    id, user.school_id, securityApp, user.id, title, securityKind(kind).label,
    text(formData.get("body"), 2000), isSecurityStatus(status) ? status : "pending", "school", JSON.stringify(meta)
  );
  await logAudit(user.id, user.school_id, "security13.create", id, { kind, title });
  revalidate();
}

export async function editSecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const id = text(formData.get("record_id"), 120);
  const record = await schoolRecord(id, user.school_id);
  if (!record) throw new Error("Security control not found.");
  const meta = parseSecurityMeta(record.meta);
  const title = text(formData.get("title"), 160) || record.title;
  const body = text(formData.get("body"), 2000);
  const status = text(formData.get("status"), 20);
  const nextMeta = {
    ...meta,
    subject: text(formData.get("subject"), 160) || meta.subject || "",
    note: body || meta.note || "",
  };
  await run(
    "UPDATE records SET title = ?, body = ?, status = ?, meta = ?, updated_at = now() WHERE id = ? AND school_id = ? AND app = ?",
    title, body, isSecurityStatus(status) ? status : record.status, JSON.stringify(nextMeta), id, user.school_id, securityApp
  );
  await logAudit(user.id, user.school_id, "security13.edit", id, { title });
  revalidate();
}

export async function organizeSecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const id = text(formData.get("record_id"), 120);
  const record = await schoolRecord(id, user.school_id);
  if (!record) throw new Error("Security control not found.");
  const meta = parseSecurityMeta(record.meta);
  nextMeta(meta, {
    pin: formData.get("pin") === "on",
    labels: labelsOf(formData.get("labels")),
  });
  await run(
    "UPDATE records SET meta = ?, updated_at = now() WHERE id = ? AND school_id = ? AND app = ?",
    JSON.stringify(meta), id, user.school_id, securityApp
  );
  await logAudit(user.id, user.school_id, "security13.organize", id, { pin: meta.pin, labels: meta.labels });
  revalidate();
}

export async function shareSecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const id = text(formData.get("record_id"), 120);
  const record = await schoolRecord(id, user.school_id);
  if (!record) throw new Error("Security control not found.");
  const recipient = await sameSchoolStaff(user.school_id, text(formData.get("recipient_id"), 120));
  if (!recipient) throw new Error("Choose an active staff member in this school.");
  const meta = parseSecurityMeta(record.meta);
  const shared = new Set(Array.isArray(meta.shared_with) ? meta.shared_with.filter((value) => typeof value === "string") : []);
  shared.add(recipient);
  meta.shared_with = [...shared];
  await run(
    "UPDATE records SET meta = ?, updated_at = now() WHERE id = ? AND school_id = ? AND app = ?",
    JSON.stringify(meta), id, user.school_id, securityApp
  );
  await notify([recipient], {
    category: "security",
    title: `Security control shared: ${record.title}`,
    body: "An administrator shared a security control record with you.",
    link: PATH,
  }).catch(() => []);
  await logAudit(user.id, user.school_id, "security13.share", id, { recipient });
  revalidate();
}

export async function notifySecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const id = text(formData.get("record_id"), 120);
  const record = await schoolRecord(id, user.school_id);
  if (!record) throw new Error("Security control not found.");
  const meta = parseSecurityMeta(record.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.filter((value): value is string => typeof value === "string") : [];
  const recipients = [...new Set([...(await schoolAdmins(user.school_id)), ...shared])];
  await notify(recipients, {
    category: "security",
    title: `Security control notice: ${record.title}`,
    body: "Review this security control in the security records workspace.",
    link: PATH,
  }).catch(() => []);
  await logAudit(user.id, user.school_id, "security13.notify", id, { recipients: recipients.length });
  revalidate();
}

export async function reviewSecurityRecordAction(formData: FormData) {
  const user = await requireAdmin();
  const id = text(formData.get("record_id"), 120);
  const record = await schoolRecord(id, user.school_id);
  if (!record) throw new Error("Security control not found.");
  const decision = text(formData.get("decision"), 20);
  if (!(DECISIONS as readonly string[]).includes(decision)) throw new Error("Choose approve or deny.");
  const meta = parseSecurityMeta(record.meta);
  meta.review = {
    status: decision,
    note: text(formData.get("review_note"), 500),
    by: user.id,
    at: new Date().toISOString(),
  };
  await run(
    "UPDATE records SET meta = ?, updated_at = now() WHERE id = ? AND school_id = ? AND app = ?",
    JSON.stringify(meta), id, user.school_id, securityApp
  );
  await logAudit(user.id, user.school_id, "security13.review", id, { decision, note: meta.review.note });
  revalidate();
}

function nextMeta(meta: ReturnType<typeof parseSecurityMeta>, patch: { pin: boolean; labels: string[] }) {
  meta.pin = patch.pin;
  meta.labels = patch.labels;
}
