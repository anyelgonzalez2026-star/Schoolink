import Link from "next/link";
import { notFound } from "next/navigation";
import { directoryBadgeLabel, directoryLevels, getDirectoryEntry, isAdminReviewedSource } from "@/lib/school-directory";
import { getCurrentUser } from "@/lib/auth";
import { Badge, Card } from "@/components/ui";
import { Icon } from "@/components/icons";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const school = await getDirectoryEntry(decodeURIComponent(id));
  return { title: school ? `${school.name} · School directory` : "School directory" };
}

export default async function SchoolDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const school = await getDirectoryEntry(decodeURIComponent(id));
  if (!school) notFound();
  const user = await getCurrentUser();
  const levels = directoryLevels(school.levels);
  const onboardHref = `/onboarding?q=${encodeURIComponent(school.name)}&country=${encodeURIComponent(school.country_code)}#school`;

  return (
    <div className="fade-in" style={{ maxWidth: 840, margin: "0 auto" }}>
      <Link href="/schools" className="btn btn-sm mb-2"><Icon name="arrowLeft" size={14} /> Back to directory</Link>
      <Card>
        <div className="card-body stack">
          <div className="row wrap" style={{ gap: 6 }}>
            <Badge tone={school.verified ? "green" : "default"}>
              {school.verified ? <><Icon name="badgeCheck" size={12} /> {directoryBadgeLabel(school)}</> : directoryBadgeLabel(school)}
            </Badge>
            <Badge tone="blue">{school.school_type}</Badge>
            {levels.map((level) => <Badge key={level}>{level}</Badge>)}
          </div>
          <h1 style={{ fontSize: 26, letterSpacing: "-0.03em", margin: 0 }}>{school.name}</h1>
          <div className="small muted"><Icon name="globe" size={13} /> {[school.city, school.region, school.country].filter(Boolean).join(", ")}</div>

          <div className="divider" />
          <dl style={{ display: "grid", gridTemplateColumns: "minmax(130px, 180px) 1fr", gap: "8px 14px", margin: 0 }} className="small">
            <dt className="muted">Official name</dt><dd style={{ margin: 0 }}>{school.name}</dd>
            <dt className="muted">Country</dt><dd style={{ margin: 0 }}>{school.country}</dd>
            <dt className="muted">Region</dt><dd style={{ margin: 0 }}>{school.region || "Not listed"}</dd>
            <dt className="muted">City</dt><dd style={{ margin: 0 }}>{school.city}</dd>
            <dt className="muted">Institution type</dt><dd style={{ margin: 0 }}>{school.school_type}</dd>
            <dt className="muted">Education levels</dt><dd style={{ margin: 0 }}>{levels.join(", ") || "Not listed"}</dd>
            <dt className="muted">Official website</dt>
            <dd style={{ margin: 0 }}>{school.website ? <a href={school.website} target="_blank" rel="noopener noreferrer nofollow">{school.website}</a> : "Not listed"}</dd>
            <dt className="muted">Directory status</dt><dd style={{ margin: 0 }}>{school.verified ? "Checked against an official education dataset" : isAdminReviewedSource(school.source_name) ? "Reviewed by a Schoolink administrator; confirm details with the school" : "Community listing; confirm details with the school"}</dd>
            <dt className="muted">Listing source</dt>
            <dd style={{ margin: 0 }}>
              {school.source_name || "Public listing"}
              {school.source_url ? <> · <a href={school.source_url} target="_blank" rel="noopener noreferrer nofollow">View source record</a></> : null}
            </dd>
          </dl>

          <div className="divider" />
          <div className="row wrap" style={{ gap: 8 }}>
            {user ? (
              user.membership_status === "verified" ? (
                <Link href="/dashboard" className="btn btn-primary">Open your dashboard</Link>
              ) : (
                <Link href={onboardHref} className="btn btn-primary"><Icon name="school" /> Request membership</Link>
              )
            ) : (
              <>
                <Link href={`/sign-in?next=${encodeURIComponent(onboardHref)}`} className="btn btn-primary">Sign in to request membership</Link>
                <Link href="/sign-up" className="btn">Create an account</Link>
              </>
            )}
            <Link href={`/schools/request?type=correction&school=${encodeURIComponent(school.id)}`} className="btn">Suggest a correction</Link>
          </div>
          <p className="hint">Membership is verified by the school. Selecting or requesting a school never opens private classes or student records by itself.</p>
        </div>
      </Card>
    </div>
  );
}
