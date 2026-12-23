import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  createBrandVersionAction, createCustomThemeAction, organizeBrandVersionAction, organizeCustomThemeAction,
  reviewBrandVersionAction, reviewCustomThemeAction, saveMarketplacePolicyAction, shareBrandVersionAction,
  shareCustomThemeAction, shareMarketplacePolicyAction, toggleMarketplacePolicyAction, updateBrandVersionAction,
  updateCustomThemeAction, reviewMarketplacePolicyAction,
} from "@/app/actions/customize-advanced";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Customization studio" };

type Rec = {
  id: string; school_id: string | null; app: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null;
  created_at: string; updated_at: string; owner_name: string | null;
};
type Meta = {
  category?: string; layout?: string; colors?: Record<string, string>; version?: number;
  snapshots?: Array<Record<string, unknown>>; pinned?: boolean; shared_with?: string[];
  review?: { status?: string; note?: string; by?: string }; require_approval?: boolean;
  public_sharing?: boolean; publisher_roles?: string[];
};
const PUBLISHERS = ["teacher", "librarian", "counselor", "admin", "principal"] as const;
const LAYOUTS = ["grid", "list", "focus"] as const;

function parse(value: string | null): Meta {
  try { return JSON.parse(value || "{}") as Meta; } catch { return {}; }
}
function tone(status: string) {
  if (["active", "approved"].includes(status)) return "green" as const;
  if (["paused", "changes_requested"].includes(status)) return "amber" as const;
  if (["archived", "rejected"].includes(status)) return "red" as const;
  return "default" as const;
}

