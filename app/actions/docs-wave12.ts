"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import { canAccessClass, isSchoolAdmin, isStaff, logAudit, requireUser, type SessionUser } from "@/lib/auth";
import { notify, notifyClass, notifySchool } from "@/lib/notify";
import { canReadDoc, type DocRow } from "@/components/productivity/access";
import {
  DOC_FORMATS,
  DOC_LAYOUTS,
  DOC_SCOPES,
  kindByKey,
  parseDocMeta,
  type KindKey,
} from "@/lib/docs-tools";

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function bool(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

function schoolFor(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school documents.");
  return user.school_id;
}

function fail(path: string, message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}

function workspacePath(kind: string, extra = ""): string {
  return `/docs/workspace?kind=${kind}${extra}`;
}

async function readDocument(user: SessionUser, docId: string): Promise<DocRow> {
  const doc = await one<DocRow>(
    "SELECT id, school_id, owner_id, title, content, visibility, class_id, created_at, updated_at FROM docs WHERE id = ?",
    docId
  );
  if (!doc || !user.school_id || doc.school_id !== user.school_id || !(await canReadDoc(user, doc))) {
    throw new Error("Choose a document you can read in your school.");
  }
  return doc;
}

async function manageDoc(user: SessionUser, docId: string): Promise<DocRow> {
  const doc = await readDocument(user, docId);
  if (doc.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the document owner or a school administrator can do this.");
  return doc;
}

async function validStaffIds(user: SessionUser, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)].filter(Boolean).slice(0, 30);
  if (!unique.length) return [];
  const placeholders = unique.map(() => "?").join(",");
  const rows = await all<{ id: string }>(
    `SELECT id FROM users WHERE id IN (${placeholders}) AND school_id = ? AND status = 'active' AND role NOT IN ('student','parent')`,
    ...unique, user.school_id
  );
  return rows.map((row) => row.id);
}

async function validClass(user: SessionUser, classId: string): Promise<boolean> {
  if (!classId || !user.school_id) return false;
  const cls = await one<{ school_id: string }>("SELECT school_id FROM classes WHERE id = ?", classId);
  return !!cls && cls.school_id === user.school_id && (await canAccessClass(user, classId));
}

