/**
 * Preview/testing isolation for demo-only accounts.
 * Flagged accounts (users.preview_only = true) may sign in only on the
 * published preview host or local development/test hosts. The production
 * hostname is intentionally excluded.
 */
export const PREVIEW_HOST = "schoolink-6chugc-preview.freebuff.site";

export function isPreviewHost(host: string | null | undefined): boolean {
  const hostname = String(host || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  return (
    hostname === PREVIEW_HOST ||
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  );
}
