/**
 * Cloud Storage management records, wave 13.
 *
 * All 52 remaining Cloud Storage verbs use the generic `records` table with a
 * per-topic `app` name. File bytes stay in private Supabase Storage; these rows
 * hold policy, preview, version, quota and retention metadata only.
 */

export type StorageField = {
  name: string;
  label: string;
  type: "text" | "number" | "date" | "select" | "textarea";
  options?: string[];
  hint?: string;
  fallback?: string;
};

export type StorageVerb = "create" | "edit" | "organize" | "share" | "notify" | "review" | "history" | "report";

export type StorageTopic = {
  key: string;
  app: string;
  label: string;
  plural: string;
  audit: string;
  verbs: StorageVerb[];
  fields: StorageField[];
  adminOnly?: boolean;
};

export const STORAGE_TOPICS: StorageTopic[] = [
  {
    key: "sharing",
    app: "storage_sharing",
    label: "Sharing and access rule",
    plural: "Sharing and access",
    audit: "storage.sharing",
    verbs: ["create", "notify", "review"],
    fields: [
      { name: "audience", label: "Audience", type: "select", options: ["staff", "class", "families"], fallback: "staff" },
      { name: "access_level", label: "Access level", type: "select", options: ["view", "comment", "edit"], fallback: "view" },
      { name: "expires_on", label: "Expires on", type: "date" },
    ],
  },
  {
    key: "preview",
    app: "storage_preview",
    label: "File preview profile",
    plural: "File previews",
    audit: "storage.preview",
    verbs: ["create", "edit", "organize", "share", "notify", "review", "history", "report"],
    fields: [
      { name: "file_name", label: "File name", type: "text", fallback: "syllabus.pdf" },
      { name: "mime_type", label: "File type", type: "select", options: ["application/pdf", "image/png", "image/jpeg", "text/plain", "video/mp4"], fallback: "application/pdf" },
      { name: "preview_status", label: "Preview status", type: "select", options: ["ready", "pending", "unsupported"], fallback: "ready" },
      { name: "watermark", label: "Watermark viewer name", type: "select", options: ["on", "off"], fallback: "on" },
    ],
  },
  {
    key: "version",
    app: "storage_version",
    label: "Version policy",
    plural: "Version history",
    audit: "storage.version",
    verbs: ["create", "edit", "organize", "share", "notify", "review", "report"],
    fields: [
      { name: "file_name", label: "File name", type: "text", fallback: "lesson-plan.docx" },
      { name: "version_limit", label: "Versions to keep", type: "number", fallback: "10" },
      { name: "version_policy", label: "Policy", type: "select", options: ["keep_all", "keep_last", "archive_old"], fallback: "keep_last" },
    ],
  },
  {
    key: "quota",
    app: "storage_quota",
    label: "Storage quota",
    plural: "Storage quotas",
    audit: "storage.quota",
    verbs: ["create", "organize", "share", "notify", "review", "history"],
    fields: [
      { name: "scope", label: "Scope", type: "select", options: ["school", "class", "user"], fallback: "school" },
      { name: "quota_mb", label: "Quota (MB)", type: "number", fallback: "10240" },
      { name: "warn_at", label: "Warn at (%)", type: "number", fallback: "80" },
    ],
    adminOnly: true,
  },
  {
    key: "offline",
    app: "storage_offline",
    label: "Offline access setting",
    plural: "Offline access",
    audit: "storage.offline",
    verbs: ["create", "edit", "share", "notify", "history", "report"],
    fields: [
      { name: "device_label", label: "Device label", type: "text", fallback: "Classroom tablet" },
      { name: "offline_days", label: "Keep offline for (days)", type: "number", fallback: "7" },
      { name: "cache_size_mb", label: "Cache size (MB)", type: "number", fallback: "512" },
    ],
  },
  {
    key: "search",
    app: "storage_search",
    label: "File index",
    plural: "File search",
    audit: "storage.search",
    verbs: ["create", "edit", "organize", "share", "notify", "review", "history"],
    fields: [
      { name: "index_name", label: "Index name", type: "text", fallback: "School documents" },
      { name: "index_scope", label: "Index scope", type: "select", options: ["school", "class", "owner"], fallback: "school" },
      { name: "include_text", label: "Index document text", type: "select", options: ["on", "off"], fallback: "on" },
    ],
  },
  {
    key: "retention",
    app: "storage_retention",
    label: "Retention rule",
    plural: "Retention and recovery",
    audit: "storage.retention",
    verbs: ["create", "share", "notify", "review"],
    fields: [
      { name: "retention_days", label: "Keep for (days)", type: "number", fallback: "365" },
      { name: "hold_type", label: "Hold type", type: "select", options: ["none", "legal", "administrative"], fallback: "none" },
      { name: "purge_after", label: "Purge after", type: "date" },
    ],
    adminOnly: true,
  },
  {
    key: "admin",
    app: "storage_admin",
    label: "Storage location",
    plural: "Storage administration",
    audit: "storage.admin",
    verbs: ["create", "organize", "share", "notify", "review", "history"],
    fields: [
      { name: "bucket", label: "Bucket", type: "select", options: ["school-files", "classroom-assignments", "student-portfolios", "drive-files"], fallback: "school-files" },
      { name: "location", label: "Folder path", type: "text", fallback: "school/archive" },
      { name: "lifecycle_days", label: "Lifecycle (days)", type: "number", fallback: "365" },
    ],
    adminOnly: true,
  },
];

export const STORAGE_APPS = STORAGE_TOPICS.map((topic) => topic.app);

export function storageTopic(value: unknown): StorageTopic {
  const key = String(value ?? "");
  const topic = STORAGE_TOPICS.find((item) => item.key === key || item.app === key);
  if (!topic) throw new Error("Choose a valid storage area.");
  return topic;
}

export function parseStorageMeta(raw: string | null): Record<string, unknown> {
  try {
    const value = JSON.parse(raw || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function storageMetaString(meta: Record<string, unknown>, key: string): string {
  const value = meta[key];
  return value == null ? "" : String(value);
}

export function storageStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function storageFieldValue(meta: Record<string, unknown>, field: StorageField): string {
  const value = meta[field.name];
  if (value == null || value === "") return field.fallback || (field.type === "select" ? field.options?.[0] || "" : "");
  return String(value);
}
