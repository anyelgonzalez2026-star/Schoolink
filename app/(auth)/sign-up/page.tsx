import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { SignUpForm } from "@/components/SignUpForm";
import { Alert } from "@/components/ui";

export const metadata = { title: "Create account" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const params = await searchParams;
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
          <h1>Start with your own account.</h1>
          <p>Create an account today. Find your school during onboarding and request membership. A school name alone never grants access to private classes or student records.</p>
          <div className="auth-points">
            <div className="auth-point"><span>Personal tools work while your school membership is pending.</span></div>
            <div className="auth-point"><span>School administrators review membership requests.</span></div>
            <div className="auth-point"><span>Families and staff verify their school role before protected records open.</span></div>
          </div>
        </div>
        <div style={{ marginTop: 34, fontSize: 11, color: "#8fa8cc", position: "relative", zIndex: 1 }}>Made By Anyel Gonzalez</div>
      </aside>
      <main className="auth-main">
        <div className="auth-card wide">
          <h1 className="auth-title">Create your account</h1>
          <p className="auth-sub">One account. Your school membership is a separate step you can complete now or later.</p>
          {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
          <SignUpForm />
          <p className="small muted" style={{ marginTop: 12 }}>Looking for your school first? <Link href="/schools" style={{ fontWeight: 650 }}>Browse the global school directory</Link>.</p>
          <p className="small muted" style={{ marginTop: 8 }}>Already have an account? <Link href="/sign-in" style={{ fontWeight: 650 }}>Sign in</Link></p>
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
