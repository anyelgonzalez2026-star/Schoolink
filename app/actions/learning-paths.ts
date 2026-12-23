"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { all, batch, db, now, one, uid } from "@/lib/db";
import {
  canAccessClass,
  canAccessStudent,
  getCurrentUser,
  isSchoolAdmin,
  isStaff,
  logAudit,
  requireUser,
  type SessionUser,
} from "@/lib/auth";
import { notify, notifyClass } from "@/lib/notify";
import { classesFor } from "@/lib/queries";
import {
  canManageGroup,
  canManagePath,
  canViewGroup,
  canViewPath,
  goalMeta,
  groupMeta,
  pathMeta,
  safeLearningUrl,
  stepMeta,
  type LearningContext,
  type LearningGoalRow,
  type LearningPathRow,
  type LearningReflectionRow,
  type LearningStepRow,
  type StudyGroupRow,
} from "@/components/learning-paths/access";

const STEP_TYPES = ["lesson", "practice", "resource", "reflection"] as const;
type StepType = (typeof STEP_TYPES)[number];

function clean(value: unknown, max = 4000): string {
  return String(value ?? "").trim().slice(0, max);
}

function schoolOf(user: SessionUser): string {
  if (!user.school_id) throw new Error("A school membership is required.");
  if (user.role === "district_admin") throw new Error("District administrators do not edit school learning records.");
  return user.school_id;
}

function stepType(value: unknown): StepType {
  const raw = String(value ?? "lesson");
  return STEP_TYPES.includes(raw as StepType) ? (raw as StepType) : "lesson";
}

async function getPath(id: string): Promise<LearningPathRow | undefined> {
  return one<LearningPathRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_path'", id);
}

async function getStep(id: string): Promise<LearningStepRow | undefined> {
  return one<LearningStepRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_step'", id);
}

async function getGoal(id: string): Promise<LearningGoalRow | undefined> {
  return one<LearningGoalRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_goal'", id);
}

async function getReflection(id: string): Promise<LearningReflectionRow | undefined> {
  return one<LearningReflectionRow>("SELECT * FROM records WHERE id = ? AND app = 'learning_reflection'", id);
}

async function getGroup(id: string): Promise<StudyGroupRow | undefined> {
  return one<StudyGroupRow>("SELECT * FROM records WHERE id = ? AND app = 'study_group'", id);
}

