import Link from "next/link";
import { redirect } from "next/navigation";
import type { CSSProperties } from "react";
import { requireUser, isStaff, isSchoolAdmin, ROLE_LABELS, ROLES } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  applyRoleDashboard, createLibrary, createListing, createWorkflow,
  decideExtension, decideLibraryShare, requestExtension, saveRoleDashboard,
  saveSchoolBrand, saveWorkspacePrefs, startWorkflow, advanceWorkflow,
} from "@/app/actions/customize";
import { resetWorkspacePreferencesAction } from "@/app/actions/customize-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import {
  ACCENTS, LISTING_CATEGORIES, WIDGETS, canViewListing, libraryMeta, listingMeta,
  parseMeta, workflowMeta, workflowRunData, type CustomizeRecord,
} from "@/lib/customize";

export const metadata = { title: "Customize" };

type RunRow = { id: string; record_id: string; user_id: string; data: string | null; created_at: string; user_name: string | null };
type AuditRow = { id: string; action: string; target: string | null; meta: string | null; created_at: string; actor_name: string | null };
type PrefMeta = { theme?: string; accent?: string; density?: string; layout?: string; widgets?: string[] };
type BrandMeta = { primary?: string; secondary?: string; motto?: string; logo_url?: string };

const TABS = ["appearance", "dashboards", "branding", "marketplace", "libraries", "extensions", "workflows", "governance"] as const;

const WIDGET_LABELS: Record<string, string> = {
  classes: "Classes", assignments: "Assignments", calendar: "Calendar", notifications: "Notifications",
  agents: "Agents", reports: "Reports", files: "Files", messages: "Messages",
};

function tone(status: string): "green" | "amber" | "red" | "blue" | "default" {
  if (["published", "active", "approved", "completed"].includes(status)) return "green";
  if (["pending", "draft", "in_progress"].includes(status)) return "amber";
  if (["rejected", "archived"].includes(status)) return "red";
  if (["inter_school", "public"].includes(status)) return "blue";
  return "default";
}

function themeStyle(prefs: PrefMeta): CSSProperties {
  const accent = ACCENTS[prefs.accent || "blue"] || ACCENTS.blue;
  const dark = prefs.theme === "dark";
  const density = prefs.density || "comfortable";
  return {
    "--blue": accent.color,
    "--blue-dark": accent.dark,
    "--blue-soft": dark ? "#12294b" : accent.soft,
    "--radius": density === "compact" ? "8px" : density === "spacious" ? "20px" : "14px",
    ...(dark ? {
      "--bg": "#07101f", "--surface": "#0d1a2e", "--surface-2": "#12233b",
      "--line": "#1e3350", "--line-strong": "#2a4366", "--text": "#e6eefb",
      "--text-2": "#b9c8dd", "--text-3": "#8fa3bf",
      "--shadow": "0 1px 2px rgba(0,0,0,.3)",
    } : {}),
  } as CSSProperties;
}

