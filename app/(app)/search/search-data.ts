import { all } from "@/lib/db";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";
import type { IconName } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const SEARCH_CATEGORIES = [
  { value: "all", label: "Everything" },
  { value: "classes", label: "Classes" },
  { value: "assignments", label: "Assignments" },
  { value: "docs", label: "Docs" },
  { value: "drive", label: "Drive" },
  { value: "library", label: "Library" },
  { value: "workspace", label: "Workspace" },
  { value: "people", label: "People" },
] as const;

export type SearchCategory = (typeof SEARCH_CATEGORIES)[number]["value"];

export type SearchResult = {
  category: Exclude<SearchCategory, "all">;
  group: string;
  title: string;
  sub: string;
  href: string;
  icon: IconName;
};

export function parseSearchCategory(value: string | undefined): SearchCategory {
  return SEARCH_CATEGORIES.some((item) => item.value === value) ? (value as SearchCategory) : "all";
}

/**
 * Run one authorization-scoped search. The page and CSV export use this same
 * function so an export can never show a row the user cannot see on screen.
 */
export async function searchForUser(user: SessionUser, rawTerm: string, category: SearchCategory = "all"): Promise<SearchResult[]> {
  const term = rawTerm.trim().slice(0, 120);
  const like = `%${term.toLowerCase()}%`;
  const results: SearchResult[] = [];
  if (term.length < 2 || !user.school_id) return results;

  const allCategories = category === "all";
  if ((allCategories || category === "classes") && ["student", "teacher", "parent", "admin", "principal", "counselor", "it_admin", "assistant"].includes(user.role)) {
    const rows = await all<Record<string, string>>(
      `SELECT DISTINCT c.id, c.name, c.subject FROM classes c LEFT JOIN enrollments e ON e.class_id = c.id
       WHERE c.school_id = ? AND c.archived = 0 AND (lower(c.name) LIKE ? OR lower(c.subject) LIKE ?)
         AND (c.teacher_id = ? OR e.user_id = ? OR ? = 1 OR EXISTS (SELECT 1 FROM parent_links pl JOIN enrollments e2 ON e2.user_id = pl.student_id WHERE e2.class_id = c.id AND pl.parent_id = ? AND pl.status = 'verified'))`,
      user.school_id, like, like, user.id, user.id, isSchoolAdmin(user) ? 1 : 0, user.id
    );
    for (const c of rows) results.push({ category: "classes", group: "Classes", title: c.name, sub: c.subject || "", href: `/classroom/${c.id}`, icon: "classroom" });
  }

  if ((allCategories || category === "assignments") && ["student", "teacher", "parent", "admin", "principal", "counselor", "it_admin", "assistant"].includes(user.role)) {
    const rows = await all<Record<string, string>>(
      `SELECT a.id, a.title, c.name AS class_name FROM assignments a JOIN classes c ON c.id = a.class_id
       WHERE a.school_id = ? AND (lower(a.title) LIKE ? OR lower(a.instructions) LIKE ?) AND (
         c.teacher_id = ? OR EXISTS (SELECT 1 FROM enrollments e WHERE e.class_id = c.id AND e.user_id = ?) OR ? = 1
         OR EXISTS (SELECT 1 FROM parent_links pl JOIN enrollments e2 ON e2.user_id = pl.student_id WHERE e2.class_id = c.id AND pl.parent_id = ? AND pl.status = 'verified'))`,
      user.school_id, like, like, user.id, user.id, isSchoolAdmin(user) ? 1 : 0, user.id
    );
    for (const a of rows) results.push({ category: "assignments", group: "Assignments", title: a.title, sub: a.class_name, href: `/assignments/${a.id}`, icon: "assignments" });
  }

  if (allCategories || category === "docs") {
    const rows = await all<Record<string, string>>(
      `SELECT id, title, updated_at FROM docs WHERE (school_id = ? OR owner_id = ?) AND (owner_id = ? OR visibility IN ('school','class'))
         AND (lower(title) LIKE ? OR lower(content) LIKE ?) LIMIT 10`,
      user.school_id, user.school_id, user.id, like, like
    );
    for (const d of rows) results.push({ category: "docs", group: "Docs", title: d.title, sub: `Updated ${formatDate(d.updated_at)}`, href: `/docs/${d.id}`, icon: "docs" });
  }

  if (allCategories || category === "drive") {
    const rows = await all<Record<string, string>>(
      `SELECT id, name, size FROM files WHERE school_id = ? AND deleted_at IS NULL AND (owner_id = ? OR visibility IN ('school','class') OR ? = 1)
         AND lower(name) LIKE ? LIMIT 10`,
      user.school_id, user.id, ["admin", "principal", "it_admin"].includes(user.role) ? 1 : 0, like
    );
    for (const f of rows) results.push({ category: "drive", group: "Drive", title: f.name, sub: `${Math.round(Number(f.size) / 1024)} KB`, href: "/drive", icon: "drive" });
  }

  if (allCategories || category === "library") {
    const rows = await all<Record<string, string>>(
      `SELECT id, title, author FROM books WHERE school_id = ? AND (lower(title) LIKE ? OR lower(author) LIKE ? OR lower(genre) LIKE ?) LIMIT 10`,
      user.school_id, like, like, like
    );
    for (const b of rows) results.push({ category: "library", group: "Library", title: b.title, sub: b.author || "", href: "/library", icon: "library" });
  }

  if (allCategories || category === "workspace") {
    const rows = await all<Record<string, string>>(
      `SELECT id, app, title, subtitle FROM records WHERE school_id = ? AND app <> 'saved_search' AND (owner_id = ? OR visibility IN ('school','public'))
         AND (lower(title) LIKE ? OR lower(body) LIKE ?) LIMIT 10`,
      user.school_id, user.id, like, like
    );
    for (const r of rows) results.push({ category: "workspace", group: "Workspace", title: r.title, sub: `${r.app} · ${r.subtitle || ""}`, href: `/${r.app === "notes" ? "notes" : r.app}`, icon: "file" });
  }

  if ((allCategories || category === "people") && (isStaff(user) || user.role === "student")) {
    const rows = await all<Record<string, string>>(
      `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND (lower(name) LIKE ? OR lower(email) LIKE ?) LIMIT 8`,
      user.school_id, like, like
    );
    for (const p of rows) results.push({ category: "people", group: "People", title: p.name, sub: p.role.replace("_", " "), href: `/directory?q=${encodeURIComponent(p.name)}`, icon: "directory" });
  }

  return results;
}

export function searchCategoryLabel(value: SearchCategory): string {
  return SEARCH_CATEGORIES.find((item) => item.value === value)?.label || "Everything";
}
