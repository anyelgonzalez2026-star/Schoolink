import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { redirect } from "next/navigation";
import { signOutAction } from "@/app/actions/auth";
import { Alert } from "@/components/ui";

export const metadata = { title: "Account unavailable" };

/**
 * Legacy route kept for suspended accounts only. Pending school membership no
 * longer blocks sign-in; those accounts stay active and use /onboarding.
 */
export default async function PendingPage() {
  const user = await getCurrentUser();
  if (user && user.status === "active") redirect(user.membership_status === "verified" ? "/dashboard" : "/onboarding");
  return (
    <div className="auth-wrap" style={{ gridTemplateColumns: "1fr" }}>
      <main className="auth-main">
        <div className="auth-card">
          <div className="row" style={{ gap: 10, marginBottom: 22 }}>
            <span className="brand-mark" style={{ background: "linear-gradient(145deg,#3b82f6,#1d4ed8)" }}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round"><path d="M9.5 14.5 14.5 9.5" /><path d="M8 12 5 15a3.5 3.5 0 0 0 5 5l3-3" /><path d="m16 12 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
            </span>
            <strong style={{ fontSize: 19 }}>Schoolink</strong>
          </div>
          <h1 className="auth-title">Your account is not available</h1>
          <p className="auth-sub">This account has been suspended or disabled by a Schoolink administrator. School membership pending approval does not block sign-in — pending accounts sign in normally and finish setup in onboarding.</p>
          <Alert tone="info" title="Need help?">
            Contact your school administrator. If you believe this is a mistake, ask them to review your account status. Signing in again will not change a suspension.
          </Alert>
          <div className="form-actions" style={{ marginTop: 18 }}>
            <Link className="btn btn-primary" href="/sign-in">Back to sign in</Link>
            <form action={signOutAction}><button className="btn" type="submit">Sign out</button></form>
          </div>
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
