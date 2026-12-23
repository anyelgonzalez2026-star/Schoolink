"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, all, uid, now } from "@/lib/db";
import { requireUser, logAudit } from "@/lib/auth";
import { notify } from "@/lib/notify";

function requireDistrictAdmin() {
  return requireUser().then((user) => {
    if (user.role !== "district_admin" || !user.district_id) redirect("/dashboard");
    return user;
  });
}

export async function districtBroadcastAction(formData: FormData) {
  const user = await requireDistrictAdmin();
  const title = String(formData.get("title") || "").trim();
  const body = String(formData.get("body") || "").trim();
  if (!title || !body) redirect("/districts?error=Add+a+title+and+message");
  const schools = await all<{ id: string; name: string }>("SELECT id, name FROM schools WHERE district_id = ?", user.district_id);
  for (const school of schools) {
    const threadId = uid("t_");
    await db.prepare("INSERT INTO threads (id, school_id, subject, type, class_id, created_by, created_at) VALUES (?,?,?,?,?,?,?)")
      .run(threadId, school.id, `District: ${title}`, "school", null, user.id, now());
    const members = await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND status = 'active'", school.id);
    for (const m of members) {
      await db.prepare("INSERT INTO thread_members (thread_id, user_id) VALUES (?,?) ON CONFLICT DO NOTHING").run(threadId, m.id);
    }
    await db.prepare("INSERT INTO messages (id, thread_id, sender_id, body, created_at) VALUES (?,?,?,?,?)")
      .run(uid("m_"), threadId, user.id, body, now());
    await notify(members.map((m) => m.id), {
      category: "announcements", title: `District: ${title}`, body: body.slice(0, 180), link: `/connect/${threadId}`, priority: "normal",
    });
    await logAudit(user.id, school.id, "district.broadcast", threadId, { title });
  }
  revalidatePath("/districts");
  redirect("/districts?sent=1");
}

export async function createSchoolAction(formData: FormData) {
  const user = await requireDistrictAdmin();
  const name = String(formData.get("name") || "").trim();
  const city = String(formData.get("city") || "").trim();
  const timezone = String(formData.get("timezone") || "America/New_York");
  if (!name) redirect("/districts?error=School+name+is+required");
  if (await one("SELECT id FROM schools WHERE lower(name) = ? AND district_id = ?", name.toLowerCase(), user.district_id)) {
    redirect("/districts?error=That+school+already+exists+in+the+district");
  }
  const code = `${name.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const id = uid("s_");
  await db.prepare(
    "INSERT INTO schools (id, district_id, name, city, country, timezone, grade_scale, invite_code, storage_limit_mb, verified, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, user.district_id, name, city || null, "United States", timezone, "A-F", code, 10240, 1, now());
  await logAudit(user.id, id, "school.create", id, { name, city });
  revalidatePath("/districts");
  redirect("/districts?created=1");
}
