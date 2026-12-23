"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, all, one, uid, now } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, canAccessStudent, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { putObject, deleteObject, buildStorageKey, isStorageBucket } from "@/lib/storage";

const FORM_TYPES = ["text", "textarea", "select", "checkbox", "number", "date"] as const;
type FormField = { label: string; type: string; required?: boolean; options?: string[] };

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for this action.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school records directly.");
  return user.school_id;
}

async function getRecord(id: string, app: string): Promise<{ id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string } | undefined> {
  return await one<{ id: string; school_id: string; app: string; owner_id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string }>(
    "SELECT * FROM records WHERE id = ? AND app = ?", id, app
  );
}

function canManageRecord(user: SessionUser, rec: { school_id: string; owner_id: string }): boolean {
  return !!user.school_id && user.school_id === rec.school_id && (rec.owner_id === user.id || isSchoolAdmin(user));
}

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

function sanitize(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

/* ---------------------------------- Forms ---------------------------------- */

export async function createForm(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can publish school forms.");
  const title = sanitize(formData.get("title"), 140);
  const description = sanitize(formData.get("description"), 2000);
  let fields: FormField[] = [];
  try { fields = JSON.parse(String(formData.get("fields") || "[]")); } catch { fields = []; }
  fields = fields
    .filter((f) => f && FORM_TYPES.includes(f.type as (typeof FORM_TYPES)[number]))
    .map((f) => ({
      label: sanitize(f.label, 120),
      type: f.type,
      required: !!f.required,
      options: f.type === "select" ? (f.options || []).map((o) => sanitize(o, 100)).filter(Boolean).slice(0, 25) : [],
    }))
    .filter((f) => f.label && (f.type !== "select" || (f.options?.length ?? 0) > 0))
    .slice(0, 40);
  if (!title || !fields.length) redirect("/forms?error=Add+a+title+and+at+least+one+field");
  if (new Set(fields.map((f) => f.label.toLowerCase())).size !== fields.length) {
    redirect("/forms?error=Each+field+needs+a+different+label");
  }
  const id = uid("form_");
  const meta = { fields };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, schoolId, "forms", user.id, title, description || null, null, "open", "school", JSON.stringify(meta), now(), now());
  await logAudit(user.id, schoolId, "form.create", id, { title, fields: fields.length });
  revalidatePath("/forms");
  redirect(`/forms/${id}`);
}

export async function submitFormResponse(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const formId = sanitize(formData.get("form_id"), 80);
  const form = await getRecord(formId, "forms");
  if (!form || form.school_id !== schoolId) throw new Error("Form not found in your school.");
  if (form.visibility !== "school" && form.owner_id !== user.id) throw new Error("This form is not open to you.");
  if (form.status !== "open") throw new Error("This form is closed.");
  const existing = await one("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ?", formId, user.id);
  if (existing) redirect(`/forms/${formId}?error=You+already+submitted+this+form`);
  const { fields } = parseJson<{ fields: FormField[] }>(form.meta, { fields: [] });
  const data: Record<string, string> = {};
  for (const [i, field] of fields.entries()) {
    const raw = formData.get(`field_${i}`);
    let value = field.type === "checkbox" ? (raw ? "Yes" : "No") : sanitize(raw, 5000);
    if (field.required && (field.type === "checkbox" ? raw === null : !value)) {
      redirect(`/forms/${formId}?error=${encodeURIComponent(`${field.label} is required`)}`);
    }
    data[field.label] = value;
  }
  await db.prepare("INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)")
    .run(uid("resp_"), formId, user.id, JSON.stringify(data), now());
  if (form.owner_id !== user.id) {
    await notify([form.owner_id], {
      category: "forms", title: "New form response",
      body: `${user.name} submitted ${form.title}.`, link: `/forms/${formId}`,
    });
  }
  await logAudit(user.id, schoolId, "form.response", formId, {});
  revalidatePath(`/forms/${formId}`);
  redirect(`/forms/${formId}?submitted=1`);
}

export async function setFormStatus(formData: FormData) {
  const user = await requireUser();
  const formId = sanitize(formData.get("form_id"), 80);
  const form = await getRecord(formId, "forms");
  if (!form || !canManageRecord(user, form)) throw new Error("Only the form owner or a school administrator can change this form.");
  const nextStatus = form.status === "open" ? "closed" : "open";
  await db.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").run(nextStatus, now(), formId);
  await logAudit(user.id, user.school_id, "form.status", formId, { status: nextStatus });
  revalidatePath(`/forms/${formId}`);
}

