export type GovernanceKind = "profile" | "staff" | "role" | "setting" | "reportdef" | "audit_review";

export type GovernanceFieldType = "text" | "textarea" | "select" | "number" | "date" | "user" | "audit";

export type GovernanceField = {
  name: string;
  label: string;
  type: GovernanceFieldType;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
  placeholder?: string;
  rows?: number;
  min?: number;
  max?: number;
};

export type GovernanceKindConfig = {
  key: GovernanceKind;
  app: string;
  label: string;
  singular: string;
  description: string;
  fields: GovernanceField[];
  reportable: boolean;
  reviewable: boolean;
  shareable: boolean;
};

const STAFF_FIELDS: GovernanceField[] = [
  { name: "staff_id", label: "Staff member", type: "user", required: true },
  { name: "title", label: "Directory title", type: "text", required: true, placeholder: "e.g. Science department lead" },
  { name: "department", label: "Department", type: "text", placeholder: "Science" },
  { name: "room", label: "Room", type: "text", placeholder: "Lab 204" },
  { name: "phone", label: "School phone", type: "text", placeholder: "555-0142" },
  { name: "subjects", label: "Subjects", type: "text", placeholder: "Biology, Chemistry" },
  { name: "bio", label: "Directory note", type: "textarea", rows: 3, placeholder: "Office hours, roles and other directory information." },
];

export const GOVERNANCE_KINDS: Record<GovernanceKind, GovernanceKindConfig> = {
  profile: {
    key: "profile",
    app: "admin_school_profile",
    label: "School profile versions",
    singular: "profile version",
    description: "A reviewed public description of the school. Created and approved here; the live school record is changed only from School settings.",
    fields: [
      { name: "title", label: "Profile headline", type: "text", required: true, placeholder: "Northfield Academy" },
      { name: "mission", label: "Mission", type: "textarea", required: true, rows: 4 },
      { name: "contact_email", label: "Public contact email", type: "text", placeholder: "office@school.example" },
      { name: "phone", label: "Public phone", type: "text" },
      { name: "website", label: "Website", type: "text", placeholder: "https://school.example" },
      { name: "address", label: "Address", type: "text" },
    ],
    reportable: false,
    reviewable: true,
    shareable: true,
  },
  staff: {
    key: "staff",
    app: "admin_staff_record",
    label: "Staff directory",
    singular: "staff directory entry",
    description: "Directory entries attached to an active staff account in this school. A staff member can be listed only once.",
    fields: STAFF_FIELDS,
    reportable: false,
    reviewable: true,
    shareable: true,
  },
  role: {
    key: "role",
    app: "admin_role_definition",
    label: "Role definitions",
    singular: "role definition",
    description: "A named set of school permissions for review. This is stored policy; it does not change runtime access by itself.",
    fields: [
      { name: "title", label: "Role name", type: "text", required: true, placeholder: "Department head" },
      { name: "role_key", label: "Stable key", type: "text", required: true, placeholder: "department_head" },
      { name: "permissions", label: "Permissions", type: "textarea", required: true, rows: 3, placeholder: "View school analytics, review policies, manage staff directory" },
      { name: "description", label: "Purpose", type: "textarea", rows: 3 },
      { name: "active", label: "State", type: "select", options: [{ value: "active", label: "Active definition" }, { value: "inactive", label: "Inactive definition" }] },
    ],
    reportable: true,
    reviewable: true,
    shareable: true,
  },
  setting: {
    key: "setting",
    app: "admin_school_setting",
    label: "School-wide settings",
    singular: "school-wide setting",
    description: "A documented default for the school. Saving a value records policy; it is not applied to live features automatically.",
    fields: [
      { name: "title", label: "Setting name", type: "text", required: true, placeholder: "Default assignment visibility" },
      { name: "setting_key", label: "Stable key", type: "text", required: true, placeholder: "assignment_visibility" },
      { name: "value", label: "Value", type: "text", required: true, placeholder: "class" },
      { name: "category", label: "Category", type: "select", options: [
        { value: "general", label: "General" },
        { value: "teaching", label: "Teaching" },
        { value: "privacy", label: "Privacy" },
        { value: "communication", label: "Communication" },
        { value: "storage", label: "Storage" },
      ] },
      { name: "notes", label: "Notes", type: "textarea", rows: 3 },
    ],
    reportable: true,
    reviewable: true,
    shareable: true,
  },
  reportdef: {
    key: "reportdef",
    app: "admin_report_definition",
    label: "Reporting definitions",
    singular: "report definition",
    description: "A saved definition for a school report: what to include, how often, and who receives it. Delivery still needs an external scheduler.",
    fields: [
      { name: "title", label: "Report name", type: "text", required: true, placeholder: "Weekly attendance summary" },
      { name: "report_type", label: "Report type", type: "select", options: [
        { value: "attendance", label: "Attendance" },
        { value: "grades", label: "Grades" },
        { value: "engagement", label: "Engagement" },
        { value: "operations", label: "Operations" },
        { value: "enrollment", label: "Enrollment" },
      ] },
      { name: "frequency", label: "Frequency", type: "select", options: [
        { value: "once", label: "One time" },
        { value: "weekly", label: "Weekly" },
        { value: "monthly", label: "Monthly" },
      ] },
      { name: "recipients", label: "Recipients", type: "text", placeholder: "Names or role names" },
      { name: "definition", label: "Definition", type: "textarea", required: true, rows: 4, placeholder: "Include grade 10, last 30 days, group by class." },
    ],
    reportable: false,
    reviewable: true,
    shareable: true,
  },
  audit_review: {
    key: "audit_review",
    app: "admin_audit_review",
    label: "Audit reviews",
    singular: "audit review",
    description: "A review note attached to a real audit entry in this school. The audit log itself stays read-only.",
    fields: [
      { name: "audit_id", label: "Audit entry", type: "audit", required: true },
      { name: "title", label: "Review title", type: "text", required: true, placeholder: "Review of grade change" },
      { name: "severity", label: "Severity", type: "select", options: [
        { value: "low", label: "Low" },
        { value: "normal", label: "Normal" },
        { value: "high", label: "High" },
      ] },
      { name: "finding", label: "Finding", type: "textarea", required: true, rows: 4 },
      { name: "remediation", label: "Remediation", type: "textarea", rows: 3 },
      { name: "state", label: "Review state", type: "select", options: [
        { value: "open", label: "Open" },
        { value: "in_review", label: "In review" },
        { value: "resolved", label: "Resolved" },
      ] },
    ],
    reportable: true,
    reviewable: true,
    shareable: true,
  },
};