export async function learningContext(user: SessionUser): Promise<LearningContext> {
  // Always derive the caller from the real session; never trust a serialized argument.
  const current = await getCurrentUser();
  if (!current) throw new Error("Sign in required.");
  user = current;
  const classes = await classesFor(user);
  const classIds = new Set(classes.map((c) => c.id));
  const studentIds = new Set<string>();
  const childIds = new Set<string>();

  if (isSchoolAdmin(user) || ["counselor", "it_admin", "librarian"].includes(user.role)) {
    if (user.school_id) {
      for (const row of await all<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND role = 'student' AND status = 'active'", user.school_id)) {
        studentIds.add(row.id);
      }
    }
  } else if (["teacher", "assistant", "substitute"].includes(user.role)) {
    for (const row of await all<{ id: string }>(
      `SELECT DISTINCT e.user_id AS id FROM enrollments e JOIN classes c ON c.id = e.class_id
       WHERE e.role = 'student' AND (c.teacher_id = ? OR EXISTS (
         SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'))`,
      user.id, user.id
    )) studentIds.add(row.id);
  }

  if (user.role === "parent") {
    for (const row of await all<{ student_id: string }>("SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id)) {
      childIds.add(row.student_id);
    }
  }

  return {
    classIds,
    studentIds,
    childIds,
    admin: isSchoolAdmin(user),
    staff: isStaff(user),
    parent: user.role === "parent",
    student: user.role === "student",
  };
}

/* --------------------------------- Paths ---------------------------------- */

export async function createLearningPath(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (user.role === "parent") throw new Error("Parents can view learning paths but cannot create them.");
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/learning-paths?error=Add+a+path+title");
  const subject = clean(formData.get("subject"), 80);
  const description = clean(formData.get("description"), 6000);
  const kind = String(formData.get("kind") || "path") === "independent" ? "independent" : "path";
  const classId = clean(formData.get("class_id"), 80);
  const studentId = clean(formData.get("student_id"), 80);
  const dueAt = clean(formData.get("due_at"), 40);
  const skills = clean(formData.get("skills"), 400).split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);

  if (classId && !(await canAccessClass(user, classId))) throw new Error("You cannot assign a path to that class.");
  if (studentId && !(await canAccessStudent(user, studentId))) throw new Error("That student is not in your authorized school.");

  const isStudentOwner = user.role === "student";
  const ownerId = isStudentOwner ? user.id : user.id;
  const assignedStudent = isStudentOwner ? user.id : studentId || null;
  const assignedClass = isStudentOwner ? null : classId || null;
  const visibility = isStudentOwner ? "private" : assignedStudent ? "student" : assignedClass ? "class" : "school";
  const id = uid("lp_");
  const stamp = now();
  const meta = {
    subject,
    class_id: assignedClass,
    student_id: assignedStudent,
    kind,
    due_at: dueAt || null,
    skills,
    assigned_by: isStudentOwner ? null : user.id,
  };

  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    params: [id, schoolId, "learning_path", ownerId, title, subject || (kind === "independent" ? "Independent study" : "Learning path"), description || null, "active", visibility, JSON.stringify(meta), stamp, stamp],
  }];

  const stepLines = String(formData.get("steps") || "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 30);
  for (const [index, line] of stepLines.entries()) {
    const [rawTitle, rawType, rawUrl] = line.split("|").map((part) => part.trim());
    if (!rawTitle) continue;
    const type = stepType(rawType);
    const url = safeLearningUrl(rawUrl);
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [uid("ls_"), schoolId, "learning_step", ownerId, rawTitle.slice(0, 160), type, null, "active", visibility, JSON.stringify({ path_id: id, position: index + 1, type, url }), stamp, stamp],
    });
  }

  statements.push({
    sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)",
    params: [uid("log_"), schoolId, user.id, "learning_path.create", id, JSON.stringify({ title, classId: assignedClass, studentId: assignedStudent, kind }), stamp],
  });
  await batch(statements);

  if (assignedStudent && assignedStudent !== user.id) {
    await notify([assignedStudent], {
      category: "learning",
      title: `New learning path: ${title}`,
      body: description ? description.slice(0, 160) : "A teacher assigned a learning path to you.",
      link: `/learning-paths/${id}`,
      priority: "normal",
    });
  } else if (assignedClass) {
    await notifyClass(assignedClass, {
      category: "learning",
      title: `New learning path: ${title}`,
      body: description ? description.slice(0, 160) : "A new class learning path is ready.",
      link: `/learning-paths/${id}`,
      priority: "normal",
    }, user.id);
  }

  revalidatePath("/learning-paths");
  redirect(`/learning-paths/${id}`);
}

export async function updateLearningPath(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("path_id"), 80);
  const path = await getPath(id);
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can edit this path.");
  const title = clean(formData.get("title"), 160) || path.title;
  const subject = clean(formData.get("subject"), 80);
  const body = clean(formData.get("description"), 6000);
  const status = ["active", "completed", "archived"].includes(String(formData.get("status"))) ? String(formData.get("status")) : path.status;
  const visibility = ["private", "class", "student", "school"].includes(String(formData.get("visibility"))) ? String(formData.get("visibility")) : path.visibility;
  const meta = { ...pathMeta(path.meta), subject, due_at: clean(formData.get("due_at"), 40) || null };
  await db.prepare("UPDATE records SET title = ?, subtitle = ?, body = ?, status = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?")
    .run(title, subject || path.subtitle, body || null, status, visibility, JSON.stringify(meta), now(), id);
  await logAudit(user.id, user.school_id, "learning_path.update", id, { status, visibility });
  revalidatePath("/learning-paths");
  revalidatePath(`/learning-paths/${id}`);
}

export async function deleteLearningPath(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("path_id"), 80);
  const path = await getPath(id);
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can delete this path.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id IN (SELECT id FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?)", params: [id] },
    { sql: "DELETE FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), user.school_id, user.id, "learning_path.delete", id, JSON.stringify({ title: path.title }), now()] },
  ]);
  revalidatePath("/learning-paths");
  redirect("/learning-paths");
}

