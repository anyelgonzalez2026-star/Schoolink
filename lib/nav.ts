import type { IconName } from "@/components/icons";
import type { SessionUser } from "./auth";

export type NavItem = { href: string; label: string; icon: IconName; roles?: string[] };
export type NavSection = { title: string; items: NavItem[] };

const STAFF = ["teacher", "principal", "admin", "librarian", "counselor", "it_admin", "substitute", "assistant"];
const ADMIN = ["admin", "principal"];

export const NAV: NavSection[] = [
  {
    title: "Overview",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
      { href: "/onboarding", label: "School access", icon: "school" },
      { href: "/notifications", label: "Notifications", icon: "bell" },
      { href: "/planner", label: "Planner", icon: "planner" },
    ],
  },
  {
    title: "Learn",
    items: [
      { href: "/classroom", label: "Classroom", icon: "classroom", roles: [...STAFF, "student", "parent"] },
      { href: "/learning-paths", label: "Learning Paths", icon: "academy", roles: [...STAFF, "student", "parent"] },
      { href: "/assignments", label: "Assignments", icon: "assignments", roles: [...STAFF, "student", "parent"] },
      { href: "/study", label: "Study", icon: "study" },
      { href: "/academy", label: "Academy", icon: "academy" },
      { href: "/library", label: "Library", icon: "library" },
      { href: "/read", label: "Read", icon: "read" },
      { href: "/math", label: "Math", icon: "math" },
      { href: "/science", label: "Science", icon: "science" },
      { href: "/play", label: "Play", icon: "play" },
      { href: "/assess", label: "Assess", icon: "assess" },
      { href: "/progress", label: "Progress", icon: "progress", roles: [...STAFF, "student", "parent"] },
      { href: "/special-learning", label: "Special Learning", icon: "accessibility" },
    ],
  },
  {
    title: "Create",
    items: [
      { href: "/teacher-tools", label: "Teacher Tools", icon: "bookOpen", roles: [...STAFF] },
      { href: "/drive", label: "Drive", icon: "drive" },
      { href: "/docs", label: "Docs", icon: "docs" },
      { href: "/slides", label: "Slides", icon: "slides" },
      { href: "/studio", label: "Studio", icon: "studio" },
      { href: "/whiteboard", label: "Whiteboard", icon: "whiteboard" },
      { href: "/notes", label: "Notes", icon: "notes" },
    ],
  },
  {
    title: "Connect",
    items: [
      { href: "/connect", label: "Connect", icon: "connect" },
      { href: "/meetings", label: "Meetings", icon: "meetings" },
      { href: "/calendar", label: "Calendar", icon: "calendar" },
      { href: "/scheduling", label: "Scheduling", icon: "calendar", roles: [...STAFF, "student", "parent"] },
      { href: "/events", label: "Events", icon: "events" },
      { href: "/directory", label: "Directory", icon: "directory" },
    ],
  },
  {
    title: "Organize",
    items: [
      { href: "/attendance", label: "Attendance", icon: "attendance", roles: [...STAFF] },
      { href: "/portfolio", label: "Portfolio", icon: "portfolio" },
      { href: "/forms", label: "Forms", icon: "forms" },
      { href: "/certificates", label: "Certificates", icon: "certificates" },
      { href: "/clubs", label: "Clubs", icon: "clubs" },
      { href: "/research", label: "Research", icon: "bookOpen" },
      { href: "/career", label: "Career", icon: "target" },
      { href: "/reports", label: "Reports", icon: "reports", roles: [...STAFF, "district_admin"] },
      { href: "/analytics", label: "Analytics", icon: "reports", roles: [...STAFF, "student", "parent", "district_admin"] },
    ],
  },
  {
    title: "Intelligence",
    items: [
      { href: "/agents", label: "Schoolink Agents", icon: "agents" },
      { href: "/translate", label: "Translate", icon: "globe" },
    ],
  },
  {
    title: "Administration",
    items: [
      { href: "/admin", label: "Administration", icon: "admin", roles: ADMIN },
      { href: "/admin?tab=policies", label: "Policies", icon: "shield", roles: [...STAFF, "student", "parent"] },
      { href: "/districts", label: "Districts", icon: "districts", roles: ["district_admin"] },
      { href: "/marketplace", label: "Marketplace", icon: "marketplace" },
      { href: "/integrations", label: "Integrations", icon: "globe", roles: [...STAFF] },
      { href: "/customize", label: "Customize", icon: "settings" },
      { href: "/registry", label: "Feature Registry", icon: "registry", roles: ["admin", "principal", "it_admin"] },
      { href: "/accessibility", label: "Accessibility", icon: "accessibility" },
      { href: "/settings", label: "Settings", icon: "settings" },
    ],
  },
];

/** Personal apps stay open while a school membership is pending. */
const PERSONAL_HREFS = new Set([
  "/dashboard", "/onboarding", "/notifications", "/planner", "/study", "/math", "/science",
  "/read", "/drive", "/docs", "/slides", "/studio", "/whiteboard", "/notes", "/calendar",
  "/portfolio", "/research", "/career", "/translate", "/agents", "/settings", "/accessibility", "/help",
]);

export function navFor(user: SessionUser): NavSection[] {
  const verifiedMember = user.membership_status === "verified" && (!!user.school_id || user.role === "district_admin");
  return NAV.map((section) => ({
    ...section,
    items: section.items.filter((item) => {
      if (item.roles && !item.roles.includes(user.role)) return false;
      if (item.href === "/onboarding") return true;
      if (!verifiedMember && !PERSONAL_HREFS.has(item.href)) return false;
      return true;
    }),
  })).filter((s) => s.items.length);
}

export function isActive(pathname: string, href: string): boolean {
  if (href === "/dashboard") return pathname === "/dashboard";
  return pathname === href || pathname.startsWith(`${href}/`);
}
