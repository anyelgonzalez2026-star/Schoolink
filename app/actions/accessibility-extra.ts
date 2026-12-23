"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { batch, now, one, run, uid } from "@/lib/db";
import {
  canAccessClass,
  canAccessStudent,
  isSchoolAdmin,
  logAudit,
  requireUser,
  type SessionUser,
} from "@/lib/auth";
import { notify } from "@/lib/notify";
import {
  ACCESSIBILITY_LANGUAGES,
  ACCOMMODATION_TYPES,
  accommodationType,
  languageByCode,
  parseJsonObject,
  type FocusSetting,
  type LanguagePreference,
  type ReadingPlan,
} from "@/lib/accessibility";

const MANAGE_ROLES = ["teacher", "assistant", "substitute", "counselor", "admin", "principal"] as const;
const ACCOMMODATION_STATUSES = ["active", "planned", "ended"] as const;

function clean(value: unknown, max = 2000): string {
  return String(value ?? "").trim().slice(0, max);
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function booleanValue(value: unknown): boolean {
  return value === "on" || value === "true" || value === "1";
}

function dateValue(value: unknown): string {
  const raw = clean(value, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}

function localeValue(value: unknown, fallback = "en"): string {
  const code = clean(value, 8);
  return ACCESSIBILITY_LANGUAGES.some((language) => language.code === code) ? code : fallback;
}

function requireSchool(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not change school accessibility records.");
  return user.school_id;
}

async function canManageStudent(user: SessionUser, studentId: string): Promise<boolean> {
  if (!user.school_id || user.role === "district_admin") return false;
  if (!MANAGE_ROLES.includes(user.role as (typeof MANAGE_ROLES)[number])) return false;
  const student = await one<{ id: string; school_id: string; status: string; role: string }>(
    "SELECT id, school_id, status, role FROM users WHERE id = ?",
    studentId
  );
  if (!student || student.school_id !== user.school_id || student.role !== "student" || student.status !== "active") return false;
  if (isSchoolAdmin(user) || user.role === "counselor") return true;
  return !!await one(
    `SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE e.user_id = ? AND e.role = 'student' AND c.archived = 0
       AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
       )) LIMIT 1`,
    studentId, user.id, user.id
  );
}

async function saveOwnedRecord(
  user: SessionUser,
  app: string,
  title: string,
  subtitle: string,
  body: string,
  meta: Record<string, unknown>,
  auditAction: string
): Promise<string> {
  const schoolId = requireSchool(user);
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = ? AND owner_id = ? AND school_id = ? ORDER BY updated_at DESC LIMIT 1",
    app, user.id, schoolId
  );
  const id = existing?.id || uid(`${app}_`);
  const stamp = now();
  const payload = JSON.stringify({ ...meta, updated_at: stamp });
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, status = 'active', visibility = 'private', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [title, subtitle, body || null, payload, stamp, id, schoolId],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, app, user.id, title, subtitle, body || null, "active", "private", payload, stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, auditAction, id, JSON.stringify({ app }), stamp],
  });
  await batch(statements);
  return id;
}

/* ----------------------------- Personal profile ----------------------------- */

export async function saveAccessibilityProfile(formData: FormData) {
  const user = await requireUser();
  const locale = localeValue(formData.get("locale"), user.locale || "en");
  const textSize = Math.round(numberInRange(formData.get("text_size"), 100, 90, 140));
  const lineSpacing = numberInRange(formData.get("line_spacing"), 1.65, 1.3, 2.3);
  const notes = clean(formData.get("notes"), 1000);
  const meta = {
    text_size: textSize,
    line_spacing: lineSpacing,
    wide_font: booleanValue(formData.get("wide_font")),
    contrast: booleanValue(formData.get("contrast")),
    reduced_motion: booleanValue(formData.get("reduced_motion")),
    focus_mode: booleanValue(formData.get("focus_mode")),
    reading_ruler: booleanValue(formData.get("reading_ruler")),
    locale,
    tts_preferred: booleanValue(formData.get("tts_preferred")),
    captions_preferred: booleanValue(formData.get("captions_preferred")),
    notes,
  };
  await saveOwnedRecord(
    user,
    "accessibility_profile",
    "Accessibility profile",
    languageByCode(locale).label,
    notes,
    meta,
    "accessibility.profile.save"
  );
  await run(
    "UPDATE users SET locale = ?, text_size = ?, reduced_motion = ? WHERE id = ?",
    locale, textSize, meta.reduced_motion ? 1 : 0, user.id
  );
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=profile&saved=profile");
}

export async function saveLanguagePreference(formData: FormData) {
  const user = await requireUser();
  const locale = localeValue(formData.get("locale"), user.locale || "en");
  const readingLanguage = localeValue(formData.get("reading_language"), locale);
  const notes = clean(formData.get("notes"), 1000);
  const meta: LanguagePreference = {
    locale,
    readingLanguage,
    translationSupport: booleanValue(formData.get("translation_support")),
    captionsRequested: booleanValue(formData.get("captions_requested")),
    plainLanguage: booleanValue(formData.get("plain_language")),
    notes,
  };
  await saveOwnedRecord(
    user,
    "language_pref",
    "Language and reading preference",
    `${languageByCode(locale).label} · reading ${languageByCode(readingLanguage).label}`,
    notes,
    meta as unknown as Record<string, unknown>,
    "accessibility.language.save"
  );
  await run("UPDATE users SET locale = ? WHERE id = ?", locale, user.id);
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=language&saved=language");
}