export async function deleteForm(formData: FormData) {
  const user = await requireUser();
  const formId = sanitize(formData.get("form_id"), 80);
  const form = await getRecord(formId, "forms");
  if (!form || !canManageRecord(user, form)) throw new Error("Only the form owner or a school administrator can delete this form.");
  await db.prepare("DELETE FROM record_responses WHERE record_id = ?").run(formId);
  await db.prepare("DELETE FROM records WHERE id = ?").run(formId);
  await logAudit(user.id, user.school_id, "form.delete", formId, {});
  revalidatePath("/forms");
  redirect("/forms");
}

/* ------------------------------- Certificates ------------------------------- */

export async function createCertificate(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!["teacher", "counselor", "admin", "principal"].includes(user.role)) throw new Error("Only teachers, counselors, and school administrators issue certificates.");
  const studentId = sanitize(formData.get("student_id"), 80);
  if (!await canAccessStudent(user, studentId)) throw new Error("That student is not in your authorized school.");
  const student = await one<{ name: string }>("SELECT name FROM users WHERE id = ? AND role = 'student'", studentId);
  if (!student) throw new Error("Student not found.");
  const title = sanitize(formData.get("title"), 140);
  const description = sanitize(formData.get("description"), 1500);
  if (!title) redirect("/certificates?error=Certificate+title+is+required");
  const id = uid("cert_");
  const meta = {
    student_id: studentId,
    student_name: student.name,
    signer: sanitize(formData.get("signer"), 120) || user.name,
    issued: new Date().toISOString().slice(0, 10),
    note: description,
  };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, schoolId, "certificates", user.id, title, student.name, description || null, "issued", "school", JSON.stringify(meta), now(), now());
  const parents = (await all<{ id: string }>("SELECT parent_id as id FROM parent_links WHERE student_id = ? AND status = 'verified'", studentId)).map((p) => p.id);
  await notify([studentId, ...parents], {
    category: "achievements", title: `Certificate issued: ${title}`,
    body: `Issued to ${student.name}.`, link: `/certificates/${id}`,
  });
  await logAudit(user.id, schoolId, "certificate.create", id, { studentId, title });
  revalidatePath("/certificates");
  redirect(`/certificates/${id}`);
}

export async function deleteCertificate(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("certificate_id"), 80);
  const rec = await getRecord(id, "certificates");
  if (!rec || !canManageRecord(user, rec)) throw new Error("Only the issuer or a school administrator can remove this certificate.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "certificate.delete", id, {});
  revalidatePath("/certificates");
  redirect("/certificates");
}

/* ---------------------------------- Clubs ---------------------------------- */

type ClubMeta = { members: string[]; meeting?: string; advisor?: string; capacity?: number; [key: string]: unknown };

function clubMeta(value: string | null): ClubMeta {
  const meta = parseJson<Record<string, unknown>>(value, {});
  const members = Array.isArray(meta.members) ? meta.members.filter((m): m is string => typeof m === "string") : [];
  return {
    ...meta,
    members,
    meeting: typeof meta.meeting === "string" ? meta.meeting : undefined,
    advisor: typeof meta.advisor === "string" ? meta.advisor : undefined,
    capacity: typeof meta.capacity === "number" ? meta.capacity : undefined,
  };
}

export async function createClub(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can create a club.");
  const title = sanitize(formData.get("title"), 120);
  const description = sanitize(formData.get("description"), 3000);
  const meeting = sanitize(formData.get("meeting"), 200);
  if (!title) redirect("/clubs?error=Club+name+is+required");
  const id = uid("club_");
  const meta: ClubMeta = { members: [user.id], meeting, advisor: user.name, capacity: Number(formData.get("capacity") || 40) };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, schoolId, "clubs", user.id, title, meeting || "School club", description || null, "active", "school", JSON.stringify(meta), now(), now());
  await logAudit(user.id, schoolId, "club.create", id, { title });
  revalidatePath("/clubs");
  redirect(`/clubs/${id}`);
}

export async function updateClub(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("club_id"), 80);
  const rec = await getRecord(id, "clubs");
  if (!rec || !canManageRecord(user, rec)) throw new Error("Only the club advisor or a school administrator can edit this club.");
  const meta = clubMeta(rec.meta);
  meta.meeting = sanitize(formData.get("meeting"), 200);
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(sanitize(formData.get("title"), 120) || rec.title, meta.meeting || rec.subtitle, sanitize(formData.get("description"), 3000), JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "club.update", id, {});
  revalidatePath(`/clubs/${id}`);
}

