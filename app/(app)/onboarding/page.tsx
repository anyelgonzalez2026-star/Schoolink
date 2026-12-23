import Link from "next/link";
import { requireUser, ROLE_LABELS, ROLES } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { searchDirectory, directoryBadgeLabel, directoryCountries, DIRECTORY_TYPES, DIRECTORY_LEVELS } from "@/lib/school-directory";
import {
  updateOnboardingProfileAction,
  requestMembershipAction,
  cancelMembershipRequestAction,
} from "@/app/actions/onboarding";
import { SchoolRequestForm } from "@/components/SchoolRequestForm";
import { Alert, Badge, Card, CardHeader, Empty, Field } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Onboarding" };
export const dynamic = "force-dynamic";

const MEMBER_ROLES = ROLES.filter((role) => role !== "district_admin");

const STATUS_META: Record<string, { label: string; tone: "green" | "amber" | "red" | "default"; body: string }> = {
  verified: { label: "Verified school member", tone: "green", body: "Your school approved your membership. Private school workspace tools are open." },
  pending: { label: "Membership pending", tone: "amber", body: "Your account is active. Personal features work now; private school resources and student records stay locked until your school approves your membership." },
  rejected: { label: "Membership not approved", tone: "red", body: "The school did not approve this request. You can choose another school or ask the school administrator why." },
  unverified: { label: "No school connected yet", tone: "default", body: "Your account is active and your personal tools are ready. Choose a school below to request membership." },
};

type Params = {
  q?: string; country?: string; region?: string; type?: string; level?: string; page?: string;
  welcome?: string; requested?: string; cancelled?: string; profile?: string; school?: string;
  error?: string; request_submitted?: string; duplicate?: string;
};

