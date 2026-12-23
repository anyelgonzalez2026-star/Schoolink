/**
 * Wave 13 security controls. Each topic is a governed policy record in the
 * existing records table. No external identity, mail or scanning provider is used.
 */
export const SECURITY_KINDS = [
  { id: "account_recovery", label: "Account recovery", app: "Account recovery", subject: "Member or account", note: "Recovery method, approval and any verification step." },
  { id: "audit_logging", label: "Audit logging", app: "Audit logging", subject: "Log scope", note: "What is logged, who can read it and how long it is kept." },
  { id: "authentication", label: "Authentication", app: "Authentication", subject: "Sign-in method", note: "Password and Google policy. MFA is recorded as policy only; no identity provider is connected." },
  { id: "data_isolation", label: "Data isolation", app: "Data isolation", subject: "Boundary", note: "School, class or student boundary and the rule that enforces it." },
  { id: "membership_verification", label: "School membership", app: "Membership verification", subject: "Member", note: "How the member was verified for this school." },
  { id: "secure_file_access", label: "Secure file access", app: "Secure file access", subject: "File or folder", note: "Access rule for private Supabase Storage objects." },
  { id: "session_management", label: "Session management", app: "Session management", subject: "Member or device", note: "Session lifetime and review decision." },
] as const;

export type SecurityKind = (typeof SECURITY_KINDS)[number]["id"];
export const SECURITY_STATUSES = ["pending", "active", "archived"] as const;
export type SecurityStatus = (typeof SECURITY_STATUSES)[number];

export function isSecurityKind(value: string): value is SecurityKind {
  return SECURITY_KINDS.some((kind) => kind.id === value);
}
export function securityKind(id: string) {
  return SECURITY_KINDS.find((kind) => kind.id === id) || SECURITY_KINDS[0];
}
export function isSecurityStatus(value: string): value is SecurityStatus {
  return (SECURITY_STATUSES as readonly string[]).includes(value);
}
export function parseSecurityMeta(value: string | null | undefined): {
  kind?: string; subject?: string; note?: string; pin?: boolean; labels?: string[];
  shared_with?: string[]; review?: { status?: string; note?: string; by?: string; at?: string };
} {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}
export const securityApp = "security_control";
