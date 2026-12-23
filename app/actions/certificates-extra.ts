"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, db, now, one, uid } from "@/lib/db";
import { canAccessStudent, isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type CertificateRow = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; meta: string | null;
};

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function certificateMeta(raw: string | null): Record<string, unknown> {
  try { return JSON.parse(raw || "{}") as Record<string, unknown>; } catch { return {}; }
}

function newVerificationCode(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase();
}

async function managedCertificate(user: SessionUser, id: string): Promise<CertificateRow> {
  const cert = await one<CertificateRow>(
    "SELECT id, school_id, owner_id, title, subtitle, body, status, meta FROM records WHERE id = ? AND app = 'certificates'",
    id
  );
  if (!cert || !user.school_id || cert.school_id !== user.school_id) throw new Error("Certificate not found in your school.");
  if (cert.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the issuer or a school administrator can change this certificate.");
  }
  return cert;
}

/** Issue a certificate with an unguessable school-scoped verification code. */
export async function issueCertificateWithCodeAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  if (!["teacher", "counselor", "admin", "principal"].includes(user.role)) {
    throw new Error("Only teachers, counselors, and school administrators issue certificates.");
  }
  const studentId = clean(formData.get("student_id"), 100);
  if (!(await canAccessStudent(user, studentId))) throw new Error("That student is not in your authorized school.");
  const student = await one<{ name: string }>(
    "SELECT name FROM users WHERE id = ? AND role = 'student' AND school_id = ? AND status = 'active'",
    studentId, user.school_id
  );
  if (!student) throw new Error("Student not found.");
  const title = clean(formData.get("title"), 140);
  const description = clean(formData.get("description"), 1500);
  const signer = clean(formData.get("signer"), 120) || user.name;
  const templateValue = clean(formData.get("template"), 20);
  const template = ["classic", "modern", "formal"].includes(templateValue) ? templateValue : "classic";
  if (!title) redirect("/certificates?error=Certificate+title+is+required");
  const id = uid("cert_");
  const code = newVerificationCode();
  const meta = {
    student_id: studentId,
    student_name: student.name,
    signer,
    issued: new Date().toISOString().slice(0, 10),
    note: description,
    verification_code: code,
    template,
  };
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "certificates", user.id, title, student.name, description || null, "issued", "school", JSON.stringify(meta), now(), now());
  const parents = (await all<{ id: string }>(
    "SELECT parent_id AS id FROM parent_links WHERE student_id = ? AND status = 'verified'",
    studentId
  )).map((row) => row.id);
  await notify([studentId, ...parents], {
    category: "achievements",
    title: `Certificate issued: ${title}`,
    body: `Issued to ${student.name}. Verification code ${code}.`,
    link: `/certificates/${id}`,
  });
  await logAudit(user.id, user.school_id, "certificate.create", id, { studentId, title, verification_code: code });
  revalidatePath("/certificates");
  redirect(`/certificates/${id}`);
}

/** Revoke a certificate without deleting its record. */
export async function revokeCertificateAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("certificate_id"), 100);
  const cert = await managedCertificate(user, id);
  if (cert.status === "revoked") redirect(`/certificates/${id}?saved=already-revoked`);
  const reason = clean(formData.get("reason"), 500) || "Revoked by the issuing school.";
  const meta: Record<string, unknown> = { ...certificateMeta(cert.meta), revoked_at: now(), revoked_by: user.id, revoked_reason: reason };
  await db.prepare("UPDATE records SET status = 'revoked', meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), now(), cert.id);
  const studentId = String(meta.student_id || "");
  const parents = studentId
    ? (await all<{ id: string }>("SELECT parent_id AS id FROM parent_links WHERE student_id = ? AND status = 'verified'", studentId)).map((row) => row.id)
    : [];
  if (studentId) {
    await notify([studentId, ...parents], {
      category: "achievements",
      title: `Certificate revoked: ${cert.title}`,
      body: reason,
      link: `/certificates/${cert.id}`,
      priority: "high",
    });
  }
  await logAudit(user.id, user.school_id, "certificate.revoke", cert.id, { reason });
  revalidatePath("/certificates");
  revalidatePath(`/certificates/${cert.id}`);
  redirect(`/certificates/${cert.id}?saved=revoked`);
}

/** Restore a previously revoked certificate to issued state. */
export async function restoreCertificateAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("certificate_id"), 100);
  const cert = await managedCertificate(user, id);
  if (cert.status !== "revoked") redirect(`/certificates/${id}?saved=already-issued`);
  const meta: Record<string, unknown> = {
    ...certificateMeta(cert.meta), restored_at: now(), restored_by: user.id,
    revoked_at: "", revoked_by: "", revoked_reason: "",
  };
  await db.prepare("UPDATE records SET status = 'issued', meta = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(meta), now(), cert.id);
  const studentId = String(meta.student_id || "");
  if (studentId) {
    await notify([studentId], {
      category: "achievements",
      title: `Certificate restored: ${cert.title}`,
      body: "The issuing school restored this certificate.",
      link: `/certificates/${cert.id}`,
    });
  }
  await logAudit(user.id, user.school_id, "certificate.restore", cert.id, {});
  revalidatePath("/certificates");
  revalidatePath(`/certificates/${cert.id}`);
  redirect(`/certificates/${cert.id}?saved=restored`);
}
