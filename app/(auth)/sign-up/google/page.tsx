import Link from "next/link";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { completeGoogleSignup } from "@/app/actions/auth";
import { verifyOAuthIdentity, oauthCookieNames } from "@/lib/oauth";
import { Alert, Badge, Field } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Finish Google sign-up" };

const ROLES = [
  ["student", "Student"],
  ["teacher", "Teacher"],
  ["parent", "Parent / Guardian"],
  ["principal", "Principal"],
  ["admin", "School Administrator"],
  ["librarian", "Librarian"],
  ["counselor", "Counselor"],
  ["it_admin", "IT Administrator"],
  ["substitute", "Substitute Teacher"],
  ["assistant", "Teaching Assistant"],
];

export default async function GoogleSignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await getCurrentUser();
  if (user) redirect("/dashboard");
  const params = await searchParams;
  const jar = await cookies();
  const identity = verifyOAuthIdentity(jar.get(oauthCookieNames().identity)?.value);
  if (!identity) redirect("/sign-in?error=Start+Google+sign-in+again");

  const schools = await all<{ id: string; name: string }>("SELECT id, name FROM schools WHERE verified = 1 ORDER BY name");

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
          <div className="badge" style={{ background: "rgba(255,255,255,.1)", borderColor: "rgba(255,255,255,.18)", color: "#dbeafe", marginBottom: 16 }}>Identity verified</div>
          <h1>Finish your Schoolink account.</h1>
          <p>Google proved your identity. Your account opens personal tools right away. Choose a school now or later — membership is verified separately by your school.</p>
          <div className="auth-points">
            <div className="auth-point"><Icon name="shield" /><span>A school name alone never grants membership.</span></div>
            <div className="auth-point"><Icon name="users" /><span>Staff and privileged roles wait for school approval.</span></div>
            <div className="auth-point"><Icon name="checkCircle" /><span>A personal invitation can verify a student or teacher membership.</span></div>
          </div>
        </div>
        <div style={{ marginTop: 34, fontSize: 11, color: "#8fa8cc", position: "relative", zIndex: 1 }}>Made By Anyel Gonzalez</div>
      </aside>

      <main className="auth-main">
        <div className="auth-card wide">
          <div className="row-between" style={{ alignItems: "flex-start" }}>
            <div>
              <h1 className="auth-title">Finish your Schoolink account</h1>
              <p className="auth-sub">Your Google email is verified. You can create the account now and request a school later.</p>
            </div>
            <Badge tone="green"><Icon name="checkCircle" size={12} /> Google</Badge>
          </div>
          <div className="mb-2"><Alert tone="info">Signed in as <strong>{identity.email}</strong>. This email came from Google and is verified.</Alert></div>
          {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

          <form action={completeGoogleSignup}>
            <div className="form-grid">
              <Field label="I am a…" htmlFor="role" required>
                <select id="role" name="role" defaultValue="student" required>
                  {ROLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="School (optional)" htmlFor="school_id" hint="You can choose a school during onboarding.">
                <select id="school_id" name="school_id" defaultValue="">
                  <option value="">Choose a school later</option>
                  {schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                </select>
              </Field>
            </div>
            <Field
              label="Personal invitation code (optional)"
              htmlFor="invite_code"
              hint="Only a personal code from a school administrator verifies membership immediately. Otherwise the school reviews your request."
            >
              <input id="invite_code" name="invite_code" placeholder="e.g. NF-A1B2C3" autoComplete="off" />
            </Field>
            <Field
              label="Child's school email (parents only)"
              htmlFor="child_email"
              hint="A school administrator must verify this family link before you can see student information."
            >
              <input id="child_email" name="child_email" type="email" placeholder="child@school.edu" />
            </Field>
            <button className="btn btn-primary btn-lg btn-block" type="submit">Create my account</button>
          </form>

          <p className="hint" style={{ marginTop: 12 }}>
            Administrator, principal and IT roles always need school approval. District accounts are created by the district.
          </p>
          <p className="small muted" style={{ marginTop: 12 }}>
            Wrong Google account? <Link href="/sign-in" style={{ fontWeight: 650 }}>Return to sign in</Link> and start again.
          </p>
          <div className="auth-footer">Schoolink V1 · Made By Anyel Gonzalez</div>
        </div>
      </main>
    </div>
  );
}