function pageHref(params: Params, page: number): string {
  const query = new URLSearchParams();
  for (const key of ["q", "country", "region", "type", "level"] as const) {
    const value = (params[key] || "").trim();
    if (value) query.set(key, value);
  }
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `/onboarding?${text}#school` : "/onboarding#school";
}

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireUser();
  const params = await searchParams;
  const verified = user.membership_status === "verified";
  const pending = user.membership_status === "pending";
  const canRequest = !verified && !pending;
  const statusMeta = STATUS_META[user.membership_status || "unverified"] || STATUS_META.unverified;

  const q = (params.q || "").trim();
  const country = (params.country || "").trim().toUpperCase();
  const region = (params.region || "").trim();
  const type = (params.type || "").trim();
  const level = (params.level || "").trim();
  const safeType = (DIRECTORY_TYPES as readonly string[]).includes(type) ? type : "";
  const safeLevel = (DIRECTORY_LEVELS as readonly string[]).includes(level) ? level : "";

  const [pendingReq, tenantSchools, directoryResult, countries] = await Promise.all([
    one<{ id: string; school_id: string | null; payload: string | null; created_at: string }>(
      "SELECT id, school_id, payload, created_at FROM verification_requests WHERE user_id = ? AND type = 'school_membership' AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
      user.id
    ),
    all<{ id: string; name: string; city: string | null; country: string | null }>(
      "SELECT id, name, city, country FROM schools WHERE verified = 1 AND district_id IS DISTINCT FROM 'd-preview-demo' ORDER BY name"
    ),
    verified ? Promise.resolve(null) : searchDirectory({ q, country, region, type: safeType, level: safeLevel, page: params.page }),
    verified ? Promise.resolve([]) : directoryCountries(),
  ]);
  const awaitingDirectoryReview = pending && !user.requested_school_id;
  const countryName = countries.find((c) => c.code === country)?.name || country;
  const hasFilters = !!(q || country || region || safeType || safeLevel);

  return (
    <div className="fade-in">
      <div className="row-between wrap mb-2" style={{ gap: 10 }}>
        <div>
          <div className="page-eyebrow">Account setup</div>
          <h1 style={{ fontSize: 26, letterSpacing: "-0.03em", margin: 0 }}>Welcome, {user.name.split(" ")[0]}.</h1>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Create your profile, choose your role, and request membership at your school. School membership is verified separately from account registration.</p>
        </div>
        <Link href="/dashboard" className="btn">Continue to personal dashboard <Icon name="arrowRight" size={15} /></Link>
      </div>

      <div className="onboard-steps" aria-label="Onboarding steps">
        <div className="onboard-step done"><Icon name="checkCircle" /><div><strong className="small">1. Account created</strong><div className="tiny muted">{user.email}</div></div></div>
        <div className={`onboard-step ${user.onboarded_at ? "done" : "active"}`}><Icon name={user.onboarded_at ? "checkCircle" : "user"} /><div><strong className="small">2. Your profile</strong><div className="tiny muted">{user.onboarded_at ? "Profile saved" : "Name, role, and details"}</div></div></div>
        <div className={`onboard-step ${verified ? "done" : pending ? "active" : ""}`}><Icon name={verified ? "checkCircle" : "school"} /><div><strong className="small">3. School membership</strong><div className="tiny muted">{verified ? "Verified" : pending ? "Waiting for approval" : "Find your school"}</div></div></div>
      </div>

      {params.welcome ? <div className="mb-2"><Alert tone="success" title="Your account is ready">Welcome to Schoolink. Finish your profile and request school membership whenever you are ready. Personal tools work while you wait.</Alert></div> : null}
      {params.requested ? <div className="mb-2"><Alert tone="success" title={params.requested === "school-review" ? "Request submitted for review" : "Membership request sent"}>{params.requested === "school-review" ? "This school is not on Schoolink yet. An administrator will review the directory listing first. Your membership request continues after the school is added." : "Your school administrator has been notified. You can use personal tools while approval is pending."}</Alert></div> : null}
      {params.cancelled ? <div className="mb-2"><Alert tone="info">Membership request cancelled. You can choose another school below.</Alert></div> : null}
      {params.profile ? <div className="mb-2"><Alert tone="success">Profile saved.</Alert></div> : null}
      {params.request_submitted ? <div className="mb-2"><Alert tone="success" title="School request received">{params.duplicate ? "You already had a pending request for this school. " : ""}An administrator will review it. This does not grant membership automatically.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.school ? <div className="mb-2"><Alert tone="info" title="School access needs a verified membership"><span>That page is part of your school workspace. Request membership below, or continue using your personal dashboard while your school reviews the request.</span><div style={{ marginTop: 8 }}><Link href="/dashboard" className="btn btn-sm">Open personal dashboard</Link></div></Alert></div> : null}

      <div className="grid grid-wide mb-3" style={{ alignItems: "start" }}>
        <Card id="profile">
          <CardHeader title="Your profile" subtitle="This information helps your school route your membership request." />
          <form action={updateOnboardingProfileAction}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Full name" htmlFor="ob-name" required>
                  <input id="ob-name" name="name" defaultValue={user.name} required autoComplete="name" />
                </Field>
                <Field label="Email address" htmlFor="ob-email">
                  <input id="ob-email" defaultValue={user.email} disabled />
                </Field>
              </div>
              <div className="form-grid">
                <Field label="I am a…" htmlFor="ob-role" hint={verified ? "Your role changes only through a school administrator now." : "School administrators, principals and IT staff always need school approval."} required>
                  {verified ? (
                    <>
                      <input id="ob-role" value={ROLE_LABELS[user.role]} disabled />
                      <input type="hidden" name="role" value={user.role} />
                    </>
                  ) : (
                    <select id="ob-role" name="role" defaultValue={user.role}>
                      {MEMBER_ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                    </select>
                  )}
                </Field>
                <Field label="Phone (optional)" htmlFor="ob-phone" hint="Only for authorized school communications.">
                  <input id="ob-phone" name="phone" type="tel" defaultValue={user.phone || ""} autoComplete="tel" />
                </Field>
              </div>
              <div className="form-grid">
                <Field label="Current grade (students)" htmlFor="ob-grade">
                  <input id="ob-grade" name="grade_level" defaultValue={user.grade_level || ""} placeholder="e.g. Grade 10" />
                </Field>
                {["teacher", "substitute", "assistant"].includes(user.role) || !verified ? (
                  <>
                    <Field label="Subjects taught" htmlFor="ob-subjects" hint="For teacher roles only.">
                      <input id="ob-subjects" name="subjects" defaultValue={user.subjects || ""} placeholder="e.g. Biology, Chemistry" />
                    </Field>
                    <Field label="Grades taught" htmlFor="ob-grades" hint="For teacher roles only.">
                      <input id="ob-grades" name="grades_taught" defaultValue={user.grades_taught || ""} placeholder="e.g. Grades 9-12" />
                    </Field>
                  </>
                ) : null}
              </div>
              <button className="btn btn-primary" type="submit"><Icon name="save" /> Save profile</button>
            </div>
          </form>
        </Card>

        <div className="stack">
          <Card>
            <CardHeader title="School membership" action={<Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>} />
            <div className="card-body stack-sm">
              <p className="small" style={{ margin: 0 }}>{statusMeta.body}</p>
              {verified ? (
                <>
                  <div className="row-between small"><span>School</span><strong>{user.school_name || (user.role === "district_admin" ? user.district_name : "District account")}</strong></div>
                  <div className="row-between small"><span>Verified role</span><strong>{ROLE_LABELS[user.role]}</strong></div>
                  <Link href="/dashboard" className="btn btn-primary btn-sm">Open school dashboard</Link>
                </>
              ) : null}
              {pending ? (
                <>
                  <div className="row-between small"><span>Requested school</span><strong>{user.requested_school_name || "School directory review"}</strong></div>
                  <div className="row-between small"><span>Requested role</span><strong>{ROLE_LABELS[user.role]}</strong></div>
                  {user.requested_at ? <div className="row-between small"><span>Requested on</span><span>{formatDate(user.requested_at)}</span></div> : null}
                  {pendingReq ? <div className="tiny muted">The school administrator controls approval. You will get a notification when a decision is made.</div> : null}
                  {awaitingDirectoryReview ? <div className="tiny muted">The listing is reviewed first. Once approved, your membership request goes to the school administrator — it is not verified automatically.</div> : null}
                  <form action={cancelMembershipRequestAction}>
                    <button className="btn btn-sm" type="submit">Cancel membership request</button>
                  </form>
                </>
              ) : null}
              {!verified && !pending ? (
                <>
                  <div className="row-between small"><span>Your intended role</span><strong>{ROLE_LABELS[user.role]}</strong></div>
                  <div className="tiny muted">Selecting a school below sends a request. It never grants school access by itself.</div>
                  <a href="#school" className="btn btn-primary btn-sm"><Icon name="school" /> Find your school</a>
                </>
              ) : null}
              <a href="#school" className="btn btn-sm btn-ghost">Add or correct a school listing</a>
              <div className="tiny muted">Schoolink keeps personal tools separate from school records. RLS policies check your verified school membership on every request.</div>
            </div>
          </Card>
          <Card>
            <CardHeader title="What works right now" />
            <div className="card-body stack-sm small">
              <div className="row" style={{ gap: 7 }}><Icon name="checkCircle" size={15} /> Dashboard, notes, drive, study tools, calendar, portfolio and planner</div>
              <div className="row" style={{ gap: 7 }}><Icon name="checkCircle" size={15} /> Settings, accessibility, language and privacy controls</div>
              <div className="row" style={{ gap: 7 }}><Icon name="lock" size={15} /> <span>Classes, assignments, grades, attendance, reports and student records stay locked until membership is verified.</span></div>
            </div>
          </Card>
        </div>
      </div>

      {!verified ? (
        <div id="school" className="stack">
          <Card>
            <CardHeader
              title="Find your school"
              subtitle="Search thousands of real institutions by name, city, region, country, type, or education level. Pick your school to send a membership request to its administrator."
              action={<Link href="/schools" className="btn btn-sm"><Icon name="globe" /> Public directory</Link>}
            />
            <div className="card-body">
              {pending ? <div className="mb-2"><Alert tone="info">You already have a pending membership request. Cancel it in the membership card if you need to choose a different school.</Alert></div> : null}
              <form method="get" action="/onboarding#school">
                <div className="dir-filters">
                  <div>
                    <label htmlFor="ob-q" className="small strong" style={{ display: "block", marginBottom: 4 }}>Search</label>
                    <input id="ob-q" name="q" defaultValue={q} placeholder="School name, city, region, or country" />
                  </div>
                  <div>
                    <label htmlFor="ob-country" className="small strong" style={{ display: "block", marginBottom: 4 }}>Country</label>
                    <select id="ob-country" name="country" defaultValue={country}>
                      <option value="">All countries</option>
                      {countries.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.count})</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ob-region" className="small strong" style={{ display: "block", marginBottom: 4 }}>Region</label>
                    <input id="ob-region" name="region" defaultValue={region} placeholder="State, province, region" />
                  </div>
                  <div>
                    <label htmlFor="ob-type" className="small strong" style={{ display: "block", marginBottom: 4 }}>Type</label>
                    <select id="ob-type" name="type" defaultValue={safeType}>
                      <option value="">All types</option>
                      {DIRECTORY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ob-level" className="small strong" style={{ display: "block", marginBottom: 4 }}>Level</label>
                    <select id="ob-level" name="level" defaultValue={safeLevel}>
                      <option value="">All levels</option>
                      {DIRECTORY_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </div>
                </div>
                <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
                  <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
                  {hasFilters ? <Link href="/onboarding#school" className="btn">Clear</Link> : null}
                </div>
              </form>

              {hasFilters ? (
                <div className="row wrap mt-2" style={{ gap: 5 }}>
                  {q ? <Badge tone="blue">Search: {q}</Badge> : null}
                  {country ? <Badge tone="blue">Country: {countryName}</Badge> : null}
                  {region ? <Badge tone="blue">Region: {region}</Badge> : null}
                  {safeType ? <Badge tone="blue">{safeType}</Badge> : null}
                  {safeLevel ? <Badge tone="blue">{safeLevel}</Badge> : null}
                </div>
              ) : null}
            </div>
          </Card>

          {directoryResult ? (
            <>
              <div className="row-between wrap" style={{ gap: 8 }}>
                <div className="small muted" role="status">
                  {directoryResult.total
                    ? <>{directoryResult.total.toLocaleString("en-US")} institutions found{hasFilters ? " for your search" : ""}. Showing page {directoryResult.page} of {directoryResult.pages}.</>
                    : "No institutions match your search."}
                </div>
                <Link href="/schools/request" className="btn btn-sm btn-ghost"><Icon name="plus" /> Request a school</Link>
              </div>
              {directoryResult.rows.length ? (
                <div className="dir-grid">
                  {directoryResult.rows.map((school) => (
                    <Card key={school.id} className="dir-card">
                      <div className="card-body">
                        <div className="row wrap" style={{ gap: 5 }}>
                          <Badge tone={school.verified ? "green" : "default"}>{directoryBadgeLabel(school)}</Badge>
                          <Badge tone="blue">{school.school_type}</Badge>
                        </div>
                        <h3>{school.name}</h3>
                        <div className="dir-meta">{school.city}{school.region ? `, ${school.region}` : ""} · {school.country}</div>
                        <div className="dir-levels">
                          {String(school.levels || "").split(",").map((l) => l.trim()).filter(Boolean).slice(0, 4).map((lvl) => <span key={lvl} className="badge">{lvl}</span>)}
                        </div>
                        <div className="dir-foot">
                          <Link href={`/schools/${encodeURIComponent(school.id)}`} className="btn btn-sm btn-ghost">Details</Link>
                          {canRequest ? (
                            <form action={requestMembershipAction} className="row wrap" style={{ gap: 6 }}>
                              <input type="hidden" name="directory_id" value={school.id} />
                              {user.role === "parent" ? <input name="child_email" type="email" placeholder="Child's school email (optional)" aria-label={`Child's school email for ${school.name}`} style={{ minWidth: 150, flex: 1 }} /> : null}
                              <button className="btn btn-sm btn-primary" type="submit">Request membership</button>
                            </form>
                          ) : null}
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <Card>
                  <Empty
                    icon="search"
                    title="No schools match these filters"
                    message="Try a shorter name or remove a filter. If your school is missing, request that it be added. A request is reviewed before it appears in the directory."
                    action={<div className="row wrap" style={{ gap: 8 }}><Link href="/onboarding#school" className="btn">Clear filters</Link><Link href="/schools/request" className="btn btn-primary"><Icon name="plus" /> Request a school</Link></div>}
                  />
                </Card>
              )}
              {directoryResult.pages > 1 ? (
                <nav className="dir-pagination" aria-label="School search pages">
                  {directoryResult.page > 1 ? <Link className="btn btn-sm" href={pageHref(params, directoryResult.page - 1)}><Icon name="chevron-left" size={14} /> Previous</Link> : <span />}
                  <span className="small muted">Page {directoryResult.page} of {directoryResult.pages}</span>
                  {directoryResult.page < directoryResult.pages ? <Link className="btn btn-sm" href={pageHref(params, directoryResult.page + 1)}>Next <Icon name="chevron-right" size={14} /></Link> : <span />}
                </nav>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {!verified && tenantSchools.length ? (
        <Card className="mt-3">
          <CardHeader title="Schools already using Schoolink" subtitle="Request membership directly. A personal invitation code from a school administrator can verify some roles immediately. Administrators, principals and IT staff always need approval." />
          <div className="card-body stack-sm">
            {tenantSchools.map((school) => (
              <div key={school.id} className="row-between wrap" style={{ gap: 10, padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
                <div>
                  <strong className="small">{school.name}</strong>
                  <div className="tiny muted">{[school.city, school.country].filter(Boolean).join(", ") || "Schoolink school"}</div>
                </div>
                {canRequest ? (
                  <form action={requestMembershipAction} className="row wrap" style={{ gap: 6 }}>
                    <input type="hidden" name="school_id" value={school.id} />
                    <input name="invite_code" placeholder="Invitation code (optional)" aria-label={`Invitation code for ${school.name}`} style={{ width: 190 }} />
                    {user.role === "parent" ? <input name="child_email" type="email" placeholder="Child's school email (optional)" aria-label={`Child's school email for ${school.name}`} style={{ width: 210 }} /> : null}
                    <button className="btn btn-sm btn-primary" type="submit">Request membership</button>
                  </form>
                ) : null}
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {!verified ? (
        <Card className="mt-3" id="request-school">
          <CardHeader title="Can't find your school?" subtitle="Request a new listing or suggest a correction. Requests are stored for review and never create a verified membership automatically." />
          <div className="card-body">
            <SchoolRequestForm from="onboarding" types={DIRECTORY_TYPES} />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
