import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { deleteSavedSearchAction, saveSearchAction } from "@/app/actions/search-extra";
import { Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { SEARCH_CATEGORIES, parseSearchCategory, searchCategoryLabel, searchForUser, type SearchCategory } from "./search-data";

export const metadata = { title: "Search" };

type SavedSearch = { id: string; title: string; subtitle: string; body: string | null; meta: string | null };

function savedMeta(row: SavedSearch): { q: string; category: SearchCategory } {
  try {
    const parsed = JSON.parse(row.meta || "{}") as { q?: unknown; category?: unknown };
    return {
      q: String(parsed.q || row.subtitle || ""),
      category: parseSearchCategory(String(parsed.category || row.body || "all")),
    };
  } catch {
    return { q: row.subtitle || "", category: parseSearchCategory(row.body || "all") };
  }
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; category?: string; saved?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const term = (params.q || "").trim().slice(0, 120);
  const category = parseSearchCategory(params.category);
  const results = await searchForUser(user, term, category);
  const savedSearches = await all<SavedSearch>(
    "SELECT id, title, subtitle, body, meta FROM records WHERE app = 'saved_search' AND owner_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 12",
    user.id
  );
  const groups = Array.from(new Set(results.map((result) => result.group)));
  const categoryLabel = searchCategoryLabel(category);
  const filterParams = new URLSearchParams();
  if (term) filterParams.set("q", term);
  if (category !== "all") filterParams.set("category", category);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Global search"
        title={term ? `Results for “${term}”` : "Search Schoolink"}
        subtitle="Search only returns records your role and school membership allow. Saved searches are private to your account."
        actions={term.length >= 2 ? <a className="btn btn-sm" href={`/api/search/export?${filterParams.toString()}`}><Icon name="download" /> Export results</a> : undefined}
      />

      {params.saved === "1" ? <div className="mb-2"><div className="alert alert-success" role="status"><Icon name="checkCircle" /><div>Search saved. It is private to your account.</div></div></div> : null}
      {params.saved === "exists" ? <div className="mb-2"><div className="alert alert-info" role="status"><Icon name="info" /><div>A saved search with that name already exists.</div></div></div> : null}
      {params.saved === "deleted" ? <div className="mb-2"><div className="alert alert-success" role="status"><Icon name="checkCircle" /><div>Saved search removed.</div></div></div> : null}
      {params.error ? <div className="mb-2"><div className="alert alert-warn" role="status"><Icon name="warning" /><div>{params.error}</div></div></div> : null}

      <Card>
        <div className="card-body">
          <form action="/search" method="get" className="row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
            <div style={{ flex: "1 1 280px" }}>
              <label htmlFor="global-search-q">Search</label>
              <input id="global-search-q" name="q" defaultValue={term} placeholder="Search classes, assignments, docs, files, books, people…" autoFocus />
            </div>
            <div style={{ flex: "0 1 180px" }}>
              <label htmlFor="global-search-category">Category</label>
              <select id="global-search-category" name="category" defaultValue={category}>
                {SEARCH_CATEGORIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </div>
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
            {term || category !== "all" ? <Link className="btn" href="/search">Clear</Link> : null}
          </form>
          {term.length >= 2 ? (
            <form action={saveSearchAction} className="row wrap" style={{ alignItems: "flex-end", gap: 8, marginTop: 12 }}>
              <input type="hidden" name="q" value={term} />
              <input type="hidden" name="category" value={category} />
              <div style={{ flex: "1 1 240px" }}>
                <label htmlFor="saved-search-name">Save this search</label>
                <input id="saved-search-name" name="name" maxLength={90} placeholder={`e.g. ${categoryLabel} for ${term}`} />
              </div>
              <button className="btn btn-sm" type="submit"><Icon name="star" /> Save search</button>
            </form>
          ) : null}
        </div>
      </Card>

      {savedSearches.length ? (
        <div style={{ marginTop: 16 }}>
          <Card>
            <CardHeader title="Saved searches" subtitle="Private shortcuts for your account" />
            <div className="list">
              {savedSearches.map((saved) => {
                const meta = savedMeta(saved);
                const savedParams = new URLSearchParams();
                savedParams.set("q", meta.q);
                if (meta.category !== "all") savedParams.set("category", meta.category);
                const href = `/search?${savedParams.toString()}`;
                return (
                  <div key={saved.id} className="list-item">
                    <div className="list-icon"><Icon name="star" /></div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Link href={href} className="title" style={{ color: "var(--text)" }}>{saved.title}</Link>
                      <div className="sub">{meta.q} · {searchCategoryLabel(meta.category)}</div>
                    </div>
                    <Link className="btn btn-sm" href={href}>Apply</Link>
                    <form action={deleteSavedSearchAction}>
                      <input type="hidden" name="saved_search_id" value={saved.id} />
                      <input type="hidden" name="q" value={term} />
                      <input type="hidden" name="category" value={category} />
                      <button className="btn btn-sm btn-ghost" type="submit" aria-label={`Delete saved search ${saved.title}`}><Icon name="trash" /></button>
                    </form>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>
      ) : null}

      <div style={{ marginTop: 16 }}>
        {!term ? (
          <Card><Empty icon="search" title="Find anything you can access" message="Try a class name, an assignment, a document title, or a person. Use the category filter to narrow the result." /></Card>
        ) : results.length === 0 ? (
          <Card><Empty icon="search" title={`No ${category === "all" ? "" : `${categoryLabel.toLowerCase()} `}results`} message={`Nothing matches “${term}” inside the records you can access. Try a shorter term or another category.`} action={category !== "all" ? <Link className="btn btn-sm" href={`/search?q=${encodeURIComponent(term)}`}>Search all categories</Link> : undefined} /></Card>
        ) : (
          <div className="stack">
            <div className="row-between wrap">
              <p className="small muted" style={{ margin: 0 }}>{results.length} result{results.length === 1 ? "" : "s"} in {categoryLabel.toLowerCase()} · only records you can access</p>
              <a className="btn-link small" href={`/api/search/export?${filterParams.toString()}`}><Icon name="download" size={12} /> Export these results</a>
            </div>
            {groups.map((group) => (
              <Card key={group}>
                <CardHeader title={group} subtitle={`${results.filter((result) => result.group === group).length} results`} />
                <div className="list">
                  {results.filter((result) => result.group === group).map((result, index) => (
                    <Link key={`${result.href}-${index}`} href={result.href} className="list-item" style={{ textDecoration: "none", color: "inherit" }}>
                      <div className="list-icon"><Icon name={result.icon} /></div>
                      <div style={{ minWidth: 0 }}><div className="title">{result.title}</div><div className="sub">{result.sub}</div></div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  ))}
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
