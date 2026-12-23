"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, now, one, uid } from "@/lib/db";
import {
  canAccessClass,
  canAccessStudent,
  isStaff,
  isSchoolAdmin,
  logAudit,
  requireUser,
  type SessionUser,
} from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import { getViewableStudySet, isStudySetOwner } from "@/lib/flashcards";
import {
  clean,
  intIn,
  questionFormatLabel,
  strategyLabel,
  tagsValue,
  today,
  toolMeta,
  STUDY_TOOL_APPS,
  type ToolMeta,
} from "@/lib/study-tools";

type Rec = {
  id: string;
  school_id: string | null;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
};

const TOOLKIT = "/study/toolkit";
const FLAGS = ["pin", "unpin", "archive", "restore", "favorite", "unfavorite"] as const;

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required for study tools.");
  if (user.role === "district_admin") throw new Error("District accounts do not edit school study records.");
  return user.school_id;
}

function fail(path: string, message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}

function saved(path: string, key = "saved"): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}${key}=1`);
}

async function toolRecord(user: SessionUser, app: string, id: string): Promise<Rec> {
  const schoolId = requireSchool(user);
  const row = await one<Rec>(
    "SELECT id, school_id, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at FROM records WHERE id = ? AND app = ? AND school_id = ?",
    id, app, schoolId
  );
  if (!row) throw new Error("That study record was not found in your school.");
  return row;
}

function assertOwner(user: SessionUser, row: Rec): void {
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) {
    throw new Error("Only the owner or a school administrator can change this record.");
  }
}

function flagFrom(value: unknown): (typeof FLAGS)[number] {
  return FLAGS.includes(String(value) as (typeof FLAGS)[number]) ? (String(value) as (typeof FLAGS)[number]) : "pin";
}

function withFlag(meta: ToolMeta, flag: (typeof FLAGS)[number]): ToolMeta {
  if (flag === "pin") return { ...meta, pinned: true };
  if (flag === "unpin") return { ...meta, pinned: false };
  if (flag === "favorite") return { ...meta, favorite: true };
  if (flag === "unfavorite") return { ...meta, favorite: false };
  if (flag === "archive") return { ...meta, archived: true };
  return { ...meta, archived: false };
}

async function staffTeachesStudent(staffId: string, studentId: string): Promise<boolean> {
  return !!await one(
    `SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE e.user_id = ? AND e.role = 'student' AND c.archived = 0
       AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
       )) LIMIT 1`,
    studentId, staffId, staffId
  );
}

async function staffTarget(user: SessionUser, staffId: string): Promise<{ id: string; name: string } | null> {
  const schoolId = requireSchool(user);
  if (!staffId) return null;
  const row = await one<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE id = ? AND school_id = ? AND status = 'active'",
    staffId, schoolId
  );
  if (!row || !["teacher", "assistant", "substitute", "counselor", "librarian", "it_admin", "principal", "admin"].includes(row.role)) {
    throw new Error("Choose an active staff member in your school.");
  }
  return { id: row.id, name: row.name };
}

/* ------------------------- Set organization and card work ------------------------- */

export async function organizeStudySetAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const setId = clean(formData.get("set_id"), 80);
  const flag = flagFrom(formData.get("flag"));
  const set = await getViewableStudySet(user, setId);
  if (!set) fail("/study", "Study set not found or not accessible.");
  if (!isStudySetOwner(user, set)) fail("/study", "Only the set owner can organize this set.");

  const existing = await one<{ id: string; meta: string | null }>(
    "SELECT id, meta FROM records WHERE app = ? AND school_id = ? AND owner_id = ? AND (meta::jsonb ->> 'set_id') = ? LIMIT 1",
    STUDY_TOOL_APPS.setFlag, schoolId, user.id, set.id
  );
  const meta = withFlag({ ...toolMeta(existing?.meta), set_id: set.id, set_title: set.title }, flag);
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({ sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), stamp, existing.id] });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("sf_"), schoolId, STUDY_TOOL_APPS.setFlag, user.id, set.title, set.visibility, null, "active", "private", JSON.stringify(meta), stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.set.organize", set.id, JSON.stringify({ flag }), stamp],
  });
  await batch(statements);
  revalidatePath("/study");
  revalidatePath(`/study/${set.id}`);
  saved("/study", "organized");
}

export async function notifyCardChangesAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can notify a class about card changes.");
  const set = await getViewableStudySet(user, clean(formData.get("set_id"), 80));
  if (!set) fail("/study", "Study set not found or not accessible.");
  if (!isStudySetOwner(user, set)) fail(`/study/${set.id}`, "Only the set owner can notify a class.");
  const classId = clean(formData.get("class_id"), 80);
  if (!classId) fail(`/study/${set.id}`, "Choose a class to notify.");
  if (!(await canAccessClass(user, classId))) fail(`/study/${set.id}`, "You cannot notify that class.");
  const cls = await one<{ id: string; name: string; school_id: string }>("SELECT id, name, school_id FROM classes WHERE id = ?", classId);
  if (!cls || cls.school_id !== schoolId) fail(`/study/${set.id}`, "Class not found in your school.");
  await notifyClass(classId, {
    category: "learning",
    title: `Study cards updated: ${set.title}`,
    body: `${user.name} updated the cards in ${set.title}. Review the set before your next session.`,
    link: `/study/${set.id}`,
  }, user.id);
  await logAudit(user.id, schoolId, "study.cards.notify", set.id, { classId });
  revalidatePath(`/study/${set.id}`);
  saved(`/study/${set.id}`, "notified");
}

export async function reviewStudyCardAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review card authoring.");
  const setId = clean(formData.get("set_id"), 80);
  const cardId = clean(formData.get("card_id"), 80);
  const set = await getViewableStudySet(user, setId);
  if (!set) fail("/study", "Study set not found or not accessible.");
  const card = await one<{ id: string; front: string; back: string }>("SELECT id, front, back FROM cards WHERE id = ? AND set_id = ?", cardId, set.id);
  if (!card) fail(`/study/${set.id}`, "Card not found in this set.");
  const decision = ["approved", "needs_work"].includes(String(formData.get("decision"))) ? String(formData.get("decision")) : "approved";
  const note = clean(formData.get("review_note"), 1000);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = ? AND school_id = ? AND (meta::jsonb ->> 'card_id') = ? LIMIT 1",
    STUDY_TOOL_APPS.cardReview, schoolId, card.id
  );
  const meta = { card_id: card.id, set_id: set.id, decision, note, reviewed_by: user.id, reviewed_at: now() };
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?",
      params: [decision, note || null, decision, JSON.stringify(meta), stamp, existing.id],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("crv_"), schoolId, STUDY_TOOL_APPS.cardReview, user.id, card.front.slice(0, 160), decision, note || null, decision, "private", JSON.stringify(meta), stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.card.review", set.id, JSON.stringify({ cardId: card.id, decision }), stamp],
  });
  await batch(statements);
  if (set.owner_id !== user.id) {
    await notify([set.owner_id], {
      category: "learning",
      title: `Card review: ${decision === "approved" ? "approved" : "needs work"}`,
      body: `${user.name} reviewed “${card.front.slice(0, 80)}” in ${set.title}.${note ? ` Note: ${note}` : ""}`,
      link: `/study/${set.id}`,
    });
  }
  revalidatePath(`/study/${set.id}`);
  saved(`/study/${set.id}`, "reviewed");
}

/* ------------------------------ Repetition plans ------------------------------ */

export async function createRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const title = clean(formData.get("plan_title"), 160);
  if (!title) fail(TOOLKIT, "Add a repetition plan title.");
  const setId = clean(formData.get("plan_set_id"), 80);
  let setTitle: string | null = null;
  if (setId) {
    const set = await getViewableStudySet(user, setId);
    if (!set) fail(TOOLKIT, "Study set not found or not accessible.");
    setTitle = set.title;
  }
  const strategy = ["gentle", "balanced", "intense"].includes(String(formData.get("plan_strategy"))) ? String(formData.get("plan_strategy")) : "balanced";
  const limit = intIn(formData.get("plan_limit"), 5, 200, 40);
  const note = clean(formData.get("plan_note"), 1000);
  const visibility = ["private", "class", "school"].includes(String(formData.get("plan_visibility"))) ? String(formData.get("plan_visibility")) : "private";
  const meta: ToolMeta = {
    set_id: setId || null,
    set_title: setTitle,
    strategy,
    daily_limit: limit,
    start_date: clean(formData.get("plan_start"), 20) || today(),
    note,
    shared_with: [],
    shared_classes: [],
    pinned: false,
    archived: false,
    review_status: null,
  };
  const id = uid("rep_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, STUDY_TOOL_APPS.repetitionPlan, user.id, title, `${strategyLabel(strategy)} · ${limit} cards/day`, note || null, "active", visibility, JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.repetition.create", id, JSON.stringify({ strategy, limit, setId }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function updateRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.repetitionPlan, clean(formData.get("plan_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const strategy = ["gentle", "balanced", "intense"].includes(String(formData.get("plan_strategy"))) ? String(formData.get("plan_strategy")) : meta.strategy;
  const limit = intIn(formData.get("plan_limit"), 5, 200, Number(meta.daily_limit) || 40);
  const note = clean(formData.get("plan_note"), 1000);
  const next: ToolMeta = { ...meta, strategy, daily_limit: limit, note };
  await batch([
    { sql: "UPDATE records SET subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [`${strategyLabel(strategy)} · ${limit} cards/day`, note || null, JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.repetition.update", row.id, JSON.stringify({ strategy, limit }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function shareRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.repetitionPlan, clean(formData.get("plan_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const classId = clean(formData.get("share_class"), 80);
  const staffId = clean(formData.get("share_teacher"), 80);
  if (!classId && !staffId) fail(TOOLKIT, "Choose a class or a colleague to share with.");
  const sharedClasses = new Set(meta.shared_classes || []);
  const sharedWith = new Set(meta.shared_with || []);
  let label = "";
  if (classId) {
    if (!(await canAccessClass(user, classId))) fail(TOOLKIT, "You cannot share with that class.");
    sharedClasses.add(classId);
    const cls = await one<{ name: string }>("SELECT name FROM classes WHERE id = ? AND school_id = ?", classId, schoolId);
    label = cls?.name || "class";
  }
  if (staffId) {
    const staff = await staffTarget(user, staffId);
    if (staff) {
      sharedWith.add(staff.id);
      label = label ? `${label} and ${staff.name}` : staff.name;
    }
  }
  const next = { ...meta, shared_with: [...sharedWith], shared_classes: [...sharedClasses] };
  await batch([
    { sql: "UPDATE records SET visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [classId ? "class" : row.visibility, JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.repetition.share", row.id, JSON.stringify({ classId: classId || null, staffId: staffId || null }), now()],
    },
  ]);
  if (classId) {
    await notifyClass(classId, {
      category: "learning",
      title: `Study plan shared: ${row.title}`,
      body: `${user.name} shared a spaced repetition plan.`,
      link: TOOLKIT,
    }, user.id);
  }
  if (staffId) {
    await notify([staffId], {
      category: "learning",
      title: `Study plan shared: ${row.title}`,
      body: `${user.name} shared a spaced repetition plan with you.`,
      link: TOOLKIT,
    });
  }
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?shared=${encodeURIComponent(label || "shared")}`);
}

