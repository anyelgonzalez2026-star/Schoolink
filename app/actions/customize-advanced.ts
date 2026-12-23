"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, now, one, run, uid } from "@/lib/db";
import { isSchoolAdmin, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

type Rec = { id: string; school_id: string | null; owner_id: string; title: string; body: string | null; status: string; visibility: string; meta: string | null };
type Meta = {
  category?: string; layout?: string; colors?: Record<string, string>; version?: number;
  snapshots?: Array<Record<string, unknown>>; pinned?: boolean; shared_with?: string[];
  review?: { status?: string; note?: string; by?: string; at?: string };
  require_approval?: boolean; public_sharing?: boolean; publisher_roles?: string[];
};

const APPS = ["custom_theme", "brand_version", "marketplace_policy"] as const;
type App = (typeof APPS)[number];

function text(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}
function choice(value: unknown, allowed: readonly string[], fallback: string): string {
  const raw = text(value, 80);
  return allowed.includes(raw) ? raw : fallback;
}
function color(value: unknown, fallback: string): string {
  const raw = text(value, 20);
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
}
function metaOf(rec: Rec): Meta {
  try {
    const parsed = JSON.parse(rec.meta || "{}");
    return parsed && typeof parsed === "object" ? parsed as Meta : {};
  } catch { return {}; }
}
function requireSchool(user: SessionUser): string {
  if (!user.school_id || user.role === "district_admin") throw new Error("A school account is required.");
  return user.school_id;
}
function requireAdmin(user: SessionUser): string {
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can manage customization governance.");
  return schoolId;
}
async function record(id: string, app: App): Promise<Rec | undefined> {
  return await one<Rec>("SELECT * FROM records WHERE id = ? AND app = ?", id, app);
}
async function ownedRecord(user: SessionUser, id: string, app: App): Promise<Rec> {
  const rec = await record(id, app);
  if (!rec || !user.school_id || rec.school_id !== user.school_id) throw new Error("Record not found in your school.");
  return rec;
}
async function notifyAdmins(schoolId: string, input: { title: string; body: string; link: string }, except?: string) {
  const admins = await all<{ id: string }>(
    "SELECT id FROM users WHERE school_id = ? AND role IN ('admin','principal') AND status = 'active'", schoolId
  );
  const ids = admins.map((row) => row.id).filter((id) => id !== except);
  if (ids.length) await notify(ids, { category: "customize", priority: "normal", ...input });
}
async function staffInSchool(schoolId: string, userId: string): Promise<{ id: string; name: string } | undefined> {
  if (!userId) return undefined;
  return await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')",
    userId, schoolId
  );
}
async function addShare(user: SessionUser, rec: Rec, meta: Meta, recipientId: string, link: string): Promise<Meta> {
  const schoolId = requireSchool(user);
  const recipient = await staffInSchool(schoolId, recipientId);
  if (!recipient) redirect(`${link}?error=Choose+an+active+staff+member+in+your+school`);
  const shared = Array.from(new Set([...(meta.shared_with || []), recipient.id])).slice(0, 50);
  await notify([recipient.id], {
    category: "customize", title: `Shared: ${rec.title}`, body: `${user.name} shared a customization resource with you.`,
    link, priority: "normal",
  });
  await logAudit(user.id, schoolId, "customize.resource.share", rec.id, { recipient: recipient.id });
  return { ...meta, shared_with: shared };
}

/* --------------------------------- Themes --------------------------------- */

export async function createCustomThemeAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const title = text(formData.get("title"), 140);
  if (!title) redirect("/customize/studio?error=Add+a+theme+title");
  const meta: Meta = {
    category: text(formData.get("category"), 80) || "Approved theme",
    layout: choice(formData.get("layout"), ["grid", "list", "focus"], "grid"),
    colors: {
      primary: color(formData.get("primary"), "#2563eb"),
      secondary: color(formData.get("secondary"), "#0e7490"),
      accent: color(formData.get("accent"), "#6d28d9"),
    },
    version: 1,
    snapshots: [{ version: 1, at: now(), title }],
    shared_with: [],
  };
  const id = uid("theme_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "custom_theme", user.id, title, meta.category, text(formData.get("description"), 3000),
    "active", "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "customize.theme.create", id, { title });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=theme");
}

