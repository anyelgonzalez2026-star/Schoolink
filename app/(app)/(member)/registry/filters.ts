export const REGISTRY_STATUSES = ["Planned", "In Development", "Implemented", "Tested", "Passed", "Blocked"] as const;

export const ROLE_FOCUS = [
  { value: "teaching", label: "Teaching staff", categories: ["Classroom Management", "Assignments and Homework", "Student Learning", "Teacher Tools", "Assessments and Testing", "Flashcards and Quizzes", "Learning Games"] },
  { value: "leadership", label: "School leadership", categories: ["School Administration", "Analytics and Reporting", "Security and Privacy", "Scheduling and Calendars", "Customization and Marketplace", "Integrations"] },
  { value: "family", label: "Students and families", categories: ["Student Learning", "Parent Communication", "Accessibility", "Notifications"] },
  { value: "district", label: "District staff", categories: ["Analytics and Reporting", "School Administration", "Security and Privacy", "Integrations"] },
] as const;

export type RoleFocus = (typeof ROLE_FOCUS)[number]["value"];

export function parseRoleFocus(value: string | undefined): RoleFocus | "" {
  return ROLE_FOCUS.some((item) => item.value === value) ? (value as RoleFocus) : "";
}

export function roleFocusCategories(value: string | undefined): string[] {
  const focus = parseRoleFocus(value);
  return focus ? [...(ROLE_FOCUS.find((item) => item.value === focus)?.categories || [])] : [];
}

export function roleFocusLabel(value: string | undefined): string {
  return ROLE_FOCUS.find((item) => item.value === value)?.label || "All roles";
}

export const STATUS_GUIDE: Record<string, { meaning: string; next: string }> = {
  Planned: {
    meaning: "The feature is specified but implementation has not started.",
    next: "Build the workflow, then add a focused test before moving the status.",
  },
  "In Development": {
    meaning: "Implementation has started but the workflow is not complete.",
    next: "Finish the acceptance criteria and record the remaining gaps.",
  },
  Implemented: {
    meaning: "The workflow exists, but complete preview evidence is not recorded.",
    next: "Run functionality, persistence, authorization and accessibility checks.",
  },
  Tested: {
    meaning: "A test was executed. This is not Passed: every acceptance criterion and relevant regression still needs evidence.",
    next: "Complete the remaining criteria and record the exact deploy and test result.",
  },
  Passed: {
    meaning: "All required acceptance evidence exists, including functionality, persistence, authorization, integration and relevant accessibility.",
    next: "Keep the evidence current when the workflow changes.",
  },
  Blocked: {
    meaning: "An external dependency, credential or decision prevents completion.",
    next: "Record the blocker and the owner action needed to remove it.",
  },
};

export const TOPIC_ROUTES: Record<string, string> = {
  "Personal Calendars": "/calendar",
  "Calendar Sharing": "/calendar",
  "Time Zone Handling": "/settings?tab=language",
  "Translation And Accessibility": "/translate",
  "Classroom Analytics": "/analytics",
  "Report Scheduling": "/reports",
  "District Analytics": "/districts",
  "Lesson Planning": "/teacher-tools",
  "Teaching Materials": "/teacher-tools",
  "Teaching Templates": "/teacher-tools",
  "Teacher Workspace": "/teacher-tools",
  "Workspace Customization": "/customize",
  "Offline Access": "/offline-center",
  "Practice Activities": "/math",
  "Independent Study": "/research",
  "Event Management": "/events",
  "Staff Directory": "/directory",
  "Audit Logging": "/admin?tab=audit",
};

export function topicRoute(topic: string): string | null {
  return TOPIC_ROUTES[topic] || null;
}
