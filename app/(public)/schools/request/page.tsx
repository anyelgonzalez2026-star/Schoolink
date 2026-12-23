import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { DIRECTORY_TYPES, getDirectoryEntry } from "@/lib/school-directory";
import { SchoolRequestForm } from "@/components/SchoolRequestForm";
import { Alert, Card, CardHeader } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Request a school" };
export const dynamic = "force-dynamic";

export default async function SchoolRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; school?: string; submitted?: string; error?: string; duplicate?: string }>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  const mode = params.type === "correction" ? "correction" : "add";
  const entry = params.school ? await getDirectoryEntry(params.school) : undefined;
  const nextPath = `/schools/request?${new URLSearchParams({
    ...(mode === "correction" ? { type: "correction" } : {}),
    ...(params.school ? { school: params.school } : {}),
  }).toString()}`;

  return (
    <div className="fade-in" style={{ maxWidth: 820, margin: "0 auto" }}>
      <div className="mb-2"><Link href="/schools" className="btn btn-sm"><Icon name="arrowLeft" size={14} /> Back to directory</Link></div>
      <Card>
        <CardHeader
          title={mode === "correction" ? "Suggest a school correction" : "Request a school addition"}
          subtitle="Requests are stored for administrator review. They never create a verified membership automatically."
        />
        <div className="card-body stack">
          {params.submitted ? (
            <Alert tone="success" title="Request received">
              {params.duplicate ? "You already have a pending request for this school, so no duplicate was created. " : ""}
              An administrator will review it. Check your onboarding page for membership status updates.
            </Alert>
          ) : null}
          {params.error ? <Alert tone="danger">{params.error}</Alert> : null}
          {!user ? (
            <Alert tone="info" title="Sign in to submit a request">
              <div className="row wrap" style={{ gap: 8, marginTop: 6 }}>
                <Link href={`/sign-in?next=${encodeURIComponent(nextPath)}`} className="btn btn-sm btn-primary">Sign in</Link>
                <Link href="/sign-up" className="btn btn-sm">Create an account</Link>
              </div>
            </Alert>
          ) : null}
          {user ? (
            <>
              <div className="small muted">Signed in as <strong>{user.name}</strong> ({user.email}). Your request will be linked to your account so an administrator can follow up.</div>
              {mode === "correction" && !entry ? (
                <Alert tone="warn">Choose a school from the directory first, or switch to a new-school request.</Alert>
              ) : (
                <SchoolRequestForm
                  mode={mode}
                  types={DIRECTORY_TYPES}
                  defaults={entry ? {
                    directoryId: entry.id, schoolName: entry.name, country: entry.country, countryCode: entry.country_code,
                    region: entry.region, city: entry.city, schoolType: entry.school_type, levels: entry.levels, website: entry.website,
                  } : undefined}
                />
              )}
              <div className="row wrap" style={{ gap: 8 }}>
                <Link href="/onboarding" className="btn btn-sm">Open onboarding</Link>
                {mode === "add" ? <Link href={`/schools/request?type=correction${params.school ? `&school=${encodeURIComponent(params.school)}` : ""}`} className="btn btn-sm">Suggest a correction instead</Link> : <Link href="/schools/request" className="btn btn-sm">Request a new school instead</Link>}
              </div>
            </>
          ) : (
            <div className="stack">
              <h2 style={{ fontSize: 16, margin: 0 }}>{mode === "correction" && entry ? `Correction for ${entry.name}` : "What you will need"}</h2>
              <p className="small muted" style={{ margin: 0 }}>The official school name, country, city, institution type, and education levels. A website is helpful but optional. Sign in first so reviewers can contact you and track the request.</p>
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