export async function addLearningStep(formData: FormData) {
  const user = await requireUser();
  const pathId = clean(formData.get("path_id"), 80);
  const path = await getPath(pathId);
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can add steps.");
  const title = clean(formData.get("title"), 160);
  if (!title) redirect(`/learning-paths/${pathId}?error=Add+a+step+title`);
  const type = stepType(formData.get("type"));
  const body = clean(formData.get("body"), 6000);
  const url = safeLearningUrl(formData.get("url"));
  const minutes = Math.max(0, Math.min(600, Number(formData.get("estimated_min") || 0)));
  const last = await one<{ position: number }>("SELECT COALESCE(MAX((meta::jsonb ->> 'position')::int),0) AS position FROM records WHERE app = 'learning_step' AND meta::jsonb ->> 'path_id' = ?", pathId);
  const position = Number(last?.position || 0) + 1;
  const id = uid("ls_");
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, path.school_id, "learning_step", user.id, title, type, body || null, "active", path.visibility, JSON.stringify({ path_id: pathId, position, type, url, estimated_min: minutes }), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), path.school_id, user.id, "learning_step.create", id, JSON.stringify({ pathId, type }), now()] },
  ]);
  revalidatePath(`/learning-paths/${pathId}`);
  revalidatePath("/learning-paths");
}

export async function updateLearningStep(formData: FormData) {
  const user = await requireUser();
  const stepId = clean(formData.get("step_id"), 80);
  const step = await getStep(stepId);
  if (!step) throw new Error("Learning step not found.");
  const meta = stepMeta(step.meta);
  const path = meta.path_id ? await getPath(meta.path_id) : undefined;
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can edit steps.");
  const title = clean(formData.get("title"), 160) || step.title;
  const type = stepType(formData.get("type"));
  const body = clean(formData.get("body"), 6000);
  const url = safeLearningUrl(formData.get("url"));
  const minutes = Math.max(0, Math.min(600, Number(formData.get("estimated_min") || 0)));
  const nextMeta = { ...meta, type, url, estimated_min: minutes };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [title, type, body || null, JSON.stringify(nextMeta), now(), stepId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), path.school_id, user.id, "learning_step.update", stepId, JSON.stringify({ pathId: path.id, type }), now()] },
  ]);
  revalidatePath(`/learning-paths/${path.id}`);
  revalidatePath("/learning-paths");
}

export async function deleteLearningStep(formData: FormData) {
  const user = await requireUser();
  const stepId = clean(formData.get("step_id"), 80);
  const step = await getStep(stepId);
  if (!step) throw new Error("Learning step not found.");
  const meta = stepMeta(step.meta);
  const path = meta.path_id ? await getPath(meta.path_id) : undefined;
  if (!path || !canManagePath(user, path)) throw new Error("Only the path owner or a school administrator can delete steps.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [stepId] },
    { sql: "DELETE FROM records WHERE id = ?", params: [stepId] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), path.school_id, user.id, "learning_step.delete", stepId, JSON.stringify({ pathId: path.id }), now()] },
  ]);
  revalidatePath(`/learning-paths/${path.id}`);
  revalidatePath("/learning-paths");
}

