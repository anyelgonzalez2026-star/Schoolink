export type IntegrationProviderKey =
  | "google"
  | "microsoft"
  | "calendar"
  | "cloud_files"
  | "design"
  | "developer";

export type IntegrationProvider = {
  key: IntegrationProviderKey;
  name: string;
  category: string;
  description: string;
  availability: "available" | "blocked";
  blocker?: string;
  defaultPermissions: string[];
};

export const INTEGRATION_PROVIDERS: IntegrationProvider[] = [
  {
    key: "google",
    name: "Google Workspace",
    category: "Google Integrations",
    description: "Connect Google Classroom, Drive and Calendar through a school-approved Google account.",
    availability: "blocked",
    blocker: "Google OAuth is not enabled. A Google client ID and secret must be added to Supabase Auth before this integration can connect. No OAuth flow is added by this page.",
    defaultPermissions: ["read:calendar", "read:files", "read:directory"],
  },
  {
    key: "microsoft",
    name: "Microsoft 365",
    category: "Microsoft-Compatible Exchange",
    description: "Connect Microsoft calendars, mail and OneDrive through a school tenant.",
    availability: "blocked",
    blocker: "No Microsoft tenant credentials or OAuth provider are configured. This integration cannot connect until the district supplies them.",
    defaultPermissions: ["read:calendar", "read:files", "read:directory"],
  },
  {
    key: "calendar",
    name: "Calendar feed (ICS)",
    category: "Calendar Integrations",
    description: "Subscribe to the school calendar from any calendar app that accepts an ICS feed.",
    availability: "available",
    defaultPermissions: ["read:calendar"],
  },
  {
    key: "cloud_files",
    name: "Cloud file references",
    category: "Cloud File Integrations",
    description: "Link existing Schoolink Drive files to an integration record without copying or exposing them publicly.",
    availability: "available",
    defaultPermissions: ["read:files"],
  },
  {
    key: "design",
    name: "Design references",
    category: "Design Integrations",
    description: "Link Studio designs and templates to an integration record for review and reuse.",
    availability: "available",
    defaultPermissions: ["read:files"],
  },
  {
    key: "developer",
    name: "Developer API and webhooks",
    category: "Developer Integrations",
    description: "Issue scoped API keys and send event notifications to an approved HTTPS endpoint.",
    availability: "available",
    defaultPermissions: ["read:analytics", "manage:webhooks"],
  },
];

export const INTEGRATION_PERMISSIONS = [
  { key: "read:calendar", label: "Read calendar events" },
  { key: "read:files", label: "Read linked files and designs" },
  { key: "write:files", label: "Create file references" },
  { key: "read:directory", label: "Read staff directory" },
  { key: "send:notifications", label: "Send school notifications" },
  { key: "read:analytics", label: "Read aggregate reports" },
  { key: "manage:webhooks", label: "Manage webhook subscriptions" },
] as const;

export const WEBHOOK_EVENTS = [
  { key: "assignment.created", label: "Assignment created" },
  { key: "grade.posted", label: "Grade posted" },
  { key: "announcement.created", label: "Announcement published" },
  { key: "conference.booked", label: "Conference booked" },
  { key: "file.uploaded", label: "File uploaded" },
  { key: "agent.completed", label: "Agent run completed" },
  { key: "integration.sync", label: "Integration sync completed" },
] as const;

export const API_SCOPES = [
  { key: "read:calendar", label: "Read calendar" },
  { key: "read:files", label: "Read file metadata" },
  { key: "read:analytics", label: "Read aggregate analytics" },
  { key: "read:directory", label: "Read staff directory" },
] as const;

export type IntegrationMeta = {
  provider?: string;
  enabled?: boolean;
  permissions?: string[];
  notes?: string;
  blocker?: string;
  links?: Array<{ kind: string; id: string; label: string; added_at?: string }>;
  last_sync?: string;
  configured_by?: string;
  configured_at?: string;
};

export type WebhookMeta = {
  url?: string;
  events?: string[];
  secret_hash?: string;
  created_by?: string;
  last_delivery_at?: string;
  last_status?: string;
  failure_count?: number;
};

export type ApiKeyMeta = {
  hash?: string;
  scopes?: string[];
  created_by?: string;
  last_used_at?: string;
  revoked_at?: string;
};

export function providerByKey(key: string): IntegrationProvider | undefined {
  return INTEGRATION_PROVIDERS.find((provider) => provider.key === key);
}

export function parseMeta<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function integrationStatus(
  provider: IntegrationProvider,
  record?: { status?: string; meta?: string | null } | null
): "connected" | "available" | "blocked" | "disabled" {
  const meta = parseMeta<IntegrationMeta>(record?.meta, {});
  if (meta.enabled) return "connected";
  if (provider.availability === "blocked") return "blocked";
  if (record && record.status === "disabled") return "disabled";
  return "available";
}

export function defaultPermissions(provider: IntegrationProvider): string[] {
  return [...provider.defaultPermissions];
}

export function isIntegrationAdmin(role: string): boolean {
  return ["admin", "principal", "it_admin"].includes(role);
}

export function safeWebhookUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, reason: "Enter a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "Webhook URLs must use HTTPS." };
  if (url.username || url.password) return { ok: false, reason: "Do not put credentials in the URL." };
  if (url.port && url.port !== "443") return { ok: false, reason: "Use the standard HTTPS port." };
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: "Use a public host, not a local or internal address." };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((part) => part < 0 || part > 255)) return { ok: false, reason: "Enter a valid host." };
    const [a, b] = parts;
    if (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { ok: false, reason: "Private and reserved addresses are not allowed." };
    }
  }
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
    return { ok: false, reason: "Private and reserved addresses are not allowed." };
  }
  return { ok: true, url: url.toString() };
}