export async function joinClub(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("club_id"), 80);
  const rec = await getRecord(id, "clubs");
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Club not found in your school.");
  const meta = clubMeta(rec.meta);
  if (!meta.members.includes(user.id)) meta.members.push(user.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), id);
  if (rec.owner_id !== user.id) await notify([rec.owner_id], { category: "clubs", title: `${user.name} joined ${rec.title}`, body: "A new member joined the club.", link: `/clubs/${id}` });
  await logAudit(user.id, user.school_id, "club.join", id, {});
  revalidatePath(`/clubs/${id}`);
}

export async function leaveClub(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("club_id"), 80);
  const rec = await getRecord(id, "clubs");
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Club not found in your school.");
  if (rec.owner_id === user.id) throw new Error("The advisor cannot leave the club. Transfer or close it instead.");
  const meta = clubMeta(rec.meta);
  meta.members = meta.members.filter((m) => m !== user.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "club.leave", id, {});
  revalidatePath(`/clubs/${id}`);
}

export async function deleteClub(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("club_id"), 80);
  const rec = await getRecord(id, "clubs");
  if (!rec || !canManageRecord(user, rec)) throw new Error("Only the advisor or a school administrator can close this club.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "club.delete", id, {});
  revalidatePath("/clubs");
  redirect("/clubs");
}

/* -------------------------------- Portfolio -------------------------------- */

