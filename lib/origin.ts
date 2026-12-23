import { headers } from "next/headers";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
// Public hostnames authorized for Schoolink OAuth and email links.
// Custom domains must be set as APP_ORIGIN (or SITE_URL) in the deployment.
const OFFICIAL_HOSTS = new Set([
  "schoolink.freebuff.site",
  "schoolink-6chugc-preview.freebuff.site",
]);

function normalizeOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function hostnameOf(origin: string): string {
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isLocalOrigin(origin: string): boolean {
  const host = hostnameOf(origin);
  return (
    LOCAL_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

/**
 * Freebuff's private development previews are not reachable by other people
 * and answer with a 403. OAuth and email links must never point at them.
 */
export function isPrivatePreviewHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/:\d+$/, "");
  if (!host) return true;
  if (host.endsWith(".agent37.app") || host.endsWith(".agent37.site")) return true;
  if (host.startsWith("pv-") && host.endsWith(".freebuff.site")) return true;
  return false;
}

export function isAuthorizedPublicHost(hostname: string, configuredOrigin: string | null): boolean {
  const host = hostname.toLowerCase();
  if (OFFICIAL_HOSTS.has(host)) return true;
  if (configuredOrigin && hostnameOf(configuredOrigin) === host) return true;
  return false;
}

/**
 * Resolve the public application origin for the current request.
 *
 * The request Host header (set by the edge) is preferred so cookies, PKCE
 * verifiers and the OAuth callback stay on the host where the user started.
 * In production the resolved origin must be an authorized Schoolink host or
 * match a configured public APP_ORIGIN/SITE_URL. Client-supplied forwarding
 * headers cannot override the Host header, and configured origins that are
 * local or private Freebuff previews are ignored.
 *
 * Old builds baked a private preview SITE_URL into production, which sent the
 * Google callback to a Freebuff preview URL and showed its 403 page.
 */
export async function appOrigin(): Promise<string> {
  const h = await headers();
  const deployed = process.env.NODE_ENV === "production";
  const configured = normalizeOrigin(process.env.APP_ORIGIN || process.env.SITE_URL);

  // Host is authoritative. Only fall back to X-Forwarded-Host when Host is absent.
  const host = (h.get("host") || h.get("x-forwarded-host") || "").split(",")[0].trim();
  const proto = deployed ? "https" : (h.get("x-forwarded-proto") || "http").split(",")[0].trim();
  const requestOrigin = host ? normalizeOrigin(`${proto}://${host}`) : null;

  if (!deployed) {
    return requestOrigin || configured || "http://localhost:3000";
  }

  const usableConfigured =
    configured && !isLocalOrigin(configured) && !isPrivatePreviewHost(hostnameOf(configured))
      ? configured
      : null;

  const usableRequest =
    requestOrigin &&
    !isLocalOrigin(requestOrigin) &&
    !isPrivatePreviewHost(hostnameOf(requestOrigin)) &&
    isAuthorizedPublicHost(hostnameOf(requestOrigin), usableConfigured)
      ? requestOrigin
      : null;

  if (usableRequest) return usableRequest;
  if (usableConfigured) return usableConfigured;

  throw new Error("A public application origin is required in production.");
}