export default async function CustomizeStudioPage({ searchParams }: {
  searchParams: Promise<{ q?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!user.school_id || user.role === "district_admin") redirect("/dashboard");
  if (!isSchoolAdmin(user)) redirect("/customize");
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const recs = await all<Rec>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app IN ('custom_theme','brand_version','marketplace_policy')
     ORDER BY r.updated_at DESC LIMIT 200`, user.school_id
  );
  const staff = await all<{ id: string; name: string; role: string }>(
    "SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent') ORDER BY name",
    user.school_id
  );
  const audit = await all<{ id: string; action: string; target: string | null; created_at: string; actor_name: string | null }>(
    `SELECT a.*, u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.action LIKE 'customize.%' ORDER BY a.created_at DESC LIMIT 80`, user.school_id
  );
  const filtered = (app: string) => recs.filter((r) => r.app === app && (!q || r.title.toLowerCase().includes(q) || (r.body || "").toLowerCase().includes(q)));
  const themes = filtered("custom_theme");
  const brands = filtered("brand_version");
  const policies = filtered("marketplace_policy");
  const saved: Record<string, string> = {
    theme: "Theme saved.", brand: "Brand version saved.", policy: "Marketplace policy saved.",
    share: "Resource shared and the recipient was notified.", review: "Review saved.",
  };

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School governance"
        title="Customization studio"
        subtitle="Versioned themes, brand snapshots and marketplace publishing rules for your school."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/customize"><Icon name="arrowLeft" /> Customize</Link><a className="btn btn-sm" href="/api/customize/studio/export?kind=themes"><Icon name="download" /> Themes CSV</a></div>}
      />
      {params.saved ? <div className="mb-2"><Alert tone="success">{saved[params.saved] || "Changes saved."}</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <div className="grid grid-3 mb-3">
        <Stat label="Approved themes" value={themes.filter((r) => r.status === "active").length} icon="image" />
        <Stat label="Brand versions" value={brands.length} icon="school" tone="green" />
        <Stat label="Publishing policies" value={policies.length} icon="shield" tone="amber" />
      </div>
      <Card>
        <div className="card-body">
          <form action="/customize/studio" method="get" className="row wrap">
            <input name="q" defaultValue={params.q || ""} placeholder="Search themes, brand versions and policies" aria-label="Search customization records" style={{ maxWidth: 360 }} />
            <button className="btn" type="submit"><Icon name="search" /> Search</button>
            {q ? <Link className="btn" href="/customize/studio">Clear</Link> : null}
            <a className="btn" href="/api/customize/studio/export?kind=brands"><Icon name="download" /> Brands CSV</a>
            <a className="btn" href="/api/customize/studio/export?kind=policies"><Icon name="download" /> Policies CSV</a>
          </form>
        </div>
      </Card>

      <div className="grid grid-wide" style={{ marginTop: 16 }}>
        <div className="stack">
          <Card>
            <CardHeader title="Approved themes" subtitle="Colour and layout presets. Each edit stores a real version snapshot." />
            {themes.length ? <div className="list">{themes.map((theme) => {
              const meta = parse(theme.meta);
              const versions = meta.snapshots || [];
              return (
                <div key={theme.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon" style={{ background: meta.colors?.primary || "#2563eb", color: "#fff" }}><Icon name="image" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <span className="title">{theme.title}</span><Badge tone={tone(theme.status)}>{theme.status}</Badge>
                      <Badge>v{meta.version || 1}</Badge>{meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                      {meta.review?.status ? <Badge tone={tone(meta.review.status)}>{meta.review.status}</Badge> : null}
                    </div>
                    <div className="sub">{meta.category || theme.subtitle || "Theme"} · {meta.layout || "grid"} · {versions.length} saved version{versions.length === 1 ? "" : "s"}</div>
                    {theme.body ? <p className="small muted" style={{ margin: "5px 0" }}>{theme.body}</p> : null}
                    {meta.review?.note ? <p className="tiny muted" style={{ margin: 0 }}>Review: {meta.review.note}</p> : null}
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      <form action={organizeCustomThemeAction}><input type="hidden" name="theme_id" value={theme.id} /><button className="btn btn-sm" name="operation" value={meta.pinned ? "unpin" : "pin"} type="submit">{meta.pinned ? "Unpin" : "Pin"}</button></form>
                      <form action={organizeCustomThemeAction}><input type="hidden" name="theme_id" value={theme.id} /><button className="btn btn-sm" name="operation" value={theme.status === "archived" ? "restore" : "archive"} type="submit">{theme.status === "archived" ? "Restore" : "Archive"}</button></form>
                    </div>
                    <details style={{ marginTop: 10 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Edit theme</summary>
                      <form action={updateCustomThemeAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="theme_id" value={theme.id} />
                        <div className="form-grid">
                          <Field label="Title" htmlFor={`theme-title-${theme.id}`}><input id={`theme-title-${theme.id}`} name="title" defaultValue={theme.title} maxLength={140} /></Field>
                          <Field label="Category" htmlFor={`theme-category-${theme.id}`}><input id={`theme-category-${theme.id}`} name="category" defaultValue={meta.category || ""} maxLength={80} /></Field>
                        </div>
                        <Field label="Description" htmlFor={`theme-description-${theme.id}`}><textarea id={`theme-description-${theme.id}`} name="description" rows={2} defaultValue={theme.body || ""} maxLength={3000} /></Field>
                        <div className="form-grid">
                          <Field label="Primary" htmlFor={`theme-primary-${theme.id}`}><input id={`theme-primary-${theme.id}`} name="primary" type="color" defaultValue={meta.colors?.primary || "#2563eb"} /></Field>
                          <Field label="Secondary" htmlFor={`theme-secondary-${theme.id}`}><input id={`theme-secondary-${theme.id}`} name="secondary" type="color" defaultValue={meta.colors?.secondary || "#0e7490"} /></Field>
                          <Field label="Accent" htmlFor={`theme-accent-${theme.id}`}><input id={`theme-accent-${theme.id}`} name="accent" type="color" defaultValue={meta.colors?.accent || "#6d28d9"} /></Field>
                          <Field label="Layout" htmlFor={`theme-layout-${theme.id}`}><select id={`theme-layout-${theme.id}`} name="layout" defaultValue={meta.layout || "grid"}>{LAYOUTS.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>
                        </div>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save new version</button>
                      </form>
                    </details>
                    <details style={{ marginTop: 6 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Share and review</summary>
                      <form action={shareCustomThemeAction} className="row wrap" style={{ marginTop: 8, gap: 6 }}>
                        <input type="hidden" name="theme_id" value={theme.id} />
                        <select name="recipient_id" aria-label="Theme recipient" defaultValue=""><option value="">Share with staff…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name} · {ROLE_LABELS[s.role as keyof typeof ROLE_LABELS] || s.role}</option>)}</select>
                        <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                      </form>
                      <form action={reviewCustomThemeAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="theme_id" value={theme.id} />
                        <Field label="Review note" htmlFor={`theme-review-${theme.id}`}><input id={`theme-review-${theme.id}`} name="note" maxLength={1200} /></Field>
                        <div className="row wrap"><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button><button className="btn btn-sm" name="decision" value="changes" type="submit">Request changes</button></div>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}</div> : <Empty icon="image" title="No themes match" message="Create an approved theme or change the search." />}
          </Card>

          <Card>
            <CardHeader title="Brand version history" subtitle="Immutable snapshots of the school identity and its review state." />
            {brands.length ? <div className="list">{brands.map((brand) => {
              const meta = parse(brand.meta);
              return (
                <div key={brand.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="school" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}><span className="title">{brand.title}</span><Badge tone={tone(brand.status)}>{brand.status}</Badge><Badge>v{meta.version || 1}</Badge>{meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}</div>
                    <div className="sub">{brand.body || "Brand snapshot"} · {(meta.snapshots || []).length} snapshots · {formatDate(brand.updated_at)}</div>
                    {meta.review?.note ? <p className="tiny muted" style={{ margin: "4px 0" }}>Review: {meta.review.note}</p> : null}
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      <form action={organizeBrandVersionAction}><input type="hidden" name="brand_id" value={brand.id} /><button className="btn btn-sm" name="operation" value={meta.pinned ? "unpin" : "pin"} type="submit">{meta.pinned ? "Unpin" : "Pin"}</button></form>
                      <form action={organizeBrandVersionAction}><input type="hidden" name="brand_id" value={brand.id} /><button className="btn btn-sm" name="operation" value={brand.status === "archived" ? "restore" : "archive"} type="submit">{brand.status === "archived" ? "Restore" : "Archive"}</button></form>
                    </div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Edit snapshot</summary>
                      <form action={updateBrandVersionAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="brand_id" value={brand.id} />
                        <Field label="Motto" htmlFor={`brand-motto-${brand.id}`}><input id={`brand-motto-${brand.id}`} name="motto" defaultValue={brand.body || ""} maxLength={180} /></Field>
                        <div className="form-grid">
                          <Field label="Primary" htmlFor={`brand-primary-${brand.id}`}><input id={`brand-primary-${brand.id}`} name="primary" type="color" defaultValue={meta.colors?.primary || "#2563eb"} /></Field>
                          <Field label="Secondary" htmlFor={`brand-secondary-${brand.id}`}><input id={`brand-secondary-${brand.id}`} name="secondary" type="color" defaultValue={meta.colors?.secondary || "#0e7490"} /></Field>
                        </div>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save new version</button>
                      </form>
                    </details>
                    <details style={{ marginTop: 6 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Share and review</summary>
                      <form action={shareBrandVersionAction} className="row wrap" style={{ marginTop: 8, gap: 6 }}>
                        <input type="hidden" name="brand_id" value={brand.id} />
                        <select name="recipient_id" aria-label="Brand recipient" defaultValue=""><option value="">Share with staff…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                        <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                      </form>
                      <form action={reviewBrandVersionAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="brand_id" value={brand.id} />
                        <Field label="Review note" htmlFor={`brand-review-${brand.id}`}><input id={`brand-review-${brand.id}`} name="note" maxLength={1200} /></Field>
                        <div className="row wrap"><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button><button className="btn btn-sm" name="decision" value="changes" type="submit">Request changes</button></div>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}</div> : <Empty icon="school" title="No brand versions match" message="Make a snapshot of the current school identity." />}
          </Card>

          <Card>
            <CardHeader title="Marketplace publishing policy" subtitle="Rules applied to school and public library publishing." />
            {policies.length ? <div className="list">{policies.map((policy) => {
              const meta = parse(policy.meta);
              return (
                <div key={policy.id} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="list-icon"><Icon name="shield" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}><span className="title">{policy.title}</span><Badge tone={tone(policy.status)}>{policy.status}</Badge>{meta.require_approval ? <Badge tone="amber">Approval required</Badge> : <Badge tone="green">Auto-publish</Badge>}{meta.public_sharing ? <Badge tone="blue">Public sharing</Badge> : null}</div>
                    <div className="sub">{(meta.publisher_roles || []).map((r) => ROLE_LABELS[r as keyof typeof ROLE_LABELS] || r).join(", ") || "No publisher roles"} · {formatDate(policy.updated_at)}</div>
                    {policy.body ? <p className="small muted" style={{ margin: "5px 0" }}>{policy.body}</p> : null}
                    <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
                      <form action={toggleMarketplacePolicyAction}><input type="hidden" name="policy_id" value={policy.id} /><button className="btn btn-sm" name="operation" value={policy.status === "paused" ? "activate" : "pause"} type="submit">{policy.status === "paused" ? "Activate" : "Pause"}</button></form>
                      <form action={toggleMarketplacePolicyAction}><input type="hidden" name="policy_id" value={policy.id} /><button className="btn btn-sm" name="operation" value={policy.status === "archived" ? "restore" : "archive"} type="submit">{policy.status === "archived" ? "Restore" : "Archive"}</button></form>
                    </div>
                    <details style={{ marginTop: 8 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Edit policy</summary>
                      <form action={saveMarketplacePolicyAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="policy_id" value={policy.id} />
                        <Field label="Title" htmlFor={`policy-title-${policy.id}`}><input id={`policy-title-${policy.id}`} name="title" defaultValue={policy.title} maxLength={140} /></Field>
                        <Field label="Note" htmlFor={`policy-note-${policy.id}`}><textarea id={`policy-note-${policy.id}`} name="note" rows={2} defaultValue={policy.body || ""} maxLength={3000} /></Field>
                        <div className="row wrap"><label className="check"><input type="checkbox" name="require_approval" defaultChecked={meta.require_approval !== false} /> Require approval</label><label className="check"><input type="checkbox" name="public_sharing" defaultChecked={!!meta.public_sharing} /> Allow public sharing</label></div>
                        <Field label="Publisher roles"><div className="row wrap" style={{ gap: 8 }}>{PUBLISHERS.map((r) => <label key={r} className="check"><input type="checkbox" name="publisher_roles" value={r} defaultChecked={(meta.publisher_roles || []).includes(r)} /> {ROLE_LABELS[r as keyof typeof ROLE_LABELS] || r}</label>)}</div></Field>
                        <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save policy</button>
                      </form>
                    </details>
                    <details style={{ marginTop: 6 }}>
                      <summary className="small strong" style={{ cursor: "pointer" }}>Share and review</summary>
                      <form action={shareMarketplacePolicyAction} className="row wrap" style={{ marginTop: 8, gap: 6 }}>
                        <input type="hidden" name="policy_id" value={policy.id} />
                        <select name="recipient_id" aria-label="Policy recipient" defaultValue=""><option value="">Share with staff…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                        <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                      </form>
                      <form action={reviewMarketplacePolicyAction} style={{ marginTop: 8 }}>
                        <input type="hidden" name="policy_id" value={policy.id} />
                        <Field label="Review note" htmlFor={`policy-review-${policy.id}`}><input id={`policy-review-${policy.id}`} name="note" maxLength={1200} /></Field>
                        <div className="row wrap"><button className="btn btn-sm btn-primary" name="decision" value="approved" type="submit">Approve</button><button className="btn btn-sm" name="decision" value="changes" type="submit">Request changes</button></div>
                      </form>
                    </details>
                  </div>
                </div>
              );
            })}</div> : <Empty icon="shield" title="No policies match" message="Set publication rules for your school." />}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Add an approved theme" subtitle="Administrators only. The first version is stored immediately." />
            <form action={createCustomThemeAction}>
              <div className="card-body">
                <Field label="Title" htmlFor="new-theme-title" required><input id="new-theme-title" name="title" required maxLength={140} placeholder="e.g. Calm focus theme" /></Field>
                <Field label="Category" htmlFor="new-theme-category"><input id="new-theme-category" name="category" maxLength={80} placeholder="e.g. Accessibility" /></Field>
                <Field label="Description" htmlFor="new-theme-description"><textarea id="new-theme-description" name="description" rows={2} maxLength={3000} /></Field>
                <div className="form-grid">
                  <Field label="Primary" htmlFor="new-theme-primary"><input id="new-theme-primary" name="primary" type="color" defaultValue="#2563eb" /></Field>
                  <Field label="Secondary" htmlFor="new-theme-secondary"><input id="new-theme-secondary" name="secondary" type="color" defaultValue="#0e7490" /></Field>
                  <Field label="Accent" htmlFor="new-theme-accent"><input id="new-theme-accent" name="accent" type="color" defaultValue="#6d28d9" /></Field>
                  <Field label="Layout" htmlFor="new-theme-layout"><select id="new-theme-layout" name="layout" defaultValue="grid">{LAYOUTS.map((l) => <option key={l} value={l}>{l}</option>)}</select></Field>
                </div>
                <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create theme</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Snapshot school branding" subtitle="Copies the current brand into a reviewable version." />
            <form action={createBrandVersionAction}>
              <div className="card-body">
                <Field label="Motto" htmlFor="new-brand-motto" hint="Leave blank to copy the current school motto."><input id="new-brand-motto" name="motto" maxLength={180} /></Field>
                <div className="form-grid">
                  <Field label="Primary" htmlFor="new-brand-primary"><input id="new-brand-primary" name="primary" type="color" defaultValue="#2563eb" /></Field>
                  <Field label="Secondary" htmlFor="new-brand-secondary"><input id="new-brand-secondary" name="secondary" type="color" defaultValue="#0e7490" /></Field>
                </div>
                <button className="btn btn-primary" type="submit"><Icon name="camera" /> Create version</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Create publishing policy" />
            <form action={saveMarketplacePolicyAction}>
              <div className="card-body">
                <Field label="Title" htmlFor="new-policy-title"><input id="new-policy-title" name="title" maxLength={140} placeholder="Marketplace policy" /></Field>
                <Field label="Note" htmlFor="new-policy-note"><textarea id="new-policy-note" name="note" rows={2} maxLength={3000} /></Field>
                <label className="check"><input type="checkbox" name="require_approval" defaultChecked /> Require approval</label>
                <label className="check"><input type="checkbox" name="public_sharing" /> Allow public sharing</label>
                <Field label="Publisher roles"><div className="row wrap" style={{ gap: 8 }}>{PUBLISHERS.map((r) => <label key={r} className="check"><input type="checkbox" name="publisher_roles" value={r} defaultChecked={["teacher", "admin", "principal"].includes(r)} /> {ROLE_LABELS[r as keyof typeof ROLE_LABELS] || r}</label>)}</div></Field>
                <button className="btn btn-primary" type="submit"><Icon name="shield" /> Save policy</button>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Recent governance activity" />
            <div className="card-body stack-sm small">
              {audit.length ? audit.map((row) => <div key={row.id} className="row-between"><span>{row.action.replaceAll(".", " ")}</span><span className="tiny muted">{formatDate(row.created_at)}</span></div>) : <span className="muted">No activity yet.</span>}
            </div>
          </Card>
        </div>
      </div>

      <p className="tiny muted" style={{ marginTop: 16 }}>Themes, brand snapshots and publishing policies are school-scoped. Every change is audited. Made By Anyel Gonzalez.</p>
    </div>
  );
}
