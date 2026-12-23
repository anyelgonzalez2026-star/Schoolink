import type { SessionUser } from "@/lib/auth";
import { isSchoolAdmin, isStaff } from "@/lib/auth";

export type LearningPathMeta = {
  subject?: string;
  class_id?: string | null;
  student_id?: string | null;
  kind?: "path" | "independent";
  due_at?: string | null;
  skills?: string[];
  assigned_by?: string | null;
  audience?: string | null;
};

export type LearningStepMeta = {
  path_id?: string;
  position?: number;
  type?: "lesson" | "practice" | "resource" | "reflection";
  url?: string | null;
  estimated_min?: number;
  skill?: string | null;
};

export type LearningGoalMeta = {
  skill?: string;
  target?: number;
  current?: number;
  student_id?: string | null;
  note?: string | null;
};

export type StudyGroupMeta = {
  class_id?: string | null;
  members?: string[];
  focus?: string | null;
  meeting_at?: string | null;
};

export type LearningPathRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string;
};

export type LearningStepRow = {
  id: string;
  school_id: string;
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

export type LearningGoalRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string;
};

export type LearningReflectionRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string;
};

export type StudyGroupRow = {
  id: string;
  school_id: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string;
};

export type LearningContext = {
  classIds: Set<string>;
  studentIds: Set<string>;
  childIds: Set<string>;
  admin: boolean;
  staff: boolean;
  parent: boolean;
  student: boolean;
};

export function parseMeta<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

export function pathMeta(value: string | null | undefined): LearningPathMeta {
  return parseMeta<LearningPathMeta>(value, {});
}

export function stepMeta(value: string | null | undefined): LearningStepMeta {
  return parseMeta<LearningStepMeta>(value, {});
}

export function goalMeta(value: string | null | undefined): LearningGoalMeta {
  return parseMeta<LearningGoalMeta>(value, {});
}

export function groupMeta(value: string | null | undefined): StudyGroupMeta {
  const meta = parseMeta<StudyGroupMeta>(value, {});
  return { ...meta, members: Array.isArray(meta.members) ? meta.members.filter((m): m is string => typeof m === "string") : [] };
}

export function safeLearningUrl(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function canViewPath(user: SessionUser, path: LearningPathRow, context: LearningContext): boolean {
  if (path.owner_id === user.id) return true;
  if (!user.school_id || path.school_id !== user.school_id) return false;
  if (context.admin) return true;
  const meta = pathMeta(path.meta);
  if (context.parent) {
    if (context.childIds.has(path.owner_id)) return true;
    if (meta.student_id && context.childIds.has(meta.student_id)) return true;
    return path.visibility === "class" && !!meta.class_id && context.classIds.has(meta.class_id);
  }
  if (context.staff) {
    if (path.visibility === "private") return false;
    if (meta.student_id) return context.studentIds.has(meta.student_id);
    if (meta.class_id) return context.classIds.has(meta.class_id);
    return path.visibility === "school";
  }
  if (context.student) {
    if (meta.student_id === user.id) return true;
    if (path.visibility === "class" && meta.class_id) return context.classIds.has(meta.class_id);
    return path.visibility === "school";
  }
  return false;
}

export function canManagePath(user: SessionUser, path: LearningPathRow): boolean {
  return path.owner_id === user.id || (!!user.school_id && path.school_id === user.school_id && isSchoolAdmin(user));
}

export function canViewGoal(user: SessionUser, goal: LearningGoalRow, context: LearningContext): boolean {
  if (goal.owner_id === user.id) return true;
  if (!user.school_id || goal.school_id !== user.school_id) return false;
  if (context.admin) return true;
  if (context.parent) return context.childIds.has(goal.owner_id) && goal.visibility !== "private";
  if (context.staff) return context.studentIds.has(goal.owner_id) && goal.visibility !== "private";
  return false;
}

export function canViewReflection(user: SessionUser, reflection: LearningReflectionRow, context: LearningContext): boolean {
  if (reflection.owner_id === user.id) return true;
  if (!user.school_id || reflection.school_id !== user.school_id) return false;
  if (context.admin) return true;
  if (context.parent) return context.childIds.has(reflection.owner_id) && reflection.visibility !== "private";
  if (context.staff) return context.studentIds.has(reflection.owner_id) && reflection.visibility !== "private";
  return false;
}

export function canViewGroup(user: SessionUser, group: StudyGroupRow, context: LearningContext): boolean {
  if (group.owner_id === user.id) return true;
  if (!user.school_id || group.school_id !== user.school_id) return false;
  if (context.admin) return true;
  const meta = groupMeta(group.meta);
  return !!meta.class_id && context.classIds.has(meta.class_id);
}

export function canManageGroup(user: SessionUser, group: StudyGroupRow): boolean {
  return group.owner_id === user.id || (!!user.school_id && group.school_id === user.school_id && isSchoolAdmin(user));
}

export function isLearningStaff(user: SessionUser): boolean {
  return isStaff(user) && user.role !== "district_admin";
}
