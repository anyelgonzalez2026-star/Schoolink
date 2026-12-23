"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, one, run, uid, now } from "@/lib/db";
import { requireUser, isStaff, isSchoolAdmin, logAudit, ROLES, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  ACCENTS, LISTING_CATEGORIES, WIDGETS, WORKFLOW_ROLES,
  canManageListing, canViewListing, listingMeta, libraryMeta, parseMeta, workflowMeta, workflowRunData,
  type CustomizeRecord, type WorkflowStep,
} from "@/lib/customize";

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school customization directly.");
  return user.school_id;
}

function sanitize(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function hexColor(value: unknown, fallback: string): string {
  const raw = String(value ?? "").trim();
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
}

function safeHttpsUrl(value: unknown): string {
  const raw = sanitize(value, 500);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

function selectedWidgets(formData: FormData): string[] {
  return formData.getAll("widgets").map(String).filter((w) => (WIDGETS as readonly string[]).includes(w));
}

function parseSteps(value: unknown): WorkflowStep[] {
  return String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((line) => {
      const [title, role, days] = line.split("|").map((part) => part.trim());
      return {
        title: sanitize(title, 120),
        role: (WORKFLOW_ROLES as readonly string[]).includes(role) ? role : "teacher",
        days: Math.max(0, Math.min(365, Number(days) || 0)),
      };
    })
    .filter((step) => step.title);
}

async function notifyAdmins(schoolId: string, input: { category: string; title: string; body?: string; link?: string; priority?: "normal" | "high" | "urgent" }) {
  const rows = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", schoolId
  );
  await notify(rows.map((row) => row.id), input);
}

async function recordById(id: string, app: string): Promise<CustomizeRecord | undefined> {
  return await one<CustomizeRecord>(
    `SELECT r.*, u.name AS owner_name, s.name AS school_name
     FROM records r JOIN users u ON u.id = r.owner_id LEFT JOIN schools s ON s.id = r.school_id
     WHERE r.id = ? AND r.app = ?`, id, app
  );
}

/* ------------------------------- Appearance ------------------------------- */

export async function saveWorkspacePrefs(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const theme = String(formData.get("theme") || "light") === "dark" ? "dark" : "light";
  const accent = (ACCENTS[String(formData.get("accent") || "blue")] ? String(formData.get("accent") || "blue") : "blue");
  const density = ["compact", "comfortable", "spacious"].includes(String(formData.get("density") || "")) ? String(formData.get("density")) : "comfortable";
  const layout = String(formData.get("layout") || "grid") === "list" ? "list" : "grid";
  const widgets = selectedWidgets(formData);
  const meta = { theme, accent, density, layout, widgets, updated_at: now() };
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE app = 'workspace_pref' AND owner_id = ? LIMIT 1", user.id);
  if (existing) {
    await run(
      "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?",
      "Workspace preferences", theme, density, JSON.stringify(meta), now(), existing.id
    );
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid("pref_"), schoolId, "workspace_pref", user.id, "Workspace preferences", theme, density, "active", "private", JSON.stringify(meta), now(), now()
    );
  }
  await logAudit(user.id, schoolId, "customize.prefs.save", user.id, { theme, accent, density, widgets: widgets.length });
  revalidatePath("/customize");
  redirect("/customize?tab=appearance&saved=preferences");
}

export async function applyRoleDashboard(_formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const dashboard = await one<CustomizeRecord>(
    "SELECT * FROM records WHERE app = 'role_dashboard' AND school_id = ? AND title = ? AND status = 'active' LIMIT 1",
    schoolId, user.role
  );
  if (!dashboard) redirect("/customize?tab=dashboards&error=No+role+dashboard+is+published+for+your+role");
  const source = parseMeta<{ widgets?: string[]; layout?: string }>(dashboard.meta, {});
  const widgets = (source.widgets || []).filter((w) => (WIDGETS as readonly string[]).includes(w));
  const layout = source.layout === "list" ? "list" : "grid";
  const existing = await one<{ id: string; meta: string | null }>("SELECT id, meta FROM records WHERE app = 'workspace_pref' AND owner_id = ? LIMIT 1", user.id);
  const current = parseMeta<Record<string, unknown>>(existing?.meta, {});
  const meta = { ...current, widgets, layout, applied_role_dashboard: dashboard.id, updated_at: now() };
  if (existing) {
    await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid("pref_"), schoolId, "workspace_pref", user.id, "Workspace preferences", "light", "comfortable", "active", "private", JSON.stringify(meta), now(), now()
    );
  }
  await logAudit(user.id, schoolId, "customize.dashboard.apply", dashboard.id, { role: user.role });
  revalidatePath("/customize");
  redirect("/customize?tab=appearance&saved=dashboard");
}

