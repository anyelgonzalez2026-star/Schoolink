export type CustomizeKind =
  | "workspace_custom"
  | "role_dashboard_plus"
  | "marketplace_public"
  | "school_library"
  | "inter_school_share"
  | "extension_approval"
  | "custom_workflow_plus";

export const CUSTOMIZE_KINDS: Record<CustomizeKind, { label: string; adminOnly: boolean; link: string; blurb: string }> = {
  workspace_custom: {
    label: "Workspace Customization", adminOnly: false,
    link: "/customize/management?tab=workspace_custom",
    blurb: "Saved workspace layouts, widget sets and appearance presets that staff can share with colleagues.",
  },
  role_dashboard_plus: {
    label: "Role Dashboards", adminOnly: true,
    link: "/customize/management?tab=role_dashboard_plus",
    blurb: "Dashboard presets per role with widget order, audience and review state.",
  },
  marketplace_public: {
    label: "Public Marketplace", adminOnly: true,
    link: "/customize/management?tab=marketplace_public",
    blurb: "Public catalogue entries with publish state, sharing and a full change history.",
  },
  school_library: {
    label: "Private School Libraries", adminOnly: true,
    link: "/customize/management?tab=school_library",
    blurb: "School-only collections of templates and resources, reviewed before staff use them.",
  },
  inter_school_share: {
    label: "Inter-School Sharing", adminOnly: true,
    link: "/customize/management?tab=inter_school_share",
    blurb: "Share agreements with partner schools, scoped by visibility and approval.",
  },
  extension_approval: {
    label: "Extension Approvals", adminOnly: true,
    link: "/customize/management?tab=extension_approval",
    blurb: "Requests to extend the product with school-approved add-ons, with review notes.",
  },
  custom_workflow_plus: {
    label: "Custom Workflows", adminOnly: true,
    link: "/customize/management?tab=custom_workflow_plus",
    blurb: "School workflow definitions with ordered steps, owners and review state.",
  },
};

export const CUSTOMIZE_KIND_KEYS = Object.keys(CUSTOMIZE_KINDS) as CustomizeKind[];

export type CustomizeRecordView = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
  owner_name: string | null;
};

export type CustomizeMeta = {
  audience?: string; scope?: string; labels?: string[]; pinned?: boolean; shared_with?: string[];
  review?: { status?: string; note?: string; by?: string; at?: string };
  version?: number; notified?: number; updated_by_name?: string;
};

export function parseCustomizeMeta(raw: string | null): CustomizeMeta {
  try {
    const parsed = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" ? (parsed as CustomizeMeta) : {};
  } catch { return {}; }
}