async function itemFor(user: SessionUser, kind: KindKey, id: string) {
  const kindInfo = kindByKey(kind);
  if (!kindInfo) throw new Error("Unknown workspace type.");
  const row = await one<{
    id: string; owner_id: string; school_id: string | null; title: string; subtitle: string | null;
    body: string | null; status: string; visibility: string; meta: string | null;
  }>(
    "SELECT id, owner_id, school_id, title, subtitle, body, status, visibility, meta FROM records WHERE id = ? AND app = ?",
    id, kindInfo.app
  );
  const schoolId = schoolFor(user);
  if (!row || row.school_id !== schoolId) throw new Error("That workspace item was not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) throw new Error("Only the owner or a school administrator can change that item.");
  return { row, kindInfo, schoolId };
}

/* ------------------------------- Create and edit ------------------------------- */

export async function saveDocsItemAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isStaff(user)) fail("/docs/workspace", "Only school staff can use the document workspace.");
  const kindKey = clean(formData.get("kind"), 20) as KindKey;
  const kind = kindByKey(kindKey);
  if (!kind) fail("/docs/workspace", "Choose a valid workspace type.");
  const id = clean(formData.get("item_id"), 90);
  const title = clean(formData.get("title"), 180);
  if (!title) fail(workspacePath(kindKey), "Add a title.");
  const meta: Record<string, unknown> = { created_by: user.id };
  let body = clean(formData.get("body"), 8000);
  let subtitle = "";

  if (kindKey === "collab") {
    const docId = clean(formData.get("doc_id"), 90);
    if (docId) {
      await readDocument(user, docId);
      meta.doc_id = docId;
    }
    meta.purpose = clean(formData.get("purpose"), 200);
    meta.members = await validStaffIds(user, formData.getAll("members").map(String));
    meta.due_date = /^\d{4}-\d{2}-\d{2}$/.test(clean(formData.get("due_date"), 10)) ? clean(formData.get("due_date"), 10) : "";
    body = clean(formData.get("notes"), 4000);
    subtitle = String(meta.purpose || "Collaboration room");
  } else if (kindKey === "template") {
    const url = clean(formData.get("url"), 300);
    meta.url = /^https?:\/\//i.test(url) ? url : "";
    meta.category = clean(formData.get("category"), 60) || "general";
    meta.tags = clean(formData.get("tags"), 200).split(",").map((tag) => tag.trim()).filter(Boolean).slice(0, 10);
    meta.scope = DOC_SCOPES.includes(clean(formData.get("scope"), 20) as (typeof DOC_SCOPES)[number])
      ? clean(formData.get("scope"), 20)
      : "document";
    subtitle = String(meta.category);
  } else if (kindKey === "version") {
    const docId = clean(formData.get("doc_id"), 90);
    if (!docId) fail(workspacePath(kindKey), "Choose the document to snapshot.");
    const doc = await manageDoc(user, docId);
    meta.doc_id = doc.id;
    meta.snapshot_title = doc.title;
    meta.note = clean(formData.get("note"), 500);
    body = doc.content;
    subtitle = doc.title;
  } else if (kindKey === "transfer") {
    meta.format = DOC_FORMATS.includes(clean(formData.get("format"), 30) as (typeof DOC_FORMATS)[number])
      ? clean(formData.get("format"), 30)
      : "markdown";
    meta.scope = DOC_SCOPES.includes(clean(formData.get("scope"), 20) as (typeof DOC_SCOPES)[number])
      ? clean(formData.get("scope"), 20)
      : "document";
    meta.include = clean(formData.get("include"), 200).split(",").map((part) => part.trim()).filter(Boolean).slice(0, 10);
    body = clean(formData.get("notes"), 2000);
    subtitle = `${meta.format} · ${meta.scope}`;
  } else {
    meta.filter = clean(formData.get("filter"), 120);
    meta.layout = DOC_LAYOUTS.includes(clean(formData.get("layout"), 20) as (typeof DOC_LAYOUTS)[number])
      ? clean(formData.get("layout"), 20)
      : "list";
    body = clean(formData.get("notes"), 2000);
    subtitle = String(meta.layout);
  }

  const stamp = now();
  const existing = id
    ? await one<{ meta: string | null; status: string; visibility: string }>(
      "SELECT meta, status, visibility FROM records WHERE id = ? AND app = ? AND school_id = ?",
      id, kind.app, schoolId
    )
    : undefined;
  if (id && !existing) fail(workspacePath(kindKey), "That item no longer exists.");
  if (id) {
    const oldMeta = parseDocMeta(existing?.meta);
    await batch([
      {
        sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
        params: [title, subtitle || null, body || null, JSON.stringify({ ...oldMeta, ...meta, updated_at: stamp }), stamp, id, schoolId],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), schoolId, user.id, `${kind.app}.update`, id, JSON.stringify({ title }), stamp],
      },
    ]);
  } else {
    const newId = uid("dw_");
    await batch([
      {
        sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        params: [newId, schoolId, kind.app, user.id, title, subtitle || null, body || null, "active", "private", JSON.stringify({ ...meta, updated_at: stamp }), stamp, stamp],
      },
      {
        sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
        params: [uid("log_"), schoolId, user.id, `${kind.app}.create`, newId, JSON.stringify({ title }), stamp],
      },
    ]);
    revalidatePath("/docs/workspace");
    redirect(workspacePath(kindKey, `&saved=created&id=${newId}`));
  }
  revalidatePath("/docs/workspace");
  redirect(workspacePath(kindKey, `&saved=updated&id=${id}`));
}

