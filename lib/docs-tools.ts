/** Documents and productivity workspace helpers. */

export const DOC_WORKSPACE_KINDS = [
  {
    key: "collab",
    app: "doc_collaboration",
    label: "Collaboration",
    singular: "collaboration room",
    description: "A named working room for a document, with invited staff and a due date.",
  },
  {
    key: "template",
    app: "doc_template_asset",
    label: "Templates and assets",
    singular: "template or asset",
    description: "Reusable document, deck and design starting points with a safe source link.",
  },
  {
    key: "version",
    app: "doc_version_plan",
    label: "Version management",
    singular: "version plan",
    description: "A labelled snapshot plan for a document. Restore copies the snapshot back into the document.",
  },
  {
    key: "transfer",
    app: "doc_transfer_profile",
    label: "Import and export",
    singular: "import or export profile",
    description: "A saved transfer definition with a format, scope and included sections.",
  },
  {
    key: "view",
    app: "doc_saved_view",
    label: "Productivity organization",
    singular: "saved working view",
    description: "A saved filter and layout for the Documents workspace.",
  },
] as const;

export type KindKey = (typeof DOC_WORKSPACE_KINDS)[number]["key"];

export function kindByKey(value: string): (typeof DOC_WORKSPACE_KINDS)[number] | undefined {
  return DOC_WORKSPACE_KINDS.find((kind) => kind.key === value);
}

export function kindByApp(value: string): (typeof DOC_WORKSPACE_KINDS)[number] | undefined {
  return DOC_WORKSPACE_KINDS.find((kind) => kind.app === value);
}

export function parseDocMeta(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function docMetaList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

export function docMetaReview(value: unknown): { status: string; note: string; reviewer_id: string; at: string } | null {
  if (!value || typeof value !== "object") return null;
  const review = value as Record<string, unknown>;
  return {
    status: String(review.status || ""),
    note: String(review.note || ""),
    reviewer_id: String(review.reviewer_id || ""),
    at: String(review.at || ""),
  };
}

export const DOC_FORMATS = ["markdown", "html", "csv", "pdf", "slides-html", "studio-png"] as const;
export const DOC_SCOPES = ["document", "deck", "studio", "workspace"] as const;
export const DOC_LAYOUTS = ["list", "grid", "board"] as const;

export function safeDocsPath(value: unknown, fallback = "/docs/workspace"): string {
  const path = String(value || "");
  return path.startsWith("/docs") && !path.startsWith("//") ? path.slice(0, 300) : fallback;
}
