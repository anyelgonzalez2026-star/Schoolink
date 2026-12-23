import Link from "next/link";
import { all, one } from "@/lib/db";
import type { SessionUser } from "@/lib/auth";
import {
  createSchoolResource,
  notifySchoolResource,
  organizeSchoolResource,
  reviewSchoolResource,
  shareSchoolResource,
  updateSchoolResource,
} from "@/app/actions/school-resources";
import { Alert, Badge, Card, CardHeader, Empty, Field, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, formatDateTime } from "@/lib/utils";
import {
  RESOURCE_AUDIENCES,
  RESOURCE_CATEGORIES,
  RESOURCE_STATUSES,
  SCHOOL_RESOURCE_APP,
  audienceLabel,
  isResourceAdmin,
  resourceMeta,
  resourceStatus,
  statusTone,
  type SchoolResource,
} from "@/lib/school-resources";

type BoardParams = {
  resource?: string;
  rq?: string;
  rcategory?: string;
  rstatus?: string;
  created?: string;
  updated?: string;
  organized?: string;
  shared?: string;
  reviewed?: string;
  notified?: string;
  error?: string;
};

type AuditRow = {
  id: string;
  action: string;
  created_at: string;
  actor_name: string | null;
  meta: string | null;
};

function visibleAudience(user: SessionUser): string | null {
  if (["student"].includes(user.role)) return "students";
  if (user.role === "parent") return "families";
  if (["teacher", "librarian", "counselor", "it_admin", "assistant", "substitute"].includes(user.role)) return "staff";
  return null;
}

function hrefFor(params: BoardParams, resourceId: string): string {
  const query = new URLSearchParams({ tab: "resources", resource: resourceId });
  if (params.rq) query.set("rq", params.rq);
  if (params.rcategory) query.set("rcategory", params.rcategory);
  if (params.rstatus) query.set("rstatus", params.rstatus);
  return `/admin?${query.toString()}`;
}