export async function updateCustomThemeAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("theme_id"), 80), "custom_theme");
  const meta = metaOf(rec);
  const title = text(formData.get("title"), 140) || rec.title;
  const version = Math.max(1, Number(meta.version) || 1) + 1;
  const next: Meta = {
    ...meta,
    category: text(formData.get("category"), 80) || meta.category || "Approved theme",
    layout: choice(formData.get("layout"), ["grid", "list", "focus"], meta.layout || "grid"),
    colors: {
      primary: color(formData.get("primary"), meta.colors?.primary || "#2563eb"),
      secondary: color(formData.get("secondary"), meta.colors?.secondary || "#0e7490"),
      accent: color(formData.get("accent"), meta.colors?.accent || "#6d28d9"),
    },
    version,
    snapshots: [...(meta.snapshots || []), { version, at: now(), title }].slice(-12),
  };
  await run(
    "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    title, next.category, text(formData.get("description"), 3000) || rec.body, JSON.stringify(next), now(), rec.id, schoolId
  );
  await logAudit(user.id, schoolId, "customize.theme.update", rec.id, { version });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=theme");
}

export async function organizeCustomThemeAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("theme_id"), 80), "custom_theme");
  const op = choice(formData.get("operation"), ["pin", "unpin", "archive", "restore"], "pin");
  const meta = { ...metaOf(rec), pinned: op === "pin" ? true : op === "unpin" ? false : metaOf(rec).pinned };
  const status = op === "archive" ? "archived" : op === "restore" ? "active" : rec.status;
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", status, JSON.stringify(meta), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.theme.organize", rec.id, { operation: op });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=theme");
}

export async function shareCustomThemeAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("theme_id"), 80), "custom_theme");
  const meta = await addShare(user, rec, metaOf(rec), text(formData.get("recipient_id"), 80), "/customize/studio");
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, schoolId);
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=share");
}

export async function reviewCustomThemeAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("theme_id"), 80), "custom_theme");
  const decision = choice(formData.get("decision"), ["approved", "changes"], "approved");
  const note = text(formData.get("note"), 1200);
  const meta: Meta = { ...metaOf(rec), review: { status: decision, note, by: user.name, at: now() } };
  await run(
    "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    decision === "approved" ? "active" : "changes_requested", JSON.stringify(meta), now(), rec.id, schoolId
  );
  if (rec.owner_id !== user.id) {
    await notify([rec.owner_id], {
      category: "customize", title: `Theme ${decision === "approved" ? "approved" : "needs changes"}`,
      body: `${rec.title}${note ? `: ${note.slice(0, 180)}` : "."}`, link: "/customize/studio", priority: "normal",
    });
  }
  await logAudit(user.id, schoolId, "customize.theme.review", rec.id, { decision, note });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=review");
}

/* ------------------------------ Brand versions ---------------------------- */

export async function createBrandVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const brand = await one<Rec>("SELECT * FROM records WHERE app = 'school_brand' AND school_id = ? ORDER BY updated_at DESC LIMIT 1", schoolId);
  const brandMeta = brand ? metaOf(brand) : {};
  const motto = text(formData.get("motto"), 180) || String((brandMeta as Record<string, unknown>).motto || "School identity");
  const version = Number((await one<{ n: string }>("SELECT count(*)::text n FROM records WHERE app = 'brand_version' AND school_id = ?", schoolId))?.n || 0) + 1;
  const meta: Meta = {
    version,
    colors: {
      primary: color(formData.get("primary"), String((brandMeta as Record<string, unknown>).primary || "#2563eb")),
      secondary: color(formData.get("secondary"), String((brandMeta as Record<string, unknown>).secondary || "#0e7490")),
    },
    snapshots: [{ version, at: now(), motto }], shared_with: [],
  };
  const id = uid("brandv_");
  await run(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, schoolId, "brand_version", user.id, `School brand v${version}`, "Brand snapshot", motto, "active", "school", JSON.stringify(meta), now(), now()
  );
  await logAudit(user.id, schoolId, "customize.brand.version.create", id, { version });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=brand");
}

export async function updateBrandVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("brand_id"), 80), "brand_version");
  const meta = metaOf(rec);
  const version = Math.max(1, Number(meta.version) || 1) + 1;
  const motto = text(formData.get("motto"), 180) || rec.body || "";
  const next: Meta = {
    ...meta, version,
    colors: {
      primary: color(formData.get("primary"), meta.colors?.primary || "#2563eb"),
      secondary: color(formData.get("secondary"), meta.colors?.secondary || "#0e7490"),
    },
    snapshots: [...(meta.snapshots || []), { version, at: now(), motto }].slice(-12),
  };
  await run("UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", motto, JSON.stringify(next), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.brand.version.update", rec.id, { version });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=brand");
}

