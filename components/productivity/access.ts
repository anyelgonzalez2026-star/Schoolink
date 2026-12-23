import type { SessionUser } from "@/lib/auth";
import { canAccessClass, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";

export type DocRow = {
  id: string; school_id: string | null; owner_id: string; title: string; content: string;
  visibility: string; class_id: string | null; created_at: string; updated_at: string;
  owner_name?: string;
};

export type FileRow = {
  id: string; school_id: string | null; owner_id: string; folder_id: string | null; name: string;
  mime: string; size: number; storage_key: string; storage_bucket: string; visibility: string; class_id: string | null;
  starred: number; deleted_at: string | null; created_at: string; owner_name?: string;
};

async function docSharePermission(user: SessionUser, docId: string): Promise<"view" | "edit" | null> {
  if (!user.school_id) return null;
  const share = await one<{ meta: string | null }>(
    `SELECT meta FROM records WHERE app = 'doc_share' AND school_id = ? AND status = 'active'
       AND (meta::jsonb ->> 'doc_id') = ? AND (meta::jsonb ->> 'user_id') = ? LIMIT 1`,
    user.school_id, docId, user.id
  );
  if (!share) return null;
  try { return JSON.parse(share.meta || "{}").permission === "edit" ? "edit" : "view"; } catch { return "view"; }
}

export async function canReadDoc(user: SessionUser, doc: DocRow): Promise<boolean> {
  if (doc.owner_id === user.id) return true;
  if (!user.school_id || doc.school_id !== user.school_id) return false;
  if (await docSharePermission(user, doc.id)) return true;
  if (isSchoolAdmin(user) || user.role === "it_admin") return true;
  if (doc.visibility === "school") return true;
  if (doc.visibility === "class" && doc.class_id) return canAccessClass(user, doc.class_id);
  return false;
}

export async function canEditDoc(user: SessionUser, doc: DocRow): Promise<boolean> {
  if (doc.owner_id === user.id) return true;
  if (!user.school_id || doc.school_id !== user.school_id) return false;
  if (isSchoolAdmin(user)) return true;
  return (await docSharePermission(user, doc.id)) === "edit";
}

async function canReadSubmissionFile(user: SessionUser, file: FileRow): Promise<boolean> {
  if (!user.school_id || (!isStaff(user) && user.role !== "parent")) return false;
  const rows = await all<{ student_id: string; class_id: string; school_id: string; teacher_id: string; file_ids: string | null }>(
    `SELECT s.student_id, a.class_id, a.school_id, c.teacher_id, s.file_ids
     FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN classes c ON c.id = a.class_id
     WHERE a.school_id = ? AND s.file_ids LIKE ?`,
    user.school_id, `%${file.id}%`
  );
  const match = rows.find((row) => {
    if (row.student_id !== file.owner_id || row.school_id !== file.school_id) return false;
    try {
      const ids = JSON.parse(row.file_ids || "[]");
      return Array.isArray(ids) && ids.includes(file.id);
    } catch {
      return false;
    }
  });
  if (!match) return false;
  if (user.role === "parent") {
    return !!(await one(
      "SELECT 1 FROM parent_links WHERE parent_id = ? AND student_id = ? AND status = 'verified' LIMIT 1",
      user.id, match.student_id
    ));
  }
  if (match.teacher_id === user.id) return true;
  const coTeacher = await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role IN ('co_teacher','teacher') LIMIT 1",
    match.class_id, user.id
  );
  if (coTeacher) return true;
  return ["admin", "principal", "it_admin", "counselor", "librarian"].includes(user.role);
}

export async function canReadFile(user: SessionUser, file: FileRow, shares: string[] = []): Promise<boolean> {
  if (file.owner_id === user.id) return true;
  if (shares.includes(file.id)) return true;
  if (!user.school_id || file.school_id !== user.school_id) return false;
  if (["admin", "principal", "it_admin"].includes(user.role)) return true;
  if (file.storage_bucket === "student-portfolios") {
    // A school-shared portfolio is for staff and verified family, not other students.
    if (["counselor"].includes(user.role)) return true;
    if (["teacher", "assistant", "substitute"].includes(user.role)) {
      return !!(await one(
        `SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id WHERE e.user_id = ? AND c.teacher_id = ? LIMIT 1`,
        file.owner_id, user.id
      ));
    }
    if (user.role === "parent") {
      return !!(await one(
        "SELECT 1 FROM parent_links WHERE parent_id = ? AND student_id = ? AND status = 'verified' LIMIT 1",
        user.id, file.owner_id
      ));
    }
    return false;
  }
  if (await canReadSubmissionFile(user, file)) return true;
  if (file.visibility === "school") return true;
  if (file.visibility === "class" && file.class_id) return canAccessClass(user, file.class_id);
  return false;
}

export type FileAccessContext = {
  shares: string[];
  classIds: Set<string>;
  portfolioStudentIds: Set<string>;
};

/**
 * Synchronous file check for list pages that already loaded class and family
 * access once. Keeps the same rules as canReadFile without one query per file.
 */
export function canReadFileWithContext(user: SessionUser, file: FileRow, context: FileAccessContext): boolean {
  if (file.owner_id === user.id) return true;
  if (context.shares.includes(file.id)) return true;
  if (!user.school_id || file.school_id !== user.school_id) return false;
  if (["admin", "principal", "it_admin"].includes(user.role)) return true;
  if (file.storage_bucket === "student-portfolios") {
    if (user.role === "counselor") return true;
    if (["teacher", "assistant", "substitute", "parent"].includes(user.role)) {
      return context.portfolioStudentIds.has(file.owner_id);
    }
    return false;
  }
  if (file.visibility === "school") return true;
  if (file.visibility === "class" && file.class_id) return context.classIds.has(file.class_id);
  return false;
}

export function canEditFile(user: SessionUser, file: FileRow, shares: Array<{ file_id: string; permission: string }> = []): boolean {
  if (file.owner_id === user.id) return true;
  if (shares.some((s) => s.file_id === file.id && s.permission === "edit")) return true;
  return !!user.school_id && file.school_id === user.school_id && isSchoolAdmin(user);
}

export function isTextFile(mime: string, name: string): boolean {
  if (mime.startsWith("text/")) return true;
  return /\.(txt|md|csv|json|html|css|js|ts|xml|log)$/i.test(name);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