function ResourceFormFields({ row, meta }: { row?: SchoolResource; meta?: ReturnType<typeof resourceMeta> }) {
  const data = meta || resourceMeta(row?.meta);
  return (
    <>
      <Field label="Title" htmlFor="resource_title" required>
        <input id="resource_title" name="title" required maxLength={160} defaultValue={row?.title || ""} placeholder="Family handbook 2026" />
      </Field>
      <div className="form-grid">
        <Field label="Category" htmlFor="resource_category">
          <select id="resource_category" name="category" defaultValue={data.category || row?.subtitle || "Handbook"}>
            {RESOURCE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
        </Field>
        <Field label="Audience" htmlFor="resource_audience">
          <select id="resource_audience" name="audience" defaultValue={row?.visibility || "staff"}>
            {RESOURCE_AUDIENCES.map((audience) => <option key={audience.value} value={audience.value}>{audience.label}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Tags" htmlFor="resource_tags" hint="Comma-separated, up to 8. Example: attendance, family, policy.">
        <input id="resource_tags" name="tags" maxLength={240} defaultValue={(data.tags || []).join(", ")} />
      </Field>
      <Field label="Content" htmlFor="resource_body" required>
        <textarea id="resource_body" name="body" rows={7} required maxLength={12000} defaultValue={row?.body || ""} placeholder="Write the resource or a clear summary and instructions." />
      </Field>
      <label className="check"><input type="checkbox" name="pinned" defaultChecked={!!data.pinned} /> Pin this resource to the top</label>
    </>
  );
}

export async function SchoolResourceBoard({ user, params }: { user: SessionUser; params: BoardParams }) {
  const admin = isResourceAdmin(user);
  const q = (params.rq || "").trim().toLowerCase();
  const category = RESOURCE_CATEGORIES.includes((params.rcategory || "") as (typeof RESOURCE_CATEGORIES)[number]) ? params.rcategory || "" : "";
  const status = RESOURCE_STATUSES.includes((params.rstatus || "") as (typeof RESOURCE_STATUSES)[number])
    ? resourceStatus(params.rstatus)
    : "";
  const resourceId = params.resource || "";
  const visible = admin ? null : visibleAudience(user);
  if (!admin && !visible) {
    return <Card><Empty icon="lock" title="Resources are not available" message="Your school role cannot open this resource library." /></Card>;
  }

  const clauses = ["r.app = ?", "r.school_id = ?"];
  const args: unknown[] = [SCHOOL_RESOURCE_APP, user.school_id];
  if (!admin) {
    clauses.push("r.status = 'published'");
    clauses.push("(r.visibility = 'school' OR r.visibility = ?)");
    args.push(visible);
  }
  if (q) {
    clauses.push("(lower(r.title) LIKE ? OR lower(r.body) LIKE ? OR lower(r.subtitle) LIKE ? OR lower(COALESCE(r.meta,'')) LIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) { clauses.push("(r.subtitle = ? OR r.meta::jsonb ->> 'category' = ?)"); args.push(category, category); }
  if (status && admin) { clauses.push("r.status = ?"); args.push(status); }

  const rows = await all<SchoolResource>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY COALESCE((r.meta::jsonb ->> 'pinned')::boolean, false) DESC, r.updated_at DESC
     LIMIT 100`,
    ...args
  );

  let selected: SchoolResource | null = null;
  if (resourceId) {
    const selectedClauses = ["r.id = ?", "r.app = ?", "r.school_id = ?"];
    const selectedArgs: unknown[] = [resourceId, SCHOOL_RESOURCE_APP, user.school_id];
    if (!admin) {
      selectedClauses.push("r.status = 'published'");
      selectedClauses.push("(r.visibility = 'school' OR r.visibility = ?)");
      selectedArgs.push(visible);
    }
    selected = (await one<SchoolResource>(
      `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
       WHERE ${selectedClauses.join(" AND ")}`,
      ...selectedArgs
    )) || null;
  }

  const history = admin && selected ? await all<AuditRow>(
    `SELECT a.id, a.action, a.created_at, a.meta, u.name AS actor_name
     FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'school_resource.%'
     ORDER BY a.created_at DESC LIMIT 30`,
    user.school_id, selected.id
  ) : [];

  const counts = admin
    ? (await one<{ total: number; published: number; draft: number; archived: number; pinned: number }>(
      `SELECT COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status = 'published')::int AS published,
         COUNT(*) FILTER (WHERE status = 'draft')::int AS draft,
         COUNT(*) FILTER (WHERE status = 'archived')::int AS archived,
         COUNT(*) FILTER (WHERE COALESCE((meta::jsonb ->> 'pinned')::boolean, false))::int AS pinned
       FROM records WHERE app = ? AND school_id = ?`,
      SCHOOL_RESOURCE_APP, user.school_id
    )) || { total: 0, published: 0, draft: 0, archived: 0, pinned: 0 }
    : {
      total: rows.length,
      published: rows.length,
      draft: 0,
      archived: 0,
      pinned: rows.filter((row) => resourceMeta(row.meta).pinned).length,
    };

  const selectedMeta = selected ? resourceMeta(selected.meta) : {};
  const exportQuery = new URLSearchParams();
  if (q) exportQuery.set("q", params.rq || "");
  if (category) exportQuery.set("category", category);
  if (status) exportQuery.set("status", status);
  const message = params.created ? "School resource created as a draft."
    : params.updated ? "School resource updated."
      : params.organized ? "Resource organization updated."
        : params.shared ? "Resource audience updated."
          : params.reviewed ? "Review decision saved."
            : params.notified ? `Resource notification sent to ${params.notified} people.`
              : "";

  return (
    <div className="stack">
      {message ? <Alert tone="success">{message}</Alert> : null}
      {params.error ? <Alert tone="danger">{params.error}</Alert> : null}

      <div className="grid grid-4">
        <Stat label="Resources" value={counts.total} hint="School library" icon="library" />
        <Stat label="Published" value={counts.published} hint="Visible to their audience" icon="checkCircle" tone="green" />
        <Stat label="Drafts" value={counts.draft} hint="Need review" icon="notes" tone={counts.draft ? "amber" : "blue"} />
        <Stat label="Pinned" value={counts.pinned} hint="Shown first" icon="star" tone="purple" />
      </div>

      <Card>
        <CardHeader
          title={admin ? "School resource library" : "School resources for you"}
          subtitle={admin ? "Create, review, share and notify school resources. Every change is audited." : "Published resources shared with your role by your school."}
          action={admin ? <a className="btn btn-sm" href={`/api/admin/resources/export?${exportQuery.toString()}`}><Icon name="download" /> Export CSV</a> : null}
        />
        <form method="get" action="/admin" className="card-body row wrap" style={{ gap: 8, alignItems: "flex-end" }}>
          <input type="hidden" name="tab" value="resources" />
          <div style={{ flex: "1 1 220px" }}>
            <Field label="Search" htmlFor="resource_search"><input id="resource_search" name="rq" defaultValue={params.rq || ""} placeholder="Title, content or tags" /></Field>
          </div>
          <div style={{ flex: "0 1 170px" }}>
            <Field label="Category" htmlFor="resource_filter_category">
              <select id="resource_filter_category" name="rcategory" defaultValue={category}>
                <option value="">All categories</option>
                {RESOURCE_CATEGORIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
              </select>
            </Field>
          </div>
          {admin ? (
            <div style={{ flex: "0 1 150px" }}>
              <Field label="Status" htmlFor="resource_filter_status">
                <select id="resource_filter_status" name="rstatus" defaultValue={status}>
                  <option value="">All statuses</option>
                  {RESOURCE_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </select>
              </Field>
            </div>
          ) : null}
          <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Search</button>
          <Link href="/admin?tab=resources" className="btn" style={{ marginBottom: 13 }}>Clear</Link>
        </form>
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title={q || category || status ? "Matching resources" : "All resources"} subtitle={`${rows.length} shown`} />
            {rows.length ? (
              <div className="list">
                {rows.map((row) => {
                  const meta = resourceMeta(row.meta);
                  return (
                    <Link key={row.id} href={hrefFor(params, row.id)} className="list-item" style={{ textDecoration: "none", color: "inherit", alignItems: "flex-start", background: selected?.id === row.id ? "var(--surface-2)" : undefined }}>
                      <div className="list-icon"><Icon name={meta.pinned ? "star" : "library"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <strong className="small">{row.title}</strong>
                          {meta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                          <Badge tone={statusTone(row.status) as "green" | "amber" | "blue" | "red" | "default"}>{row.status}</Badge>
                          <Badge>{audienceLabel(row.visibility)}</Badge>
                        </div>
                        <div className="sub truncate">{row.subtitle || meta.category || "General"} · Updated {formatDate(row.updated_at)}</div>
                        {meta.tags?.length ? <div className="tiny muted" style={{ marginTop: 3 }}>{meta.tags.map((tag) => `#${tag}`).join(" ")}</div> : null}
                      </div>
                      <Icon name="chevron-right" className="muted" />
                    </Link>
                  );
                })}
              </div>
            ) : <Empty icon="library" title="No resources match" message={admin ? "Create the first resource for your school." : "Your school has not published a resource for your role yet."} />}
          </Card>

          {admin && selected ? (
            <Card>
              <CardHeader title="Activity history" subtitle="Recorded administrative changes for this resource" />
              {history.length ? (
                <div className="list">
                  {history.map((entry) => (
                    <div key={entry.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div style={{ minWidth: 0 }}>
                        <div className="title tiny">{entry.action}</div>
                        <div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <div className="card-body small muted">No history entries yet.</div>}
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {selected ? (
            <>
              <Card>
                <CardHeader
                  title={selected.title}
                  subtitle={`${selected.subtitle || selectedMeta.category || "General"} · ${audienceLabel(selected.visibility)}`}
                  action={<Badge tone={statusTone(selected.status) as "green" | "amber" | "blue" | "red" | "default"}>{selected.status}</Badge>}
                />
                <div className="card-body stack-sm">
                  <div className="row wrap" style={{ gap: 6 }}>
                    <Badge tone="blue">{selectedMeta.category || selected.subtitle || "General"}</Badge>
                    <Badge>{audienceLabel(selected.visibility)}</Badge>
                    {selectedMeta.pinned ? <Badge tone="purple">Pinned</Badge> : null}
                    {selectedMeta.tags?.map((tag) => <Badge key={tag}>#{tag}</Badge>)}
                  </div>
                  <p className="small" style={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}>{selected.body || "No content recorded."}</p>
                  <div className="tiny muted">
                    Created by {selected.owner_name || "School staff"} · updated {formatDateTime(selected.updated_at)}
                  </div>
                  {selectedMeta.review_note ? <Alert tone="info" title="Review note">{selectedMeta.review_note}</Alert> : null}
                </div>
              </Card>

              {admin ? (
                <>
                  <Card>
                    <CardHeader title="Edit resource" subtitle="Changes keep the current review status." />
                    <form action={updateSchoolResource}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="intent" value="update_resource" />
                        <input type="hidden" name="resource_id" value={selected.id} />
                        <ResourceFormFields row={selected} meta={selectedMeta} />
                        <button className="btn btn-primary" type="submit"><Icon name="save" /> Save changes</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Review and publish" subtitle="Only an administrator can move a resource through review." />
                    <form action={reviewSchoolResource}>
                      <div className="card-body stack-sm">
                        <input type="hidden" name="intent" value="review_resource" />
                        <input type="hidden" name="resource_id" value={selected.id} />
                        <Field label="Review status" htmlFor="review_status">
                          <select id="review_status" name="status" defaultValue={selected.status}>
                            {RESOURCE_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                          </select>
                        </Field>
                        <Field label="Review note" htmlFor="review_note" hint="Optional. Shown with the resource.">
                          <textarea id="review_note" name="review_note" rows={2} maxLength={2000} defaultValue={selectedMeta.review_note || ""} />
                        </Field>
                        <button className="btn btn-primary" type="submit"><Icon name="check" /> Save review</button>
                      </div>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Share and notify" subtitle="Share changes who can read a published resource. Notify sends an in-app alert." />
                    <form action={shareSchoolResource} className="card-body stack-sm">
                      <input type="hidden" name="intent" value="share_resource" />
                      <input type="hidden" name="resource_id" value={selected.id} />
                      <Field label="Audience" htmlFor="share_audience">
                        <select id="share_audience" name="audience" defaultValue={selected.visibility}>
                          {RESOURCE_AUDIENCES.map((audience) => <option key={audience.value} value={audience.value}>{audience.label}</option>)}
                        </select>
                      </Field>
                      <button className="btn" type="submit"><Icon name="share" /> Update shared audience</button>
                    </form>
                    <form action={notifySchoolResource} className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                      <input type="hidden" name="intent" value="notify_resource" />
                      <input type="hidden" name="resource_id" value={selected.id} />
                      <button className="btn btn-primary" type="submit" disabled={selected.status !== "published"}><Icon name="bell" /> Notify {audienceLabel(selected.visibility)}</button>
                      <p className="hint">The resource must be published first. Notifications use in-app delivery only.</p>
                    </form>
                  </Card>

                  <Card>
                    <CardHeader title="Organize" subtitle="Pinned resources appear first for every authorized reader." />
                    <form action={organizeSchoolResource} className="card-body">
                      <input type="hidden" name="intent" value="organize_resource" />
                      <input type="hidden" name="resource_id" value={selected.id} />
                      <button className="btn" type="submit"><Icon name="star" /> {selectedMeta.pinned ? "Unpin resource" : "Pin resource"}</button>
                    </form>
                  </Card>
                </>
              ) : null}
            </>
          ) : admin ? (
            <Card>
              <CardHeader title="Create a resource" subtitle="Start as a draft. Add content, choose an audience, then review and publish." />
              <form action={createSchoolResource}>
                <div className="card-body stack-sm">
                  <input type="hidden" name="intent" value="create_resource" />
                  <ResourceFormFields />
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
                </div>
              </form>
            </Card>
          ) : (
            <Card><Empty icon="library" title="Choose a resource" message="Open a resource from the list to read it." /></Card>
          )}
          <Card><div className="card-body"><div className="credit"><Icon name="shield" size={12} /> School-scoped resources · Made By Anyel Gonzalez</div></div></Card>
        </div>
      </div>
    </div>
  );
}