export async function completeLearningStep(formData: FormData) {
  const user = await requireUser();
  const stepId = clean(formData.get("step_id"), 80);
  const step = await getStep(stepId);
  if (!step) throw new Error("Learning step not found.");
  const meta = stepMeta(step.meta);
  const path = meta.path_id ? await getPath(meta.path_id) : undefined;
  if (!path) throw new Error("Learning path not found.");
  const context = await learningContext(user);
  if (!canViewPath(user, path, context)) throw new Error("You do not have access to this learning path.");
  if (user.role === "parent") throw new Error("Parents can view progress but cannot complete steps.");
  if (user.role !== "student" && path.owner_id !== user.id) throw new Error("Only a student or the path owner can complete this step.");

  const existing = await one<{ id: string }>("SELECT id FROM record_responses WHERE record_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", stepId, user.id);
  const data = JSON.stringify({ status: "complete", completed_at: now(), note: clean(formData.get("note"), 1000) });
  if (existing) {
    await db.prepare("UPDATE record_responses SET data = ?, created_at = ? WHERE id = ?").run(data, now(), existing.id);
  } else {
    await db.prepare("INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)").run(uid("resp_"), stepId, user.id, data, now());
  }

  const totals = await one<{ total: number; done: number }>(
    `SELECT COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM record_responses rr WHERE rr.record_id = s.id AND rr.user_id = ? AND rr.data::jsonb ->> 'status' = 'complete'
       ))::int AS done
     FROM records s WHERE s.app = 'learning_step' AND s.meta::jsonb ->> 'path_id' = ?`,
    user.id, path.id
  );
  const complete = !!totals && totals.total > 0 && totals.done >= totals.total;
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  // A class or assigned path has one status per learner. Only a student-owned
  // path can become globally complete when its owner finishes every step.
  if (path.owner_id === user.id) {
    statements.push({ sql: "UPDATE records SET status = ?, updated_at = ? WHERE id = ?", params: [complete ? "completed" : "active", now(), path.id] });
  }
  statements.push({ sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), path.school_id, user.id, "learning_step.complete", stepId, JSON.stringify({ pathId: path.id, complete }), now()] });
  await batch(statements);
  if (path.owner_id !== user.id) {
    await notify([path.owner_id], {
      category: "learning",
      title: complete ? `Path completed: ${path.title}` : `Step completed: ${step.title}`,
      body: `${user.name} ${complete ? "completed the learning path" : "completed a step"}.`,
      link: `/learning-paths/${path.id}`,
      priority: "normal",
    });
  }
  revalidatePath(`/learning-paths/${path.id}`);
  revalidatePath("/learning-paths");
}

/* --------------------------------- Goals ---------------------------------- */

export async function createLearningGoal(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (user.role === "parent") throw new Error("Parents can view goals but cannot create them.");
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/learning-paths?tab=goals&error=Add+a+goal+title");
  const skill = clean(formData.get("skill"), 120) || title;
  const target = Math.max(1, Math.min(100, Number(formData.get("target") || 100)));
  const current = Math.max(0, Math.min(target, Number(formData.get("current") || 0)));
  const studentId = user.role === "student" ? user.id : clean(formData.get("student_id"), 80);
  if (!studentId || !(await canAccessStudent(user, studentId))) throw new Error("Choose a student in your authorized school.");
  // A staff-created goal belongs to the student, so it must be shared with
  // authorized staff or the creator would not be able to see it again.
  const visibility = user.role === "student" && String(formData.get("visibility") || "private") !== "school" ? "private" : "school";
  const id = uid("lg_");
  const meta = { skill, target, current, student_id: studentId, note: clean(formData.get("note"), 1000) };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "learning_goal", studentId, title, skill, clean(formData.get("note"), 1000) || null, current >= target ? "complete" : "active", visibility, JSON.stringify(meta), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "learning_goal.create", id, JSON.stringify({ studentId, skill, current, target }), now()] },
  ]);
  if (studentId !== user.id) {
    await notify([studentId], {
      category: "learning",
      title: `New learning goal: ${title}`,
      body: `${user.name} set a goal for ${skill}. You can update your progress at any time.`,
      link: "/learning-paths?tab=goals",
      priority: "normal",
    });
  }
  revalidatePath("/learning-paths");
}