export async function saveRoleDashboard(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can publish role dashboards.");
  const role = String(formData.get("role") || "");
  if (!(ROLES as readonly string[]).includes(role)) redirect("/customize?tab=dashboards&error=Choose+a+valid+role");
  const widgets = selectedWidgets(formData);
  const layout = String(formData.get("layout") || "grid") === "list" ? "list" : "grid";
  if (!widgets.length) redirect("/customize?tab=dashboards&error=Choose+at+least+one+widget");
  const meta = { role, widgets, layout, updated_at: now() };
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'role_dashboard' AND school_id = ? AND title = ? LIMIT 1", schoolId, role
  );
  if (existing) {
    await run("UPDATE records SET meta = ?, status = 'active', updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid("dash_"), schoolId, "role_dashboard", user.id, role, "Role dashboard", null, "active", "school", JSON.stringify(meta), now(), now()
    );
  }
  await logAudit(user.id, schoolId, "customize.dashboard.save", role, { widgets: widgets.length, layout });
  revalidatePath("/customize");
  redirect("/customize?tab=dashboards&saved=dashboard");
}

/* -------------------------------- Branding -------------------------------- */

export async function saveSchoolBrand(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can change school branding.");
  const primary = hexColor(formData.get("primary"), "#2563eb");
  const secondary = hexColor(formData.get("secondary"), "#0e7490");
  const motto = sanitize(formData.get("motto"), 180);
  const logoRaw = sanitize(formData.get("logo_url"), 500);
  const logo = safeHttpsUrl(logoRaw);
  if (logoRaw && !logo) redirect("/customize?tab=branding&error=Logo+URL+must+start+with+https");
  const meta = { primary, secondary, motto, logo_url: logo, updated_at: now() };
  const existing = await one<{ id: string }>("SELECT id FROM records WHERE app = 'school_brand' AND school_id = ? LIMIT 1", schoolId);
  if (existing) {
    await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", JSON.stringify(meta), now(), existing.id);
  } else {
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      uid("brand_"), schoolId, "school_brand", user.id, user.school_name || "School brand", motto || "School identity", null, "active", "school", JSON.stringify(meta), now(), now()
    );
  }
  await run("UPDATE schools SET primary_color = ? WHERE id = ?", primary, schoolId);
  await logAudit(user.id, schoolId, "customize.brand.save", schoolId, { primary, secondary, has_logo: !!logo });
  revalidatePath("/customize");
  redirect("/customize?tab=branding&saved=brand");
}

/* ------------------------------- Marketplace ------------------------------ */

export async function createListing(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can publish marketplace resources.");
  const title = sanitize(formData.get("title"), 140);
  const category = (LISTING_CATEGORIES as readonly string[]).includes(String(formData.get("category") || ""))
    ? String(formData.get("category")) : "Resource";
  const description = sanitize(formData.get("description"), 3000);
  const content = sanitize(formData.get("content"), 12000);
  const visibility = String(formData.get("visibility") || "school") === "public" ? "public" : "school";
  if (!title || !description) redirect("/customize?tab=marketplace&error=Add+a+title+and+description");
  const id = uid("listing_");
  const meta = {
    category, subject: sanitize(formData.get("subject"), 80), grade: sanitize(formData.get("grade"), 80),
    tags: sanitize(formData.get("tags"), 240).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8),
    version: 1, content, public: visibility === "public",
  };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "marketplace_listing", user.id, title, category, description, "draft", visibility, JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "marketplace.listing.create", id, { category, visibility });
  revalidatePath("/customize");
  redirect(`/customize/listing/${id}?saved=created`);
}

