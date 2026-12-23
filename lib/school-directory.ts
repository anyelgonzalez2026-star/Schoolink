import { all, one } from "./db";

export const DIRECTORY_TYPES = [
  "Public school",
  "Private school",
  "Charter school",
  "Elementary school",
  "Middle school",
  "High school",
  "College",
  "University",
  "Vocational institution",
  "Adult education institution",
] as const;

export const DIRECTORY_LEVELS = [
  "Elementary",
  "Middle",
  "High",
  "Higher education",
  "Vocational",
  "Adult education",
] as const;

export const DIRECTORY_PAGE_SIZE = 24;

/** True only for rows added or corrected through Schoolink administrator review, not official registers. */
export function isAdminReviewedSource(sourceName: string | null | undefined): boolean {
  return (sourceName || "").toLowerCase().startsWith("schoolink administrator");
}

export function directoryBadgeLabel(school: { verified: number | boolean; source_name?: string | null }): string {
  if (school.verified) return "Verified source";
  return isAdminReviewedSource(school.source_name) ? "Schoolink reviewed" : "Community listing";
}

export type DirectoryRow = {
  id: string;
  name: string;
  country: string;
  country_code: string;
  region: string | null;
  city: string;
  school_type: string;
  levels: string;
  website: string | null;
  source_name: string | null;
  source_url: string | null;
  source_id: string | null;
  verified: number;
  status: string;
};

export type DirectoryQuery = {
  q?: string;
  country?: string;
  region?: string;
  type?: string;
  level?: string;
  page?: number | string;
};

export type DirectorySearch = {
  rows: DirectoryRow[];
  total: number;
  page: number;
  pages: number;
  pageSize: number;
};

function pageNumber(value: number | string | undefined): number {
  const parsed = Number.parseInt(String(value ?? "1"), 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 5000) : 1;
}

/** Server-side search over the sourced global directory. Indexed and paginated. */
export async function searchDirectory(input: DirectoryQuery): Promise<DirectorySearch> {
  const q = String(input.q || "").trim().slice(0, 120).toLowerCase();
  const country = String(input.country || "").trim().toUpperCase().slice(0, 2);
  const region = String(input.region || "").trim().slice(0, 120).toLowerCase();
  const type = String(input.type || "").trim().slice(0, 60);
  const level = String(input.level || "").trim().slice(0, 40);
  const page = pageNumber(input.page);
  const where: string[] = ["status = 'published'"];
  const args: unknown[] = [];
  if (q) {
    where.push("lower(name || ' ' || city || ' ' || coalesce(region, '') || ' ' || country || ' ' || coalesce(school_type, '')) LIKE ?");
    args.push(`%${q}%`);
  }
  if (country) {
    where.push("country_code = ?");
    args.push(country);
  }
  if (region) {
    where.push("lower(coalesce(region, '')) LIKE ?");
    args.push(`%${region}%`);
  }
  if (type) {
    where.push("school_type = ?");
    args.push(type);
  }
  if (level) {
    where.push("levels LIKE ?");
    args.push(`%${level}%`);
  }
  const whereSql = where.join(" AND ");
  const totalRow = await one<{ c: number }>(`SELECT COUNT(*)::int AS c FROM school_directory WHERE ${whereSql}`, ...args);
  const total = totalRow?.c ?? 0;
  const pages = Math.max(1, Math.ceil(total / DIRECTORY_PAGE_SIZE));
  const safePage = Math.min(page, pages);
  const rows = await all<DirectoryRow>(
    `SELECT id, name, country, country_code, region, city, school_type, levels, website,
            source_name, source_url, source_id, verified, status
     FROM school_directory WHERE ${whereSql}
     ORDER BY verified DESC, name ASC
     LIMIT ? OFFSET ?`,
    ...args,
    DIRECTORY_PAGE_SIZE,
    (safePage - 1) * DIRECTORY_PAGE_SIZE
  );
  return { rows, total, page: safePage, pages, pageSize: DIRECTORY_PAGE_SIZE };
}

export async function getDirectoryEntry(id: string): Promise<DirectoryRow | undefined> {
  return one<DirectoryRow>(
    `SELECT id, name, country, country_code, region, city, school_type, levels, website,
            source_name, source_url, source_id, verified, status
     FROM school_directory WHERE id = ? AND status = 'published'`,
    id
  );
}

export async function directoryCountries(): Promise<Array<{ code: string; name: string; count: number }>> {
  return all<{ code: string; name: string; count: number }>(
    `SELECT country_code AS code, country AS name, COUNT(*)::int AS count
     FROM school_directory WHERE status = 'published'
     GROUP BY country_code, country ORDER BY country ASC`
  );
}

export async function directoryStats(): Promise<{ total: number; countries: number; verified: number; types: number }> {
  const row = await one<{ total: number; countries: number; verified: number; types: number }>(
    `SELECT COUNT(*)::int AS total, COUNT(DISTINCT country_code)::int AS countries,
            COUNT(*) FILTER (WHERE verified = 1)::int AS verified,
            COUNT(DISTINCT school_type)::int AS types
     FROM school_directory WHERE status = 'published'`
  );
  return row ?? { total: 0, countries: 0, verified: 0, types: 0 };
}

export function directoryLevels(levels: string): string[] {
  return levels.split(",").map((value) => value.trim()).filter(Boolean);
}