export async function createPortfolioItem(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const title = sanitize(formData.get("title"), 140);
  if (!title) redirect("/portfolio?error=Add+a+title");
  const tags = sanitize(formData.get("tags"), 240).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 10);
  const visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  const id = uid("port_");
  const meta: Record<string, unknown> = { tags, student_id: user.id, student_name: user.name };
  const upload = formData.get("file");
  if (upload instanceof File && upload.size > 0) {
    if (upload.size > 12 * 1024 * 1024) throw new Error("Portfolio files must be 12 MB or smaller.");
    const fileId = uid("file_");
    const bucket = "student-portfolios" as const;
    const key = buildStorageKey(bucket, { schoolId, fileId, name: upload.name, studentId: user.id });
    await putObject(bucket, key, Buffer.from(await upload.arrayBuffer()), upload.type || "application/octet-stream");
    await db.prepare(
      `INSERT INTO files (id, school_id, owner_id, folder_id, name, mime, size, storage_key, storage_bucket, visibility, class_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(fileId, schoolId, user.id, null, upload.name.slice(0, 180), upload.type || "application/octet-stream", upload.size, key, bucket, visibility, null, now());
    await db.prepare("INSERT INTO file_versions (id, file_id, storage_key, storage_bucket, size, author_id, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(uid("fv_"), fileId, key, bucket, upload.size, user.id, now());
    meta.file_id = fileId;
    meta.file_name = upload.name.slice(0, 180);
    meta.file_size = upload.size;
  }
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, schoolId, "portfolio", user.id, title, sanitize(formData.get("subtitle"), 160) || null, sanitize(formData.get("body"), 6000), "active", visibility, JSON.stringify(meta), now(), now());
  await logAudit(user.id, schoolId, "portfolio.create", id, { visibility, attachment: !!meta.file_id });
  revalidatePath("/portfolio");
}

export async function updatePortfolioItem(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("item_id"), 80);
  const rec = await getRecord(id, "portfolio");
  if (!rec || rec.owner_id !== user.id) throw new Error("You can only edit your own portfolio item.");
  const meta = parseJson<Record<string, unknown>>(rec.meta, {});
  meta.tags = sanitize(formData.get("tags"), 240).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 10);
  const visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(sanitize(formData.get("title"), 140) || rec.title, sanitize(formData.get("subtitle"), 160), sanitize(formData.get("body"), 6000), visibility, JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "portfolio.update", id, { visibility });
  revalidatePath("/portfolio");
}

export async function deletePortfolioItem(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("item_id"), 80);
  const rec = await getRecord(id, "portfolio");
  if (!rec || rec.owner_id !== user.id) throw new Error("You can only delete your own portfolio item.");
  const meta = parseJson<{ file_id?: string }>(rec.meta, {});
  if (meta.file_id) {
    const file = await one<{ storage_key: string; storage_bucket: string }>(
      "SELECT storage_key, storage_bucket FROM files WHERE id = ? AND owner_id = ?", meta.file_id, user.id
    );
    if (file?.storage_key) {
      const bucket = isStorageBucket(file.storage_bucket) ? file.storage_bucket : "student-portfolios";
      try { await deleteObject(bucket, file.storage_key); } catch {}
    }
    await db.prepare("DELETE FROM file_versions WHERE file_id = ?").run(meta.file_id);
    await db.prepare("DELETE FROM file_shares WHERE file_id = ?").run(meta.file_id);
    await db.prepare("DELETE FROM file_stars WHERE file_id = ?").run(meta.file_id);
    await db.prepare("DELETE FROM files WHERE id = ?").run(meta.file_id);
  }
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "portfolio.delete", id, { attachment: !!meta.file_id });
  revalidatePath("/portfolio");
}

/* --------------------------------- Research -------------------------------- */

type Source = { id: string; author: string; year: string; title: string; publisher: string; url: string };

function sourcesOf(meta: string | null): Source[] {
  const m = parseJson<{ sources?: unknown }>(meta, { sources: [] });
  if (!Array.isArray(m.sources)) return [];
  return m.sources.map((raw, i) => {
    if (typeof raw === "string") {
      return { id: `legacy-${i}`, author: "Unknown author", year: "", title: raw, publisher: "", url: "" };
    }
    const s = (raw || {}) as Partial<Source>;
    return {
      id: String(s.id || `legacy-${i}`), author: String(s.author || "Unknown author"),
      year: String(s.year || ""), title: String(s.title || "Untitled source"),
      publisher: String(s.publisher || ""), url: String(s.url || ""),
    };
  });
}

export async function createResearchProject(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (user.role === "parent") throw new Error("Research projects are available to students and school staff.");
  const title = sanitize(formData.get("title"), 160);
  if (!title) redirect("/research?error=Add+a+title");
  const meta = { sources: [] as Source[], progress: Math.min(100, Math.max(0, Number(formData.get("progress") || 0))), subject: sanitize(formData.get("subject"), 80) };
  const id = uid("res_");
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, schoolId, "research", user.id, title, meta.subject || "Research project", sanitize(formData.get("body"), 8000), "draft", "private", JSON.stringify(meta), now(), now());
  await logAudit(user.id, schoolId, "research.create", id, {});
  revalidatePath("/research");
  redirect(`/research/${id}`);
}

export async function updateResearchProject(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("project_id"), 80);
  const rec = await getRecord(id, "research");
  if (!rec || rec.owner_id !== user.id) throw new Error("You can only edit your own research project.");
  const meta = parseJson<Record<string, unknown>>(rec.meta, {});
  meta.progress = Math.min(100, Math.max(0, Number(formData.get("progress") || 0)));
  meta.subject = sanitize(formData.get("subject"), 80);
  const status = sanitize(formData.get("status"), 20) || rec.status;
  const visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(sanitize(formData.get("title"), 160) || rec.title, meta.subject || rec.subtitle, sanitize(formData.get("body"), 8000), status, visibility, JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "research.update", id, {});
  revalidatePath(`/research/${id}`);
}

export async function addResearchSource(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("project_id"), 80);
  const rec = await getRecord(id, "research");
  if (!rec || rec.owner_id !== user.id) throw new Error("Only the project owner can add sources.");
  const author = sanitize(formData.get("author"), 200);
  const title = sanitize(formData.get("source_title"), 300);
  if (!author || !title) redirect(`/research/${id}?error=Author+and+source+title+are+required`);
  const sources = sourcesOf(rec.meta);
  sources.push({
    id: uid("src_"), author, year: sanitize(formData.get("year"), 8),
    title, publisher: sanitize(formData.get("publisher"), 200), url: sanitize(formData.get("url"), 500),
  });
  const meta = { ...parseJson<Record<string, unknown>>(rec.meta, {}), sources };
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "research.source.add", id, {});
  revalidatePath(`/research/${id}`);
}

export async function deleteResearchSource(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("project_id"), 80);
  const sourceId = sanitize(formData.get("source_id"), 80);
  const rec = await getRecord(id, "research");
  if (!rec || rec.owner_id !== user.id) throw new Error("Only the project owner can remove sources.");
  const meta = { ...parseJson<Record<string, unknown>>(rec.meta, {}), sources: sourcesOf(rec.meta).filter((s) => s.id !== sourceId) };
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(meta), now(), id);
  revalidatePath(`/research/${id}`);
}

export async function deleteResearchProject(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("project_id"), 80);
  const rec = await getRecord(id, "research");
  if (!rec || rec.owner_id !== user.id) throw new Error("Only the project owner can delete this project.");
  await db.prepare("DELETE FROM records WHERE id = ?").run(id);
  await logAudit(user.id, user.school_id, "research.delete", id, {});
  revalidatePath("/research");
  redirect("/research");
}

/* ---------------------------------- Career --------------------------------- */

export async function saveCareerPlan(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const pathway = sanitize(formData.get("pathway"), 80);
  const skills = sanitize(formData.get("skills"), 1000);
  const goal = sanitize(formData.get("goal"), 1000);
  const steps = sanitize(formData.get("steps"), 3000);
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE app = 'career' AND owner_id = ? AND meta::jsonb ->> 'kind' = 'plan'", user.id);
  if (existing) {
    const meta = { kind: "plan", pathway, skills, goal, steps, updated: now() };
    await db.prepare("UPDATE records SET title = 'My career plan', subtitle = ?, body = ?, visibility = 'private', meta = ?, updated_at = ? WHERE id = ?")
      .run(pathway || "Career planning", goal, JSON.stringify(meta), now(), existing.id);
  } else {
    const id = uid("career_");
    const meta = { kind: "plan", pathway, skills, goal, steps, updated: now() };
    await db.prepare(
      "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run(id, schoolId, "career", user.id, "My career plan", pathway || "Career planning", goal, "active", "private", JSON.stringify(meta), now(), now());
  }
  await logAudit(user.id, schoolId, "career.plan.save", user.id, { pathway });
  revalidatePath("/career");
}

export async function saveInterestResult(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const scoresRaw = sanitize(formData.get("scores"), 1000);
  const top = sanitize(formData.get("top"), 60);
  let scores: Record<string, number> = {};
  try { scores = JSON.parse(scoresRaw); } catch { scores = {}; }
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(scores)) {
    if (typeof v === "number" && Number.isFinite(v)) clean[sanitize(k, 40)] = Math.max(0, Math.min(100, Math.round(v)));
  }
  if (!top || !Object.prototype.hasOwnProperty.call(clean, top)) throw new Error("Complete the interest survey first.");
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE app = 'career' AND owner_id = ? AND meta::jsonb ->> 'kind' = 'interest'", user.id);
  const meta = { kind: "interest", scores: clean, top, completed_at: now() };
  if (existing) {
    await db.prepare("UPDATE records SET subtitle = ?, meta = ?, updated_at = ? WHERE id = ?").run(top, JSON.stringify(meta), now(), existing.id);
  } else {
    await db.prepare(
      "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run(uid("interest_"), schoolId, "career", user.id, "Career interest result", top, null, "complete", "private", JSON.stringify(meta), now(), now());
  }
  await logAudit(user.id, schoolId, "career.interest.save", user.id, { top });
  revalidatePath("/career");
}

export async function addCareerResource(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user) || user.role === "it_admin" || user.role === "librarian") throw new Error("Only counselors, teachers, and administrators can add career resources.");
  const title = sanitize(formData.get("title"), 160);
  if (!title) redirect("/career?error=Resource+title+is+required");
  const meta = {
    kind: "resource",
    url: sanitize(formData.get("url"), 500),
    pathway: sanitize(formData.get("pathway"), 80),
    added_by: user.name,
  };
  await db.prepare(
    "INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(uid("career_res_"), schoolId, "career", user.id, title, meta.pathway || "Career resource", sanitize(formData.get("description"), 3000), "active", "school", JSON.stringify(meta), now(), now());
  await logAudit(user.id, schoolId, "career.resource.add", title, {});
  revalidatePath("/career");
}

/* --------------------------------- Translate -------------------------------- */

export async function translateText(text: string, target: "es" | "fr" | "en"): Promise<{ ok: boolean; text?: string; mode: string; reason?: string }> {
  const user = await requireUser();
  if (!user) return { ok: false, mode: "none", reason: "Sign in required." };
  if (!["es", "fr", "en"].includes(target)) return { ok: false, mode: "none", reason: "Unsupported language." };
  const endpoint = process.env.LIBRETRANSLATE_URL;
  if (!endpoint) return { ok: false, mode: "glossary", reason: "No machine translation endpoint is configured." };
  const clean = sanitize(text, 2000);
  if (!clean) return { ok: false, mode: "glossary", reason: "Enter text first." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${endpoint.replace(/\/$/, "")}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ q: clean, source: "auto", target, format: "text" }),
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, mode: "machine", reason: `Translation service returned ${res.status}.` };
    const data = (await res.json()) as { translatedText?: string };
    if (!data.translatedText) return { ok: false, mode: "machine", reason: "Translation service returned no text." };
    return { ok: true, text: data.translatedText, mode: "machine" };
  } catch {
    return { ok: false, mode: "machine", reason: "Translation service is unavailable." };
  } finally {
    clearTimeout(timer);
  }
}