export async function notifyRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.repetitionPlan, clean(formData.get("plan_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  let recipients = [...(meta.shared_with || [])];
  for (const classId of meta.shared_classes || []) {
    const rows = await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?`,
      classId, schoolId
    );
    recipients = recipients.concat(rows.map((r) => r.id));
  }
  recipients = [...new Set(recipients)].filter((id) => id !== user.id);
  if (!recipients.length) fail(TOOLKIT, "Share the plan with a class or colleague before notifying.");
  await notify(recipients, {
    category: "learning",
    title: `Study plan reminder: ${row.title}`,
    body: `${strategyLabel(meta.strategy)} plan with ${meta.daily_limit || 40} cards a day.`,
    link: TOOLKIT,
  });
  await logAudit(user.id, schoolId, "study.repetition.notify", row.id, { recipients: recipients.length });
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?notified=${recipients.length}`);
}

export async function organizeRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.repetitionPlan, clean(formData.get("plan_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("plan_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.repetition.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function reviewRepetitionPlanAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a study plan.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.repetitionPlan, clean(formData.get("plan_id"), 80));
  const decision = String(formData.get("plan_review")) === "needs_work" ? "needs_work" : "approved";
  const note = clean(formData.get("plan_review_note"), 1000);
  const meta: ToolMeta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision === "approved" ? "active" : "needs_work", JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.repetition.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  if (row.owner_id !== user.id) {
    await notify([row.owner_id], {
      category: "learning",
      title: `Study plan ${decision === "approved" ? "approved" : "needs work"}`,
      body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
      link: TOOLKIT,
    });
  }
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

/* ------------------------------ Question formats ------------------------------ */

export async function createQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can create question formats.");
  const name = clean(formData.get("format_name"), 120);
  if (!name) fail(TOOLKIT, "Add a format name.");
  const kind = ["mcq", "tf", "short", "matching", "cloze"].includes(String(formData.get("format_kind"))) ? String(formData.get("format_kind")) : "mcq";
  const meta: ToolMeta = {
    kind,
    instructions: clean(formData.get("format_instructions"), 1500),
    example: clean(formData.get("format_example"), 1500),
    default_points: intIn(formData.get("format_points"), 1, 100, 1),
    shared_with: [],
    shared_classes: [],
    pinned: false,
    archived: false,
    review_status: null,
  };
  const id = uid("fmt_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, STUDY_TOOL_APPS.questionFormat, user.id, name, questionFormatLabel(kind), meta.instructions || null, "active", "private", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.format.create", id, JSON.stringify({ kind }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function updateQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.questionFormat, clean(formData.get("format_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const name = clean(formData.get("format_name"), 120) || row.title;
  const kind = ["mcq", "tf", "short", "matching", "cloze"].includes(String(formData.get("format_kind"))) ? String(formData.get("format_kind")) : meta.kind;
  const next: ToolMeta = {
    ...meta,
    kind,
    instructions: clean(formData.get("format_instructions"), 1500),
    example: clean(formData.get("format_example"), 1500),
    default_points: intIn(formData.get("format_points"), 1, 100, Number(meta.default_points) || 1),
  };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [name, questionFormatLabel(kind), next.instructions || null, JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.format.update", row.id, JSON.stringify({ kind }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function shareQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.questionFormat, clean(formData.get("format_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const staffId = clean(formData.get("share_teacher"), 80);
  if (!staffId) fail(TOOLKIT, "Choose a colleague to share this format with.");
  const staff = await staffTarget(user, staffId);
  if (!staff) fail(TOOLKIT, "Choose a colleague to share this format with.");
  const sharedWith = [...new Set([...(meta.shared_with || []), staff.id])];
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, shared_with: sharedWith }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.format.share", row.id, JSON.stringify({ staffId: staff.id }), now()],
    },
  ]);
  await notify([staff.id], {
    category: "learning",
    title: `Question format shared: ${row.title}`,
    body: `${user.name} shared a ${questionFormatLabel(meta.kind).toLowerCase()} authoring format.`,
    link: TOOLKIT,
  });
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?shared=${encodeURIComponent(staff.name)}`);
}

export async function notifyQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.questionFormat, clean(formData.get("format_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const recipients = (meta.shared_with || []).filter((id) => id !== user.id);
  if (!recipients.length) fail(TOOLKIT, "Share the format with a colleague before notifying.");
  await notify(recipients, {
    category: "learning",
    title: `Question format reminder: ${row.title}`,
    body: `${questionFormatLabel(meta.kind)} · ${Number(meta.default_points) || 1} point default.`,
    link: TOOLKIT,
  });
  await logAudit(user.id, schoolId, "study.format.notify", row.id, { recipients: recipients.length });
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?notified=${recipients.length}`);
}

export async function organizeQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.questionFormat, clean(formData.get("format_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("format_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.format.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function reviewQuestionFormatAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a question format.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.questionFormat, clean(formData.get("format_id"), 80));
  const decision = String(formData.get("format_review")) === "needs_work" ? "needs_work" : "approved";
  const note = clean(formData.get("format_review_note"), 1000);
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision === "approved" ? "active" : "needs_work", JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.format.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  if (row.owner_id !== user.id) {
    await notify([row.owner_id], {
      category: "learning",
      title: `Question format ${decision === "approved" ? "approved" : "needs work"}`,
      body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
      link: TOOLKIT,
    });
  }
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

/* ------------------------------- Generated quizzes ------------------------------- */

export async function updateGenerationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.generation, clean(formData.get("generation_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const title = clean(formData.get("generation_title"), 180) || row.title;
  const note = clean(formData.get("generation_note"), 1000);
  const timeLimit = intIn(formData.get("generation_minutes"), 0, 600, 0);
  const quizId = meta.quiz_id ? String(meta.quiz_id) : "";
  const statements: Array<{ sql: string; params: unknown[] }> = [
    { sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [title, note || null, JSON.stringify({ ...meta, note }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.generation.update", row.id, JSON.stringify({ title, timeLimit }), now()],
    },
  ];
  if (quizId) {
    statements.push({ sql: "UPDATE quizzes SET title = ?, time_limit_min = ? WHERE id = ? AND school_id = ?", params: [title, timeLimit || null, quizId, schoolId] });
  }
  await batch(statements);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function organizeGenerationAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.generation, clean(formData.get("generation_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("generation_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.generation.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

export async function shareGenerationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.generation, clean(formData.get("generation_id"), 80));
  assertOwner(user, row);
  const classId = clean(formData.get("share_class"), 80);
  if (!classId) fail(TOOLKIT, "Choose a class for the generated quiz.");
  if (!(await canAccessClass(user, classId))) fail(TOOLKIT, "You cannot share with that class.");
  const cls = await one<{ id: string; name: string }>("SELECT id, name FROM classes WHERE id = ? AND school_id = ?", classId, schoolId);
  if (!cls) fail(TOOLKIT, "Class not found in your school.");
  const meta = toolMeta(row.meta);
  const quizId = meta.quiz_id ? String(meta.quiz_id) : "";
  const statements: Array<{ sql: string; params: unknown[] }> = [
    { sql: "UPDATE records SET visibility = 'class', meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, class_id: classId }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.generation.share", row.id, JSON.stringify({ classId }), now()],
    },
  ];
  if (quizId) statements.push({ sql: "UPDATE quizzes SET class_id = ? WHERE id = ? AND school_id = ?", params: [classId, quizId, schoolId] });
  await batch(statements);
  await notifyClass(classId, {
    category: "assessments",
    title: `Quiz shared: ${row.title}`,
    body: `${user.name} assigned a quiz generated from a study set.`,
    link: `/assess/${quizId}`,
  }, user.id);
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?shared=${encodeURIComponent(cls.name)}`);
}

export async function notifyGenerationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.generation, clean(formData.get("generation_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const classId = String(meta.class_id || "");
  if (!classId) fail(TOOLKIT, "Share the generation with a class before notifying.");
  if (!(await canAccessClass(user, classId))) fail(TOOLKIT, "You cannot notify that class.");
  await notifyClass(classId, {
    category: "assessments",
    title: `Quiz reminder: ${row.title}`,
    body: `Open the quiz from your Assess list.`,
    link: meta.quiz_id ? `/assess/${meta.quiz_id}` : TOOLKIT,
  }, user.id);
  await logAudit(user.id, schoolId, "study.generation.notify", row.id, { classId });
  revalidatePath(TOOLKIT);
  redirect(`${TOOLKIT}?notified=1`);
}

export async function reviewGenerationAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a generated quiz.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.generation, clean(formData.get("generation_id"), 80));
  const decision = String(formData.get("generation_review")) === "needs_work" ? "needs_work" : "approved";
  const note = clean(formData.get("generation_review_note"), 1000);
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  const quizId = meta.quiz_id ? String(meta.quiz_id) : "";
  const statements: Array<{ sql: string; params: unknown[] }> = [
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision, JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.generation.review", row.id, JSON.stringify({ decision }), now()],
    },
  ];
  if (quizId) {
    statements.push({ sql: "UPDATE quizzes SET status = ? WHERE id = ? AND school_id = ?", params: [decision === "approved" ? "published" : "draft", quizId, schoolId] });
  }
  await batch(statements);
  if (row.owner_id !== user.id) {
    await notify([row.owner_id], {
      category: "assessments",
      title: `Generated quiz ${decision === "approved" ? "approved" : "needs work"}`,
      body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
      link: TOOLKIT,
    });
  }
  revalidatePath(TOOLKIT);
  saved(TOOLKIT);
}

/* ---------------------------------- Sessions ---------------------------------- */

export async function organizeStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("session_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null }>(
    "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/sessions", "Study session not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) fail("/study/sessions", "Only the session owner can organize it.");
  const flag = flagFrom(formData.get("session_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.session.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath("/study/sessions");
  saved("/study/sessions");
}

export async function shareStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("session_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/sessions", "Study session not found in your school.");
  if (row.owner_id !== user.id) fail("/study/sessions", "Only the session owner can share it.");
  const meta = toolMeta(row.meta);
  const classId = clean(formData.get("share_class"), 80);
  const staffId = clean(formData.get("share_teacher"), 80);
  if (!classId && !staffId) fail("/study/sessions", "Choose a class or a colleague to share with.");
  const sharedClasses = new Set(meta.shared_classes || []);
  const sharedWith = new Set(meta.shared_with || []);
  let label = "";
  if (classId) {
    if (!(await canAccessClass(user, classId))) fail("/study/sessions", "You cannot share with that class.");
    sharedClasses.add(classId);
    const cls = await one<{ name: string }>("SELECT name FROM classes WHERE id = ? AND school_id = ?", classId, schoolId);
    label = cls?.name || "Class";
  }
  if (staffId) {
    const staff = await staffTarget(user, staffId);
    if (staff) {
      sharedWith.add(staff.id);
      label = label ? `${label} and ${staff.name}` : staff.name;
    }
  }
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, shared_with: [...sharedWith], shared_classes: [...sharedClasses] }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.session.share", row.id, JSON.stringify({ classId: classId || null, staffId: staffId || null }), now()],
    },
  ]);
  if (staffId) {
    await notify([staffId], { category: "learning", title: `Study session shared: ${row.title}`, body: `${user.name} shared a planned study session.`, link: "/study/sessions" });
  }
  if (classId) {
    await notifyClass(classId, { category: "learning", title: `Study session: ${row.title}`, body: `${user.name} shared a study plan with the class.`, link: "/study/sessions" }, user.id);
  }
  revalidatePath("/study/sessions");
  redirect(`/study/sessions?shared=${encodeURIComponent(label || "shared")}`);
}

export async function notifyStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("session_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/sessions", "Study session not found in your school.");
  if (row.owner_id !== user.id) fail("/study/sessions", "Only the session owner can send a reminder.");
  const meta = toolMeta(row.meta);
  let recipients: string[] = [...(meta.shared_with || [])];
  for (const classId of meta.shared_classes || []) {
    const rows = await all<{ id: string }>(
      `SELECT e.user_id AS id FROM enrollments e JOIN users u ON u.id = e.user_id
       WHERE e.class_id = ? AND e.status = 'enrolled' AND u.status = 'active' AND u.school_id = ?`,
      classId, schoolId
    );
    recipients = recipients.concat(rows.map((r) => r.id));
  }
  recipients = [...new Set(recipients)].filter((id) => id !== user.id);
  if (!recipients.length) fail("/study/sessions", "Share the session before sending a reminder.");
  await notify(recipients, { category: "learning", title: `Study reminder: ${row.title}`, body: "A planned study session is ready.", link: "/study/sessions" });
  await logAudit(user.id, schoolId, "study.session.notify", row.id, { recipients: recipients.length });
  revalidatePath("/study/sessions");
  redirect(`/study/sessions?notified=${recipients.length}`);
}

export async function reviewStudySessionAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a study session.");
  const id = clean(formData.get("session_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string; status: string }>(
    "SELECT id, owner_id, meta, title, status FROM records WHERE id = ? AND app = 'study_session' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/sessions", "Study session not found in your school.");
  if (row.owner_id === user.id) fail("/study/sessions", "Another staff member must review your session.");
  if (!(await canAccessStudent(user, row.owner_id)) && !isSchoolAdmin(user)) fail("/study/sessions", "That learner is not in your classes.");
  const note = clean(formData.get("session_review_note"), 1000);
  const decision = String(formData.get("session_review")) === "needs_work" ? "needs_work" : "approved";
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.session.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  await notify([row.owner_id], {
    category: "learning",
    title: `Study session ${decision === "approved" ? "reviewed" : "needs work"}`,
    body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
    link: "/study/sessions",
  });
  revalidatePath("/study/sessions");
  saved("/study/sessions");
}

/* -------------------------------- Mistake notes -------------------------------- */

export async function saveMistakeNoteAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (user.role === "parent") throw new Error("Parents can read the mistake queue but cannot write notes.");
  const setId = clean(formData.get("set_id"), 80);
  const cardId = clean(formData.get("card_id"), 80);
  const set = await getViewableStudySet(user, setId);
  if (!set) fail("/study/mistakes", "Study set not found or not accessible.");
  const card = await one<{ id: string; front: string }>("SELECT id, front FROM cards WHERE id = ? AND set_id = ?", cardId, set.id);
  if (!card) fail("/study/mistakes", "Card not found in this set.");
  const noteId = clean(formData.get("note_id"), 80);
  const note = clean(formData.get("mistake_note"), 1000);
  const tags = tagsValue(formData.get("mistake_tags"));
  const existing = noteId
    ? await one<{ id: string; owner_id: string; meta: string | null }>("SELECT id, owner_id, meta FROM records WHERE id = ? AND app = ? AND school_id = ?", noteId, STUDY_TOOL_APPS.mistakeNote, schoolId)
    : await one<{ id: string; owner_id: string; meta: string | null }>(
      "SELECT id, owner_id, meta FROM records WHERE app = ? AND school_id = ? AND owner_id = ? AND (meta::jsonb ->> 'card_id') = ? LIMIT 1",
      STUDY_TOOL_APPS.mistakeNote, schoolId, user.id, card.id
    );
  if (existing && existing.owner_id !== user.id && !isSchoolAdmin(user)) fail("/study/mistakes", "Only the note owner can edit this note.");
  const meta: ToolMeta = { ...toolMeta(existing?.meta), card_id: card.id, set_id: set.id, note, tags, review_status: "open" };
  const stamp = now();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({ sql: "UPDATE records SET body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [note || null, JSON.stringify(meta), stamp, existing.id] });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("mnote_"), schoolId, STUDY_TOOL_APPS.mistakeNote, user.id, card.front.slice(0, 160), set.title, note || null, "open", "private", JSON.stringify(meta), stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "study.mistake.note", set.id, JSON.stringify({ cardId: card.id, tags }), stamp],
  });
  await batch(statements);
  revalidatePath("/study/mistakes");
  saved("/study/mistakes");
}

export async function organizeMistakeNoteAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.mistakeNote, clean(formData.get("note_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("note_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.mistake.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath("/study/mistakes");
  saved("/study/mistakes");
}

export async function shareMistakeNoteAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.mistakeNote, clean(formData.get("note_id"), 80));
  if (row.owner_id !== user.id) fail("/study/mistakes", "Only the learner can share this note.");
  if (user.role !== "student") fail("/study/mistakes", "Only student notes can be shared with a teacher.");
  const staffId = clean(formData.get("share_teacher"), 80);
  const staff = await staffTarget(user, staffId);
  if (!staff) fail("/study/mistakes", "Choose a teacher to share with.");
  if (!(await staffTeachesStudent(staff.id, user.id))) fail("/study/mistakes", "That teacher does not teach one of your classes.");
  const meta = { ...toolMeta(row.meta), shared_with: [...new Set([...(toolMeta(row.meta).shared_with || []), staff.id])] };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.mistake.share", row.id, JSON.stringify({ staffId: staff.id }), now()],
    },
  ]);
  await notify([staff.id], {
    category: "learning",
    title: `Mistake note shared: ${row.title}`,
    body: `${user.name} shared a mistake-review note${toolMeta(row.meta).note ? `: ${String(toolMeta(row.meta).note).slice(0, 120)}` : "."}`,
    link: "/study/mistakes",
  });
  revalidatePath("/study/mistakes");
  redirect(`/study/mistakes?shared=${encodeURIComponent(staff.name)}`);
}

export async function notifyMistakeNoteAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.mistakeNote, clean(formData.get("note_id"), 80));
  if (row.owner_id !== user.id) fail("/study/mistakes", "Only the note owner can send a reminder.");
  const recipients = (toolMeta(row.meta).shared_with || []).filter((id) => id !== user.id);
  if (!recipients.length) fail("/study/mistakes", "Share the note with a teacher before notifying.");
  await notify(recipients, {
    category: "learning",
    title: `Mistake review reminder: ${row.title}`,
    body: `A learner asked for help with this card.`,
    link: "/study/mistakes",
  });
  await logAudit(user.id, schoolId, "study.mistake.notify", row.id, { recipients: recipients.length });
  revalidatePath("/study/mistakes");
  redirect(`/study/mistakes?notified=${recipients.length}`);
}

export async function reviewMistakeNoteAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a mistake note.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.mistakeNote, clean(formData.get("note_id"), 80));
  if (row.owner_id === user.id) fail("/study/mistakes", "Another staff member must review this note.");
  if (!(await canAccessStudent(user, row.owner_id)) && !isSchoolAdmin(user)) fail("/study/mistakes", "That learner is not in your classes.");
  const feedback = clean(formData.get("mistake_feedback"), 1000);
  const decision = String(formData.get("mistake_review")) === "needs_work" ? "needs_work" : "reviewed";
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision, JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.mistake.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  await notify([row.owner_id], {
    category: "learning",
    title: `Mistake note reviewed: ${row.title}`,
    body: `${user.name} added feedback.${feedback ? ` ${feedback}` : ""}`,
    link: "/study/mistakes",
  });
  revalidatePath("/study/mistakes");
  saved("/study/mistakes");
}

/* ------------------------------ Library shelves ------------------------------ */

export async function createLibraryShelfAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can publish a shared shelf.");
  const title = clean(formData.get("shelf_title"), 160);
  if (!title) fail("/study/library", "Add a shelf title.");
  const meta: ToolMeta = {
    subject: clean(formData.get("shelf_subject"), 80) || null,
    note: clean(formData.get("shelf_note"), 1200),
    set_ids: [],
    pinned: false,
    archived: false,
    review_status: null,
  };
  const id = uid("shelf_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, STUDY_TOOL_APPS.libraryShelf, user.id, title, meta.subject || "Shared shelf", meta.note || null, "draft", "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.shelf.create", id, JSON.stringify({ subject: meta.subject }), now()],
    },
  ]);
  revalidatePath("/study/library");
  saved("/study/library");
}

export async function updateLibraryShelfAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.libraryShelf, clean(formData.get("shelf_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const title = clean(formData.get("shelf_title"), 160) || row.title;
  const subject = clean(formData.get("shelf_subject"), 80) || null;
  const note = clean(formData.get("shelf_note"), 1200);
  const next: ToolMeta = { ...meta, subject, note };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [title, subject || "Shared shelf", note || null, JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.shelf.update", row.id, JSON.stringify({ title, subject }), now()],
    },
  ]);
  revalidatePath("/study/library");
  saved("/study/library");
}

export async function organizeLibraryShelfAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.libraryShelf, clean(formData.get("shelf_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("shelf_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.shelf.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath("/study/library");
  saved("/study/library");
}

export async function submitLibraryShelfAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.libraryShelf, clean(formData.get("shelf_id"), 80));
  assertOwner(user, row);
  const setId = clean(formData.get("shelf_set"), 80);
  const set = setId ? await getViewableStudySet(user, setId) : null;
  if (setId && !set) fail("/study/library", "That study set is not available.");
  const meta = toolMeta(row.meta);
  const setIds = set ? [...new Set([...(meta.set_ids || []), set.id])] : meta.set_ids || [];
  await batch([
    { sql: "UPDATE records SET status = 'pending_review', meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, set_ids: setIds }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.shelf.submit", row.id, JSON.stringify({ setIds }), now()],
    },
  ]);
  revalidatePath("/study/library");
  saved("/study/library");
}

export async function reviewLibraryShelfAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isSchoolAdmin(user)) throw new Error("Only a school administrator can publish a shared shelf.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.libraryShelf, clean(formData.get("shelf_id"), 80));
  const decision = String(formData.get("shelf_review")) === "rejected" ? "rejected" : "published";
  const note = clean(formData.get("shelf_review_note"), 1000);
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision, JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.shelf.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  if (row.owner_id !== user.id) {
    await notify([row.owner_id], {
      category: "library",
      title: `Shared shelf ${decision}`,
      body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
      link: "/study/library",
    });
  }
  revalidatePath("/study/library");
  saved("/study/library");
}

/* --------------------------------- Study goals --------------------------------- */

export async function organizeStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("goal_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null }>(
    "SELECT id, owner_id, meta FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/goals", "Study goal not found in your school.");
  if (row.owner_id !== user.id && !isSchoolAdmin(user)) fail("/study/goals", "Only the learner can organize this goal.");
  const flag = flagFrom(formData.get("goal_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.goal.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath("/study/goals");
  saved("/study/goals");
}

export async function shareStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("goal_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/goals", "Study goal not found in your school.");
  if (row.owner_id !== user.id) fail("/study/goals", "Only the learner can share this goal.");
  if (user.role !== "student") fail("/study/goals", "Only student goals can be shared.");
  const staffId = clean(formData.get("share_teacher"), 80);
  const staff = await staffTarget(user, staffId);
  if (!staff) fail("/study/goals", "Choose a teacher to share with.");
  if (!(await staffTeachesStudent(staff.id, user.id))) fail("/study/goals", "That teacher does not teach one of your classes.");
  const meta = toolMeta(row.meta);
  await batch([
    {
      sql: "UPDATE records SET visibility = 'school', meta = ?, updated_at = ? WHERE id = ?",
      params: [JSON.stringify({ ...meta, shared_with: [...new Set([...(meta.shared_with || []), staff.id])] }), now(), row.id],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.goal.share", row.id, JSON.stringify({ staffId: staff.id }), now()],
    },
  ]);
  await notify([staff.id], {
    category: "learning",
    title: `Study goal shared: ${row.title}`,
    body: `${user.name} shared a study goal for support.`,
    link: "/study/goals",
  });
  revalidatePath("/study/goals");
  redirect(`/study/goals?shared=${encodeURIComponent(staff.name)}`);
}

export async function notifyStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("goal_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/goals", "Study goal not found in your school.");
  if (row.owner_id !== user.id) fail("/study/goals", "Only the learner can send this update.");
  const recipients = (toolMeta(row.meta).shared_with || []).filter((id) => id !== user.id);
  if (!recipients.length) fail("/study/goals", "Share the goal with a teacher before notifying.");
  await notify(recipients, {
    category: "learning",
    title: `Study goal update: ${row.title}`,
    body: `The learner updated progress on a shared goal.`,
    link: "/study/goals",
  });
  await logAudit(user.id, schoolId, "study.goal.notify", row.id, { recipients: recipients.length });
  revalidatePath("/study/goals");
  redirect(`/study/goals?notified=${recipients.length}`);
}

export async function reviewStudyGoalAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review a study goal.");
  const id = clean(formData.get("goal_id"), 80);
  const row = await one<{ id: string; owner_id: string; meta: string | null; title: string }>(
    "SELECT id, owner_id, meta, title FROM records WHERE id = ? AND app = 'study_goal' AND school_id = ?", id, schoolId
  );
  if (!row) fail("/study/goals", "Study goal not found in your school.");
  if (row.owner_id === user.id) fail("/study/goals", "Another staff member must review this goal.");
  if (!(await canAccessStudent(user, row.owner_id)) && !isSchoolAdmin(user)) fail("/study/goals", "That learner is not in your classes.");
  const meta = toolMeta(row.meta);
  if (!(meta.shared_with || []).includes(user.id) && !isSchoolAdmin(user)) fail("/study/goals", "The learner has not shared this goal with you.");
  const note = clean(formData.get("goal_review_note"), 1000);
  const decision = String(formData.get("goal_review")) === "needs_work" ? "needs_work" : "approved";
  const next = { ...meta, review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.goal.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  await notify([row.owner_id], {
    category: "learning",
    title: `Study goal feedback: ${row.title}`,
    body: `${user.name} reviewed the goal.${note ? ` ${note}` : ""}`,
    link: "/study/goals",
  });
  revalidatePath("/study/goals");
  saved("/study/goals");
}

/* -------------------------------- Analytics views -------------------------------- */

export async function createAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (user.role === "parent") throw new Error("Parents use the child analytics view; saved views belong to staff and students.");
  const name = clean(formData.get("view_name"), 120);
  if (!name) fail("/study/analytics", "Add a name for the saved view.");
  const scopeRequested = String(formData.get("view_scope") || "self");
  const scope = ["self", "class", "school"].includes(scopeRequested) ? scopeRequested : "self";
  if (scope === "school" && !isSchoolAdmin(user)) fail("/study/analytics", "Only school administrators can save a school-wide view.");
  if (scope === "class" && !isStaff(user)) fail("/study/analytics", "Only staff can save a class view.");
  const classId = clean(formData.get("view_class"), 80);
  if (scope === "class") {
    if (!classId) fail("/study/analytics", "Choose a class for the class view.");
    if (!(await canAccessClass(user, classId))) fail("/study/analytics", "You cannot use that class.");
  }
  const metric = ["reviews", "accuracy", "streak", "due"].includes(String(formData.get("view_metric"))) ? String(formData.get("view_metric")) : "reviews";
  const meta: ToolMeta = {
    scope,
    metric,
    range_days: intIn(formData.get("view_range"), 7, 120, 14),
    class_id: scope === "class" ? classId : null,
    note: clean(formData.get("view_note"), 1000),
    shared_with: [],
    pinned: false,
    archived: false,
    review_status: null,
  };
  const id = uid("view_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, STUDY_TOOL_APPS.analyticsView, user.id, name, `${scope} · ${metric}`, meta.note || null, "active", scope === "self" ? "private" : "school", JSON.stringify(meta), now(), now()],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.analytics.create", id, JSON.stringify({ scope, metric }), now()],
    },
  ]);
  revalidatePath("/study/analytics");
  saved("/study/analytics");
}

export async function updateAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.analyticsView, clean(formData.get("view_id"), 80));
  assertOwner(user, row);
  const meta = toolMeta(row.meta);
  const name = clean(formData.get("view_name"), 120) || row.title;
  const metric = ["reviews", "accuracy", "streak", "due"].includes(String(formData.get("view_metric"))) ? String(formData.get("view_metric")) : meta.metric;
  const next = { ...meta, metric, range_days: intIn(formData.get("view_range"), 7, 120, Number(meta.range_days) || 14), note: clean(formData.get("view_note"), 1000) };
  await batch([
    { sql: "UPDATE records SET title = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [name, next.note || null, JSON.stringify(next), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.analytics.update", row.id, JSON.stringify({ metric }), now()],
    },
  ]);
  revalidatePath("/study/analytics");
  saved("/study/analytics");
}

export async function organizeAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const row = await toolRecord(user, STUDY_TOOL_APPS.analyticsView, clean(formData.get("view_id"), 80));
  assertOwner(user, row);
  const flag = flagFrom(formData.get("view_flag"));
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(withFlag(toolMeta(row.meta), flag)), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), requireSchool(user), user.id, "study.analytics.organize", row.id, JSON.stringify({ flag }), now()],
    },
  ]);
  revalidatePath("/study/analytics");
  saved("/study/analytics");
}

export async function shareAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.analyticsView, clean(formData.get("view_id"), 80));
  assertOwner(user, row);
  const staffId = clean(formData.get("share_teacher"), 80);
  const staff = await staffTarget(user, staffId);
  if (!staff) fail("/study/analytics", "Choose a colleague to share this view with.");
  const meta = toolMeta(row.meta);
  await batch([
    { sql: "UPDATE records SET visibility = 'school', meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify({ ...meta, shared_with: [...new Set([...(meta.shared_with || []), staff.id])] }), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.analytics.share", row.id, JSON.stringify({ staffId: staff.id }), now()],
    },
  ]);
  await notify([staff.id], {
    category: "analytics",
    title: `Study analytics view shared: ${row.title}`,
    body: `${user.name} shared a saved analytics view.`,
    link: "/study/analytics",
  });
  revalidatePath("/study/analytics");
  redirect(`/study/analytics?shared=${encodeURIComponent(staff.name)}`);
}

export async function notifyAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const row = await toolRecord(user, STUDY_TOOL_APPS.analyticsView, clean(formData.get("view_id"), 80));
  assertOwner(user, row);
  const recipients = (toolMeta(row.meta).shared_with || []).filter((id) => id !== user.id);
  if (!recipients.length) fail("/study/analytics", "Share the view with a colleague before notifying.");
  await notify(recipients, {
    category: "analytics",
    title: `Study analytics update: ${row.title}`,
    body: `A shared analytics view is ready to review.`,
    link: "/study/analytics",
  });
  await logAudit(user.id, schoolId, "study.analytics.notify", row.id, { recipients: recipients.length });
  revalidatePath("/study/analytics");
  redirect(`/study/analytics?notified=${recipients.length}`);
}

export async function reviewAnalyticsViewAction(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!isStaff(user)) throw new Error("Only teaching staff can review an analytics view.");
  const row = await toolRecord(user, STUDY_TOOL_APPS.analyticsView, clean(formData.get("view_id"), 80));
  if (row.owner_id === user.id) fail("/study/analytics", "Another staff member must review this view.");
  const note = clean(formData.get("view_review_note"), 1000);
  const decision = String(formData.get("view_review")) === "needs_work" ? "needs_work" : "approved";
  const meta = { ...toolMeta(row.meta), review_status: decision, feedback: note, reviewed_by: user.id, reviewed_at: now() };
  await batch([
    { sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [decision === "approved" ? "active" : "needs_work", JSON.stringify(meta), now(), row.id] },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "study.analytics.review", row.id, JSON.stringify({ decision }), now()],
    },
  ]);
  await notify([row.owner_id], {
    category: "analytics",
    title: `Analytics view ${decision === "approved" ? "approved" : "needs work"}`,
    body: `${user.name} reviewed “${row.title}”.${note ? ` Note: ${note}` : ""}`,
    link: "/study/analytics",
  });
  revalidatePath("/study/analytics");
  saved("/study/analytics");
}
