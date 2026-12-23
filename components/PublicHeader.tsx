import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";

export async function PublicHeader() {
  const user = await getCurrentUser();
  return (
    <header className="public-header">
      <Link href="/" className="public-brand">
        <span className="brand-mark" style={{ width: 34, height: 34 }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true"><path d="M9.5 14.5 14.5 9.5" /><path d="M8 12 5 15a3.5 3.5 0 0 0 5 5l3-3" /><path d="m16 12 3-3a3.5 3.5 0 0 0-5-5l-3 3" /></svg>
        </span>
        <span>Schoolink</span>
      </Link>
      <nav aria-label="Public navigation">
        <Link href="/schools" className="btn btn-sm">School directory</Link>
        <Link href="/schools/request" className="btn btn-sm">Request a school</Link>
        {user ? (
          <Link href="/dashboard" className="btn btn-sm btn-primary">Open dashboard</Link>
        ) : (
          <>
            <Link href="/sign-in" className="btn btn-sm">Sign in</Link>
            <Link href="/sign-up" className="btn btn-sm btn-primary">Create account</Link>
          </>
        )}
      </nav>
    </header>
  );
}