export const GOVERNANCE_ORDER: GovernanceKind[] = ["profile", "staff", "role", "setting", "reportdef", "audit_review"];

export function governanceKind(value: unknown): GovernanceKind {
  const text = String(value ?? "");
  return (GOVERNANCE_ORDER as string[]).includes(text) ? (text as GovernanceKind) : "profile";
}

export function parseObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function textValue(value: unknown, max = 400): string {
  return String(value ?? "").trim().slice(0, max);
}

export function governanceFields(kind: GovernanceKind, formData: FormData): Record<string, string> {
  const config = GOVERNANCE_KINDS[kind];
  const out: Record<string, string> = {};
  for (const field of config.fields) {
    if (field.type === "select") {
      const value = textValue(formData.get(field.name), 80);
      out[field.name] = field.options?.some((option) => option.value === value) ? value : field.options?.[0]?.value ?? "";
      continue;
    }
    if (field.type === "audit") {
      out[field.name] = textValue(formData.get(field.name), 80);
      continue;
    }
    if (field.type === "user") {
      out[field.name] = textValue(formData.get(field.name), 80);
      continue;
    }
    if (field.type === "textarea") {
      out[field.name] = textValue(formData.get(field.name), 6000);
      continue;
    }
    out[field.name] = textValue(formData.get(field.name), field.name === "title" ? 180 : 300);
  }
  return out;
}

export function governanceSubtitle(kind: GovernanceKind, values: Record<string, string>): string | null {
  if (kind === "staff") return [values.title, values.department].filter(Boolean).join(" · ") || null;
  if (kind === "role") return values.role_key || null;
  if (kind === "setting") return [values.setting_key, values.value].filter(Boolean).join(" = ") || null;
  if (kind === "reportdef") return [values.report_type, values.frequency].filter(Boolean).join(" · ") || null;
  if (kind === "audit_review") return [values.severity, values.state].filter(Boolean).join(" · ") || null;
  if (kind === "profile") return values.contact_email || null;
  return null;
}