export async function organizeDocsItemAction(formData: FormData) {
  const user = await requireUser();
  const kindKey = clean(formData.get("kind"), 20) as KindKey;
  const id = clean(formData.get("item_id"), 90);
  const mode = clean(formData.get("mode"), 20);
  const { row, kindInfo, schoolId } = await itemFor(user, kindKey, id);
  const meta = parseDocMeta(row.meta);
  if (mode === "pin" || mode === "unpin") meta.pinned = mode === "pin";
  else if (mode === "archive") meta.archived = true;
  else if (mode === "restore") meta.archived = false;
  else if (mode === "label") meta.label = clean(formData.get("label"), 40);
  else fail(workspacePath(kindKey), "Choose a valid organization action.");
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `${kindInfo.app}.organize`, id, JSON.stringify({ mode, label: meta.label || null }), now()],
    },
  ]);
  revalidatePath("/docs/workspace");
  redirect(workspacePath(kindKey, "&saved=organized"));
}

/* ---------------------------------- Sharing ---------------------------------- */

export async function shareDocsItemAction(formData: FormData) {
  const user = await requireUser();
  const kindKey = clean(formData.get("kind"), 20) as KindKey;
  const id = clean(formData.get("item_id"), 90);
  const { row, kindInfo, schoolId } = await itemFor(user, kindKey, id);
  const audience = ["staff", "class", "school"].includes(clean(formData.get("audience"), 20)) ? clean(formData.get("audience"), 20) : "staff";
  const message = clean(formData.get("message"), 500);
  const meta = parseDocMeta(row.meta);
  let visibility = "private";
  let classId = "";
  let staffIds: string[] = [];
  if (audience === "staff") {
    staffIds = await validStaffIds(user, formData.getAll("staff_ids").map(String));
    if (!staffIds.length) fail(workspacePath(kindKey), "Choose at least one staff member.");
    visibility = "private";
  } else if (audience === "class") {
    classId = clean(formData.get("class_id"), 80);
    if (!(await validClass(user, classId))) fail(workspacePath(kindKey), "Choose a class you can access.");
    visibility = "class";
  } else {
    visibility = "school";
  }
  meta.shared_with = staffIds;
  meta.shared_class_id = classId || null;
  meta.shared_at = now();
  const stamp = now();
  await batch([
    {
      sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [visibility, JSON.stringify(meta), stamp, id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `${kindInfo.app}.share`, id, JSON.stringify({ audience, staff: staffIds, class_id: classId || null }), stamp],
    },
  ]);
  let notified = 0;
  if (bool(formData.get("notify"))) {
    const notice = { category: "docs", title: `Shared: ${row.title}`, body: message || "Open the Documents workspace to read it.", link: workspacePath(kindKey) };
    if (staffIds.length) notified = (await notify(staffIds, notice)).length;
    else if (visibility === "class" && classId) notified = (await notifyClass(classId, notice, user.id)).length;
    else if (visibility === "school") notified = (await notifySchool(schoolId, notice, user.id)).length;
  }
  revalidatePath("/docs/workspace");
  redirect(workspacePath(kindKey, `&saved=shared&notified=${notified}`));
}

export async function notifyDocsItemAction(formData: FormData) {
  const user = await requireUser();
  const kindKey = clean(formData.get("kind"), 20) as KindKey;
  const id = clean(formData.get("item_id"), 90);
  const { row, kindInfo, schoolId } = await itemFor(user, kindKey, id);
  const meta = parseDocMeta(row.meta);
  const recipients = new Set<string>([String(meta.created_by || row.owner_id)]);
  for (const value of Array.isArray(meta.shared_with) ? meta.shared_with : []) recipients.add(String(value));
  recipients.delete(user.id);
  const message = clean(formData.get("message"), 500);
  const notice = { category: "docs", title: `Workspace update: ${row.title}`, body: message || "There is an update in the Documents workspace.", link: workspacePath(kindKey) };
  let sent = 0;
  if (recipients.size) sent = (await notify([...recipients], notice)).length;
  if (row.visibility === "class" && String(meta.shared_class_id || "")) {
    sent += (await notifyClass(String(meta.shared_class_id), notice, user.id)).length;
  } else if (row.visibility === "school") {
    sent += (await notifySchool(schoolId, notice, user.id)).length;
  }
  if (!sent) fail(workspacePath(kindKey), "Share the item with a person, class or school before you notify.");
  await logAudit(user.id, schoolId, `${kindInfo.app}.notify`, id, { recipients: sent });
  revalidatePath("/docs/workspace");
  redirect(workspacePath(kindKey, `&saved=notified&sent=${sent}`));
}