export async function organizeBrandVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("brand_id"), 80), "brand_version");
  const op = choice(formData.get("operation"), ["pin", "unpin", "archive", "restore"], "pin");
  const meta = { ...metaOf(rec), pinned: op === "pin" ? true : op === "unpin" ? false : metaOf(rec).pinned };
  const status = op === "archive" ? "archived" : op === "restore" ? "active" : rec.status;
  await run("UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", status, JSON.stringify(meta), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.brand.version.organize", rec.id, { operation: op });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=brand");
}

export async function shareBrandVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("brand_id"), 80), "brand_version");
  const meta = await addShare(user, rec, metaOf(rec), text(formData.get("recipient_id"), 80), "/customize/studio");
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, schoolId);
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=share");
}

export async function reviewBrandVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("brand_id"), 80), "brand_version");
  const decision = choice(formData.get("decision"), ["approved", "changes"], "approved");
  const note = text(formData.get("note"), 1200);
  const meta: Meta = { ...metaOf(rec), review: { status: decision, note, by: user.name, at: now() } };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, schoolId);
  if (rec.owner_id !== user.id) {
    await notify([rec.owner_id], { category: "customize", title: "Brand version reviewed", body: `${rec.title}${note ? `: ${note}` : "."}`, link: "/customize/studio", priority: "normal" });
  }
  await logAudit(user.id, schoolId, "customize.brand.version.review", rec.id, { decision, note });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=review");
}

/* ---------------------------- Marketplace policy -------------------------- */

export async function saveMarketplacePolicyAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const id = text(formData.get("policy_id"), 80);
  const rec = id ? await ownedRecord(user, id, "marketplace_policy") : undefined;
  const meta: Meta = {
    ...(rec ? metaOf(rec) : {}),
    require_approval: String(formData.get("require_approval") || "on") === "on",
    public_sharing: String(formData.get("public_sharing") || "") === "on",
    publisher_roles: formData.getAll("publisher_roles").map(String).filter((r) => ["teacher", "librarian", "counselor", "admin", "principal"].includes(r)).slice(0, 5),
    shared_with: rec ? metaOf(rec).shared_with || [] : [],
  };
  const title = text(formData.get("title"), 140) || "Marketplace policy";
  const body = text(formData.get("note"), 3000);
  if (rec) {
    await run("UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", title, body, JSON.stringify(meta), now(), rec.id, schoolId);
    await logAudit(user.id, schoolId, "customize.marketplace.policy.update", rec.id, { public_sharing: meta.public_sharing });
  } else {
    const newId = uid("policy_");
    await run(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      newId, schoolId, "marketplace_policy", user.id, title, "Publication rules", body, "active", "school", JSON.stringify(meta), now(), now()
    );
    await logAudit(user.id, schoolId, "customize.marketplace.policy.create", newId, { public_sharing: meta.public_sharing });
  }
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=policy");
}

export async function toggleMarketplacePolicyAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("policy_id"), 80), "marketplace_policy");
  const op = choice(formData.get("operation"), ["pause", "activate", "archive", "restore"], "pause");
  const status = op === "pause" ? "paused" : op === "activate" || op === "restore" ? "active" : "archived";
  await run("UPDATE records SET status = ?, updated_at = ? WHERE id = ? AND school_id = ?", status, now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.marketplace.policy.organize", rec.id, { operation: op });
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=policy");
}

export async function shareMarketplacePolicyAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("policy_id"), 80), "marketplace_policy");
  const meta = await addShare(user, rec, metaOf(rec), text(formData.get("recipient_id"), 80), "/customize/studio");
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, schoolId);
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=share");
}

export async function reviewMarketplacePolicyAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireAdmin(user);
  const rec = await ownedRecord(user, text(formData.get("policy_id"), 80), "marketplace_policy");
  const decision = choice(formData.get("decision"), ["approved", "changes"], "approved");
  const note = text(formData.get("note"), 1200);
  const meta: Meta = { ...metaOf(rec), review: { status: decision, note, by: user.name, at: now() } };
  await run("UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", JSON.stringify(meta), now(), rec.id, schoolId);
  await logAudit(user.id, schoolId, "customize.marketplace.policy.review", rec.id, { decision, note });
  await notifyAdmins(schoolId, { title: "Marketplace policy reviewed", body: `${user.name}: ${decision}${note ? ` — ${note}` : ""}`, link: "/customize/studio" }, user.id);
  revalidatePath("/customize/studio");
  redirect("/customize/studio?saved=review");
}