export async function updateLearningGoal(formData: FormData) {
  const user = await requireUser();
  const goalId = clean(formData.get("goal_id"), 80);
  const goal = await getGoal(goalId);
  if (!goal) throw new Error("Learning goal not found.");
  const context = await learningContext(user);
  if (!(goal.owner_id === user.id || isSchoolAdmin(user) || (context.staff && context.studentIds.has(goal.owner_id)))) {
    throw new Error("You cannot edit this learning goal.");
  }
  const existing = goalMeta(goal.meta);
  const target = Math.max(1, Math.min(100, Number(formData.get("target") || existing.target || 100)));
  const current = Math.max(0, Math.min(target, Number(formData.get("current") || 0)));
  const status = current >= target ? "complete" : String(formData.get("status") || "active") === "paused" ? "paused" : "active";
  const meta = { ...existing, target, current, note: clean(formData.get("note"), 1000) };
  await batch([
    { sql: "UPDATE records SET subtitle = ?, body = ?, status = ?, meta = ?, updated_at = ? WHERE id = ?", params: [existing.skill || goal.subtitle, meta.note || null, status, JSON.stringify(meta), now(), goal.id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), goal.school_id, user.id, "learning_goal.update", goal.id, JSON.stringify({ previous: { current: existing.current, target: existing.target, status: goal.status }, current, target, status }), now()] },
  ]);
  if (goal.owner_id !== user.id) {
    await notify([goal.owner_id], {
      category: "learning",
      title: `Goal updated: ${goal.title}`,
      body: `${user.name} moved your progress to ${current}% of ${target}%.`,
      link: "/learning-paths?tab=goals",
      priority: "normal",
    });
  }
  redirect("/learning-paths?tab=goals");
}

export async function deleteLearningGoal(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("goal_id"), 80);
  const goal = await getGoal(id);
  if (!goal || (goal.owner_id !== user.id && !isSchoolAdmin(user))) throw new Error("You cannot delete this learning goal.");
  await batch([
    { sql: "DELETE FROM records WHERE app = 'learning_recommendation' AND meta::jsonb ->> 'goal_id' = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), goal.school_id, user.id, "learning_goal.delete", id, JSON.stringify({ title: goal.title }), now()] },
  ]);
  revalidatePath("/learning-paths");
}

/* ------------------------------- Reflections ------------------------------- */

export async function createLearningReflection(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (user.role !== "student") throw new Error("Reflection journal entries are written by students.");
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/learning-paths?tab=reflections&error=Add+a+reflection+title");
  const visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  const id = uid("lr_");
  const meta = { mood: clean(formData.get("mood"), 40), skill: clean(formData.get("skill"), 120) };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "learning_reflection", user.id, title, meta.skill || "Reflection", clean(formData.get("body"), 8000) || null, "active", visibility, JSON.stringify(meta), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "learning_reflection.create", id, JSON.stringify({ visibility }), now()] },
  ]);
  if (visibility === "school") {
    const teachers = await learningTeachers(schoolId, user.id);
    await notify(teachers, {
      category: "learning",
      title: `Shared reflection: ${title}`,
      body: `${user.name} shared a reflection about ${meta.skill || "learning"}.`,
      link: "/learning-paths?tab=reflections",
      priority: "normal",
    });
  }
  revalidatePath("/learning-paths");
}

export async function updateLearningReflection(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("reflection_id"), 80);
  const reflection = await getReflection(id);
  if (!reflection || reflection.owner_id !== user.id) throw new Error("You can only edit your own reflection.");
  const visibility = String(formData.get("visibility") || "private") === "school" ? "school" : "private";
  const meta = { ...parseReflectionMeta(reflection.meta), mood: clean(formData.get("mood"), 40), skill: clean(formData.get("skill"), 120) };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, visibility = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || reflection.title, meta.skill || reflection.subtitle, clean(formData.get("body"), 8000) || null, visibility, JSON.stringify(meta), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), reflection.school_id, user.id, "learning_reflection.update", id, JSON.stringify({ visibility, shared_now: visibility === "school" && reflection.visibility !== "school" }), now()] },
  ]);
  if (visibility === "school" && reflection.visibility !== "school") {
    const teachers = await learningTeachers(reflection.school_id, user.id);
    await notify(teachers, {
      category: "learning",
      title: `Shared reflection: ${reflection.title}`,
      body: `${user.name} shared a reflection about ${meta.skill || "learning"}.`,
      link: "/learning-paths?tab=reflections",
      priority: "normal",
    });
  }
  revalidatePath("/learning-paths");
}