export async function updateListing(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("listing_id"), 80);
  const rec = await recordById(id, "marketplace_listing");
  if (!rec || !canManageListing(user, rec)) throw new Error("Only the owner or a school administrator can edit this listing.");
  const meta = listingMeta(rec);
  const title = sanitize(formData.get("title"), 140) || rec.title;
  const category = (LISTING_CATEGORIES as readonly string[]).includes(String(formData.get("category") || ""))
    ? String(formData.get("category")) : (meta.category || "Resource");
  const description = sanitize(formData.get("description"), 3000);
  const content = sanitize(formData.get("content"), 12000);
  const visibility = String(formData.get("visibility") || rec.visibility) === "public" ? "public" : "school";
  const nextMeta = {
    ...meta, category, subject: sanitize(formData.get("subject"), 80), grade: sanitize(formData.get("grade"), 80),
    tags: sanitize(formData.get("tags"), 240).split(",").map((t) => t.trim()).filter(Boolean).slice(0, 8),
    content, public: visibility === "public", version: Math.max(1, Number(meta.version) || 1),
  };
  const needsReview = !isSchoolAdmin(user) && rec.status === "published";
  const status = needsReview ? "pending" : rec.status;
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?",
    title, category, description, status, visibility, JSON.stringify(nextMeta), now(), id
  );
  if (needsReview) {
    await notifyAdmins(rec.school_id || requireSchool(user), {
      category: "marketplace", title: "Marketplace listing needs review",
      body: `${user.name} revised ${title}.`, link: `/customize/listing/${id}`, priority: "normal",
    });
  }
  await logAudit(user.id, user.school_id, "marketplace.listing.update", id, { status, visibility });
  revalidatePath("/customize");
  revalidatePath(`/customize/listing/${id}`);
  redirect(`/customize/listing/${id}?saved=updated`);
}

export async function submitListing(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("listing_id"), 80);
  const rec = await recordById(id, "marketplace_listing");
  if (!rec || !canManageListing(user, rec)) throw new Error("Only the owner or a school administrator can submit this listing.");
  await run("UPDATE records SET status = 'pending', updated_at = ? WHERE id = ?", now(), id);
  await notifyAdmins(rec.school_id || requireSchool(user), {
    category: "marketplace", title: "Marketplace listing needs review",
    body: `${user.name} submitted ${rec.title}.`, link: `/customize/listing/${id}`, priority: "normal",
  });
  await logAudit(user.id, user.school_id, "marketplace.listing.submit", id, {});
  revalidatePath("/customize");
  revalidatePath(`/customize/listing/${id}`);
  redirect(`/customize/listing/${id}?saved=submitted`);
}

export async function decideListing(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can approve marketplace listings.");
  const id = sanitize(formData.get("listing_id"), 80);
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const rec = await recordById(id, "marketplace_listing");
  if (!rec || rec.school_id !== schoolId) throw new Error("Listing not found in your school.");
  if (rec.status !== "pending") throw new Error("This listing is not waiting for review.");
  const status = decision === "approved" ? "published" : "rejected";
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", status, now(), id);
  await notify([rec.owner_id], {
    category: "marketplace", title: decision === "approved" ? "Marketplace listing approved" : "Marketplace listing needs changes",
    body: rec.title, link: `/customize/listing/${id}`, priority: "normal",
  });
  await logAudit(user.id, schoolId, "marketplace.listing.decide", id, { decision });
  revalidatePath("/customize");
  revalidatePath(`/customize/listing/${id}`);
  redirect(`/customize/listing/${id}?saved=reviewed`);
}

