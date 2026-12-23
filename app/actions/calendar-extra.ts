"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, now, one, uid } from "@/lib/db";
import { canAccessClass, isStaff, logAudit, requireUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type CalendarViewRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  status: string;
  visibility: string;
  meta: string | null;
};

function clean(value: FormDataEntryValue | null, limit: number): string {
  return String(value || "").trim().slice(0, limit);
}

function viewMeta(raw: string | null): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

async function ownedView(id: string, userId: string): Promise<CalendarViewRow> {
  const view = await one<CalendarViewRow>(
    "SELECT id, school_id, owner_id, title, status, visibility, meta FROM records WHERE id = ? AND app = 'calendar_view'",
    id
  );
  if (!view || view.owner_id !== userId) throw new Error("Saved calendar view not found for this owner.");
  return view;
}

/** Save the current calendar filters as a private or school-visible view. */
export async function saveCalendarViewAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const name = clean(formData.get("name"), 90);
  if (!name) redirect("/calendar?error=Give+the+saved+view+a+name");
  const month = /^\d{4}-\d{2}$/.test(clean(formData.get("month"), 7))
    ? clean(formData.get("month"), 7)
    : new Date().toISOString().slice(0, 7);
  const selectedView = clean(formData.get("view"), 10) === "agenda" ? "agenda" : "month";
  const type = ["all", "event", "meeting", "deadline"].includes(clean(formData.get("type"), 12))
    ? clean(formData.get("type"), 12)
    : "all";
  const classId = clean(formData.get("class_id"), 100) || null;
  if (classId && !(await canAccessClass(user, classId))) throw new Error("You cannot save a view for that class.");
  const q = clean(formData.get("q"), 100);
  const schoolVisible = isStaff(user) && clean(formData.get("visibility"), 12) === "school";
  const id = uid("calview_");
  const meta = JSON.stringify({
    month,
    view: selectedView,
    type,
    class_id: classId,
    q,
    shared_with: [] as string[],
  });
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    user.school_id,
    "calendar_view",
    user.id,
    name,
    `${selectedView} view`,
    `Filters: ${type}${classId ? ` · class ${classId}` : ""}${q ? ` · ${q}` : ""}`,
    "active",
    schoolVisible ? "school" : "private",
    meta,
    now(),
    now()
  );
  await logAudit(user.id, user.school_id, "calendar.view.create", id, { name, type, classId, q, schoolVisible });
  revalidatePath("/calendar");
  redirect("/calendar?saved=view");
}

/** Archive a saved view. Only its owner can remove it. */
export async function deleteCalendarViewAction(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("view_id"), 100);
  const view = await ownedView(id, user.id);
  await db.prepare("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(now(), view.id, user.id);
  await logAudit(user.id, view.school_id, "calendar.view.archive", view.id, { title: view.title });
  revalidatePath("/calendar");
  redirect("/calendar?saved=view-archived");
}

/** Share one saved view with a selected active member of the same school. */
export async function shareCalendarViewAction(formData: FormData) {
  const user = await requireUser();
  if (!user.school_id) throw new Error("A school membership is required.");
  const id = clean(formData.get("view_id"), 100);
  const email = clean(formData.get("email"), 160).toLowerCase();
  const view = await ownedView(id, user.id);
  if (view.school_id !== user.school_id) throw new Error("Saved view not found in your school.");
  const target = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE lower(email) = ? AND school_id = ? AND status = 'active' AND id != ?",
    email,
    user.school_id,
    user.id
  );
  if (!target) throw new Error("No other active member with that email is in your school.");
  const meta = viewMeta(view.meta);
  const shared = Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
  if (!shared.includes(target.id)) shared.push(target.id);
  meta.shared_with = shared;
  await db.prepare("UPDATE records SET meta = ?, visibility = 'school', updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(JSON.stringify(meta), now(), view.id, user.id);
  await notify([target.id], {
    category: "scheduling",
    title: `Calendar view shared: ${view.title}`,
    body: `${user.name} shared saved calendar filters with you.`,
    link: `/calendar?shared_view=${view.id}`,
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "calendar.view.share", view.id, { target: target.id });
  revalidatePath("/calendar");
  redirect("/calendar?saved=view-shared");
}