export async function reviewDocsItemAction(formData: FormData) {
  const user = await requireUser();
  const kindKey = clean(formData.get("kind"), 20) as KindKey;
  const id = clean(formData.get("item_id"), 90);
  const { row, kindInfo, schoolId } = await itemFor(user, kindKey, id);
  const decision = clean(formData.get("decision"), 20) === "approved" ? "approved" : "changes";
  const note = clean(formData.get("note"), 1000);
  if (decision === "changes" && !note) fail(workspacePath(kindKey), "Add a note that explains the requested changes.");
  const meta = parseDocMeta(row.meta);
  meta.review = { status: decision, note, reviewer_id: user.id, at: now() };
  const stamp = now();
  const statements = [
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), stamp, id, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, `${kindInfo.app}.review`, id, JSON.stringify({ decision, note }), stamp],
    },
  ];
  if (row.owner_id !== user.id) {
    await notify([row.owner_id], {
      category: "docs",
      title: `${decision === "approved" ? "Approved" : "Changes requested"}: ${row.title}`,
      body: note || "Open the Documents workspace to read the review.",
      link: workspacePath(kindKey),
      priority: decision === "changes" ? "high" : "normal",
    });
  }
  await batch(statements);
  revalidatePath("/docs/workspace");
  redirect(workspacePath(kindKey, "&saved=reviewed"));
}

/* ------------------------------ Version restore ------------------------------ */

export async function restoreDocVersionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  const id = clean(formData.get("item_id"), 90);
  const version = await one<{ id: string; title: string; body: string | null; meta: string | null }>(
    "SELECT id, title, body, meta FROM records WHERE id = ? AND app = 'doc_version_plan' AND school_id = ?",
    id, schoolId
  );
  if (!version) fail(workspacePath("version"), "That version was not found.");
  const meta = parseDocMeta(version.meta);
  const docId = String(meta.doc_id || "");
  const doc = await manageDoc(user, docId);
  const title = String(meta.snapshot_title || doc.title).slice(0, 180);
  const stamp = now();
  await batch([
    { sql: "UPDATE docs SET title = ?, content = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, version.body || "", stamp, doc.id, schoolId] },
    { sql: "INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)", params: [uid("rev_"), doc.id, title, version.body || "", user.id, stamp] },
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, restored_at: stamp, restored_by: user.id }), stamp, id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "doc_version_plan.restore", id, JSON.stringify({ doc_id: doc.id }), stamp],
    },
  ]);
  revalidatePath(`/docs/${doc.id}`);
  revalidatePath("/docs/workspace");
  redirect(`/docs/${doc.id}?saved=restored`);
}

/* ------------------------------ Document review ------------------------------ */