export async function saveReadingPlan(formData: FormData) {
  const user = await requireUser();
  const format = ["text", "audio", "print", "mixed"].includes(clean(formData.get("format"), 20))
    ? clean(formData.get("format"), 20) as ReadingPlan["format"]
    : "mixed";
  const meta: ReadingPlan = {
    dailyMinutes: Math.round(numberInRange(formData.get("daily_minutes"), 20, 5, 120)),
    format,
    goal: clean(formData.get("goal"), 300) || "Read a little every school day",
    notes: clean(formData.get("notes"), 1000),
    active: booleanValue(formData.get("active")),
  };
  await saveOwnedRecord(
    user,
    "reading_plan",
    "Reading plan",
    `${meta.dailyMinutes} minutes · ${meta.format}`,
    meta.notes,
    meta as unknown as Record<string, unknown>,
    "accessibility.reading_plan.save"
  );
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=language&saved=reading");
}

export async function saveFocusSetting(formData: FormData) {
  const user = await requireUser();
  const meta: FocusSetting = {
    focusMinutes: Math.round(numberInRange(formData.get("focus_minutes"), 25, 10, 90)),
    breakMinutes: Math.round(numberInRange(formData.get("break_minutes"), 5, 1, 30)),
    quietNotifications: booleanValue(formData.get("quiet_notifications")),
    hideSidebar: booleanValue(formData.get("hide_sidebar")),
    notes: clean(formData.get("notes"), 1000),
  };
  await saveOwnedRecord(
    user,
    "focus_setting",
    "Focus settings",
    `${meta.focusMinutes} minute focus · ${meta.breakMinutes} minute break`,
    meta.notes,
    meta as unknown as Record<string, unknown>,
    "accessibility.focus.save"
  );
  revalidatePath("/accessibility");
  redirect("/accessibility?tab=focus&saved=focus");
}

/* ---------------------------- Official supports ----------------------------- */

export async function saveAccommodation(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  if (!MANAGE_ROLES.includes(user.role as (typeof MANAGE_ROLES)[number])) {
    throw new Error("Only authorized school staff can create an accommodation.");
  }
  const studentId = clean(formData.get("student_id"), 80);
  if (!studentId || !(await canManageStudent(user, studentId))) {
    throw new Error("You can only create accommodations for students you are authorized to support.");
  }
  const student = await one<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE id = ? AND school_id = ? AND role = 'student' AND status = 'active'",
    studentId, schoolId
  );
  if (!student) throw new Error("Student not found in your school.");
  const typeKey = clean(formData.get("type"), 40);
  if (!ACCOMMODATION_TYPES.some((type) => type.key === typeKey)) throw new Error("Choose a valid support type.");
  const type = accommodationType(typeKey);
  const details = clean(formData.get("details"), 2000);
  if (details.length < 3) redirect("/accessibility?tab=accommodations&error=Describe+the+support");
  const extraMinutes = type.assessment ? Math.round(numberInRange(formData.get("extra_minutes"), 0, 0, 120)) : 0;
  if (typeKey === "extended_time" && extraMinutes < 1) {
    redirect("/accessibility?tab=accommodations&error=Extended+time+needs+at+least+one+minute");
  }
  const startDate = dateValue(formData.get("start_date")) || new Date().toISOString().slice(0, 10);
  const endDate = dateValue(formData.get("end_date"));
  if (endDate && endDate < startDate) redirect("/accessibility?tab=accommodations&error=End+date+must+be+after+the+start+date");
  const status = ACCOMMODATION_STATUSES.includes(clean(formData.get("status"), 20) as (typeof ACCOMMODATION_STATUSES)[number])
    ? clean(formData.get("status"), 20)
    : "active";
  const quizId = clean(formData.get("quiz_id"), 80);
  let quiz: { id: string; title: string; class_id: string | null; school_id: string } | undefined;
  if (quizId) {
    quiz = await one<{ id: string; title: string; class_id: string | null; school_id: string }>(
      "SELECT id, title, class_id, school_id FROM quizzes WHERE id = ?",
      quizId
    );
    if (!quiz || quiz.school_id !== schoolId) throw new Error("Assessment not found in your school.");
    if (quiz.class_id && !(await canAccessClass(user, quiz.class_id))) {
      throw new Error("You cannot link an accommodation to that assessment.");
    }
    if (quiz.class_id) {
      const enrolled = await one(
        "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'enrolled'",
        quiz.class_id, studentId
      );
      if (!enrolled) throw new Error("That student is not enrolled in the assessment class.");
    }
  }
  const meta = JSON.stringify({
    student_id: student.id,
    student_name: student.name,
    type: type.key,
    type_label: type.label,
    extra_minutes: extraMinutes,
    start_date: startDate,
    end_date: endDate || null,
    quiz_id: quiz?.id || null,
    quiz_title: quiz?.title || null,
    created_by_name: user.name,
  });
  const existing = await one<{ id: string }>(
    `SELECT id FROM records WHERE app = 'accommodation' AND school_id = ?
       AND (meta::jsonb ->> 'student_id') = ? AND (meta::jsonb ->> 'type') = ?
       AND COALESCE(meta::jsonb ->> 'quiz_id', '') = ? LIMIT 1`,
    schoolId, student.id, type.key, quiz?.id || ""
  );
  const id = existing?.id || uid("acc_");
  const stamp = now();
  const title = `Accommodation · ${student.name}`;
  const subtitle = type.label;
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  if (existing) {
    statements.push({
      sql: "UPDATE records SET owner_id = ?, title = ?, subtitle = ?, body = ?, status = ?, visibility = 'private', meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [user.id, title, subtitle, details, status, meta, stamp, id, schoolId],
    });
  } else {
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "accommodation", user.id, title, subtitle, details, status, "private", meta, stamp, stamp],
    });
  }
  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "accessibility.accommodation.save", id, JSON.stringify({ studentId: student.id, type: type.key, status, quizId: quiz?.id || null }), stamp],
  });
  await batch(statements);
  if (status === "active") {
    await notify([student.id], {
      category: "accessibility",
      title: "Your support plan was updated",
      body: "An authorized staff member saved a support for you. Open Learning supports to review it.",
      link: "/special-learning",
      priority: "normal",
    });
  }
  revalidatePath("/accessibility");
  revalidatePath("/special-learning");
  redirect("/accessibility?tab=accommodations&saved=accommodation");
}

