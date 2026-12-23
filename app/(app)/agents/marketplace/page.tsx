import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import type { AgentRow } from "@/lib/agents";
import { canPublishAgent, isAgentAdmin, parseJson, type MarketplaceMeta } from "@/lib/agents-extra";
import {
  archiveAgentListingAction, decideAgentListingAction, installAgentListingAction, publishAgentListingAction,
} from "@/app/actions/agents-extra";
import { Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Agent marketplace" };

type ListingRow = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
  owner_name: string | null; school_name: string | null;
};

const CATEGORIES = ["Teaching", "Planning", "Assessment", "Study", "Family communication", "School operations", "Research"];

export default async function AgentMarketplacePage({ searchParams }: { searchParams: Promise<{ submitted?: string; installed?: string; reviewed?: string; archived?: string; error?: string; q?: string; category?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const schoolId = user.school_id;
  if (!schoolId) {
    return <div className="fade-in"><PageHeader title="Agent marketplace" subtitle="A school membership is required." /><Card><Empty icon="agents" title="No school membership" message="Join a school before using the agent marketplace." /></Card></div>;
  }
  const admin = isAgentAdmin(user.role);
  const q = (params.q || "").trim().toLowerCase();
  const category = params.category || "";
  const allListings = await all<ListingRow>(
    `SELECT r.*, u.name AS owner_name, s.name AS school_name
     FROM records r LEFT JOIN users u ON u.id = r.owner_id LEFT JOIN schools s ON s.id = r.school_id
     WHERE r.app = 'agent_marketplace' AND (
       r.school_id = ? OR (r.status = 'published' AND (r.meta::jsonb ->> 'public') = 'true')
     ) ORDER BY r.created_at DESC LIMIT 150`,
    schoolId
  );
  const listings = allListings.filter((listing) => {
    const meta = parseJson<MarketplaceMeta>(listing.meta, {});
    if (category && meta.category !== category) return false;
    if (!q) return true;
    return [listing.title, listing.body, listing.subtitle, meta.category, ...(meta.tags || [])].join(" ").toLowerCase().includes(q);
  });
  const agents = (await all<AgentRow>(
    "SELECT * FROM agents WHERE school_id = ? AND status = 'active' AND (owner_id = ? OR ? = 1) ORDER BY system DESC, name",
    schoolId, user.id, admin ? 1 : 0
  ));
  const pending = allListings.filter((listing) => listing.school_id === schoolId && listing.status === "pending");
  const published = listings.filter((listing) => listing.status === "published").length;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/agents">Schoolink Agents</Link><Icon name="chevron-right" size={12} /><span>Marketplace</span></div>
      <PageHeader
        eyebrow="Reusable agent profiles"
        title="Agent marketplace"
        subtitle="Publish a reviewed agent profile, or install a copy into your own school. Installed agents are private and use only tools your role can access."
        actions={<Link className="btn btn-sm" href="/agents?tab=agents"><Icon name="agents" /> My agents</Link>}
      />
      {params.error ? <div className="alert alert-danger mb-2">{params.error}</div> : null}
      {params.submitted ? <div className="alert alert-success mb-2">Listing submitted for administrator review.</div> : null}
      {params.installed ? <div className="alert alert-success mb-2">Agent installed as a private agent in your account. Open it from My agents.</div> : null}
      {params.reviewed ? <div className="alert alert-success mb-2">Review saved. The owner was notified.</div> : null}
      {params.archived ? <div className="alert alert-success mb-2">Listing archived.</div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Listings" value={listings.length} hint="Available to your school" icon="marketplace" />
        <Stat label="Published" value={published} hint="Approved profiles" icon="checkCircle" tone="green" />
        <Stat label="Your agents" value={agents.length} hint="Eligible to publish" icon="agents" tone="purple" />
        <Stat label="Awaiting review" value={pending.length} hint={admin ? "Your review queue" : "School review"} icon="clock" tone={pending.length ? "amber" : "blue"} />
      </div>

      <Card className="mb-2">
        <CardHeader title="Find an agent profile" subtitle="Public listings are visible across schools after approval. School-only listings stay inside their school." />
        <form className="card-body row wrap" method="get" action="/agents/marketplace" style={{ gap: 8, alignItems: "flex-end" }}>
          <Field label="Search" htmlFor="agent-market-q"><input id="agent-market-q" name="q" defaultValue={params.q || ""} placeholder="Name, tag, or use case" /></Field>
          <Field label="Category" htmlFor="agent-market-category">
            <select id="agent-market-category" name="category" defaultValue={category}><option value="">All categories</option>{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
          </Field>
          <button className="btn" type="submit"><Icon name="search" /> Filter</button>
          {(q || category) ? <Link className="btn btn-ghost" href="/agents/marketplace">Clear</Link> : null}
        </form>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          <div className="grid grid-auto">
            {listings.length ? listings.map((listing) => {
              const meta = parseJson<MarketplaceMeta>(listing.meta, {});
              const snapshot = meta.snapshot || {};
              const own = listing.school_id === schoolId;
              const canReview = admin && own && listing.status === "pending";
              const canManage = (listing.owner_id === user.id || admin) && own;
              return (
                <Card key={listing.id}>
                  <div className="card-body">
                    <div className="row-between" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="marketplace" /></div>
                      <Badge tone={listing.status === "published" ? "green" : listing.status === "pending" ? "amber" : listing.status === "rejected" ? "red" : "default"}>{listing.status}</Badge>
                    </div>
                    <h3 style={{ fontSize: 16, margin: "10px 0 3px" }}>{listing.title}</h3>
                    <div className="small muted">{meta.category || listing.subtitle || "Agent profile"} · by {meta.author_name || listing.owner_name || "School staff"}</div>
                    <div className="tiny muted">{listing.school_name || "Your school"} · {formatDate(listing.created_at)} · {meta.installs || 0} install{(meta.installs || 0) === 1 ? "" : "s"}</div>
                    <p className="small muted" style={{ minHeight: 54, margin: "8px 0" }}>{meta.summary || listing.body || snapshot.description || "No summary."}</p>
                    <div className="pill-row mb-2">
                      {(snapshot.tools || []).slice(0, 5).map((tool) => <Badge key={tool}>{tool}</Badge>)}
                      {meta.public ? <Badge tone="blue">Public after review</Badge> : <Badge>School only</Badge>}
                    </div>
                    <div className="row wrap" style={{ gap: 6 }}>
                      {listing.status === "published" ? (
                        <form action={installAgentListingAction}><input type="hidden" name="listing_id" value={listing.id} /><button className="btn btn-sm btn-primary" type="submit"><Icon name="download" /> Install a copy</button></form>
                      ) : null}
                      {canReview ? (
                        <>
                          <form action={decideAgentListingAction}><input type="hidden" name="listing_id" value={listing.id} /><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button></form>
                          <form action={decideAgentListingAction}><input type="hidden" name="listing_id" value={listing.id} /><button className="btn btn-sm" name="decision" value="rejected" type="submit">Request changes</button></form>
                        </>
                      ) : null}
                      {canManage && listing.status !== "archived" ? (
                        <form action={archiveAgentListingAction}><input type="hidden" name="listing_id" value={listing.id} /><button className="btn btn-sm btn-ghost" type="submit">Archive</button></form>
                      ) : null}
                    </div>
                    {snapshot.instructions ? <details style={{ marginTop: 9 }}><summary className="tiny muted">Review the profile instructions</summary><p className="small muted" style={{ whiteSpace: "pre-wrap" }}>{snapshot.instructions}</p></details> : null}
                  </div>
                </Card>
              );
            }) : <Card><Empty icon="marketplace" title="No agent listings match" message="Try a different search or category. Staff can publish the first profile." /></Card>}
          </div>
        </div>

        <div className="stack">
          {canPublishAgent(user.role) ? (
            <Card>
              <CardHeader title="Publish an agent profile" subtitle="An administrator reviews every listing before it becomes visible." />
              {agents.length ? (
                <form action={publishAgentListingAction}>
                  <div className="card-body stack-sm">
                    <Field label="Agent" htmlFor="market-agent" required>
                      <select id="market-agent" name="agent_id" required defaultValue="">{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {agent.visibility}</option>)}</select>
                    </Field>
                    <div className="form-grid">
                      <Field label="Category" htmlFor="market-category"><select id="market-category" name="category" defaultValue="Teaching">{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
                      <Field label="Visibility" htmlFor="market-visibility"><select id="market-visibility" name="visibility" defaultValue="school"><option value="school">My school only</option><option value="public">Public after approval</option></select></Field>
                    </div>
                    <Field label="Short summary" htmlFor="market-summary"><textarea id="market-summary" name="summary" rows={3} maxLength={1200} placeholder="What this agent helps with and what it never does." /></Field>
                    <Field label="Tags" htmlFor="market-tags"><input id="market-tags" name="tags" maxLength={240} placeholder="planning, differentiation, science" /></Field>
                    <label className="check"><input type="checkbox" name="share_instructions" /> Include the agent&apos;s instructions in the listing</label>
                    <div className="hint">If unchecked, installers receive safe default instructions and the tool list instead of your private instructions.</div>
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Submit for review</button>
                  </div>
                </form>
              ) : <div className="card-body"><Empty icon="agents" title="No eligible agents" message="Create an active agent first." /></div>}
            </Card>
          ) : <Card><div className="card-body small muted">Only school staff can publish agent listings.</div></Card>}

          {admin && pending.length ? (
            <Card>
              <CardHeader title="Review queue" subtitle={`${pending.length} listing${pending.length === 1 ? "" : "s"} from your school`} />
              <div className="list">
                {pending.map((listing) => (
                  <div key={listing.id} className="list-item">
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{listing.title}</div><div className="sub">{listing.owner_name} · {formatDate(listing.created_at)}</div></div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHeader title="Install boundary" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Installing copies an approved profile into your account. It does not copy another school&apos;s agents, runs, memory, students, or files.</p>
              <p style={{ margin: 0 }}>Tools are filtered to your role. A student cannot install a profile with staff-only tools.</p>
              <p style={{ margin: 0 }}>Installed agents are private by default. School publication still requires approval.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
