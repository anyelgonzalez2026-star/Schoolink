import Link from "next/link";
import {
  DIRECTORY_LEVELS,
  DIRECTORY_TYPES,
  directoryBadgeLabel,
  directoryCountries,
  directoryLevels,
  directoryStats,
  searchDirectory,
} from "@/lib/school-directory";
import { Badge, Card, Empty } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "School directory" };
export const dynamic = "force-dynamic";

type Params = { q?: string; country?: string; region?: string; type?: string; level?: string; page?: string };

function pageHref(params: Params, page: number): string {
  const query = new URLSearchParams();
  for (const key of ["q", "country", "region", "type", "level"] as const) {
    const value = (params[key] || "").trim();
    if (value) query.set(key, value);
  }
  if (page > 1) query.set("page", String(page));
  const text = query.toString();
  return text ? `/schools?${text}` : "/schools";
}

export default async function SchoolsDirectoryPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const q = (params.q || "").trim();
  const country = (params.country || "").trim().toUpperCase();
  const region = (params.region || "").trim();
  const type = (params.type || "").trim();
  const level = (params.level || "").trim();
  const safeType = (DIRECTORY_TYPES as readonly string[]).includes(type) ? type : "";
  const safeLevel = (DIRECTORY_LEVELS as readonly string[]).includes(level) ? level : "";
  const [result, countries, stats] = await Promise.all([
    searchDirectory({ q, country, region, type: safeType, level: safeLevel, page: params.page }),
    directoryCountries(),
    directoryStats(),
  ]);
  const start = result.total ? (result.page - 1) * result.pageSize + 1 : 0;
  const end = Math.min(result.total, result.page * result.pageSize);
  const hasFilters = !!(q || country || region || safeType || safeLevel);
  const countryName = countries.find((c) => c.code === country)?.name || country;

  return (
    <div className="fade-in">
      <section className="public-hero">
        <span className="badge"><Icon name="globe" size={12} /> Global school directory</span>
        <h1>Find your school anywhere in the world.</h1>
        <p>Search real elementary, middle, high, charter, private, vocational, college, and university listings. Sources include national education registers, official statistics agencies, and OpenStreetMap.</p>
        <div className="dir-stats">
          <span className="badge"><Icon name="school" size={12} /> {stats.total.toLocaleString("en-US")} institutions</span>
          <span className="badge"><Icon name="globe" size={12} /> {stats.countries} countries and territories</span>
          <span className="badge"><Icon name="badgeCheck" size={12} /> {stats.verified.toLocaleString("en-US")} verified from official datasets</span>
        </div>
      </section>

      <Card className="mb-3">
        <form method="get" action="/schools" className="card-body">
          <div className="dir-filters">
            <div>
              <label htmlFor="dir-q" className="small strong" style={{ display: "block", marginBottom: 4 }}>Search</label>
              <input id="dir-q" name="q" defaultValue={q} placeholder="School name, city, region, or country" />
            </div>
            <div>
              <label htmlFor="dir-country" className="small strong" style={{ display: "block", marginBottom: 4 }}>Country</label>
              <select id="dir-country" name="country" defaultValue={country}>
                <option value="">All countries</option>
                {countries.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.count})</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="dir-region" className="small strong" style={{ display: "block", marginBottom: 4 }}>Region</label>
              <input id="dir-region" name="region" defaultValue={region} placeholder="State, province, region" />
            </div>
            <div>
              <label htmlFor="dir-type" className="small strong" style={{ display: "block", marginBottom: 4 }}>Institution type</label>
              <select id="dir-type" name="type" defaultValue={safeType}>
                <option value="">All types</option>
                {DIRECTORY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="dir-level" className="small strong" style={{ display: "block", marginBottom: 4 }}>Education level</label>
              <select id="dir-level" name="level" defaultValue={safeLevel}>
                <option value="">All levels</option>
                {DIRECTORY_LEVELS.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
          </div>
          <div className="row wrap" style={{ marginTop: 12, gap: 8 }}>
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search directory</button>
            {hasFilters ? <Link href="/schools" className="btn">Clear filters</Link> : null}
            <Link href="/schools/request" className="btn btn-ghost"><Icon name="plus" /> Request a school</Link>
          </div>
        </form>
      </Card>

      <div className="row-between wrap mb-2" style={{ gap: 8 }}>
        <div className="small muted" role="status">
          {result.total ? <>Showing <strong>{start}–{end}</strong> of <strong>{result.total.toLocaleString("en-US")}</strong> institutions{hasFilters ? " that match your search" : ""}.</> : "No institutions match your search."}
        </div>
        {hasFilters ? (
          <div className="row wrap" style={{ gap: 5 }}>
            {q ? <Badge tone="blue">Search: {q}</Badge> : null}
            {country ? <Badge tone="blue">Country: {countryName}</Badge> : null}
            {region ? <Badge tone="blue">Region: {region}</Badge> : null}
            {safeType ? <Badge tone="blue">{safeType}</Badge> : null}
            {safeLevel ? <Badge tone="blue">{safeLevel}</Badge> : null}
          </div>
        ) : null}
      </div>

      {result.rows.length ? (
        <div className="dir-grid">
          {result.rows.map((school) => (
            <Card key={school.id} className="dir-card">
              <div className="card-body">
                <div className="row wrap" style={{ gap: 5 }}>
                  <Badge tone={school.verified ? "green" : "default"}>
                    {school.verified ? <><Icon name="badgeCheck" size={11} /> {directoryBadgeLabel(school)}</> : directoryBadgeLabel(school)}
                  </Badge>
                  <Badge tone="blue">{school.school_type}</Badge>
                </div>
                <h2><Link href={`/schools/${encodeURIComponent(school.id)}`} style={{ color: "var(--text)" }}>{school.name}</Link></h2>
                <div className="dir-meta"><Icon name="globe" size={12} /> {[school.city, school.region, school.country].filter(Boolean).join(", ")}</div>
                <div className="dir-levels">
                  {directoryLevels(school.levels).map((lvl) => <span key={lvl} className="badge">{lvl}</span>)}
                </div>
                {school.website ? (
                  <div className="dir-source"><Icon name="link" size={11} /> <a href={school.website} target="_blank" rel="noopener noreferrer nofollow" style={{ wordBreak: "break-all" }}>{school.website.replace(/^https?:\/\//, "").replace(/\/$/, "")}</a></div>
                ) : null}
                <div className="dir-foot">
                  <Link href={`/schools/${encodeURIComponent(school.id)}`} className="btn btn-sm btn-primary">View details <Icon name="arrowRight" size={13} /></Link>
                  <Link href={`/schools/request?type=correction&school=${encodeURIComponent(school.id)}`} className="btn btn-sm btn-ghost">Suggest correction</Link>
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
            message="Try a shorter name, remove a filter, or request that the school be added to the directory. A request is reviewed by an administrator and never grants membership automatically."
            action={<div className="row wrap" style={{ gap: 8 }}><Link href="/schools" className="btn">Clear filters</Link><Link href="/schools/request" className="btn btn-primary"><Icon name="plus" /> Request a school</Link></div>}
          />
        </Card>
      )}

      {result.pages > 1 ? (
        <nav className="dir-pagination" aria-label="Directory pages">
          {result.page > 1 ? <Link className="btn btn-sm" href={pageHref(params, result.page - 1)}><Icon name="chevron-left" size={14} /> Previous</Link> : <span />}
          <span className="small muted">Page {result.page} of {result.pages}</span>
          {result.page < result.pages ? <Link className="btn btn-sm" href={pageHref(params, result.page + 1)}>Next <Icon name="chevron-right" size={14} /></Link> : <span />}
        </nav>
      ) : null}

      <Card className="mt-3">
        <div className="card-body row-between wrap" style={{ gap: 12 }}>
          <div>
            <strong>Can&apos;t find your school?</strong>
            <div className="small muted">Request a new listing or send a correction. School requests are stored for review and do not verify membership.</div>
          </div>
          <div className="row wrap" style={{ gap: 8 }}>
            <Link href="/schools/request" className="btn btn-primary"><Icon name="plus" /> Request a school</Link>
            <Link href="/schools/request?type=correction" className="btn">Suggest a correction</Link>
          </div>
        </div>
      </Card>
      <p className="dir-source" style={{ marginTop: 14 }}>
        Listings come from NCES Common Core of Data, DfE Get Information about Schools, Statistics Canada ODEF, Eurostat GISCO, ACARA, and OpenStreetMap. Always confirm details with the institution&apos;s official website.
      </p>
    </div>
  );
}
