import type { SessionUser } from "@/lib/auth";

export type LearningTopic = {
  key: string;
  app: string;
  label: string;
  short: string;
  hint: string;
};

export type LearningRecord = {
  id: string;
  school_id: string | null;
  app: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string | null;
};

export type LearningMeta = {
  class_id?: string;
  student_id?: string;
  audience?: "private" | "staff" | "class" | "families";
  shared_with?: string[];
  labels?: string[];
  pinned?: boolean;
  archived?: boolean;
  link?: string;
  review?: { status?: string; note?: string; by?: string; at?: string } | null;
  notified_at?: string;
};

export const LEARNING_TOPICS: LearningTopic[] = [
  { key: "learning_paths", app: "learning_path", label: "Learning Paths", short: "Learning path", hint: "Ordered steps a learner follows toward a goal." },
  { key: "lesson_experiences", app: "learning_experience", label: "Lesson Experiences", short: "Lesson experience", hint: "What a learner did in a lesson and what helped." },
  { key: "skill_mastery", app: "learning_mastery", label: "Skill Mastery", short: "Skill mastery", hint: "A skill, its level and the evidence behind it." },
  { key: "personal_goals", app: "learning_goal", label: "Personal Learning Goals", short: "Personal goal", hint: "A learner-owned goal with a target date." },
  { key: "recommendations", app: "learning_recommendation", label: "Learning Recommendations", short: "Recommendation", hint: "A suggested next step for a learner." },
  { key: "independent_study", app: "learning_independent", label: "Independent Study", short: "Independent study", hint: "A self-directed study plan and its progress." },
  { key: "collaborative", app: "learning_collab", label: "Collaborative Learning", short: "Collaborative study", hint: "A shared study activity with named partners." },
  { key: "resources", app: "learning_resource", label: "Learning Resources", short: "Learning resource", hint: "A study resource with a link and a note." },
  { key: "reflection", app: "learning_reflection", label: "Student Reflection", short: "Reflection", hint: "A learner reflection that can be shared with staff or family." },
];

export function topicByKey(key: string | undefined | null): LearningTopic {
  return LEARNING_TOPICS.find((topic) => topic.key === key) || LEARNING_TOPICS[0];
}

export function parseJsonObject(value: string | null | undefined): LearningMeta {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" ? (parsed as LearningMeta) : {};
  } catch {
    return {};
  }
}

export function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 50);
  if (typeof value === "string") return value.split(",").map((item) => item.trim()).filter(Boolean).slice(0, 50);
  return [];
}

export function csv(rows: unknown[][]): string {
  const escape = (value: unknown) => {
    const text = value == null ? "" : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((row) => row.map(escape).join(",")).join("\r\n") + "\r\n";
}

export function canReadLearningRecord(user: SessionUser, record: LearningRecord, classIds: Set<string>): boolean {
  if (!record.school_id || record.school_id !== user.school_id) return false;
  const meta = parseJsonObject(record.meta);
  if (record.owner_id === user.id) return true;
  if (user.role === "admin" || user.role === "principal" || user.role === "district_admin") return true;
  const audience = meta.audience || "private";
  if (user.role === "student") {
    if (meta.shared_with?.includes(user.id)) return true;
    return audience === "class" && !!meta.class_id && classIds.has(meta.class_id);
  }
  if (user.role === "parent") {
    return false; // parents are checked against their verified children by the page.
  }
  if (meta.shared_with?.includes(user.id)) return true;
  if (audience === "staff") return true;
  if (meta.class_id && classIds.has(meta.class_id)) return true;
  return false;
}

export function canManageLearningRecord(user: SessionUser, record: LearningRecord): boolean {
  if (record.school_id !== user.school_id) return false;
  if (record.owner_id === user.id) return true;
  return user.role === "admin" || user.role === "principal";
}

export function learningAudience(value: unknown): LearningMeta["audience"] {
  const raw = String(value || "private");
  if (raw === "private" || raw === "staff" || raw === "class" || raw === "families") return raw;
  return "private";
}