export async function updateAccommodationStatus(formData: FormData) {
  const user = await requireUser();
  const schoolId = requireSchool(user);
  const id = clean(formData.get("accommodation_id"), 80);
  const status = clean(formData.get("status"), 20);
  if (!ACCOMMODATION_STATUSES.includes(status as (typeof ACCOMMODATION_STATUSES)[number])) {
    redirect("/accessibility?tab=accommodations&error=Choose+a+valid+support+status");
  }
  const record = await one<{ id: string; meta: string | null; school_id: string }>(
    "SELECT id, meta, school_id FROM records WHERE id = ? AND app = 'accommodation'",
    id
  );
  if (!record || record.school_id !== schoolId) throw new Error("Accommodation not found in your school.");
  const meta = parseJsonObject(record.meta);
  const studentId = String(meta.student_id || "");
  if (!studentId || !(await canManageStudent(user, studentId))) {
    throw new Error("You cannot change this accommodation.");
  }
  await batch([
    {
      sql: "UPDATE records SET status = ?, meta = ?, updated_at = ? WHERE id = ? AND school_id = ?",
      params: [status, JSON.stringify({ ...meta, status, updated_at: now() }), now(), id, schoolId],
    },
    {
      sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
      params: [uid("log_"), schoolId, user.id, "accessibility.accommodation.status", id, JSON.stringify({ studentId, status }), now()],
    },
  ]);
  revalidatePath("/accessibility");
  revalidatePath("/special-learning");
  redirect("/accessibility?tab=accommodations&updated=status");
}

export async function acknowledgeAccommodation(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("accommodation_id"), 80);
  const record = await one<{ id: string; school_id: string; meta: string | null; status: string }>(
    "SELECT id, school_id, meta, status FROM records WHERE id = ? AND app = 'accommodation'",
    id
  );
  if (!record || !user.school_id || record.school_id !== user.school_id || record.status === "ended") {
    throw new Error("Support not found.");
  }
  const meta = parseJsonObject(record.meta);
  const studentId = String(meta.student_id || "");
  if (user.role === "student" && user.id !== studentId) throw new Error("You cannot acknowledge another student's support.");
  if (user.role === "parent" && !(await canAccessStudent(user, studentId))) throw new Error("You can only acknowledge a linked child's support.");
  if (user.role !== "student" && user.role !== "parent") {
    throw new Error("Students and verified family members acknowledge supports.");
  }
  const existing = await one<{ id: string }>(
    "SELECT id FROM record_responses WHERE record_id = ? AND user_id = ? LIMIT 1",
    id, user.id
  );
  const stamp = now();
  const data = JSON.stringify({ acknowledged_at: stamp, role: user.role });
  if (existing) {
    await batch([{ sql: "UPDATE record_responses SET data = ?, created_at = ? WHERE id = ?", params: [data, stamp, existing.id] }]);
  } else {
    await batch([{
      sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)",
      params: [uid("resp_"), id, user.id, data, stamp],
    }]);
  }
  await logAudit(user.id, user.school_id, "accessibility.accommodation.acknowledge", id, { studentId });
  revalidatePath("/accessibility");
  revalidatePath("/special-learning");
  const returnTo = clean(formData.get("return_to"), 40);
  redirect(returnTo === "special-learning" ? "/special-learning?acknowledged=1" : "/accessibility?tab=accommodations&acknowledged=1");
}
