export type ConnectorTopicKey =
  | "google"
  | "microsoft"
  | "calendar"
  | "cloud_files"
  | "design"
  | "developer"
  | "permissions";

export type ConnectorTopic = {
  key: ConnectorTopicKey;
  label: string;
  registryCategory: string;
  provider: string;
  description: string;
  canEdit: boolean;
  canReview: boolean;
};

export const CONNECTOR_TOPICS: ConnectorTopic[] = [
  {
    key: "google",
    label: "Google Workspace",
    registryCategory: "Google Integrations",
    provider: "google",
    description: "Store the school Google connector, its scopes and its secret reference. No OAuth flow and no Google API call runs here.",
    canEdit: true,
    canReview: true,
  },
  {
    key: "microsoft",
    label: "Microsoft 365",
    registryCategory: "Microsoft-Compatible Exchange",
    provider: "microsoft",
    description: "Store a Microsoft-compatible Exchange connector for a district tenant. Credentials stay outside Schoolink.",
    canEdit: true,
    canReview: true,
  },
  {
    key: "calendar",
    label: "Calendar feeds",
    registryCategory: "Calendar Integrations",
    provider: "calendar",
    description: "Register an ICS calendar feed endpoint. The existing calendar feed serves Schoolink events; this page does not poll a remote calendar.",
    canEdit: false,
    canReview: true,
  },
  {
    key: "cloud_files",
    label: "Cloud files",
    registryCategory: "Cloud File Integrations",
    provider: "cloud_files",
    description: "Register a cloud file connector that references Schoolink Drive files. Files are never made public and are never copied to a third party.",
    canEdit: true,
    canReview: true,
  },
  {
    key: "design",
    label: "Design references",
    registryCategory: "Design Integrations",
    provider: "design",
    description: "Register a design connector that links Studio templates for review. No external design API is called.",
    canEdit: true,
    canReview: false,
  },
  {
    key: "developer",
    label: "Developer",
    registryCategory: "Developer Integrations",
    provider: "developer",
    description: "Developer connector records for scoped API and webhook access. Secrets are created as hashes on the API keys tab, never here.",
    canEdit: false,
    canReview: false,
  },
  {
    key: "permissions",
    label: "Permissions",
    registryCategory: "Integration Permissions",
    provider: "permissions",
    description: "Permission profiles that pair a connector with approved scopes. A profile is a stored policy, not a live token.",
    canEdit: false,
    canReview: false,
  },
];

export const CONNECTOR_SCOPES = [
  { key: "read:calendar", label: "Read calendar events" },
  { key: "read:files", label: "Read linked files" },
  { key: "read:directory", label: "Read staff directory" },
  { key: "read:analytics", label: "Read aggregate reports" },
  { key: "write:files", label: "Create file references" },
  { key: "send:notifications", label: "Send school notifications" },
  { key: "manage:webhooks", label: "Manage webhook subscriptions" },
] as const;

export const CONNECTOR_CADENCES = ["manual", "hourly", "daily", "weekly"] as const;
export type ConnectorCadence = (typeof CONNECTOR_CADENCES)[number];

export const CONNECTOR_STATUSES = ["draft", "active", "paused", "archived"] as const;

export type ConnectorReview = {
  status: "approved" | "changes_requested";
  note: string;
  by: string;
  by_name: string;
  at: string;
};

export type ConnectorMeta = {
  topic?: ConnectorTopicKey;
  provider?: string;
  scope_keys?: string[];
  cadence?: ConnectorCadence;
  secret_ref?: string;
  account?: string;
  pinned?: boolean;
  labels?: string[];
  shared_with?: string[];
  notified_at?: string;
  review?: ConnectorReview;
  archived_at?: string;
  created_by?: string;
  created_by_name?: string;
  updated_by?: string;
  updated_by_name?: string;
};

export type ConnectorRow = {
  id: string;
  school_id: string;
  app: string;
  owner_id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  visibility: string;
  meta: string | null;
  created_at: string;
  updated_at: string;
  owner_name?: string;
};

export function connectorTopic(key: string | null | undefined): ConnectorTopic | undefined {
  return CONNECTOR_TOPICS.find((topic) => topic.key === key);
}

export function parseConnectorMeta(value: string | null | undefined): ConnectorMeta {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as ConnectorMeta;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function connectorScopes(meta: ConnectorMeta): string[] {
  return Array.isArray(meta.scope_keys) ? meta.scope_keys.filter((key) => CONNECTOR_SCOPES.some((scope) => scope.key === key)) : [];
}

export function connectorLabels(meta: ConnectorMeta): string[] {
  return Array.isArray(meta.labels) ? meta.labels.map(String).filter(Boolean).slice(0, 8) : [];
}

export function connectorShared(meta: ConnectorMeta): string[] {
  return Array.isArray(meta.shared_with) ? meta.shared_with.map(String) : [];
}

export function isConnectorAdmin(role: string): boolean {
  return ["admin", "principal", "it_admin"].includes(role);
}
