/**
 * Shared definitions for the assessment and testing workspace records.
 * Every record is a school-scoped row in `records` with app = topic.app.
 */
import type { SessionUser } from "@/lib/auth";

export type AssessRecord = {
  id: string;
  school_id: string | null;
  owner_id: string;
  app: string;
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

export type AssessTopicKey =
  | "authoring"
  | "bank"
  | "delivery"
  | "practice"
  | "diagnostic"
  | "accommodation"
  | "security"
  | "results";

export type AssessFieldType = "text" | "textarea" | "select" | "class" | "checkbox" | "number";

export type AssessField = {
  name: string;
  label: string;
  type: AssessFieldType;
  required?: boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  hint?: string;
};

export type AssessTopic = {
  key: AssessTopicKey;
  app: string;
  label: string;
  short: string;
  description: string;
  canCreate: boolean;
  fields: AssessField[];
};

export const ASSESS_TOPICS: AssessTopic[] = [
  {
    key: "authoring",
    app: "assess_authoring",
    label: "Assessment authoring",
    short: "Authoring",
    description: "A saved assessment blueprint with its class, type, points and instructions.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "assessment_type", label: "Type", type: "select", options: [
        { value: "quiz", label: "Quiz" },
        { value: "test", label: "Test" },
        { value: "exam", label: "Exam" },
        { value: "project", label: "Project" },
      ] },
      { name: "total_points", label: "Total points", type: "number" },
      { name: "instructions", label: "Student instructions", type: "textarea" },
      { name: "notes", label: "Teacher notes", type: "textarea" },
    ],
  },
  {
    key: "bank",
    app: "assess_question_bank",
    label: "Question banks",
    short: "Banks",
    description: "A reusable bank of questions for one subject and grade level.",
    canCreate: true,
    fields: [
      { name: "subject", label: "Subject", type: "text", required: true },
      { name: "grade_level", label: "Grade level", type: "text" },
      { name: "item_count", label: "Items", type: "number" },
      { name: "source", label: "Source", type: "select", options: [
        { value: "school", label: "School-authored" },
        { value: "teacher", label: "Teacher-authored" },
        { value: "imported", label: "Imported by staff" },
      ] },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "delivery",
    app: "assess_delivery",
    label: "Test delivery",
    short: "Delivery",
    description: "A delivery window with a mode, proctor and access notes.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "mode", label: "Mode", type: "select", options: [
        { value: "in_person", label: "In person" },
        { value: "remote", label: "Remote" },
        { value: "hybrid", label: "Hybrid" },
      ] },
      { name: "window", label: "Delivery window", type: "text", placeholder: "Mon 9:00–10:30" },
      { name: "proctor", label: "Proctor", type: "text" },
      { name: "notes", label: "Access notes", type: "textarea" },
    ],
  },
  {
    key: "practice",
    app: "assess_practice",
    label: "Practice tests",
    short: "Practice",
    description: "A low-stakes practice test with a difficulty and attempt limit.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "subject", label: "Subject", type: "text", required: true },
      { name: "difficulty", label: "Difficulty", type: "select", options: [
        { value: "easy", label: "Easy" },
        { value: "mixed", label: "Mixed" },
        { value: "challenging", label: "Challenging" },
      ] },
      { name: "attempts_allowed", label: "Attempts allowed", type: "number" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "diagnostic",
    app: "assess_diagnostic",
    label: "Diagnostic assessments",
    short: "Diagnostics",
    description: "A diagnostic check for one skill area and grade band.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "skill_area", label: "Skill area", type: "text", required: true },
      { name: "grade_band", label: "Grade band", type: "text" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "accommodation",
    app: "assess_accommodation",
    label: "Accommodations",
    short: "Access",
    description: "A test accommodation record for a named student in a class.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "student_name", label: "Student", type: "text", required: true },
      { name: "accommodation_type", label: "Accommodation", type: "select", options: [
        { value: "extra_time", label: "Extra time" },
        { value: "reader", label: "Reader" },
        { value: "scribe", label: "Scribe" },
        { value: "breaks", label: "Breaks" },
        { value: "other", label: "Other" },
      ] },
      { name: "minutes", label: "Extra minutes", type: "number" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "security",
    app: "assess_security",
    label: "Assessment security",
    short: "Security",
    description: "A security control or incident record for a test session.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "risk_level", label: "Risk level", type: "select", options: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ] },
      { name: "control", label: "Control", type: "select", options: [
        { value: "locked_browser", label: "Locked browser" },
        { value: "seating", label: "Seating plan" },
        { value: "check_in", label: "Check-in" },
        { value: "other", label: "Other" },
      ] },
      { name: "incident_date", label: "Incident date", type: "text", placeholder: "YYYY-MM-DD" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "results",
    app: "assess_results_review",
    label: "Results review",
    short: "Results",
    description: "A results review with its assessment, cohort and average score.",
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "assessment", label: "Assessment", type: "text", required: true },
      { name: "cohort", label: "Cohort", type: "text" },
      { name: "average", label: "Average score", type: "number" },
      { name: "notes", label: "Review notes", type: "textarea" },
    ],
  },
];

export const ASSESS_APP_TO_KEY: Record<string, AssessTopicKey> = Object.fromEntries(
  ASSESS_TOPICS.map((topic) => [topic.app, topic.key])
);

export function assessTopicByKey(key: string | undefined): AssessTopic {
  return ASSESS_TOPICS.find((topic) => topic.key === key) || ASSESS_TOPICS[0];
}

export function parseAssessMeta(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function assessStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const ASSESS_STAFF = new Set(["teacher", "assistant", "substitute", "librarian", "counselor", "it_admin", "principal", "admin"]);

export function isAssessStaff(user: SessionUser | null): boolean {
  return !!user && ASSESS_STAFF.has(user.role) && !!user.school_id && user.role !== "district_admin";
}

export function canReviewAssess(user: SessionUser): boolean {
  return user.role === "admin" || user.role === "principal";
}

/** Read permission for a stored assessment record. Class ids must already be authorized. */
export function canReadAssessRecord(user: SessionUser, record: AssessRecord, classIds: Set<string>): boolean {
  if (!user.school_id || record.school_id !== user.school_id) return false;
  if (record.owner_id === user.id) return true;
  if (!isAssessStaff(user)) return false;
  const meta = parseAssessMeta(record.meta);
  if (assessStringList(meta.shared_with).includes(user.id)) return true;
  if (canReviewAssess(user)) return true;
  if (record.visibility === "school" || record.visibility === "staff") return true;
  if (record.visibility === "class" && meta.class_id && classIds.has(String(meta.class_id))) return true;
  return false;
}

export function canManageAssessRecord(user: SessionUser, record: AssessRecord): boolean {
  if (record.owner_id === user.id) return true;
  return !!user.school_id && record.school_id === user.school_id && canReviewAssess(user);
}

export function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