export default async function CustomizePage({ searchParams }: {
  searchParams: Promise<{ tab?: string; q?: string; category?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id || user.role === "district_admin") redirect("/dashboard");
  const params = await searchParams;
  const tab = (TABS as readonly string[]).includes(params.tab || "") ? String(params.tab) : "appearance";
  const q = (params.q || "").trim().toLowerCase();
  const category = (LISTING_CATEGORIES as readonly string[]).includes(params.category || "") ? String(params.category) : "";

  const records = await all<CustomizeRecord>(
    `SELECT r.*, u.name AS owner_name, s.name AS school_name
     FROM records r JOIN users u ON u.id = r.owner_id LEFT JOIN schools s ON s.id = r.school_id
     WHERE r.app IN ('workspace_pref','role_dashboard','school_brand','marketplace_listing','school_library','extension_request','custom_workflow')
       AND (
         r.school_id = ?
         OR (r.app = 'marketplace_listing' AND r.status = 'published' AND r.visibility = 'public')
         OR (r.app = 'school_library' AND r.visibility = 'inter_school' AND r.status = 'active' AND (r.meta::jsonb ->> 'target_school_id') = ?)
         OR (r.app = 'school_library' AND r.status = 'pending' AND ? = 1 AND (r.meta::jsonb ->> 'target_school_id') = ?)
       )
     ORDER BY r.updated_at DESC LIMIT 300`,
    user.school_id, user.school_id, isSchoolAdmin(user) ? 1 : 0, user.school_id
  );
  const schools = await all<{ id: string; name: string }>("SELECT id, name FROM schools WHERE id != ? ORDER BY name", user.school_id);

  const prefsRecord = records.find((r) => r.app === "workspace_pref" && r.owner_id === user.id);
  const prefs = parseMeta<PrefMeta>(prefsRecord?.meta, {});
  const widgets = (prefs.widgets || []).filter((w) => (WIDGETS as readonly string[]).includes(w));
  const roleDashboard = records.find((r) => r.app === "role_dashboard" && r.title === user.role && r.status === "active");
  const roleMeta = parseMeta<{ widgets?: string[]; layout?: string }>(roleDashboard?.meta, {});
  const brand = records.find((r) => r.app === "school_brand");
  const brandMeta = parseMeta<BrandMeta>(brand?.meta, {});
  const listings = records
    .filter((r) => r.app === "marketplace_listing" && canViewListing(user, r))
    .filter((r) => {
      const meta = listingMeta(r);
      return (!q || r.title.toLowerCase().includes(q) || (r.body || "").toLowerCase().includes(q) || (meta.tags || []).join(" ").toLowerCase().includes(q))
        && (!category || meta.category === category);
    });
  const pendingListings = records.filter((r) => r.app === "marketplace_listing" && r.school_id === user.school_id && r.status === "pending" && (isSchoolAdmin(user) || r.owner_id === user.id));
  const myListings = records.filter((r) => r.app === "marketplace_listing" && r.owner_id === user.id);
  const libraries = records.filter((r) => {
    if (r.app !== "school_library") return false;
    const meta = libraryMeta(r);
    if (r.school_id === user.school_id) return true;
    if (r.status === "active" && r.visibility === "inter_school" && meta.target_school_id === user.school_id) return true;
    return isSchoolAdmin(user) && r.status === "pending" && meta.target_school_id === user.school_id;
  });
  const extensions = records.filter((r) => r.app === "extension_request" && (isSchoolAdmin(user) ? r.school_id === user.school_id : r.owner_id === user.id));
  const workflows = records.filter((r) => r.app === "custom_workflow" && r.school_id === user.school_id);
  const workflowIds = workflows.map((w) => w.id);
  const runs = workflowIds.length
    ? await all<RunRow>(
      `SELECT rr.*, u.name AS user_name FROM record_responses rr LEFT JOIN users u ON u.id = rr.user_id
       WHERE rr.record_id IN (${workflowIds.map(() => "?").join(",")}) ORDER BY rr.created_at DESC LIMIT 100`,
      ...workflowIds
    )
    : [];
  const audit = tab === "governance" && isSchoolAdmin(user)
    ? await all<AuditRow>(
      `SELECT a.*, u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND (
         a.action LIKE 'customize.%' OR a.action LIKE 'marketplace.%' OR a.action LIKE 'library.%'
         OR a.action LIKE 'extension.%' OR a.action LIKE 'workflow.%'
       ) ORDER BY a.created_at DESC LIMIT 100`,
      user.school_id
    )
    : [];

  const savedText: Record<string, string> = {
    preferences: "Workspace preferences saved.",
    dashboard: "Dashboard settings saved.",
    brand: "School branding saved.",
    created: "Listing created as a draft.",
    updated: "Listing updated.",
    submitted: "Listing submitted for review.",
    reviewed: "Listing review saved.",
    archived: "Listing archived.",
    library: "School library saved.",
    share: "Inter-school share decision saved.",
    request: "Extension request submitted.",
    decided: "Extension decision saved.",
    workflow: "Custom workflow saved.",
    started: "Workflow run started.",
    advanced: "Workflow step advanced.",
  };

  const tabItems = [
    { href: "/customize?tab=appearance", label: "Appearance", active: tab === "appearance" },
    { href: "/customize?tab=dashboards", label: "Dashboards", active: tab === "dashboards" },
    { href: "/customize?tab=branding", label: "Branding", active: tab === "branding" },
    { href: "/customize?tab=marketplace", label: "Marketplace", active: tab === "marketplace", count: listings.length },
    { href: "/customize?tab=libraries", label: "Libraries", active: tab === "libraries", count: libraries.length },
    { href: "/customize?tab=extensions", label: "Extensions", active: tab === "extensions", count: extensions.length },
    { href: "/customize?tab=workflows", label: "Workflows", active: tab === "workflows", count: workflows.length },
    ...(isSchoolAdmin(user) ? [{ href: "/customize?tab=governance", label: "Governance", active: tab === "governance" }] : []),
  ];

  return (
    <div className="fade-in" style={themeStyle(prefs)}>
      <PageHeader
        eyebrow="Workspace identity"
        title="Customize"
        subtitle="Set your workspace look, publish role dashboards, brand your school, and govern shared resources."
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/customize/export"><Icon name="download" /> Export setup</a><Link className="btn btn-sm" href="/marketplace"><Icon name="marketplace" /> Public marketplace</Link></div>}
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">{savedText[params.saved] || "Changes saved."}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Marketplace listings" value={listings.length} hint="Visible to you" icon="marketplace" />
        <Stat label="School libraries" value={libraries.length} hint="School and shared" icon="library" tone="green" />
        <Stat label="Pending review" value={pendingListings.length + extensions.filter((e) => e.status === "pending").length} hint="Listings and extensions" icon="clock" tone="amber" />
        <Stat label="Custom workflows" value={workflows.length} hint="Active definitions" icon="activity" tone="purple" />
      </div>

      <Tabs items={tabItems} wrap />

      {tab === "appearance" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Your workspace" subtitle="Saved to your account. Applied on this page and available to your role dashboard." />
            <form action={saveWorkspacePrefs}>
              <div className="card-body">
                <div className="form-grid">
                  <Field label="Theme" htmlFor="pref-theme">
                    <select id="pref-theme" name="theme" defaultValue={prefs.theme === "dark" ? "dark" : "light"}>
                      <option value="light">Light</option><option value="dark">Dark</option>
                    </select>
                  </Field>
                  <Field label="Accent colour" htmlFor="pref-accent">
                    <select id="pref-accent" name="accent" defaultValue={prefs.accent || "blue"}>
                      {Object.keys(ACCENTS).map((key) => <option key={key} value={key}>{key[0].toUpperCase() + key.slice(1)}</option>)}
                    </select>
                  </Field>
                </div>
                <div className="form-grid">
                  <Field label="Density" htmlFor="pref-density">
                    <select id="pref-density" name="density" defaultValue={prefs.density || "comfortable"}>
                      <option value="compact">Compact</option><option value="comfortable">Comfortable</option><option value="spacious">Spacious</option>
                    </select>
                  </Field>
                  <Field label="Default layout" htmlFor="pref-layout">
                    <select id="pref-layout" name="layout" defaultValue={prefs.layout === "list" ? "list" : "grid"}>
                      <option value="grid">Grid</option><option value="list">List</option>
                    </select>
                  </Field>
                </div>
                <Field label="Dashboard widgets" hint="Choose the cards you want on your workspace dashboard.">
                  <div className="grid grid-2" style={{ gap: 6 }}>
                    {WIDGETS.map((widget) => (
                      <label key={widget} className="check"><input type="checkbox" name="widgets" value={widget} defaultChecked={widgets.includes(widget)} /> {WIDGET_LABELS[widget]}</label>
                    ))}
                  </div>
                </Field>
                <button className="btn btn-primary" type="submit"><Icon name="save" /> Save preferences</button>
              </div>
            </form>
            <div className="card-foot">
              <form action={resetWorkspacePreferencesAction}><button className="btn btn-sm btn-danger" type="submit"><Icon name="refresh" /> Reset appearance</button></form>
            </div>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Live preview" subtitle="Colours and spacing use your saved choices." />
              <div className="card-body">
                <div style={{ borderRadius: "var(--radius)", overflow: "hidden", border: "1px solid var(--line)" }}>
                  <div style={{ background: "linear-gradient(125deg,var(--blue),var(--blue-dark))", color: "#fff", padding: 18 }}>
                    <div className="tiny" style={{ opacity: .8 }}>{user.school_name || "Your school"}</div>
                    <div style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>Good day, {user.name.split(" ")[0]}.</div>
                    <div className="small" style={{ opacity: .9, marginTop: 4 }}>Your workspace, your way.</div>
                  </div>
                  <div className="card-body" style={{ background: "var(--surface)" }}>
                    <div className="grid grid-2">
                      {widgets.length ? widgets.slice(0, 4).map((widget) => (
                        <div key={widget} className="card card-pad" style={{ boxShadow: "none" }}>
                          <div className="stat-label">{WIDGET_LABELS[widget]}</div>
                          <div className="stat-value" style={{ fontSize: 20 }}>Ready</div>
                        </div>
                      )) : <p className="small muted" style={{ margin: 0 }}>Choose widgets to preview your dashboard.</p>}
                    </div>
                  </div>
                </div>
              </div>
            </Card>
            <Card>
              <CardHeader title="How this applies" />
              <div className="card-body small stack-sm">
                <p style={{ margin: 0 }}>Preferences are stored in the school database, not only in this browser.</p>
                <p className="muted" style={{ margin: 0 }}>School branding is separate. An administrator controls the school colours and motto.</p>
                <Link className="btn btn-sm" href="/customize?tab=branding">Open school branding</Link>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "dashboards" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title={`${ROLE_LABELS[user.role]} dashboard`} subtitle={roleDashboard ? `Published by ${roleDashboard.owner_name || "a school administrator"}` : "No role dashboard is published yet."} />
            <div className="card-body">
              {roleDashboard ? (
                <>
                  <div className="pill-row mb-2">
                    <Badge tone="green">Active</Badge>
                    <Badge tone="blue">{roleMeta.layout === "list" ? "List layout" : "Grid layout"}</Badge>
                  </div>
                  <div className="grid grid-2">
                    {(roleMeta.widgets || []).map((widget) => (
                      <div key={widget} className="card card-pad" style={{ boxShadow: "none" }}>
                        <div className="stat-label">{WIDGET_LABELS[widget] || widget}</div>
                        <div className="small muted">Included in the {ROLE_LABELS[user.role]} dashboard.</div>
                      </div>
                    ))}
                  </div>
                  <form action={applyRoleDashboard} style={{ marginTop: 14 }}>
                    <button className="btn btn-primary" type="submit"><Icon name="download" /> Apply to my workspace</button>
                  </form>
                </>
              ) : <Empty icon="dashboard" title="No role dashboard" message="An administrator can publish a default dashboard for each role." />}
            </div>
          </Card>
          <div className="stack">
            {isSchoolAdmin(user) ? (
              <Card>
                <CardHeader title="Publish a role dashboard" subtitle="Set the default widgets for a role. Users can apply it to their workspace." />
                <form action={saveRoleDashboard}>
                  <div className="card-body">
                    <Field label="Role" htmlFor="dash-role" required>
                      <select id="dash-role" name="role" defaultValue={user.role}>
                        {ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                      </select>
                    </Field>
                    <Field label="Layout" htmlFor="dash-layout">
                      <select id="dash-layout" name="layout" defaultValue={roleMeta.layout === "list" ? "list" : "grid"}>
                        <option value="grid">Grid</option><option value="list">List</option>
                      </select>
                    </Field>
                    <Field label="Widgets" required>
                      <div className="grid grid-2" style={{ gap: 6 }}>
                        {WIDGETS.map((widget) => (
                          <label key={widget} className="check"><input type="checkbox" name="widgets" value={widget} defaultChecked={(roleMeta.widgets || []).includes(widget)} /> {WIDGET_LABELS[widget]}</label>
                        ))}
                      </div>
                    </Field>
                    <button className="btn btn-primary" type="submit"><Icon name="save" /> Publish dashboard</button>
                  </div>
                </form>
              </Card>
            ) : (
              <Card><div className="card-body small muted">Only a school administrator can publish a role dashboard.</div></Card>
            )}
            <Card>
              <CardHeader title="Role dashboards in this school" />
              <div className="list">
                {records.filter((r) => r.app === "role_dashboard" && r.school_id === user.school_id).map((r) => (
                  <div key={r.id} className="list-item">
                    <div className="list-icon"><Icon name="dashboard" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{ROLE_LABELS[r.title as keyof typeof ROLE_LABELS] || r.title}</div><div className="sub">{parseMeta<{ widgets?: string[] }>(r.meta, {}).widgets?.length || 0} widgets</div></div>
                    <Badge tone={tone(r.status)}>{r.status}</Badge>
                  </div>
                ))}
                {!records.some((r) => r.app === "role_dashboard" && r.school_id === user.school_id) ? <div className="card-body small muted">No role dashboards yet.</div> : null}
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "branding" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="School identity" subtitle={isSchoolAdmin(user) ? "These colours and the motto appear in school-facing previews." : "Only a school administrator can change school branding."} />
            <div className="card-body">
              <div style={{ borderRadius: "var(--radius)", overflow: "hidden", border: "1px solid var(--line)", marginBottom: 16 }}>
                <div style={{ background: `linear-gradient(125deg,${brandMeta.primary || "#2563eb"},${brandMeta.secondary || "#0e7490"})`, color: "#fff", padding: 20 }}>
                  <div className="row" style={{ gap: 12 }}>
                    {brandMeta.logo_url ? <img src={brandMeta.logo_url} alt="" style={{ width: 44, height: 44, borderRadius: 10, objectFit: "cover", background: "#fff" }} /> : <div style={{ width: 44, height: 44, borderRadius: 10, background: "rgba(255,255,255,.18)", display: "grid", placeItems: "center" }}><Icon name="school" /></div>}
                    <div><div style={{ fontSize: 20, fontWeight: 700 }}>{user.school_name || "Your school"}</div><div className="small" style={{ opacity: .9 }}>{brandMeta.motto || "A school community, connected."}</div></div>
                  </div>
                </div>
              </div>
              {isSchoolAdmin(user) ? (
                <form action={saveSchoolBrand}>
                  <Field label="Motto" htmlFor="brand-motto"><input id="brand-motto" name="motto" defaultValue={brandMeta.motto || ""} maxLength={180} placeholder="Learning together, every day." /></Field>
                  <div className="form-grid">
                    <Field label="Primary colour" htmlFor="brand-primary"><input id="brand-primary" name="primary" type="color" defaultValue={brandMeta.primary || "#2563eb"} /></Field>
                    <Field label="Secondary colour" htmlFor="brand-secondary"><input id="brand-secondary" name="secondary" type="color" defaultValue={brandMeta.secondary || "#0e7490"} /></Field>
                  </div>
                  <Field label="Logo URL" htmlFor="brand-logo" hint="Optional. Must be an https image URL."><input id="brand-logo" name="logo_url" type="url" defaultValue={brandMeta.logo_url || ""} placeholder="https://…" /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="save" /> Save branding</button>
                </form>
              ) : <Alert tone="info">School branding is managed by an administrator.</Alert>}
            </div>
          </Card>
          <div className="stack">
            <Card>
              <CardHeader title="Brand tokens" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Primary</span><span className="row" style={{ gap: 6 }}><span style={{ width: 16, height: 16, borderRadius: 4, background: brandMeta.primary || "#2563eb", border: "1px solid var(--line)" }} />{brandMeta.primary || "#2563eb"}</span></div>
                <div className="row-between"><span>Secondary</span><span className="row" style={{ gap: 6 }}><span style={{ width: 16, height: 16, borderRadius: 4, background: brandMeta.secondary || "#0e7490", border: "1px solid var(--line)" }} />{brandMeta.secondary || "#0e7490"}</span></div>
                <div className="row-between"><span>Logo</span><span>{brandMeta.logo_url ? "Configured" : "Not set"}</span></div>
                <div className="row-between"><span>Last updated</span><span>{brand ? formatDate(brand.updated_at) : "—"}</span></div>
              </div>
            </Card>
            <Card><div className="card-body small muted">Branding is stored in the school record and a school-scoped brand record. It does not change another school's identity.</div></Card>
          </div>
        </div>
      ) : null}

      {tab === "marketplace" ? (
        <div className="stack">
          <Card>
            <CardHeader title="School and public marketplace" subtitle={`${listings.length} listing${listings.length === 1 ? "" : "s"} visible to you`} />
            <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
              <form action="/customize" method="get" className="row wrap">
                <input type="hidden" name="tab" value="marketplace" />
                <input name="q" defaultValue={params.q || ""} placeholder="Search listings" aria-label="Search marketplace" style={{ maxWidth: 300 }} />
                <select name="category" defaultValue={category} aria-label="Listing category" style={{ maxWidth: 180 }}>
                  <option value="">All categories</option>
                  {LISTING_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <button className="btn" type="submit"><Icon name="search" /> Search</button>
                {(q || category) ? <Link className="btn" href="/customize?tab=marketplace">Clear</Link> : null}
              </form>
            </div>
            {listings.length ? (
              <div className="grid grid-auto card-body">
                {listings.map((listing) => {
                  const meta = listingMeta(listing);
                  return (
                    <div key={listing.id} className="card" style={{ boxShadow: "none" }}>
                      <div className="card-body">
                        <div className="row-between" style={{ alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="marketplace" /></div>
                          <Badge tone={tone(listing.status)}>{listing.status}</Badge>
                        </div>
                        <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{listing.title}</h3>
                        <div className="small muted">{meta.category || listing.subtitle || "Resource"}{listing.school_id !== user.school_id ? ` · ${listing.school_name || "Another school"}` : ""}</div>
                        <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{(listing.body || "").slice(0, 120)}{(listing.body || "").length > 120 ? "…" : ""}</p>
                        <div className="row-between">
                          <span className="tiny muted">By {listing.owner_name || "School staff"} · v{meta.version || 1}</span>
                          <Link className="btn btn-sm" href={`/customize/listing/${listing.id}`}>Open <Icon name="arrowRight" /></Link>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="marketplace" title="No listings match" message="Try a different search or category." />}
          </Card>

          {isStaff(user) ? (
            <Card id="create-listing">
              <CardHeader title="Create a marketplace listing" subtitle="Draft first. Submit it for administrator review when it is ready." />
              <form action={createListing}>
                <div className="card-body">
                  <div className="form-grid">
                    <Field label="Title" htmlFor="listing-title" required><input id="listing-title" name="title" required maxLength={140} placeholder="e.g. Lab report template" /></Field>
                    <Field label="Category" htmlFor="listing-category">
                      <select id="listing-category" name="category" defaultValue="Template">{LISTING_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
                    </Field>
                  </div>
                  <Field label="Description" htmlFor="listing-description" required><textarea id="listing-description" name="description" rows={2} required maxLength={3000} placeholder="What it is and who it is for." /></Field>
                  <div className="form-grid">
                    <Field label="Subject" htmlFor="listing-subject"><input id="listing-subject" name="subject" maxLength={80} placeholder="e.g. Biology" /></Field>
                    <Field label="Grade range" htmlFor="listing-grade"><input id="listing-grade" name="grade" maxLength={80} placeholder="e.g. Grades 9-12" /></Field>
                  </div>
                  <Field label="Tags" htmlFor="listing-tags" hint="Comma-separated."><input id="listing-tags" name="tags" maxLength={240} placeholder="lab, report, template" /></Field>
                  <Field label="Content" htmlFor="listing-content"><textarea id="listing-content" name="content" rows={5} maxLength={12000} placeholder="The resource content or instructions." /></Field>
                  <Field label="Visibility" htmlFor="listing-visibility">
                    <select id="listing-visibility" name="visibility" defaultValue="school"><option value="school">My school only</option><option value="public">Public after approval</option></select>
                  </Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
                </div>
              </form>
            </Card>
          ) : null}

          {pendingListings.length ? (
            <Card>
              <CardHeader title="Review queue" subtitle="Administrators approve listings before students can use them." />
              <div className="list">
                {pendingListings.map((listing) => (
                  <div key={listing.id} className="list-item">
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{listing.title}</div><div className="sub">{listing.owner_name} · {listingMeta(listing).category || "Resource"} · {formatDate(listing.created_at)}</div></div>
                    <Link className="btn btn-sm" href={`/customize/listing/${listing.id}`}>Review</Link>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}

          {myListings.length ? (
            <Card>
              <CardHeader title="Your listings" subtitle={`${myListings.length} created`} />
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Title</th><th>Category</th><th>Status</th><th>Visibility</th><th>Updated</th></tr></thead>
                  <tbody>
                    {myListings.map((listing) => (
                      <tr key={listing.id}>
                        <td><Link href={`/customize/listing/${listing.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{listing.title}</Link></td>
                        <td className="small">{listingMeta(listing).category || "—"}</td>
                        <td><Badge tone={tone(listing.status)}>{listing.status}</Badge></td>
                        <td className="small">{listing.visibility}</td>
                        <td className="small">{formatDate(listing.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "libraries" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="School libraries" subtitle="Private collections for your school, or approved shares with another school." />
            {libraries.length ? (
              <div className="list">
                {libraries.map((library) => {
                  const meta = libraryMeta(library);
                  const canDecide = isSchoolAdmin(user) && library.status === "pending" && meta.target_school_id === user.school_id;
                  return (
                    <div key={library.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="library" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}><span className="title">{library.title}</span><Badge tone={tone(library.status)}>{library.status}</Badge>{library.visibility === "inter_school" ? <Badge tone="blue">Shared</Badge> : null}</div>
                        <div className="sub">{meta.category || library.subtitle || "General"} · {library.owner_name || "School staff"}{meta.target_school_name ? ` → ${meta.target_school_name}` : ""}</div>
                        {library.body ? <p className="small muted" style={{ margin: "5px 0 0" }}>{library.body}</p> : null}
                        {canDecide ? (
                          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <form action={decideLibraryShare}><input type="hidden" name="library_id" value={library.id} /><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve share</button></form>
                            <form action={decideLibraryShare}><input type="hidden" name="library_id" value={library.id} /><button className="btn btn-sm" name="decision" value="rejected" type="submit">Decline</button></form>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="library" title="No libraries yet" message="Staff can create a private school library or request an inter-school share." />}
          </Card>
          <div className="stack">
            {isStaff(user) ? (
              <Card>
                <CardHeader title="Create a library" subtitle="School libraries are visible to your school. Inter-school shares need approval from the receiving school." />
                <form action={createLibrary}>
                  <div className="card-body">
                    <Field label="Library title" htmlFor="library-title" required><input id="library-title" name="title" required maxLength={140} placeholder="e.g. Biology reading shelf" /></Field>
                    <Field label="Category" htmlFor="library-category"><input id="library-category" name="category" maxLength={80} placeholder="e.g. Science" /></Field>
                    <Field label="Description" htmlFor="library-description"><textarea id="library-description" name="description" rows={3} maxLength={3000} placeholder="What is in this library?" /></Field>
                    <Field label="Visibility" htmlFor="library-visibility">
                      <select id="library-visibility" name="visibility" defaultValue="school"><option value="school">My school only</option><option value="inter_school">Share with another school</option></select>
                    </Field>
                    <Field label="Receiving school" htmlFor="library-target" hint="Required for an inter-school share.">
                      <select id="library-target" name="target_school_id" defaultValue=""><option value="">Choose a school</option>{schools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                    </Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create library</button>
                  </div>
                </form>
              </Card>
            ) : <Card><div className="card-body small muted">Only school staff can create a library.</div></Card>}
            <Card><div className="card-body small muted">Inter-school sharing is limited to the selected receiving school. A receiving administrator must approve it before it appears.</div></Card>
          </div>
        </div>
      ) : null}

      {tab === "extensions" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Extension requests" subtitle={isSchoolAdmin(user) ? "Review requests from staff." : "Your requests and their decisions."} />
            {extensions.length ? (
              <div className="list">
                {extensions.map((request) => {
                  const meta = parseMeta<{ type?: string; url?: string; reason?: string }>(request.meta, {});
                  return (
                    <div key={request.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="link" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}><span className="title">{request.title}</span><Badge tone={tone(request.status)}>{request.status}</Badge><Badge>{meta.type || "tool"}</Badge></div>
                        <div className="sub">{request.owner_name || "Staff"} · {formatDate(request.created_at)}</div>
                        {request.body ? <p className="small muted" style={{ margin: "5px 0 0" }}>{request.body}</p> : null}
                        {meta.url ? <a className="tiny" href={meta.url} target="_blank" rel="noreferrer">Open requested link</a> : null}
                        {isSchoolAdmin(user) && request.status === "pending" ? (
                          <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                            <form action={decideExtension}><input type="hidden" name="extension_id" value={request.id} /><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit"><Icon name="check" /> Approve</button></form>
                            <form action={decideExtension}><input type="hidden" name="extension_id" value={request.id} /><button className="btn btn-sm" name="decision" value="rejected" type="submit">Decline</button></form>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="link" title="No extension requests" message="Staff can request a tool, app, integration, or content extension." />}
          </Card>
          <div className="stack">
            {isStaff(user) ? (
              <Card>
                <CardHeader title="Request an extension" subtitle="A school administrator reviews every request." />
                <form action={requestExtension}>
                  <div className="card-body">
                    <Field label="Title" htmlFor="ext-title" required><input id="ext-title" name="title" required maxLength={140} placeholder="e.g. Citation helper" /></Field>
                    <Field label="Type" htmlFor="ext-type"><select id="ext-type" name="type" defaultValue="tool"><option value="tool">Tool</option><option value="app">App</option><option value="integration">Integration</option><option value="content">Content</option></select></Field>
                    <Field label="Link" htmlFor="ext-url" hint="Optional https link."><input id="ext-url" name="url" type="url" maxLength={500} placeholder="https://…" /></Field>
                    <Field label="Reason" htmlFor="ext-reason" required><textarea id="ext-reason" name="reason" rows={3} required maxLength={3000} placeholder="How will this help teaching or learning?" /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Submit request</button>
                  </div>
                </form>
              </Card>
            ) : <Card><div className="card-body small muted">Only school staff can request an extension.</div></Card>}
            <Card><div className="card-body small muted">Approval records the decision. It does not install third-party code or grant external access.</div></Card>
          </div>
        </div>
      ) : null}

      {tab === "workflows" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Custom workflows" subtitle="Repeatable school processes with named steps and owners." />
            {workflows.length ? (
              <div className="stack">
                {workflows.map((workflow) => {
                  const meta = workflowMeta(workflow);
                  const steps = meta.steps || [];
                  const workflowRuns = runs.filter((run) => run.record_id === workflow.id);
                  return (
                    <div key={workflow.id} className="card" style={{ boxShadow: "none" }}>
                      <div className="card-body">
                        <div className="row-between" style={{ alignItems: "flex-start" }}>
                          <div><h3 style={{ fontSize: 15 }}>{workflow.title}</h3><div className="small muted">{meta.category || workflow.subtitle || "School workflow"} · {steps.length} steps</div></div>
                          <Badge tone={tone(workflow.status)}>{workflow.status}</Badge>
                        </div>
                        {workflow.body ? <p className="small muted" style={{ margin: "8px 0" }}>{workflow.body}</p> : null}
                        <div className="pill-row mb-2">{steps.map((step, i) => <Badge key={`${workflow.id}-${i}`}>{i + 1}. {step.title}{step.role ? ` · ${ROLE_LABELS[step.role as keyof typeof ROLE_LABELS] || step.role}` : ""}</Badge>)}</div>
                        {isStaff(user) ? <form action={startWorkflow}><input type="hidden" name="workflow_id" value={workflow.id} /><button className="btn btn-sm btn-primary" type="submit"><Icon name="play" /> Start run</button></form> : null}
                        {workflowRuns.length ? (
                          <div className="stack-sm" style={{ marginTop: 12 }}>
                            {workflowRuns.map((run) => {
                              const data = workflowRunData(run.data);
                              const step = Math.max(0, Number(data.step) || 0);
                              const pct = steps.length ? Math.round((step / steps.length) * 100) : 0;
                              const canAdvance = data.status !== "completed" && (run.user_id === user.id || isSchoolAdmin(user));
                              return (
                                <div key={run.id} className="card card-pad" style={{ boxShadow: "none" }}>
                                  <div className="row-between"><span className="small strong">{run.user_name || "Staff"} · {data.status || "in_progress"}</span><span className="tiny muted">{step}/{steps.length}</span></div>
                                  <Progress value={pct} label={steps[Math.min(step, steps.length - 1)]?.title || "Complete"} />
                                  {canAdvance ? <form action={advanceWorkflow} style={{ marginTop: 8 }}><input type="hidden" name="response_id" value={run.id} /><button className="btn btn-sm" type="submit"><Icon name="check" /> Advance step</button></form> : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="activity" title="No custom workflows" message="An administrator can define a repeatable process with steps." />}
          </Card>
          <div className="stack">
            {isSchoolAdmin(user) ? (
              <Card>
                <CardHeader title="Create a workflow" subtitle="One step per line: title | role | days." />
                <form action={createWorkflow}>
                  <div className="card-body">
                    <Field label="Title" htmlFor="flow-title" required><input id="flow-title" name="title" required maxLength={140} placeholder="e.g. New student welcome" /></Field>
                    <Field label="Category" htmlFor="flow-category"><input id="flow-category" name="category" maxLength={80} placeholder="e.g. Student services" /></Field>
                    <Field label="Description" htmlFor="flow-description"><textarea id="flow-description" name="description" rows={2} maxLength={3000} placeholder="When should this workflow be used?" /></Field>
                    <Field label="Steps" htmlFor="flow-steps" hint="Example: Send welcome email | counselor | 1"><textarea id="flow-steps" name="steps" rows={5} required placeholder={"Send welcome email | counselor | 1\nSchedule orientation | teacher | 3\nConfirm family contact | admin | 5"} /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create workflow</button>
                  </div>
                </form>
              </Card>
            ) : <Card><div className="card-body small muted">Only a school administrator can create a workflow.</div></Card>}
            <Card><div className="card-body small muted">Workflow runs are stored as responses to the workflow definition. They do not send external messages.</div></Card>
          </div>
        </div>
      ) : null}

      {tab === "governance" ? (
        isSchoolAdmin(user) ? (
          <Card>
            <CardHeader title="Customization governance" subtitle="Audit entries for appearance, marketplace, libraries, extensions and workflows." />
            {audit.length ? (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Action</th><th>Actor</th><th>Target</th><th>When</th></tr></thead>
                  <tbody>
                    {audit.map((row) => (
                      <tr key={row.id}>
                        <td><span className="small strong">{row.action}</span>{row.meta ? <div className="tiny muted">{row.meta.slice(0, 100)}</div> : null}</td>
                        <td className="small">{row.actor_name || "System"}</td>
                        <td className="small">{row.target || "—"}</td>
                        <td className="small">{formatDate(row.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <Empty icon="shield" title="No governance entries" message="Customization actions will appear here." />}
          </Card>
        ) : <Alert tone="warn">Only a school administrator can open governance.</Alert>
      ) : null}

      <p className="tiny muted" style={{ marginTop: 16 }}>Workspace preferences are private to your account. Marketplace and library records stay inside your school unless an administrator approves sharing. Made By Anyel Gonzalez.</p>
    </div>
  );
}
