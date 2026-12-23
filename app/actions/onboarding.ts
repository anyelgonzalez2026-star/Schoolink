"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, run, uid, now } from "@/lib/db";
import { requireUser, isSchoolAdmin, logAudit, ROLES, type Role, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import { resolveInvite, consumeInvite, PRIVILEGED_ROLES } from "@/lib/onboarding";

const MEMBER_ROLES: readonly Role[] = ROLES.filter((role) => role !== "district_admin");

type DirectoryEntryRow = {
  id: string; name: string; country: string; country_code: string; region: string | null; city: string;
  school_type: string; levels: string; website: string | null;
};

async function notifySchoolAdmins(schoolId: string, payload: { title: string; body: string; link: string }) {
  const admins = await one<{ ids: string }>(
    `SELECT string_agg(id, ',') AS ids FROM users
     WHERE school_id = ? AND membership_status = 'verified' AND status = 'active' AND role IN ('admin','principal')`,
    schoolId
  );
  if (admins?.ids) {
    await notify(admins.ids.split(",").filter(Boolean), {
      category: "security",
      priority: "high",
      ...payload,
    });
  }
}

async function closePendingMembershipRequests(userId: string) {
  await run(
    `UPDATE verification_requests SET status = 'rejected', decided_by = 'system', decided_at = ?
     WHERE user_id = ? AND type = 'school_membership' AND status = 'pending'`,
    now(),
    userId
  );
}

async function createParentLinkRequest(user: SessionUser, schoolId: string, childEmail: string) {
  if (user.role !== "parent" || !childEmail) return;
  const email = childEmail.trim().toLowerCase();
  const existing = await one(
    "SELECT id FROM verification_requests WHERE user_id = ? AND type = 'parent_link' AND status = 'pending' AND payload LIKE ? LIMIT 1",
    user.id, `%${email}%`
  );
  if (existing) return;
  const child = await one<{ id: string }>(
    "SELECT id FROM users WHERE lower(email) = ? AND role = 'student' AND status = 'active' AND membership_status = 'verified' AND school_id = ?",
    email, schoolId
  );
  if (child) {
    await run(
      "INSERT INTO parent_links (id, parent_id, student_id, status, created_at) VALUES (?,?,?,?,?) ON CONFLICT (parent_id, student_id) DO NOTHING",
      uid("pl_"), user.id, child.id, "pending", now()
    );
  }
  await run(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
    uid("vr_"), schoolId, user.id, "parent_link",
    JSON.stringify(child ? { student_id: child.id, student_email: email } : { child_email: email }),
    "pending", now()
  );
  await notifySchoolAdmins(schoolId, {
    title: "New family link request",
    body: `${user.name} asked to link to ${email}. Verify the relationship before releasing student records.`,
    link: "/admin?tab=requests",
  });
}

/** Saves profile basics and the intended role/grade/subjects before a membership request. */
export async function updateOnboardingProfileAction(formData: FormData) {
  const user = await requireUser();
  const name = String(formData.get("name") || "").trim().slice(0, 120);
  const requestedRole = String(formData.get("role") || user.role) as Role;
  const phone = String(formData.get("phone") || "").trim().slice(0, 40) || null;
  const gradeLevel = String(formData.get("grade_level") || "").trim().slice(0, 60) || null;
  const subjects = String(formData.get("subjects") || "").trim().slice(0, 160) || null;
  const gradesTaught = String(formData.get("grades_taught") || "").trim().slice(0, 80) || null;
  if (!name) redirect("/onboarding?error=Name+is+required");
  if (!MEMBER_ROLES.includes(requestedRole)) redirect("/onboarding?error=Choose+a+valid+role");
  const verified = user.membership_status === "verified";
  const role = verified ? user.role : requestedRole;
  await run(
    `UPDATE users SET name = ?, role = ?, phone = ?, grade_level = ?, subjects = ?, grades_taught = ?,
       onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
    name, role, phone, gradeLevel, subjects, gradesTaught, now(), user.id
  );
  if (!verified && role !== user.role) {
    const pending = await all<{ id: string; payload: string | null }>(
      "SELECT id, payload FROM verification_requests WHERE user_id = ? AND type = 'school_membership' AND status = 'pending'",
      user.id
    );
    for (const row of pending) {
      let payload: Record<string, unknown> = {};
      try { payload = row.payload ? JSON.parse(row.payload) : {}; } catch { payload = {}; }
      payload.role = role;
      await run("UPDATE verification_requests SET payload = ? WHERE id = ?", JSON.stringify(payload), row.id);
    }
  }
  await logAudit(user.id, user.school_id, "profile.onboarding.update", user.id, { role });
  revalidatePath("/onboarding");
  revalidatePath("/dashboard");
  redirect("/onboarding?profile=saved#profile");
}

/** Requests membership at an existing Schoolink school or a directory institution. */
export async function requestMembershipAction(formData: FormData) {
  const user = await requireUser();
  if (user.membership_status === "verified") redirect("/onboarding?notice=verified");
  const schoolId = String(formData.get("school_id") || "").trim();
  const directoryId = String(formData.get("directory_id") || "").trim();
  const invite = String(formData.get("invite_code") || "").trim().toUpperCase();
  const childEmail = String(formData.get("child_email") || "").trim().toLowerCase();

  let target: { id: string; name: string; districtId: string | null; directoryId: string | null } | null = null;
  let directoryEntry: DirectoryEntryRow | null = null;

  if (schoolId) {
    const school = await one<{ id: string; name: string; district_id: string | null; directory_id: string | null }>(
      "SELECT id, name, district_id, directory_id FROM schools WHERE id = ? AND verified = 1",
      schoolId
    );
    if (!school) redirect("/onboarding?error=School+not+found");
    target = { id: school.id, name: school.name, districtId: school.district_id, directoryId: school.directory_id };
  } else if (directoryId) {
    directoryEntry = (await one<DirectoryEntryRow>(
      `SELECT id, name, country, country_code, region, city, school_type, levels, website
       FROM school_directory WHERE id = ? AND status = 'published'`,
      directoryId
    )) ?? null;
    if (!directoryEntry) redirect("/onboarding?error=School+not+found+in+the+directory");
    const tenant = await one<{ id: string; name: string; district_id: string | null; directory_id: string | null }>(
      "SELECT id, name, district_id, directory_id FROM schools WHERE directory_id = ? ORDER BY verified DESC, created_at LIMIT 1",
      directoryEntry.id
    );
    if (tenant) {
      target = { id: tenant.id, name: tenant.name, districtId: tenant.district_id, directoryId: tenant.directory_id };
    }
  } else {
    redirect("/onboarding?error=Choose+a+school+first");
  }

  const role = user.role as Role;
  if (!MEMBER_ROLES.includes(role)) redirect("/onboarding?error=Choose+a+valid+role");

  // A directory institution with no Schoolink tenant yet: store an add request for review.
  if (!target && directoryEntry) {
    await closePendingMembershipRequests(user.id);
    const requestId = uid("sr_");
    const verificationId = uid("vr_");
    await run(
      `INSERT INTO school_requests (id, user_id, type, directory_id, school_name, country, region, city,
         school_type, levels, website, note, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      requestId, user.id, "add", directoryEntry.id, directoryEntry.name, directoryEntry.country,
      directoryEntry.region, directoryEntry.city, directoryEntry.school_type, directoryEntry.levels,
      directoryEntry.website, `Membership requested by ${user.name} (${role.replace("_", " ")}).`,
      "pending", now()
    );
    await run(
      "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
      verificationId, null, user.id, "school_membership",
      JSON.stringify({
        role, invite_attempted: null, requested_school_id: null, requested_school_name: directoryEntry.name,
        directory_id: directoryEntry.id, school_request_id: requestId,
      }),
      "pending", now()
    );
    await run(
      `UPDATE users SET membership_status = 'pending', requested_school_id = NULL, requested_school_name = ?,
         requested_at = ?, onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
      directoryEntry.name, now(), now(), user.id
    );
    await logAudit(user.id, null, "membership.request", directoryEntry.id, {
      role, school_name: directoryEntry.name, review: "school_request",
    });
    revalidatePath("/onboarding");
    redirect("/onboarding?requested=school-review#school");
  }
  if (!target) redirect("/onboarding?error=Choose+a+school+first");

  const { ok: inviteOk, row: inviteRow } = await resolveInvite(invite, target.id, role, user.email);
  if (invite && !inviteOk) {
    redirect("/onboarding?error=The+invitation+code+is+not+valid+for+this+school+and+role#school");
  }
  const verified = !PRIVILEGED_ROLES.has(role) && inviteOk;
  await closePendingMembershipRequests(user.id);

  if (verified) {
    await consumeInvite(inviteRow, user.id);
    await run(
      `UPDATE users SET school_id = ?, district_id = ?, membership_status = 'verified', verified_at = ?,
         requested_school_id = NULL, requested_school_name = NULL, requested_at = NULL,
         onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
      target.id, target.districtId, now(), now(), user.id
    );
    await logAudit(user.id, target.id, "membership.verify", target.id, { role, method: "invite" });
    if (role === "parent" && childEmail) await createParentLinkRequest(user, target.id, childEmail);
    revalidatePath("/onboarding");
    revalidatePath("/dashboard");
    redirect("/dashboard?welcome=school");
  }

  const verificationId = uid("vr_");
  await run(
    "INSERT INTO verification_requests (id, school_id, user_id, type, payload, status, created_at) VALUES (?,?,?,?,?,?,?)",
    verificationId, target.id, user.id, "school_membership",
    JSON.stringify({
      role, invite_attempted: invite || null, requested_school_id: target.id, requested_school_name: target.name,
      directory_id: target.directoryId,
    }),
    "pending", now()
  );
  await run(
    `UPDATE users SET membership_status = 'pending', requested_school_id = ?, requested_school_name = ?,
       requested_at = ?, onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`,
    target.id, target.name, now(), now(), user.id
  );
  await notifySchoolAdmins(target.id, {
    title: "New school membership request",
    body: `${user.name} requested ${role.replace("_", " ")} membership at ${target.name}.`,
    link: "/admin?tab=requests",
  });
  if (role === "parent" && childEmail) await createParentLinkRequest(user, target.id, childEmail);
  await logAudit(user.id, null, "membership.request", target.id, {
    role, school_name: target.name, directory_id: target.directoryId,
  });
  revalidatePath("/onboarding");
  revalidatePath("/dashboard");
  redirect("/onboarding?requested=1#school");
}

export async function cancelMembershipRequestAction() {
  const user = await requireUser();
  if (user.membership_status === "verified") redirect("/onboarding?notice=verified");
  await closePendingMembershipRequests(user.id);
  await run(
    `UPDATE users SET membership_status = 'unverified', requested_school_id = NULL, requested_school_name = NULL,
       requested_at = NULL WHERE id = ?`,
    user.id
  );
  await logAudit(user.id, null, "membership.cancel", user.id, {});
  revalidatePath("/onboarding");
  redirect("/onboarding?cancelled=1#school");
}

function cleanText(value: FormDataEntryValue | null, max: number): string {
  return String(value || "").trim().slice(0, max);
}

/** Stores a new-school or correction request for administrator review. */
export async function requestSchoolAddAction(formData: FormData) {
  const user = await requireUser();
  const fromOnboarding = cleanText(formData.get("from"), 20) === "onboarding";
  const back = fromOnboarding ? "/onboarding" : "/schools/request";
  const hash = fromOnboarding ? "#request-school" : "";
  const type = cleanText(formData.get("type"), 20) === "correction" ? "correction" : "add";
  // A client form never attaches a directory row to an "add" request. Only the
  // server-side membership flow stores directory_id on add requests.
  const directoryId = type === "correction" ? cleanText(formData.get("directory_id"), 80) || null : null;
  let existing: DirectoryEntryRow | null = null;
  if (type === "correction" && !directoryId) {
    redirect(`${back}?error=Choose+a+school+to+correct${hash}`);
  }
  if (type === "correction" && directoryId) {
    existing = (await one<DirectoryEntryRow>(
      `SELECT id, name, country, country_code, region, city, school_type, levels, website
       FROM school_directory WHERE id = ?`,
      directoryId
    )) ?? null;
    if (!existing) redirect(`${back}?error=School+not+found${hash}`);
  }
  const schoolName = cleanText(formData.get("school_name"), 180) || existing?.name || "";
  const country = cleanText(formData.get("country"), 80) || existing?.country || "";
  const region = cleanText(formData.get("region"), 120) || existing?.region || "";
  const city = cleanText(formData.get("city"), 120) || existing?.city || "";
  const schoolType = cleanText(formData.get("school_type"), 60) || existing?.school_type || "Public school";
  const levels = cleanText(formData.get("levels"), 120) || existing?.levels || "Elementary, Middle, High";
  const website = cleanText(formData.get("website"), 240) || existing?.website || "";
  const note = cleanText(formData.get("note"), 1200);
  if (!schoolName || !country || !city) redirect(`${back}?error=School+name,+country+and+city+are+required${hash}`);
  if (website && !/^https?:\/\//i.test(website)) redirect(`${back}?error=Website+must+start+with+http://+or+https://${hash}`);
  if (type === "add" && await one("SELECT id FROM school_requests WHERE user_id = ? AND type = 'add' AND status = 'pending' AND lower(school_name) = ? AND lower(city) = ?", user.id, schoolName.toLowerCase(), city.toLowerCase())) {
    redirect(fromOnboarding ? "/onboarding?request_submitted=1&duplicate=1#request-school" : "/schools/request?submitted=1&duplicate=1");
  }
  const id = uid("sr_");
  await run(
    `INSERT INTO school_requests (id, user_id, type, directory_id, school_name, country, region, city,
       school_type, levels, website, note, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, user.id, type, directoryId, schoolName, country, region || null, city, schoolType,
    levels, website || null, note || null, "pending", now()
  );
  await logAudit(user.id, user.school_id, "school_request.create", id, { type, school_name: schoolName, city, country });
  revalidatePath("/schools");
  revalidatePath("/onboarding");
  redirect(fromOnboarding ? "/onboarding?request_submitted=1#request-school" : "/schools/request?submitted=1");
}

/** School administrators review school addition and correction requests. */
export async function reviewSchoolRequestAction(formData: FormData) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) throw new Error("Only a school administrator or principal can review school requests.");
  const requestId = cleanText(formData.get("request_id"), 80);
  const decision = cleanText(formData.get("decision"), 20);
  const note = cleanText(formData.get("review_note"), 1000);
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const request = await one<{
    id: string; user_id: string; type: string; directory_id: string | null; school_name: string;
    country: string | null; region: string | null; city: string | null; school_type: string | null;
    levels: string | null; website: string | null; note: string | null; status: string;
  }>(
    `SELECT id, user_id, type, directory_id, school_name, country, region, city, school_type, levels,
            website, note, status FROM school_requests WHERE id = ?`,
    requestId
  );
  if (!request) throw new Error("School request not found.");
  if (request.status !== "pending") throw new Error("This school request was already reviewed.");
  if (request.user_id === user.id) throw new Error("You cannot review your own school request. Ask another Schoolink administrator.");
  if (!["add", "correction"].includes(request.type)) throw new Error("Unsupported school request type.");
  if (request.type === "correction") {
    if (!request.directory_id) throw new Error("This correction is not linked to a directory listing.");
    const linkedSchools = await all<{ id: string; admin_count: number }>(
      `SELECT s.id,
         (SELECT COUNT(*)::int FROM users u
          WHERE u.school_id = s.id AND u.membership_status = 'verified' AND u.status = 'active' AND u.role IN ('admin','principal')) AS admin_count
       FROM schools s WHERE s.directory_id = ?`,
      request.directory_id
    );
    const linkedHasAdmins = linkedSchools.some((s) => Number(s.admin_count) > 0);
    if (linkedHasAdmins && !linkedSchools.some((s) => s.id === user.school_id)) {
      throw new Error("Only an administrator of the linked school can review this correction.");
    }
  }

  let createdSchoolId: string | null = null;
  let targetSchoolId: string | null = null;
  let directoryId = request.directory_id;
  let linkedExisting = false;
  if (decision === "approved" && request.type === "add") {
    let existingTenant = request.directory_id
      ? await one<{ id: string }>("SELECT id FROM schools WHERE directory_id = ? LIMIT 1", request.directory_id)
      : undefined;
    if (!existingTenant) {
      existingTenant = await one<{ id: string }>(
        "SELECT id FROM schools WHERE lower(name) = ? AND lower(coalesce(city, '')) = ? AND lower(country) = ? LIMIT 1",
        request.school_name.toLowerCase(), (request.city || "").toLowerCase(), (request.country || "").toLowerCase()
      );
    }
    if (existingTenant) {
      // The school already exists: link pending membership requests to it without creating
      // a tenant or making the reviewer a sponsor of that school.
      targetSchoolId = existingTenant.id;
      linkedExisting = true;
    } else {
      createdSchoolId = uid("s_");
      targetSchoolId = createdSchoolId;
      const timezone = request.country === "United States" ? "America/New_York" : request.country === "Canada" ? "America/Toronto" : request.country === "United Kingdom" ? "Europe/London" : "UTC";
      await run(
        `INSERT INTO schools (id, district_id, name, city, country, region, school_type, levels, website,
           timezone, grade_scale, invite_code, storage_limit_mb, verified, directory_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        createdSchoolId, null, request.school_name, request.city || null, request.country || "United States",
        request.region || null, request.school_type || null, request.levels || null, request.website || null,
        timezone, "A-F", null, 10240, 1, request.directory_id || null, now()
      );
    }
    // Only a newly created tenant gets a new directory row. When the request was linked to an existing
    // tenant, do not create an orphan duplicate listing.
    if (!directoryId && createdSchoolId) {
      directoryId = `dir-req-${request.id.replace(/^sr_/, "").slice(0, 20)}`;
      const countryMap: Record<string, string> = { "united states": "US", canada: "CA", "united kingdom": "GB" };
      const code = (countryMap[(request.country || "").toLowerCase()] || "XX").toUpperCase();
      // Administrator-entered listings are published but not marked as verified against an official dataset.
      await run(
        `INSERT INTO school_directory (id, name, country, country_code, region, city, school_type, levels,
           website, source_name, source_url, source_id, verified, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (id) DO NOTHING`,
        directoryId, request.school_name, request.country || "Unknown", code, request.region || null,
        request.city || "Unknown", request.school_type || "Public school", request.levels || "",
        request.website || null, "Schoolink administrator review", null, request.id, 0, "published", now(), now()
      );
      if (createdSchoolId) await run("UPDATE schools SET directory_id = ? WHERE id = ?", directoryId, createdSchoolId);
    }
    if (targetSchoolId && (createdSchoolId || linkedExisting)) {
      const pendingRequests = await all<{ id: string; user_id: string; payload: string | null }>(
        "SELECT id, user_id, payload FROM verification_requests WHERE type = 'school_membership' AND status = 'pending' AND school_id IS NULL"
      );
      for (const pending of pendingRequests) {
        let payload: Record<string, unknown> = {};
        try { payload = pending.payload ? JSON.parse(pending.payload) : {}; } catch { payload = {}; }
        if (payload.school_request_id !== request.id) continue;
        payload.requested_school_id = targetSchoolId;
        payload.requested_school_name = request.school_name;
        payload.directory_id = directoryId;
        await run(
          "UPDATE verification_requests SET school_id = ?, payload = ? WHERE id = ?",
          targetSchoolId, JSON.stringify(payload), pending.id
        );
        await run(
          "UPDATE users SET requested_school_id = ?, requested_school_name = ? WHERE id = ? AND membership_status = 'pending'",
          targetSchoolId, request.school_name, pending.user_id
        );
      }
      await notify([request.user_id], {
        category: "security",
        title: createdSchoolId ? "School added to the directory" : "School listing linked",
        body: createdSchoolId
          ? `${request.school_name} is now listed. Your membership request still needs that school's approval.`
          : `${request.school_name} is already on Schoolink. Your membership request now goes to that school's administrator for approval.`,
        link: "/onboarding",
        priority: "normal",
      });
    }
  }
  if (decision === "approved" && request.type === "correction" && request.directory_id) {
    // Keep the existing verification status and source fields: a correction is not an official re-verification.
    await run(
      `UPDATE school_directory SET name = ?, country = ?, region = ?, city = ?, school_type = ?, levels = ?,
         website = ?, updated_at = ? WHERE id = ?`,
      request.school_name, request.country || "Unknown", request.region || null, request.city || "Unknown",
      request.school_type || "Public school", request.levels || "", request.website || null, now(), request.directory_id
    );
    await run(
      "UPDATE schools SET name = ?, city = ?, region = ?, website = ? WHERE directory_id = ?",
      request.school_name, request.city || null, request.region || null, request.website || null, request.directory_id
    );
  }
  await run(
    "UPDATE school_requests SET status = ?, reviewed_by = ?, review_note = ?, created_school_id = ?, decided_at = ? WHERE id = ?",
    decision, user.id, note || null, createdSchoolId, now(), request.id
  );
  if (decision === "rejected") {
    await notify([request.user_id], {
      category: "security",
      title: "School request not approved",
      body: note || `Your request for ${request.school_name} was not approved. You can submit corrected details.`,
      link: "/schools/request",
      priority: "normal",
    });
  }
  await logAudit(user.id, user.school_id, `school_request.${decision}`, request.id, {
    type: request.type, school_name: request.school_name, created_school_id: createdSchoolId,
    linked_existing: linkedExisting, directory_id: directoryId || null, note,
  });
  revalidatePath("/admin");
  revalidatePath("/schools");
  revalidatePath("/onboarding");
  redirect(`/admin?tab=school-requests&decided=${decision}`);
}