/** Class teachers who already have authority over a student's learning records. */
async function learningTeachers(schoolId: string, studentId: string): Promise<string[]> {
  const rows = await all<{ id: string }>(
    `SELECT DISTINCT c.teacher_id AS id FROM enrollments e JOIN classes c ON c.id = e.class_id
     WHERE e.user_id = ? AND e.role = 'student' AND c.school_id = ? AND c.archived = 0 AND c.teacher_id IS NOT NULL`,
    studentId, schoolId
  );
  return rows.map((row) => row.id).filter(Boolean);
}

export async function deleteLearningReflection(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("reflection_id"), 80);
  const reflection = await getReflection(id);
  if (!reflection || (reflection.owner_id !== user.id && !isSchoolAdmin(user))) throw new Error("You cannot delete this reflection.");
  await batch([
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), reflection.school_id, user.id, "learning_reflection.delete", id, JSON.stringify({ title: reflection.title }), now()] },
  ]);
  revalidatePath("/learning-paths");
}

function parseReflectionMeta(value: string | null): { mood?: string; skill?: string } {
  try { return JSON.parse(value || "{}") as { mood?: string; skill?: string }; } catch { return {}; }
}

/* -------------------------------- Study groups ------------------------------ */

export async function createStudyGroup(formData: FormData) {
  const user = await requireUser();
  const schoolId = schoolOf(user);
  if (!isStaff(user)) throw new Error("Only school staff can create a study group.");
  const classId = clean(formData.get("class_id"), 80);
  if (!classId || !(await canAccessClass(user, classId))) throw new Error("Choose a class you can access.");
  const title = clean(formData.get("title"), 160);
  if (!title) redirect("/learning-paths?tab=groups&error=Add+a+group+name");
  const focus = clean(formData.get("focus"), 300);
  const meetingAt = clean(formData.get("meeting_at"), 40);
  const id = uid("sg_");
  const meta = { class_id: classId, members: [user.id], focus, meeting_at: meetingAt || null };
  await batch([
    {
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [id, schoolId, "study_group", user.id, title, focus || "Study group", clean(formData.get("description"), 3000) || null, "active", "class", JSON.stringify(meta), now(), now()],
    },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), schoolId, user.id, "study_group.create", id, JSON.stringify({ classId }), now()] },
  ]);
  await notifyClass(classId, {
    category: "learning",
    title: `Study group: ${title}`,
    body: focus || "A class study group is open. Join from Learning Paths.",
    link: `/learning-paths/groups/${id}`,
    priority: "normal",
  }, user.id);
  revalidatePath("/learning-paths");
  redirect(`/learning-paths/groups/${id}`);
}

export async function updateStudyGroup(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("group_id"), 80);
  const group = await getGroup(id);
  if (!group || !canManageGroup(user, group)) throw new Error("Only the group owner or a school administrator can edit this group.");
  const meta = groupMeta(group.meta);
  const nextMeta = { ...meta, focus: clean(formData.get("focus"), 300), meeting_at: clean(formData.get("meeting_at"), 40) || null };
  await batch([
    { sql: "UPDATE records SET title = ?, subtitle = ?, body = ?, meta = ?, updated_at = ? WHERE id = ?", params: [clean(formData.get("title"), 160) || group.title, nextMeta.focus || group.subtitle, clean(formData.get("description"), 3000) || null, JSON.stringify(nextMeta), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), group.school_id, user.id, "study_group.update", id, {}, now()] },
  ]);
  revalidatePath(`/learning-paths/groups/${id}`);
  revalidatePath("/learning-paths");
}

export async function joinStudyGroup(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("group_id"), 80);
  const group = await getGroup(id);
  if (!group) throw new Error("Study group not found.");
  const context = await learningContext(user);
  if (!canViewGroup(user, group, context)) throw new Error("This study group is not open to you.");
  if (user.role === "parent") throw new Error("Parents can view the group but cannot join it.");
  const meta = groupMeta(group.meta);
  const members = meta.members ?? [];
  if (!members.includes(user.id)) members.push(user.id);
  meta.members = members;
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), group.school_id, user.id, "study_group.join", id, {}, now()] },
  ]);
  if (group.owner_id !== user.id) {
    await notify([group.owner_id], { category: "learning", title: `${user.name} joined ${group.title}`, body: "A class member joined the study group.", link: `/learning-paths/groups/${id}` });
  }
  revalidatePath(`/learning-paths/groups/${id}`);
  revalidatePath("/learning-paths");
}

