"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db, one, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, logAudit } from "@/lib/auth";
import { notify } from "@/lib/notify";

type ClubRecord = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null;
};
type Officer = { id: string; name: string; position: string };
type ClubMeta = { members?: string[]; officers?: Officer[]; advisor?: string; capacity?: number; meeting?: string };

function parseMeta(value: string | null): ClubMeta {
  try {
    const parsed = JSON.parse(value || "{}") as ClubMeta;
    return {
      ...parsed,
      members: Array.isArray(parsed.members) ? parsed.members.filter((id): id is string => typeof id === "string") : [],
      officers: Array.isArray(parsed.officers)
        ? parsed.officers.filter((officer): officer is Officer => !!officer && typeof officer.id === "string" && typeof officer.name === "string" && typeof officer.position === "string")
        : [],
    };
  } catch {
    return { members: [], officers: [] };
  }
}

async function clubFor(user: Awaited<ReturnType<typeof requireUser>>, clubId: string): Promise<ClubRecord> {
  const club = await one<ClubRecord>(
    "SELECT id, school_id, owner_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = 'clubs'",
    clubId
  );
  if (!club || !user.school_id || club.school_id !== user.school_id || user.role === "district_admin") {
    throw new Error("Club not found in your school.");
  }
  if (club.status !== "active") throw new Error("This club is not open.");
  return club;
}

function canManage(user: Awaited<ReturnType<typeof requireUser>>, club: ClubRecord): boolean {
  return club.owner_id === user.id || isSchoolAdmin(user);
}

export async function joinClubSafeAction(formData: FormData) {
  const user = await requireUser();
  const clubId = String(formData.get("club_id") || "").slice(0, 80);
  const club = await clubFor(user, clubId);
  const meta = parseMeta(club.meta);
  if (!meta.members?.includes(user.id)) {
    const capacity = Number(meta.capacity || 0);
    if (capacity > 0 && (meta.members?.length || 0) >= capacity) {
      redirect(`/clubs/${club.id}?error=This+club+is+at+its+membership+limit`);
    }
    meta.members = [...(meta.members || []), user.id];
    await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = 'clubs'")
      .run(JSON.stringify(meta), now(), club.id);
    if (club.owner_id !== user.id) {
      await notify([club.owner_id], {
        category: "clubs",
        title: `${user.name} joined ${club.title}`,
        body: "A new member joined the club.",
        link: `/clubs/${club.id}`,
      });
    }
    await logAudit(user.id, user.school_id, "club.join", club.id, {});
  }
  revalidatePath(`/clubs/${club.id}`);
  revalidatePath("/clubs");
  redirect(`/clubs/${club.id}?joined=1`);
}

export async function leaveClubSafeAction(formData: FormData) {
  const user = await requireUser();
  const clubId = String(formData.get("club_id") || "").slice(0, 80);
  const club = await clubFor(user, clubId);
  if (club.owner_id === user.id) throw new Error("The advisor cannot leave the club. Transfer the club first.");
  const meta = parseMeta(club.meta);
  meta.members = (meta.members || []).filter((id) => id !== user.id);
  meta.officers = (meta.officers || []).filter((officer) => officer.id !== user.id);
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = 'clubs'")
    .run(JSON.stringify(meta), now(), club.id);
  await logAudit(user.id, user.school_id, "club.leave", club.id, {});
  revalidatePath(`/clubs/${club.id}`);
  revalidatePath("/clubs");
  redirect(`/clubs/${club.id}`);
}

export async function setClubOfficerAction(formData: FormData) {
  const user = await requireUser();
  const clubId = String(formData.get("club_id") || "").slice(0, 80);
  const memberId = String(formData.get("member_id") || "").slice(0, 80);
  const position = String(formData.get("position") || "").trim().slice(0, 40);
  if (position && !["President", "Vice President", "Secretary", "Treasurer"].includes(position)) {
    throw new Error("Choose a valid officer position.");
  }
  const club = await clubFor(user, clubId);
  if (!canManage(user, club)) throw new Error("Only the club advisor or a school administrator can set officers.");
  const meta = parseMeta(club.meta);
  if (!meta.members?.includes(memberId)) throw new Error("Choose a club member.");
  const member = await one<{ id: string; name: string }>("SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active'", memberId, club.school_id);
  if (!member) throw new Error("That member is not active in this school.");
  meta.officers = (meta.officers || []).filter((officer) => officer.id !== memberId);
  if (position) meta.officers.push({ id: member.id, name: member.name, position });
  await db.prepare("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND app = 'clubs'")
    .run(JSON.stringify(meta), now(), club.id);
  await logAudit(user.id, user.school_id, "club.officer.set", club.id, { memberId, position: position || null });
  revalidatePath(`/clubs/${club.id}`);
  redirect(`/clubs/${club.id}?saved=officer`);
}

export async function transferClubAction(formData: FormData) {
  const user = await requireUser();
  const clubId = String(formData.get("club_id") || "").slice(0, 80);
  const advisorId = String(formData.get("advisor_id") || "").slice(0, 80);
  const club = await clubFor(user, clubId);
  if (!canManage(user, club)) throw new Error("Only the current advisor or a school administrator can transfer this club.");
  const advisor = await one<{ id: string; name: string; role: string; school_id: string; status: string }>(
    "SELECT id, name, role, school_id, status FROM users WHERE id = ?", advisorId
  );
  if (!advisor || advisor.school_id !== club.school_id || advisor.status !== "active" || !["teacher", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"].includes(advisor.role)) {
    throw new Error("Choose an active staff advisor from this school.");
  }
  const meta = parseMeta(club.meta);
  meta.members = Array.from(new Set([...(meta.members || []), advisor.id]));
  meta.advisor = advisor.name;
  await db.prepare("UPDATE records SET owner_id = ?, meta = ?, updated_at = ? WHERE id = ? AND app = 'clubs'")
    .run(advisor.id, JSON.stringify(meta), now(), club.id);
  await notify([advisor.id], {
    category: "clubs",
    title: `You now advise ${club.title}`,
    body: "The club advisor role was transferred to you.",
    link: `/clubs/${club.id}`,
    priority: "high",
  });
  await logAudit(user.id, user.school_id, "club.advisor.transfer", club.id, { from: club.owner_id, to: advisor.id });
  revalidatePath(`/clubs/${club.id}`);
  redirect(`/clubs/${club.id}?saved=transfer`);
}
