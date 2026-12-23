/**
 * Private Supabase Storage.
 *
 * Five private buckets separate private Drive files, legacy school files, class
 * assignments, student portfolios and shared resources. The Next.js server
 * uploads and downloads with the service role after its own permission checks.
 * Direct Storage API access is protected by RLS policies in lib/storage-rls.sql.
 *
 * No object is served from a public URL.
 */

export const STORAGE_BUCKETS = [
  "private-files",
  "school-files",
  "classroom-assignments",
  "student-portfolios",
  "shared-resources",
] as const;

export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export function isStorageBucket(value: string): value is StorageBucket {
  return (STORAGE_BUCKETS as readonly string[]).includes(value);
}

function config(): { url: string; key: string } {
  const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!url || !key) throw new Error("Supabase Storage is not configured.");
  return { url, key };
}

export function storageConfigured(): boolean {
  return !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function safeSegment(value: string, max = 120): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, max);
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "object";
}

function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() || "file";
  return safeSegment(base, 90);
}

/** Keys are relative, use only safe path segments, and cannot traverse. */
export function isSafeKey(key: string): boolean {
  if (!key || key.length > 512 || key.startsWith("/") || key.includes("\\")) return false;
  const parts = key.split("/");
  if (parts.length < 2 || parts.length > 6) return false;
  return parts.every((part) => part.length > 0 && part.length <= 120 && /^[a-zA-Z0-9._-]+$/.test(part) && part !== "." && part !== "..");
}

/**
 * private-files, school-files and shared-resources: <school>/<file-id>-<name>
 * classroom-assignments:         <school>/<class>/<file-id>-<name>
 * classroom-assignments (submissions): <school>/<class>/submissions/<student>/<file-id>-<name>
 * student-portfolios:            <school>/<student>/<file-id>-<name>
 */
export function buildStorageKey(
  bucket: StorageBucket,
  input: {
    schoolId: string;
    fileId: string;
    name: string;
    classId?: string | null;
    studentId?: string | null;
    subpath?: string[];
  }
): string {
  if (!input.schoolId) throw new Error("A school is required for file storage.");
  const folder = bucket === "classroom-assignments" ? input.classId : bucket === "student-portfolios" ? input.studentId : null;
  if ((bucket === "classroom-assignments" && !folder) || (bucket === "student-portfolios" && !folder)) {
    throw new Error("This storage space needs a class or student.");
  }
  const parts: string[] = [input.schoolId];
  if (folder) parts.push(folder);
  for (const segment of input.subpath || []) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(segment)) throw new Error("Invalid storage path segment.");
    parts.push(segment);
  }
  parts.push(`${input.fileId}-${safeFileName(input.name)}`);
  const key = parts.map((part) => safeSegment(part)).join("/");
  if (!isSafeKey(key)) throw new Error("Invalid storage key.");
  return key;
}

function objectUrl(bucket: StorageBucket, key: string): string {
  if (!isSafeKey(key)) throw new Error("Invalid storage key.");
  const path = key.split("/").map(encodeURIComponent).join("/");
  return `${config().url}/storage/v1/object/${bucket}/${path}`;
}

async function failure(response: Response): Promise<Error> {
  const text = await response.text().catch(() => "");
  let message = text;
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: string };
    message = parsed.message || parsed.error || text;
  } catch {
    /* keep text */
  }
  return new Error(`Supabase Storage returned ${response.status}${message ? `: ${message.slice(0, 200)}` : ""}`);
}

export async function putObject(
  bucket: StorageBucket,
  key: string,
  body: Buffer,
  contentType = "application/octet-stream"
): Promise<void> {
  if (!isStorageBucket(bucket)) throw new Error("Unknown storage space.");
  const response = await fetch(objectUrl(bucket, key), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config().key}`,
      apikey: config().key,
      "Content-Type": contentType || "application/octet-stream",
      "Cache-Control": "private, max-age=0, no-store",
      "x-upsert": "true",
    },
    body: new Uint8Array(body),
    cache: "no-store",
  });
  if (!response.ok) throw await failure(response);
}

export async function getObject(bucket: StorageBucket, key: string): Promise<Buffer> {
  if (!isStorageBucket(bucket)) throw new Error("Unknown storage space.");
  const response = await fetch(objectUrl(bucket, key), {
    headers: { Authorization: `Bearer ${config().key}`, apikey: config().key },
    cache: "no-store",
  });
  if (!response.ok) throw await failure(response);
  return Buffer.from(await response.arrayBuffer());
}

export async function objectExists(bucket: StorageBucket, key: string): Promise<boolean> {
  if (!isStorageBucket(bucket) || !isSafeKey(key)) return false;
  const response = await fetch(objectUrl(bucket, key), {
    method: "HEAD",
    headers: { Authorization: `Bearer ${config().key}`, apikey: config().key },
    cache: "no-store",
  });
  return response.ok;
}

export async function deleteObject(bucket: StorageBucket, key: string): Promise<void> {
  if (!isStorageBucket(bucket)) throw new Error("Unknown storage space.");
  const response = await fetch(objectUrl(bucket, key), {
    method: "DELETE",
    headers: { Authorization: `Bearer ${config().key}`, apikey: config().key },
    cache: "no-store",
  });
  if (!response.ok && response.status !== 404) throw await failure(response);
}