export async function installListing(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = sanitize(formData.get("listing_id"), 80);
  const rec = await recordById(id, "marketplace_listing");
  if (!rec || rec.status !== "published" || !canViewListing(user, rec)) throw new Error("This listing is not available to install.");
  const meta = listingMeta(rec);
  const docId = uid("doc_");
  const content = meta.content || rec.body || "";
  await run(
    `INSERT INTO docs (id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    docId, schoolId, user.id, rec.title, content, "private", null, now(), now()
  );
  await logAudit(user.id, schoolId, "marketplace.listing.install", id, { docId });
  revalidatePath("/docs");
  redirect(`/docs/${docId}`);
}

export async function archiveListing(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("listing_id"), 80);
  const rec = await recordById(id, "marketplace_listing");
  if (!rec || !canManageListing(user, rec)) throw new Error("Only the owner or a school administrator can archive this listing.");
  await run("UPDATE records SET status = 'archived', updated_at = ? WHERE id = ?", now(), id);
  await logAudit(user.id, user.school_id, "marketplace.listing.archive", id, {});
  revalidatePath("/customize");
  redirect("/customize?tab=marketplace&saved=archived");
}

/* -------------------------------- Libraries ------------------------------- */

export async function createLibrary(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can create a school library.");
  const title = sanitize(formData.get("title"), 140);
  const category = sanitize(formData.get("category"), 80) || "General";
  const description = sanitize(formData.get("description"), 3000);
  const visibility = String(formData.get("visibility") || "school") === "inter_school" ? "inter_school" : "school";
  if (!title) redirect("/customize?tab=libraries&error=Add+a+library+title");
  let target: { id: string; name: string } | undefined;
  if (visibility === "inter_school") {
    const targetId = sanitize(formData.get("target_school_id"), 80);
    target = await one<{ id: string; name: string }>("SELECT id, name FROM schools WHERE id = ?", targetId);
    if (!target || target.id === schoolId) redirect("/customize?tab=libraries&error=Choose+another+school+for+sharing");
  }
  const id = uid("library_");
  const meta = { category, target_school_id: target?.id || null, target_school_name: target?.name || null, items: [] };
  const status = visibility === "inter_school" ? "pending" : "active";
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "school_library", user.id, title, category, description, status, visibility, JSON.stringify(meta), now(), now()
  );
  if (target) {
    await notifyAdmins(target.id, {
      category: "library", title: "Inter-school library share request",
      body: `${user.school_name || "A school"} wants to share “${title}”.`, link: "/customize?tab=libraries", priority: "normal",
    });
  }
  await logAudit(user.id, schoolId, "library.create", id, { visibility, target: target?.id || null });
  revalidatePath("/customize");
  redirect("/customize?tab=libraries&saved=library");
}

export async function decideLibraryShare(formData: FormData) {
  const user = await requireUser();
  const id = sanitize(formData.get("library_id"), 80);
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const rec = await recordById(id, "school_library");
  if (!rec) throw new Error("Library not found.");
  if (rec.status !== "pending") throw new Error("This share is not waiting for review.");
  const meta = libraryMeta(rec);
  if (!user.school_id || meta.target_school_id !== user.school_id || !isSchoolAdmin(user)) {
    throw new Error("Only an administrator at the receiving school can decide this share.");
  }
  await run(
    "UPDATE records SET status = ?, visibility = ?, updated_at = ? WHERE id = ?",
    decision === "approved" ? "active" : "rejected", decision === "approved" ? "inter_school" : rec.visibility, now(), id
  );
  await notify([rec.owner_id], {
    category: "library", title: decision === "approved" ? "Inter-school library share approved" : "Inter-school library share declined",
    body: rec.title, link: "/customize?tab=libraries", priority: "normal",
  });
  await logAudit(user.id, user.school_id, "library.share.decide", id, { decision });
  revalidatePath("/customize");
  redirect("/customize?tab=libraries&saved=share");
}

/* -------------------------------- Extensions ------------------------------ */

export async function requestExtension(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can request an extension.");
  const title = sanitize(formData.get("title"), 140);
  const type = ["app", "tool", "integration", "content"].includes(String(formData.get("type") || "")) ? String(formData.get("type")) : "tool";
  const url = safeHttpsUrl(formData.get("url"));
  const reason = sanitize(formData.get("reason"), 3000);
  if (!title || !reason) redirect("/customize?tab=extensions&error=Add+a+title+and+reason");
  const id = uid("ext_");
  const meta = { type, url, reason, requested_by_name: user.name };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "extension_request", user.id, title, type, reason, "pending", "school", JSON.stringify(meta), now(), now()
  );
  await notifyAdmins(schoolId, {
    category: "extensions", title: "Extension request needs review",
    body: `${user.name} requested ${title}.`, link: "/customize?tab=extensions", priority: "normal",
  });
  await logAudit(user.id, schoolId, "extension.request", id, { type });
  revalidatePath("/customize");
  redirect("/customize?tab=extensions&saved=request");
}

export async function decideExtension(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can decide extension requests.");
  const id = sanitize(formData.get("extension_id"), 80);
  const decision = String(formData.get("decision") || "");
  if (!["approved", "rejected"].includes(decision)) throw new Error("Invalid decision.");
  const rec = await recordById(id, "extension_request");
  if (!rec || rec.school_id !== schoolId) throw new Error("Request not found in your school.");
  if (rec.status !== "pending") throw new Error("This request is not waiting for review.");
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ?", decision, now(), id);
  await notify([rec.owner_id], {
    category: "extensions", title: decision === "approved" ? "Extension request approved" : "Extension request declined",
    body: rec.title, link: "/customize?tab=extensions", priority: "normal",
  });
  await logAudit(user.id, schoolId, "extension.decide", id, { decision });
  revalidatePath("/customize");
  redirect("/customize?tab=extensions&saved=decided");
}

/* -------------------------------- Workflows ------------------------------- */

export async function createWorkflow(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can create custom workflows.");
  const title = sanitize(formData.get("title"), 140);
  const category = sanitize(formData.get("category"), 80) || "School workflow";
  const description = sanitize(formData.get("description"), 3000);
  const steps = parseSteps(formData.get("steps"));
  if (!title || !steps.length) redirect("/customize?tab=workflows&error=Add+a+title+and+at+least+one+step");
  const id = uid("flow_");
  const meta = { category, steps };
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "custom_workflow", user.id, title, category, description, "active", "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "workflow.create", id, { steps: steps.length });
  revalidatePath("/customize");
  redirect("/customize?tab=workflows&saved=workflow");
}

export async function startWorkflow(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only school staff can start a workflow.");
  const id = sanitize(formData.get("workflow_id"), 80);
  const rec = await recordById(id, "custom_workflow");
  if (!rec || rec.school_id !== schoolId || rec.status !== "active") throw new Error("Workflow not found or inactive.");
  const data = { status: "in_progress", step: 0, started_by: user.id, started_at: now() };
  await run(
    "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)",
    uid("run_"), id, user.id, JSON.stringify(data), now()
  );
  if (rec.owner_id !== user.id) {
    await notify([rec.owner_id], {
      category: "workflows", title: "Workflow started", body: `${user.name} started ${rec.title}.`,
      link: "/customize?tab=workflows", priority: "normal",
    });
  }
  await logAudit(user.id, schoolId, "workflow.start", id, {});
  revalidatePath("/customize");
  redirect("/customize?tab=workflows&saved=started");
}

export async function advanceWorkflow(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const responseId = sanitize(formData.get("response_id"), 80);
  const response = await one<{ id: string; record_id: string; user_id: string; data: string | null }>(
    "SELECT id, record_id, user_id, data FROM record_responses WHERE id = ?", responseId
  );
  if (!response) throw new Error("Workflow run not found.");
  const rec = await recordById(response.record_id, "custom_workflow");
  if (!rec || rec.school_id !== schoolId) throw new Error("Workflow not found in your school.");
  if (response.user_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the run owner or a school administrator can advance this workflow.");
  const steps = workflowMeta(rec).steps || [];
  const data = workflowRunData(response.data);
  const current = Math.max(0, Number(data.step) || 0);
  const next = current + 1;
  const completed = next >= steps.length;
  const nextData = { ...data, step: completed ? steps.length : next, status: completed ? "completed" : "in_progress", completed_at: completed ? now() : undefined };
  await run("UPDATE record_responses SET data = ? WHERE id = ?", JSON.stringify(nextData), responseId);
  await logAudit(user.id, schoolId, "workflow.advance", rec.id, { responseId, completed });
  revalidatePath("/customize");
  redirect("/customize?tab=workflows&saved=advanced");
}