export async function reviewDocumentAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isStaff(user)) fail("/docs", "Only school staff can review documents.");
  const docId = clean(formData.get("doc_id"), 90);
  const doc = await readDocument(user, docId);
  const decision = clean(formData.get("decision"), 20) === "approved" ? "approved" : "changes";
  const note = clean(formData.get("note"), 1000);
  if (decision === "changes" && !note) fail(`/docs/${docId}`, "Add a note that explains the requested changes.");
  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = 'doc_review' AND school_id = ? AND (meta::jsonb ->> 'doc_id') = ? LIMIT 1",
    schoolId, docId
  );
  const id = existing?.id || uid("dr_");
  const meta = { ...parseDocMeta(existing?.meta), doc_id: docId, decision, note, reviewer_id: user.id, reviewed_at: now() };
  const stamp = now();
  const statements = existing
    ? [{ sql: "UPDATE records SET title = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [doc.title, note, decision, JSON.stringify(meta), stamp, id] }]
    : [{
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "doc_review", user.id, doc.title, "Document review", note, decision, "private", JSON.stringify(meta), stamp, stamp],
    }];
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "doc.review", docId, JSON.stringify({ decision, note }), stamp],
  });
  if (doc.owner_id !== user.id) {
    await notify([doc.owner_id], {
      category: "docs",
      title: `${decision === "approved" ? "Document approved" : "Document changes requested"}: ${doc.title}`,
      body: note || "Open the document to read the review.",
      link: `/docs/${docId}`,
      priority: decision === "changes" ? "high" : "normal",
    });
  }
  await batch(statements);
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=reviewed`);
}

export async function notifyDocPermissionsAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  const docId = clean(formData.get("doc_id"), 90);
  const doc = await manageDoc(user, docId);
  const message = clean(formData.get("message"), 500);
  const shares = await all<{ user_id: string }>(
    `SELECT (meta::jsonb ->> 'user_id') AS user_id FROM records
     WHERE app = 'doc_share' AND school_id = ? AND status = 'active' AND (meta::jsonb ->> 'doc_id') = ?`,
    schoolId, docId
  );
  const recipients = [...new Set(shares.map((row) => row.user_id).filter(Boolean))].filter((id) => id !== user.id);
  if (!recipients.length) fail(`/docs/${docId}`, "Share the document with someone before you notify permissions.");
  const sent = (await notify(recipients, {
    category: "docs",
    title: `Access update: ${doc.title}`,
    body: message || "Your access to this document was reviewed. Open it to see the current content.",
    link: `/docs/${docId}`,
  })).length;
  await logAudit(user.id, schoolId, "doc.permissions.notify", docId, { recipients: sent });
  revalidatePath(`/docs/${docId}`);
  redirect(`/docs/${docId}?saved=permissions-notified`);
}

/* -------------------------------- Presentations -------------------------------- */

export async function editDeckAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  const deckId = clean(formData.get("deck_id"), 90);
  const deck = await one<{ id: string; owner_id: string; school_id: string | null; title: string }>("SELECT id, owner_id, school_id, title FROM decks WHERE id = ?", deckId);
  if (!deck || deck.school_id !== schoolId) fail("/slides", "Presentation not found in your school.");
  if (deck.owner_id !== user.id && !isSchoolAdmin(user)) fail(`/slides/${deckId}`, "Only the owner or a school administrator can edit this presentation.");
  const title = clean(formData.get("title"), 180);
  const theme = clean(formData.get("theme"), 40) || "scholar";
  if (!title) fail(`/slides/${deckId}`, "Add a presentation title.");
  await batch([
    { sql: "UPDATE decks SET title = ?, theme = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [title, theme, now(), deckId, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "deck.edit", deckId, JSON.stringify({ title, theme }), now()],
    },
  ]);
  revalidatePath(`/slides/${deckId}`);
  redirect(`/slides/${deckId}?saved=edited`);
}

export async function reviewDeckAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolFor(user);
  if (!isStaff(user)) fail("/slides", "Only school staff can review presentations.");
  const deckId = clean(formData.get("deck_id"), 90);
  const deck = await one<{ id: string; owner_id: string; school_id: string | null; title: string; visibility: string; class_id: string | null }>(
    "SELECT id, owner_id, school_id, title, visibility, class_id FROM decks WHERE id = ?", deckId
  );
  if (!deck || deck.school_id !== schoolId) fail("/slides", "Presentation not found in your school.");
  const canView = deck.owner_id === user.id || isSchoolAdmin(user) || deck.visibility === "school"
    || (deck.visibility === "class" && !!deck.class_id && (await canAccessClass(user, deck.class_id)));
  if (!canView) fail("/slides", "You cannot review that presentation.");
  const decision = clean(formData.get("decision"), 20) === "approved" ? "approved" : "changes";
  const note = clean(formData.get("note"), 1000);
  if (decision === "changes" && !note) fail(`/slides/${deckId}`, "Add a note that explains the requested changes.");
  const id = uid("dkr_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "deck_review", user.id, deck.title, "Presentation review", note, decision, "private", JSON.stringify({ deck_id: deckId, decision, note, reviewer_id: user.id }), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "deck.review", deckId, JSON.stringify({ decision, note }), stamp],
    },
  ]);
  if (deck.owner_id !== user.id) {
    await notify([deck.owner_id], {
      category: "slides",
      title: `${decision === "approved" ? "Presentation approved" : "Presentation changes requested"}: ${deck.title}`,
      body: note || "Open the presentation to read the review.",
      link: `/slides/${deckId}`,
      priority: decision === "changes" ? "high" : "normal",
    });
  }
  revalidatePath(`/slides/${deckId}`);
  redirect(`/slides/${deckId}?saved=reviewed`);
}

/* ----------------------------------- Studio ----------------------------------- */

async function studioFor(user: SessionUser, designId: string) {
  const schoolId = schoolFor(user);
  const design = await one<{ id: string; owner_id: string; school_id: string | null; title: string; visibility: string; meta: string | null }>(
    "SELECT id, owner_id, school_id, title, visibility, meta FROM records WHERE id = ? AND app = 'studio'", designId
  );
  if (!design || design.school_id !== schoolId) fail("/studio", "Design not found in your school.");
  if (design.owner_id !== user.id && !isSchoolAdmin(user)) fail("/studio", "Only the owner or a school administrator can change this design.");
  return { design, schoolId };
}

export async function organizeStudioAction(formData: FormData) {
  const user = await requireUser();
  const designId = clean(formData.get("design_id"), 90);
  const mode = clean(formData.get("mode"), 20);
  const { design, schoolId } = await studioFor(user, designId);
  const meta = parseDocMeta(design.meta);
  if (mode === "pin" || mode === "unpin") meta.pinned = mode === "pin";
  else if (mode === "archive") meta.archived = true;
  else if (mode === "restore") meta.archived = false;
  else fail("/studio", "Choose a valid organization action.");
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [JSON.stringify(meta), now(), designId, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "studio.organize", designId, JSON.stringify({ mode }), now()],
    },
  ]);
  revalidatePath("/studio");
  redirect("/studio?saved=organized");
}

export async function shareStudioAction(formData: FormData) {
  const user = await requireUser();
  const designId = clean(formData.get("design_id"), 90);
  const { design, schoolId } = await studioFor(user, designId);
  const visibility = ["private", "class", "school"].includes(clean(formData.get("visibility"), 20)) ? clean(formData.get("visibility"), 20) : "private";
  const classId = visibility === "class" ? clean(formData.get("class_id"), 80) : "";
  if (visibility === "class" && !(await validClass(user, classId))) fail("/studio", "Choose a class you can access.");
  const meta = { ...parseDocMeta(design.meta), class_id: classId || null };
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?", params: [visibility, JSON.stringify(meta), now(), designId, schoolId] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "studio.share", designId, JSON.stringify({ visibility, class_id: classId || null }), now()],
    },
  ]);
  if (bool(formData.get("notify"))) {
    const notice = { category: "studio", title: `Design shared: ${design.title}`, body: "Open Studio to view the shared design.", link: "/studio" };
    if (visibility === "class" && classId) await notifyClass(classId, notice, user.id);
    else if (visibility === "school") await notifySchool(schoolId, notice, user.id);
  }
  revalidatePath("/studio");
  redirect(`/studio?design=${designId}&saved=shared`);
}

export async function reviewStudioAction(formData: FormData) {
  const user = await requireUser();
  const designId = clean(formData.get("design_id"), 90);
  const { design, schoolId } = await studioFor(user, designId);
  const decision = clean(formData.get("decision"), 20) === "approved" ? "approved" : "changes";
  const note = clean(formData.get("note"), 1000);
  if (decision === "changes" && !note) fail("/studio", "Add a note that explains the requested changes.");
  const id = uid("str_");
  const stamp = now();
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "studio_review", user.id, design.title, "Design review", note, decision, "private", JSON.stringify({ design_id: designId, decision, note, reviewer_id: user.id }), stamp, stamp],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "studio.review", designId, JSON.stringify({ decision, note }), stamp],
    },
  ]);
  revalidatePath("/studio");
  redirect(`/studio?design=${designId}&saved=reviewed`);
}
