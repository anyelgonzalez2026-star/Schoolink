import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { lookupParentActivation } from "@/lib/parent-activation";
import { activateParentAction } from "@/app/actions/parent-activation";
import { Alert, Field } from "@/components/ui";

export const metadata = { title: "Activate parent account" };

const REASONS: Record<string, string> = {
  used: "This activation link was already used. Sign in instead.",
  expired: "This activation link expired. Ask your school for a new one.",
  revoked: "This activation link was replaced by a newer one. Ask your school for the latest link.",
  not_pending: "This account is already active. Sign in instead.",
  invalid: "This activation link is not valid.",
};

export default async function ActivateParentPage({ searchParams }: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const params = await searchParams;
  const token = String(params.token || "").trim();
  const found = token ? await lookupParentActivation(token) : null;
  const invalid = found && !found.ok ? REASONS[found.reason] || REASONS.invalid : "";

  return (
    <div className="auth-wrap">
      <aside className="auth-aside">
        <div className="row" style={{ gap: 11 }}>
          <span className="brand-mark">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round"><path d="M9.5 14.5 14.5 9.5" /><path d="M8 12 5 15a3.5 3.5 0 0 0 5 5l3-3" /><path d="m16 12 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
          </span>
          <div>
            <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.03em" }}>Schoolink</div>
            <div style={{ fontSize: 10, letterSpacing: ".16em", textTransform: "uppercase", color: "#8fa8cc" }}>School All in One Link</div>
          </div>
        </div>
        <div className="auth-copy">
          <h1>Finish your family account.</h1>
          <p>Your school created this account. Set your password here. Your school still verifies each child link before student records are shared.</p>
        </div>
        <div style={{ marginTop: 34, fontSize: 11, color: "#8fa8cc", position: "relative", zIndex: 1 }}>Made By Anyel Gonzalez</div>
      </aside>
      <main className="auth-main">
        <div className="auth-card wide">
          <h1 className="auth-title">Activate your account</h1>
          <p className="auth-sub">This single-use link expires seven days after your school creates it.</p>
          {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
          {!token ? (
            <Alert tone="danger" title="Activation link missing">Open the full link from your school. If it expired, ask the school office for a new one.</Alert>
          ) : invalid ? (
            <Alert tone="danger" title="This link cannot be used">{invalid}</Alert>
          ) : found && found.ok ? (
            <form action={activateParentAction}>
              <input type="hidden" name="token" value={token} />
              <Field label="School" htmlFor="activation-school"><input id="activation-school" value={found.parent.school_name || found.parent.school_id} readOnly disabled /></Field>
              <Field label="Email address" htmlFor="activation-email"><input id="activation-email" type="email" value={found.parent.email} readOnly disabled /></Field>
              <Field label="Full name" htmlFor="activation-name" required>
                <input id="activation-name" name="name" required maxLength={120} defaultValue={found.parent.name} autoComplete="name" />
              </Field>
              <Field label="Password" htmlFor="activation-password" hint="At least 8 characters." required>
                <input id="activation-password" name="password" type="password" minLength={8} required autoComplete="new-password" />
              </Field>
              <Field label="Confirm password" htmlFor="activation-confirm" required>
                <input id="activation-confirm" name="confirm_password" type="password" minLength={8} required autoComplete="new-password" />
              </Field>
              <button className="btn btn-primary btn-lg btn-block" type="submit">Activate account</button>
            </form>
          ) : null}
          <p className="small muted" style={{ marginTop: 14 }}>Already activated? <Link href="/sign-in" style={{ fontWeight: 650 }}>Sign in</Link></p>
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
