"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser } from "@/lib/auth";
import { notifySchool } from "@/lib/notify";

function clean(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

type FormRow = { id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; status: string; meta: string | null };

async function managedForm(userId: string, schoolId: string, admin: boolean, formId: string): Promise<FormRow | null> {
  const form = await one<FormRow>(
    "SELECT id, school_id, owner_id, title, subtitle, status, meta FROM records WHERE id = ? AND app = 'forms'",
    formId
  );
  if (!form || form.school_id !== schoolId) return null;
  if (form.owner_id !== userId && !admin) return null;
  return form;
}

export async function updateFormDetailsAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const formId = clean(formData.get("form_id"), 80);
  const title = clean(formData.get("title"), 140);
  const description = clean(formData.get("description"), 2000);
  if (!title) redirect(`/forms/${formId}?error=Form+title+is+required`);
  const form = await managedForm(user.id, user.school_id, isSchoolAdmin(user), formId);
  if (!form) throw new Error("Only the form owner or a school administrator can edit this form.");
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, updated_at = ? WHERE id = ? AND app = 'forms'")
    .run(title, description || null, now(), form.id);
  await logAudit(user.id, user.school_id, "form.update", form.id, { title, hadDescription: !!description });
  revalidatePath(`/forms/${form.id}`);
  revalidatePath("/forms");
  redirect(`/forms/${form.id}?saved=details`);
}

export async function duplicateFormAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const formId = clean(formData.get("form_id"), 80);
  const form = await managedForm(user.id, user.school_id, isSchoolAdmin(user), formId);
  if (!form) throw new Error("Only the form owner or a school administrator can duplicate this form.");
  const id = uid("form_");
  const title = `${form.title} (copy)`.slice(0, 140);
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, form.school_id, "forms", user.id, title, form.subtitle, null, "closed", "school", form.meta, now(), now());
  await logAudit(user.id, user.school_id, "form.duplicate", id, { source: form.id, title });
  revalidatePath("/forms");
  redirect(`/forms/${id}?saved=duplicate`);
}

export async function notifyFormOpenAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const formId = clean(formData.get("form_id"), 80);
  const form = await managedForm(user.id, user.school_id, isSchoolAdmin(user), formId);
  if (!form) throw new Error("Only the form owner or a school administrator can notify the school.");
  if (form.status !== "open") throw new Error("Open the form before notifying the school.");
  const sent = await notifySchool(form.school_id, {
    category: "forms",
    title: `Form open: ${form.title}`,
    body: "A school form is open for responses.",
    link: `/forms/${form.id}`,
    priority: "normal",
  }, user.id);
  await logAudit(user.id, user.school_id, "form.notify", form.id, { recipients: sent.length });
  revalidatePath(`/forms/${form.id}`);
  redirect(`/forms/${form.id}?notified=${sent.length}`);
}
