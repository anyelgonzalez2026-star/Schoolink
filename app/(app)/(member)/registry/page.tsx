import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { CATEGORIES } from "@/lib/registry";
import { REGISTRY_STATUSES, ROLE_FOCUS, STATUS_GUIDE, parseRoleFocus, roleFocusCategories, roleFocusLabel, topicRoute } from "./filters";
import { updateRegistryEntry } from "@/app/actions/operations";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Feature Registry" };

const STATUSES = REGISTRY_STATUSES;
const PAGE_SIZE = 40;

function tone(status: string): "default" | "blue" | "amber" | "green" | "red" | "purple" {
  switch (status) {
    case "Passed": return "green";
    case "Tested": return "blue";
    case "Implemented": return "purple";
    case "In Development": return "amber";
    case "Blocked": return "red";
    default: return "default";
  }
}

export default async function RegistryPage({ searchParams }: { searchParams: Promise<{ q?: string; category?: string; status?: string; role?: string; page?: string; entry?: string; saved?: string }> }) {
  const user = await requireUser();
  if (!["admin", "principal", "it_admin"].includes(user.role)) redirect("/dashboard");
  const params = await searchParams;
  const q = (params.q || "").trim();
  const category = params.category || "";
  const status = params.status || "";
  const role = parseRoleFocus(params.role);
  const roleCategories = roleFocusCategories(role);
  const page = Math.max(1, Number(params.page || 1) || 1);

  const clauses = ["1=1"];
  const args: unknown[] = [];
  if (q) { clauses.push("(lower(id) LIKE ? OR lower(title) LIKE ? OR lower(description) LIKE ?)"); args.push(`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`); }
  if (category) { clauses.push("category = ?"); args.push(category); }
  if (status) { clauses.push("status = ?"); args.push(status); }
  if (roleCategories.length) {
    clauses.push(`category IN (${roleCategories.map(() => "?").join(",")})`);
    args.push(...roleCategories);
  }
  const where = clauses.join(" AND ");
  const total = (await one<{ c: number }>(`SELECT COUNT(*) as c FROM registry WHERE ${where}`, ...args))?.c ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, pages);
  const rows = await all<{ id: string; category: string; topic: string; title: string; description: string; roles: string; status: string; evidence: string | null; updated_at: string }>(
    `SELECT id, category, topic, title, description, roles, status, evidence, updated_at FROM registry WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`,
    ...args, PAGE_SIZE, (safePage - 1) * PAGE_SIZE
  );
  const statusCounts = await all<{ status: string; c: number }>("SELECT status, COUNT(*) as c FROM registry GROUP BY status");
  const counts = Object.fromEntries(STATUSES.map((s) => [s, statusCounts.find((r) => r.status === s)?.c ?? 0]));
  const totalRegistry = Object.values(counts).reduce((a, b) => a + b, 0);
  const detail = params.entry
    ? await one<{ id: string; category: string; topic: string; title: string; description: string; roles: string; status: string; evidence: string | null; updated_at: string }>(
      "SELECT id, category, topic, title, description, roles, status, evidence, updated_at FROM registry WHERE id = ?", params.entry
    )
    : undefined;
  const filterQuery = new URLSearchParams();
  if (q) filterQuery.set("q", q);
  if (category) filterQuery.set("category", category);
  if (status) filterQuery.set("status", status);
  if (role) filterQuery.set("role", role);
  const detailGuide = detail ? STATUS_GUIDE[detail.status] : undefined;
  const detailRoute = detail ? topicRoute(detail.topic) : null;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Traceability"
        title="Feature registry"
        subtitle="All 2,000 unique specification entries. A feature is Passed only when its acceptance evidence exists — not when a screen exists."
        actions={
          <>
            <a className="btn btn-sm" href={`/api/search/registry-export?${filterQuery.toString()}`}><Icon name="download" /> Export CSV</a>
            <Link className="btn btn-sm" href="/reports"><Icon name="reports" /> Reports</Link>
          </>
        }
      />
      {params.saved ? <div className="mb-2"><div className="alert alert-success"><Icon name="checkCircle" /><div>Registry entry updated and recorded in the audit log.</div></div></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Registry entries" value={totalRegistry || 2000} hint="SK-0001 to SK-2000" icon="registry" />
        <Stat label="Implemented" value={counts["Implemented"]} hint="Built, not yet fully verified" icon="admin" tone="purple" />
        <Stat label="Tested / passed" value={counts["Tested"] + counts["Passed"]} hint="Evidence recorded" icon="badgeCheck" tone="green" />
        <Stat label="Blocked" value={counts["Blocked"]} hint="Needs a decision or credential" icon="warning" tone={counts["Blocked"] ? "red" : "blue"} />
      </div>

      <div className="row wrap mb-2" style={{ gap: 6 }}>
        <Badge>Planned {counts["Planned"]}</Badge>
        <Badge tone="amber">In development {counts["In Development"]}</Badge>
        <Badge tone="purple">Implemented {counts["Implemented"]}</Badge>
        <Badge tone="blue">Tested {counts["Tested"]}</Badge>
        <Badge tone="green">Passed {counts["Passed"]}</Badge>
        <Badge tone="red">Blocked {counts["Blocked"]}</Badge>
      </div>

      <div className={`grid ${detail ? "grid-wide" : ""}`}>
        <Card>
          <CardHeader title="Registry" subtitle={`${total.toLocaleString()} matching entries · ${roleFocusLabel(role)} · page ${safePage} of ${pages}`} />
          <div className="card-body" style={{ borderBottom: "1px solid var(--line)" }}>
            <form action="/registry" method="get" className="row wrap" style={{ alignItems: "flex-end" }}>
              <div style={{ flex: "1 1 220px" }}><label htmlFor="registry-q">Search</label><input id="registry-q" name="q" defaultValue={q} placeholder="ID, feature, or description" /></div>
              <div style={{ flex: "1 1 200px" }}><label htmlFor="registry-cat">Category</label><select id="registry-cat" name="category" defaultValue={category}><option value="">All 20 categories</option>{CATEGORIES.map((c) => <option key={c.category} value={c.category}>{c.category}</option>)}</select></div>
              <div style={{ flex: "0 1 160px" }}><label htmlFor="registry-status">Status</label><select id="registry-status" name="status" defaultValue={status}><option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
              <div style={{ flex: "0 1 180px" }}><label htmlFor="registry-role">Role focus</label><select id="registry-role" name="role" defaultValue={role}><option value="">All roles</option>{ROLE_FOCUS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></div>
              <button className="btn btn-primary" type="submit"><Icon name="filter" /> Filter</button>
              {(q || category || status || role) ? <Link className="btn" href="/registry">Clear</Link> : null}
            </form>
          </div>
          <TableWrap>
            <table className="data">
              <thead><tr><th>ID</th><th>Feature</th><th>Category</th><th>Status</th><th>Evidence</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} style={{ background: detail?.id === r.id ? "var(--blue-soft)" : undefined }}>
                    <td className="mono tiny" style={{ whiteSpace: "nowrap" }}><Link href={`/registry?entry=${r.id}${filterQuery.toString() ? `&${filterQuery.toString()}` : ""}`}>{r.id}</Link></td>
                    <td><Link href={`/registry?entry=${r.id}${filterQuery.toString() ? `&${filterQuery.toString()}` : ""}`} style={{ color: "var(--text)", fontWeight: 600 }}>{r.title}</Link><div className="tiny muted truncate" style={{ maxWidth: 360 }}>{r.description}</div></td>
                    <td className="small">{r.category}</td>
                    <td><Badge tone={tone(r.status)}>{r.status}</Badge></td>
                    <td className="tiny muted" style={{ maxWidth: 170 }}>{r.evidence ? <span className="badge badge-green">Recorded</span> : "—"}</td>
                  </tr>
                ))}
                {!rows.length ? <tr><td colSpan={5}><Empty icon="registry" title="No registry entries match" message="Change the filters to see more entries." /></td></tr> : null}
              </tbody>
            </table>
          </TableWrap>
          <div className="card-foot row-between wrap">
            <span>Showing {rows.length} of {total.toLocaleString()}</span>
            <div className="row" style={{ gap: 4 }}>
              <Link className={`btn btn-sm ${safePage <= 1 ? "disabled" : ""}`} aria-disabled={safePage <= 1} href={`/registry?${new URLSearchParams({ ...Object.fromEntries(filterQuery), page: String(Math.max(1, safePage - 1)) }).toString()}`} style={safePage <= 1 ? { pointerEvents: "none", opacity: .5 } : undefined}><Icon name="chevron-left" /> Previous</Link>
              <Link className={`btn btn-sm ${safePage >= pages ? "disabled" : ""}`} aria-disabled={safePage >= pages} href={`/registry?${new URLSearchParams({ ...Object.fromEntries(filterQuery), page: String(Math.min(pages, safePage + 1)) }).toString()}`} style={safePage >= pages ? { pointerEvents: "none", opacity: .5 } : undefined}>Next <Icon name="chevron-right" /></Link>
            </div>
          </div>
        </Card>

        {detail ? (
          <Card>
            <CardHeader title={detail.id} subtitle={detail.category} action={<Link href={`/registry?${filterQuery.toString()}`} className="btn btn-sm btn-ghost" aria-label="Close registry detail"><Icon name="close" /></Link>} />
            <div className="card-body">
              <h2 style={{ fontSize: 17, marginBottom: 6 }}>{detail.title}</h2>
              <p className="small muted">{detail.description}</p>
              <div className="pill-row mb-2"><Badge tone={tone(detail.status)}>{detail.status}</Badge><Badge>{detail.roles}</Badge></div>
              <div className="stack-sm small">
                <div className="row-between"><span className="muted">Topic</span><span>{detail.topic}</span></div>
                <div className="row-between"><span className="muted">Last updated</span><span>{formatDate(detail.updated_at)}</span></div>
                <div className="row-between"><span className="muted">Evidence</span><span>{detail.evidence ? "Recorded" : "None yet"}</span></div>
              </div>
              {detail.evidence ? <div className="small" style={{ marginTop: 10, padding: 10, background: "var(--surface-2)", borderRadius: 8, whiteSpace: "pre-wrap" }}>{detail.evidence}</div> : null}
              {detailGuide ? (
                <div className="alert alert-info small" style={{ marginTop: 12 }}>
                  <Icon name="info" />
                  <div><strong>{detail.status}:</strong> {detailGuide.meaning}<div style={{ marginTop: 4 }}>{detailGuide.next}</div></div>
                </div>
              ) : null}
              {detailRoute ? <Link className="btn btn-sm" href={detailRoute} style={{ marginTop: 10 }}><Icon name="arrowRight" /> Open related workspace</Link> : null}
              <div className="divider" />
              <form action={updateRegistryEntry}>
                <input type="hidden" name="id" value={detail.id} />
                <div className="field">
                  <label htmlFor="entry-status">Implementation status</label>
                  <select id="entry-status" name="status" defaultValue={detail.status}>
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="entry-evidence">Test evidence or blocker note</label>
                  <textarea id="entry-evidence" name="evidence" rows={4} defaultValue={detail.evidence || ""} placeholder="Test name, date, result, and who verified it. Required for Tested or Passed." />
                </div>
                <button className="btn btn-primary" type="submit">Save entry</button>
              </form>
              <div className="alert alert-warn small" style={{ marginTop: 12 }}>
                <Icon name="warning" />
                <div>Mark <strong>Passed</strong> only with reproducible evidence. Screens alone do not satisfy a feature&apos;s acceptance criteria.</div>
              </div>
              <p className="tiny muted" style={{ marginTop: 10 }}>Traceability: specification PDF → registry ID → implementation route → test result. Role focus groups relevant categories; it does not change the stored role scope.</p>
            </div>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
