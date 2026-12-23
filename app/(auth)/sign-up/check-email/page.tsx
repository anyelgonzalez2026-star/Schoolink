import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { resendVerificationAction } from "@/app/actions/auth";
import { Alert } from "@/components/ui";

export const metadata = { title: "Confirm your email" };

export default async function CheckEmailPage({ searchParams }: { searchParams: Promise<{ email?: string; sent?: string; resent?: string; error?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect("/onboarding");
  const params = await searchParams;
  const email = (params.email || "").trim();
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
          <h1 className="auth-title">Check your email to confirm your account</h1>
          <p className="auth-sub">
            {email ? <>We sent a confirmation link to <strong>{email}</strong>.</> : "We sent a confirmation link to your email address."} This deployment requires email verification before the first sign-in.
          </p>
          {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
          {params.resent || params.sent ? <div className="mb-2"><Alert tone="success">Account created. Open the newest message from Schoolink and follow the confirmation link.</Alert></div> : null}
          <Alert tone="info" title="What happens next">
            After you confirm your email, you can sign in, open your personal dashboard, and finish onboarding. School membership is verified separately by your school.
          </Alert>
          {email ? (
            <form action={resendVerificationAction} style={{ marginTop: 16 }}>
              <input type="hidden" name="email" value={email} />
              <button className="btn btn-block" type="submit">Send the confirmation email again</button>
            </form>
          ) : null}
          <div className="form-actions" style={{ marginTop: 14 }}>
            <Link className="btn btn-primary" href="/sign-in">Go to sign in</Link>
            <Link className="btn" href="/sign-up">Use another email</Link>
          </div>
          <p className="hint">If the message does not arrive, check the spam folder. On deployments where email delivery is not configured, ask the Schoolink operator to confirm the account.</p>
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
