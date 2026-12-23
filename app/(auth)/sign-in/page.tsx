import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { signInAction } from "@/app/actions/auth";
import { Icon } from "@/components/icons";
import { Alert, Avatar } from "@/components/ui";
import { supabaseAuthConfigured } from "@/lib/supabase-auth";

export const metadata = { title: "Sign in" };

const DEMO = [
  ["student@schoolink.app", "Ava Chen", "Student"],
  ["teacher@schoolink.app", "Marcus Reed", "Teacher"],
  ["parent@schoolink.app", "Elena Chen", "Parent / Guardian"],
  ["admin@schoolink.app", "Dana Whitfield", "School Administrator"],
  ["principal@schoolink.app", "Robert Osei", "Principal"],
  ["counselor@schoolink.app", "Hana Kim", "Counselor"],
  ["librarian@schoolink.app", "Owen Blake", "Librarian"],
  ["it@schoolink.app", "Sofia Marino", "IT Administrator"],
  ["district@schoolink.app", "Alan Brooks", "District Administrator"],
  ["nair@schoolink.app", "Priya Nair", "Teacher · Rivergate"],
];

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ error?: string; email?: string; next?: string }> }) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const params = await searchParams;
  const oauthReady = supabaseAuthConfigured();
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
          <div className="badge" style={{ background: "rgba(255,255,255,.1)", borderColor: "rgba(255,255,255,.18)", color: "#dbeafe", marginBottom: 16 }}>One connected school</div>
          <h1>Everything your school needs, in one place.</h1>
          <p>Classes, assignments, grades, files, family messages, assessments, and AI agents that do real work — with your school in control.</p>
          <div className="auth-points">
            <div className="auth-point"><Icon name="shield" /><span>Verified school membership and school-isolated data.</span></div>
            <div className="auth-point"><Icon name="agents" /><span>Role-aware agents that prepare work for your review.</span></div>
            <div className="auth-point"><Icon name="globe" /><span>Built for students, families, and staff in every time zone.</span></div>
          </div>
        </div>
        <div style={{ marginTop: 34, fontSize: 11, color: "#8fa8cc", position: "relative", zIndex: 1 }}>Made By Anyel Gonzalez</div>
      </aside>

      <main className="auth-main">
        <div className="auth-card">
          <div className="auth-brand-mobile">
            <span className="brand-mark" style={{ background: "linear-gradient(145deg,#3b82f6,#1d4ed8)" }}>
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round"><path d="M9.5 14.5 14.5 9.5" /><path d="M8 12 5 15a3.5 3.5 0 0 0 5 5l3-3" /><path d="m16 12 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
            </span>
            <strong style={{ fontSize: 19, letterSpacing: "-0.03em" }}>Schoolink</strong>
          </div>
          <h1 className="auth-title">Sign in to Schoolink</h1>
          <p className="auth-sub">Use your Schoolink account. You can sign in before your school verifies your membership; private school records open after approval.</p>
          {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
          <form action={signInAction}>
            <input type="hidden" name="next" value={params.next || "/dashboard"} />
            <div className="field">
              <label htmlFor="email">Email address</label>
              <input id="email" name="email" type="email" autoComplete="email" required defaultValue={params.email || ""} placeholder="you@school.edu" />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input id="password" name="password" type="password" autoComplete="current-password" required placeholder="Your password" />
            </div>
            <button className="btn btn-primary btn-lg btn-block" type="submit">Sign in</button>
          </form>
          {oauthReady ? (
            <div style={{ marginTop: 14 }}>
              <a className="btn btn-lg btn-block" href="/api/auth/google/start"><Icon name="globe" />Continue with Google</a>
              <p className="hint center">Google proves your identity through Supabase Auth. Your school membership is verified separately.</p>
            </div>
          ) : null}
          <p className="small muted" style={{ marginTop: 15 }}>New to Schoolink? <Link href="/sign-up" style={{ fontWeight: 650 }}>Create an account</Link></p>
          <p className="hint">Account recovery is handled by your school administrator. New accounts can confirm their email from the sign-up screen.</p>

          {process.env.NODE_ENV !== "production" ? (
            <details className="demo-accounts">
              <summary>Demo accounts for testing · password Schoolink1!</summary>
              <div className="demo-grid">
                {DEMO.map(([email, name, role]) => (
                  <form key={email} action={signInAction}>
                    <input type="hidden" name="email" value={email} />
                    <input type="hidden" name="password" value="Schoolink1!" />
                    <button type="submit" className="demo-btn" style={{ width: "100%", background: "var(--surface)" }}>
                      <Avatar name={name} size="sm" />
                      <span><strong>{name}</strong><span>{role}</span></span>
                    </button>
                  </form>
                ))}
              </div>
            </details>
          ) : null}
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
