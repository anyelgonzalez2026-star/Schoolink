/**
 * Assignment and homework workspace.
 *
 * One generic record type per remaining assignment topic. Records stay in the
 * `records` table with an `app` key per topic and JSON metadata, so no schema
 * change is needed. All verbs are authorized server-side.
 */

export type AssignmentTopic = {
  key: string;
  app: string;
  label: string;
  plural: string;
  audit: string;
  hint: string;
};

export const ASSIGNMENT_TOPICS: AssignmentTopic[] = [
  { key: "creation", app: "assign_creation", label: "Assignment plan", plural: "Assignment creation", audit: "assign.creation", hint: "Plan the task, outcomes and class." },
  { key: "instructions", app: "assign_instructions", label: "Instruction set", plural: "Instructions and resources", audit: "assign.instructions", hint: "Steps, resources and scaffolds for students." },
  { key: "submission", app: "assign_submission", label: "Submission workflow", plural: "Submission workflows", audit: "assign.submission", hint: "How students hand work in and what happens next." },
  { key: "deadline", app: "assign_deadline", label: "Deadline plan", plural: "Deadline management", audit: "assign.deadline", hint: "Due dates, checkpoints and reminders." },
  { key: "rubric", app: "assign_rubric", label: "Rubric", plural: "Rubrics and grading", audit: "assign.rubric", hint: "Criteria, points and grading guidance." },
  { key: "feedback", app: "assign_feedback", label: "Feedback plan", plural: "Feedback and revisions", audit: "assign.feedback", hint: "Feedback rounds, revision notes and next steps." },
  { key: "late", app: "assign_late", label: "Late-work rule", plural: "Late work handling", audit: "assign.late", hint: "Late policy, grace days and family contact." },
  { key: "reporting", app: "assign_reporting", label: "Assignment report", plural: "Assignment reporting", audit: "assign.reporting", hint: "Class reporting view, period and audience." },
];

export type AssignmentMeta = {
  class_id?: string;
  assignment_id?: string | null;
  student_name?: string;
  due_at?: string;
  points?: number | null;
  criteria?: string;
  policy?: string;
  period?: string;
  labels?: string[];
  pinned?: boolean;
  shared_with?: string[];
  audience?: string;
  review?: {
    status?: string;
    note?: string;
    reviewer_id?: string;
    reviewer_name?: string;
    at?: string;
  } | null;
  [key: string]: unknown;
};

export const LATE_POLICIES = ["accept", "deduct", "contact_family", "extension"] as const;
export const REVIEW_DECISIONS = ["approved", "changes_requested", "rejected"] as const;
export const AUDIENCES = ["staff", "class", "families"] as const;

export function topicByKey(key: string): AssignmentTopic | undefined {
  return ASSIGNMENT_TOPICS.find((topic) => topic.key === key);
}

export function topicByApp(app: string): AssignmentTopic | undefined {
  return ASSIGNMENT_TOPICS.find((topic) => topic.app === app);
}

export function parseAssignmentMeta(value: string | null | undefined): AssignmentMeta {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as AssignmentMeta) : {};
  } catch {
    return {};
  }
}

export function assignmentLabels(value: unknown): string[] {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 8);
}

export function assignmentIdList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [value];
  return [...new Set(raw.map((item) => String(item ?? "")).filter((item) => /^[A-Za-z0-9_-]{2,80}$/.test(item)))].slice(0, 50);
}

export function dateOnly(value: unknown): string {
  const raw = String(value ?? "").trim().slice(0, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : "";
}