export async function leaveStudyGroup(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("group_id"), 80);
  const group = await getGroup(id);
  if (!group) throw new Error("Study group not found.");
  if (group.owner_id === user.id) throw new Error("The group owner cannot leave. Close the group instead.");
  const meta = groupMeta(group.meta);
  meta.members = (meta.members ?? []).filter((member) => member !== user.id);
  await batch([
    { sql: "UPDATE records SET meta = ?, updated_at = ? WHERE id = ?", params: [JSON.stringify(meta), now(), id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), group.school_id, user.id, "study_group.leave", id, {}, now()] },
  ]);
  revalidatePath(`/learning-paths/groups/${id}`);
  revalidatePath("/learning-paths");
}

export async function postStudyGroupMessage(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("group_id"), 80);
  const group = await getGroup(id);
  if (!group) throw new Error("Study group not found.");
  const context = await learningContext(user);
  if (!canViewGroup(user, group, context)) throw new Error("This study group is not open to you.");
  if (user.role === "parent") throw new Error("Parents can view the group but cannot post.");
  const body = clean(formData.get("body"), 3000);
  if (!body) redirect(`/learning-paths/groups/${id}?error=Write+a+message`);
  await batch([
    { sql: "INSERT INTO record_responses (id, record_id, user_id, data, created_at) VALUES (?,?,?,?,?)", params: [uid("resp_"), id, user.id, JSON.stringify({ kind: "message", body, name: user.name }), now()] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), group.school_id, user.id, "study_group.message", id, {}, now()] },
  ]);
  revalidatePath(`/learning-paths/groups/${id}`);
}

export async function deleteStudyGroup(formData: FormData) {
  const user = await requireUser();
  const id = clean(formData.get("group_id"), 80);
  const group = await getGroup(id);
  if (!group || !canManageGroup(user, group)) throw new Error("Only the group owner or a school administrator can close this group.");
  await batch([
    { sql: "DELETE FROM record_responses WHERE record_id = ?", params: [id] },
    { sql: "DELETE FROM records WHERE id = ?", params: [id] },
    { sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), group.school_id, user.id, "study_group.delete", id, JSON.stringify({ title: group.title }), now()] },
  ]);
  revalidatePath("/learning-paths");
  redirect("/learning-paths?tab=groups");
}

/* ------------------------------ Recommendations ----------------------------- */

export async function refreshLearningRecommendations() {
  const user = await requireUser();
  if (user.role !== "student") throw new Error("Recommendations are generated for students.");
  const goals = await all<LearningGoalRow>("SELECT * FROM records WHERE app = 'learning_goal' AND owner_id = ? AND status != 'complete' ORDER BY updated_at DESC LIMIT 12", user.id);
  const statements: Array<{ sql: string; params: unknown[] }> = [{
    sql: "DELETE FROM records WHERE app = 'learning_recommendation' AND owner_id = ? AND status = 'auto'",
    params: [user.id],
  }];
  for (const goal of goals) {
    const meta = goalMeta(goal.meta);
    const target = Number(meta.target || 100);
    const current = Number(meta.current || 0);
    if (current >= target) continue;
    const skill = meta.skill || goal.title;
    statements.push({
      sql: `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      params: [
        uid("lrec_"), goal.school_id, "learning_recommendation", user.id,
        `Practice ${skill}`, `Goal ${current}% of ${target}%`,
        `Your goal “${goal.title}” is not complete. Review the linked path, practise for 15 minutes, then update your progress.`,
        "auto", "private", JSON.stringify({ goal_id: goal.id, skill, reason: "goal_below_target" }), now(), now(),
      ],
    });
  }
  statements.push({ sql: "INSERT INTO audit_logs (id, school_id, actor_id, action, target, meta, created_at) VALUES (?,?,?,?,?,?,?)", params: [uid("log_"), user.school_id, user.id, "learning_recommendation.refresh", user.id, JSON.stringify({ goals: goals.length }), now()] });
  await batch(statements);
  revalidatePath("/learning-paths");
}
