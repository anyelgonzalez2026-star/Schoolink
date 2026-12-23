/** Shared definitions for the saved analytics workspace records. */
import type { SessionUser } from "@/lib/auth";

export type AnalyticsRecord = {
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

export type TopicKey =
  | "classroom"
  | "dashboard"
  | "district"
  | "assessment"
  | "engagement"
  | "trend"
  | "export"
  | "schedule";

export type FieldType = "text" | "textarea" | "select" | "class" | "checkbox" | "number";

export type TopicField = {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  placeholder?: string;
  options?: Array<{ value: string; label: string }>;
  hint?: string;
};

export type TopicDef = {
  key: TopicKey;
  app: string;
  label: string;
  short: string;
  description: string;
  schoolScope: boolean;
  districtOnly?: boolean;
  adminOnly?: boolean;
  canCreate: boolean;
  fields: TopicField[];
};

const RANGES = [
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "term", label: "Current term" },
];

export const ANALYTICS_TOPICS: TopicDef[] = [
  {
    key: "classroom",
    app: "analytics_classroom_view",
    label: "Classroom analytics",
    short: "Classroom",
    description: "A saved class view with its own metric set, date range and staff sharing.",
    schoolScope: true,
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "focus", label: "Focus", type: "select", options: [
        { value: "overview", label: "Overview" },
        { value: "attendance", label: "Attendance" },
        { value: "grades", label: "Grades" },
        { value: "submissions", label: "Submissions" },
      ] },
      { name: "metrics", label: "Metrics included", type: "text", placeholder: "Attendance, average grade, missing work", hint: "Comma-separated metric names." },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "dashboard",
    app: "analytics_school_dashboard",
    label: "School dashboards",
    short: "Dashboards",
    description: "A reusable school dashboard layout for administrators and selected staff.",
    schoolScope: true,
    adminOnly: true,
    canCreate: true,
    fields: [
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "layout", label: "Layout", type: "select", options: [
        { value: "grid", label: "Grid" },
        { value: "board", label: "Board" },
        { value: "compact", label: "Compact" },
      ] },
      { name: "widgets", label: "Widgets", type: "text", placeholder: "Enrollment, attendance, grades, missing work" },
      { name: "audience", label: "Default audience", type: "select", options: [
        { value: "admins", label: "Administrators" },
        { value: "staff", label: "All staff" },
        { value: "selected", label: "Selected staff" },
      ] },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "district",
    app: "analytics_district_view",
    label: "District analytics",
    short: "District",
    description: "An aggregate district view. It never stores student names.",
    schoolScope: false,
    districtOnly: true,
    canCreate: true,
    fields: [
      { name: "metric", label: "Metric", type: "select", options: [
        { value: "attendance", label: "Attendance" },
        { value: "grades", label: "Average grade" },
        { value: "enrollment", label: "Enrollment" },
        { value: "engagement", label: "Engagement" },
      ] },
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "schools", label: "Schools included", type: "text", placeholder: "All district schools", hint: "Leave blank for all schools in the district." },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "assessment",
    app: "analytics_assessment_view",
    label: "Assessment analysis",
    short: "Assessment",
    description: "A saved assessment analysis with a class, range and analysis focus.",
    schoolScope: true,
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "focus", label: "Analysis focus", type: "text", placeholder: "Question difficulty, standard mastery" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "engagement",
    app: "analytics_engagement_view",
    label: "Engagement reporting",
    short: "Engagement",
    description: "A saved engagement report for lessons, submissions, messages or meetings.",
    schoolScope: true,
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class", required: true },
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "channel", label: "Signal", type: "select", options: [
        { value: "all", label: "All signals" },
        { value: "messages", label: "Messages" },
        { value: "submissions", label: "Submissions" },
        { value: "meetings", label: "Meetings" },
      ] },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "trend",
    app: "analytics_trend_view",
    label: "Trend analysis",
    short: "Trends",
    description: "Compare a metric across two windows with a saved interpretation.",
    schoolScope: true,
    canCreate: true,
    fields: [
      { name: "class_id", label: "Class", type: "class" },
      { name: "metric", label: "Metric", type: "select", options: [
        { value: "grades", label: "Grades" },
        { value: "attendance", label: "Attendance" },
        { value: "engagement", label: "Engagement" },
        { value: "missing", label: "Missing work" },
      ] },
      { name: "window", label: "Window", type: "select", options: [
        { value: "30", label: "30 days" },
        { value: "90", label: "90 days" },
        { value: "180", label: "180 days" },
      ] },
      { name: "compare_to", label: "Compare with", type: "select", options: [
        { value: "previous_term", label: "Previous term" },
        { value: "previous_year", label: "Previous year" },
      ] },
      { name: "notes", label: "Interpretation", type: "textarea" },
    ],
  },
  {
    key: "export",
    app: "analytics_export_view",
    label: "Data exports",
    short: "Exports",
    description: "A saved export definition. Running it downloads a scoped CSV file.",
    schoolScope: true,
    canCreate: true,
    fields: [
      { name: "dataset", label: "Dataset", type: "select", options: [
        { value: "class", label: "Class summary" },
        { value: "attendance", label: "Attendance" },
        { value: "assessments", label: "Assessments" },
        { value: "engagement", label: "Engagement" },
        { value: "trend", label: "Trend" },
      ] },
      { name: "format", label: "Format", type: "select", options: [{ value: "csv", label: "CSV" }] },
      { name: "range", label: "Date range", type: "select", options: RANGES },
      { name: "class_id", label: "Class", type: "class" },
      { name: "notes", label: "Notes", type: "textarea" },
    ],
  },
  {
    key: "schedule",
    app: "report_schedule",
    label: "Report scheduling",
    short: "Schedules",
    description: "Saved report schedules. A person still runs them; automatic delivery needs an external scheduler.",
    schoolScope: true,
    canCreate: false,
    fields: [
      { name: "report_type", label: "Report", type: "select", options: [
        { value: "overview", label: "Overview" },
        { value: "attendance", label: "Attendance" },
        { value: "grades", label: "Grades" },
        { value: "assessments", label: "Assessments" },
        { value: "engagement", label: "Engagement" },
        { value: "trend", label: "Trend" },
      ] },
      { name: "frequency", label: "Frequency", type: "select", options: [
        { value: "weekly", label: "Weekly" },
        { value: "monthly", label: "Monthly" },
      ] },
      { name: "note", label: "Note", type: "textarea" },
    ],
  },
];

