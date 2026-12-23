import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, type SessionUser } from "@/lib/auth";

export type StudySetRow = {
  id: string;
  school_id: string | null;
  owner_id: string;
  title: string;
  subject: string | null;
  description: string | null;
  visibility: string;
  created_at: string;
};

export type StudySetListItem = StudySetRow & {
  owner_name: string;
  card_count: number;
  due_count: number;
  class_name: string | null;
};

export type StudyShareRow = {
  id: string;
  title: string;
  status: string;
  meta: string | null;
  created_at: string;
};

export type StudyGoalMeta = {
  target_reviews?: number;
  target_cards?: number;
  due_date?: string | null;
  note?: string;
};

export type StudySessionMeta = {
  set_id?: string | null;
  set_title?: string | null;
  scheduled_at?: string;
  minutes?: number;
  note?: string;
};

export function cleanText(value: unknown, max = 500): string {
  return String(value ?? "").trim().slice(0, max);
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function isStudySetOwner(user: SessionUser, set: Pick<StudySetRow, "owner_id">): boolean {
  return set.owner_id === user.id || isSchoolAdmin(user);
}

async function sharesFor(setId: string, schoolId: string): Promise<Array<{ id: string; class_id: string; title: string }>> {
  const rows = await all<{ id: string; title: string; meta: string | null }>(
    `SELECT id, title, meta FROM records
     WHERE app = 'study_share' AND school_id = ? AND status = 'active'
       AND meta::jsonb ->> 'set_id' = ?
     ORDER BY created_at`,
    schoolId, setId
  );
  const output: Array<{ id: string; class_id: string; title: string }> = [];
  for (const row of rows) {
    const meta = parseJson<{ class_id?: string; class_name?: string }>(row.meta, {});
    if (meta.class_id) output.push({ id: row.id, class_id: meta.class_id, title: meta.class_name || row.title });
  }
  return output;
}

/**
 * One authorization rule shared by pages and actions. A school set is visible
 * to its school. A class set is visible to staff and to students enrolled in
 * one of its shared classes. Legacy class sets without share rows remain
 * visible to students in the school so existing sets do not disappear.
 */
export async function canViewStudySet(user: SessionUser, set: StudySetRow): Promise<boolean> {
  if (set.owner_id === user.id) return true;
  if (!user.school_id || set.school_id !== user.school_id) return false;
  if (user.role === "district_admin") return false;
  if (isSchoolAdmin(user)) return true;
  if (set.visibility === "school") return true;
  if (set.visibility === "private") return false;
  if (set.visibility !== "class") return false;
  if (isStaff(user)) return true;

  const shares = await sharesFor(set.id, set.school_id);
  if (!shares.length) return true;
  const classIds = [...new Set(shares.map((s) => s.class_id))];
  if (!classIds.length) return true;

  if (user.role === "student") {
    return !!await one(
      `SELECT 1 FROM enrollments WHERE user_id = ? AND status = 'enrolled'
       AND class_id IN (${classIds.map(() => "?").join(",")}) LIMIT 1`,
      user.id, ...classIds
    );
  }
  if (user.role === "parent") {
    const kids = (await all<{ id: string }>(
      "SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id
    )).map((row) => row.id);
    if (!kids.length) return false;
    return !!await one(
      `SELECT 1 FROM enrollments WHERE status = 'enrolled'
       AND user_id IN (${kids.map(() => "?").join(",")})
       AND class_id IN (${classIds.map(() => "?").join(",")}) LIMIT 1`,
      ...kids, ...classIds
    );
  }
  return false;
}

export async function getViewableStudySet(user: SessionUser, setId: string): Promise<StudySetRow | null> {
  if (!setId) return null;
  const set = await one<StudySetRow>(
    "SELECT id, school_id, owner_id, title, subject, description, visibility, created_at FROM study_sets WHERE id = ?",
    setId
  );
  if (!set) return null;
  return (await canViewStudySet(user, set)) ? set : null;
}

export async function studyShares(setId: string, schoolId: string) {
  return sharesFor(setId, schoolId);
}

/**
 * A single query feeds the library and the set list. It applies school scope,
 * owner/admin access, school visibility, class-share enrollment, search,
 * subject and class filters.
 */
export async function visibleStudySets(
  user: SessionUser,
  options: { q?: string; subject?: string; classId?: string } = {}
): Promise<StudySetListItem[]> {
  if (!user.school_id || user.role === "district_admin") return [];
  const q = cleanText(options.q, 100).toLowerCase();
  const subject = cleanText(options.subject, 80);
  const classId = cleanText(options.classId, 80);
  const parent = user.role === "parent" ? 1 : 0;
  const clauses = [
    "ss.school_id = ?",
    `(
      ss.owner_id = ?
      OR ? = 1
      OR ss.visibility = 'school'
      OR (
        ss.visibility = 'class' AND (
          ? = 1
          OR NOT EXISTS (
            SELECT 1 FROM records sh
            WHERE sh.app = 'study_share' AND sh.school_id = ss.school_id
              AND sh.status = 'active' AND sh.meta::jsonb ->> 'set_id' = ss.id
          )
          OR EXISTS (
            SELECT 1 FROM records sh
            JOIN enrollments e ON e.class_id = (sh.meta::jsonb ->> 'class_id')
            WHERE sh.app = 'study_share' AND sh.school_id = ss.school_id
              AND sh.status = 'active' AND sh.meta::jsonb ->> 'set_id' = ss.id
              AND e.user_id = ? AND e.status = 'enrolled'
          )
          OR (
            ? = 1 AND EXISTS (
              SELECT 1 FROM records sh
              JOIN enrollments e ON e.class_id = (sh.meta::jsonb ->> 'class_id')
              JOIN parent_links pl ON pl.student_id = e.user_id
              WHERE sh.app = 'study_share' AND sh.school_id = ss.school_id
                AND sh.status = 'active' AND sh.meta::jsonb ->> 'set_id' = ss.id
                AND pl.parent_id = ? AND pl.status = 'verified' AND e.status = 'enrolled'
            )
          )
        )
      )
    )`,
  ];
  const params: unknown[] = [
    user.school_id, user.id, isSchoolAdmin(user) ? 1 : 0, isStaff(user) ? 1 : 0, user.id, parent, user.id,
  ];
  if (q) {
    clauses.push("(lower(ss.title) LIKE ? OR lower(COALESCE(ss.description, '')) LIKE ? OR lower(COALESCE(ss.subject, '')) LIKE ?)");
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (subject) {
    clauses.push("ss.subject = ?");
    params.push(subject);
  }
  if (classId) {
    clauses.push(`EXISTS (
      SELECT 1 FROM records sh WHERE sh.app = 'study_share' AND sh.school_id = ss.school_id
        AND sh.status = 'active' AND sh.meta::jsonb ->> 'set_id' = ss.id
        AND sh.meta::jsonb ->> 'class_id' = ?
    )`);
    params.push(classId);
  }

  return all<StudySetListItem>(
    `SELECT ss.id, ss.school_id, ss.owner_id, ss.title, ss.subject, ss.description, ss.visibility, ss.created_at,
       u.name AS owner_name,
       (SELECT COUNT(*)::int FROM cards c WHERE c.set_id = ss.id) AS card_count,
       (SELECT COUNT(*)::int FROM cards c WHERE c.set_id = ss.id AND (c.due_at IS NULL OR c.due_at <= now())) AS due_count,
       (SELECT MIN(c.name) FROM records sh JOIN classes c ON c.id = (sh.meta::jsonb ->> 'class_id')
          WHERE sh.app = 'study_share' AND sh.status = 'active' AND sh.meta::jsonb ->> 'set_id' = ss.id) AS class_name
     FROM study_sets ss JOIN users u ON u.id = ss.owner_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY (ss.owner_id = ?) DESC, ss.created_at DESC
     LIMIT 200`,
    ...params, user.id
  );
}

export function parseBulkCards(raw: unknown): Array<{ front: string; back: string }> {
  const text = String(raw ?? "").replace(/^\uFEFF/, "");
  const output: Array<{ front: string; back: string }> = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\t|\|/);
    if (parts.length < 2) continue;
    const front = cleanText(parts.shift(), 1000);
    const back = cleanText(parts.join(" | "), 1000);
    if (!front || !back) continue;
    output.push({ front, back });
    if (output.length >= 200) break;
  }
  return output;
}

export type StudyReviewRow = { rating: number; created_at: string };

export function reviewStats(reviews: StudyReviewRow[]) {
  const total = reviews.length;
  const correct = reviews.filter((r) => Number(r.rating) >= 3).length;
  const average = total ? reviews.reduce((sum, r) => sum + Number(r.rating), 0) / total : null;
  const days = [...new Set(reviews.map((r) => String(r.created_at).slice(0, 10)))].sort().reverse();
  let streak = 0;
  const today = new Date();
  for (let i = 0; i < 365; i++) {
    const day = new Date(today.getTime() - i * 86400000).toISOString().slice(0, 10);
    if (days.includes(day)) streak += 1;
    else if (i === 0) continue;
    else break;
  }
  return {
    total,
    accuracy: total ? Math.round((correct / total) * 100) : null,
    average: average == null ? null : Math.round(average * 10) / 10,
    streak,
    days,
  };
}

export function lastDays(count = 14): string[] {
  const today = new Date();
  return Array.from({ length: count }, (_, i) =>
    new Date(today.getTime() - (count - 1 - i) * 86400000).toISOString().slice(0, 10)
  );
}