export function topicByKey(key: string | undefined): TopicDef {
  return ANALYTICS_TOPICS.find((topic) => topic.key === key) || ANALYTICS_TOPICS[0];
}

export function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function rangeValue(value: unknown): string {
  const text = String(value ?? "");
  return ["30", "90", "term"].includes(text) ? text : "90";
}

export function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

function sharedWith(meta: Record<string, unknown>): string[] {
  return stringList(meta.shared_with);
}

/** Read permission for a stored analytics record. Class ids must already be authorized. */
export function canReadAnalyticsRecord(
  user: SessionUser,
  record: AnalyticsRecord,
  classIds: Set<string>
): boolean {
  const meta = parseJsonObject(record.meta);
  if (record.school_id === null) {
    if (user.role !== "district_admin" || !user.district_id) return false;
    if (record.owner_id === user.id) return true;
    if (String(meta.district_id || "") !== user.district_id) return false;
    return sharedWith(meta).includes(user.id);
  }
  if (!user.school_id || record.school_id !== user.school_id) return false;
  if (record.owner_id === user.id) return true;
  if (user.role === "district_admin" || user.role === "student" || user.role === "parent") return false;
  if (sharedWith(meta).includes(user.id)) return true;
  if (user.role === "admin" || user.role === "principal") return true;
  if (record.visibility === "school" || record.visibility === "staff") return true;
  if (record.visibility === "class" && meta.class_id && classIds.has(String(meta.class_id))) return true;
  return false;
}

export function canManageAnalyticsRecord(user: SessionUser, record: AnalyticsRecord): boolean {
  if (record.owner_id === user.id) return true;
  if (record.school_id === null) return false;
  return !!user.school_id && record.school_id === user.school_id && (user.role === "admin" || user.role === "principal");
}
