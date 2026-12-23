import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Audit history" };

type AuditRow = {
  id: string;
  action: string;
  target: string | null;
  meta: string | null;
  created_at: string;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: string | null;
};

type Filters = {
  q: string;
  action: string;
  actor: string;
  target: string;
  from: string;
  to: string;
};

function readFilters(params: Record<string, string | undefined>): Filters {
  return {
    q: (params.q || "").trim().slice(0, 120),
    action: (params.action || "").trim().slice(0, 120),
    actor: (params.actor || "").trim().slice(0, 120),
    target: (params.target || "").trim().slice(0, 120),
    from: (params.from || "").trim().slice(0, 10),
    to: (params.to || "").trim().slice(0, 10),
  };
}

function filterQuery(filters: Filters, page?: number): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  if (page && page > 1) query.set("page", String(page));
  return query.toString();
}

export default async function AuditHistoryPage({ searchParams }: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const filters = readFilters(params);
  const page = Math.max(1, Math.min(10000, Math.floor(Number(params.page) || 1)));
  const pageSize = 50;

  const where = ["al.school_id = ?"];
  const args: unknown[] = [user.school_id];
  if (filters.q) {
    where.push("(lower(al.action) LIKE ? OR lower(coalesce(al.target, '')) LIKE ? OR lower(coalesce(al.meta, '')) LIKE ? OR lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ?)");
    const like = `%${filters.q.toLowerCase()}%`;
    args.push(like, like, like, like, like);
  }
  if (filters.action) { where.push("lower(al.action) LIKE ?"); args.push(`%${filters.action.toLowerCase()}%`); }
  if (filters.actor) {
    where.push("(lower(coalesce(u.name, '')) LIKE ? OR lower(coalesce(u.email, '')) LIKE ? OR al.actor_id = ?)");
    const like = `%${filters.actor.toLowerCase()}%`;
    args.push(like, like, filters.actor);
  }
  if (filters.target) { where.push("lower(coalesce(al.target, '')) LIKE ?"); args.push(`%${filters.target.toLowerCase()}%`); }
  if (filters.from) { where.push("al.created_at >= ?"); args.push(`${filters.from}T00:00:00.000Z`); }
  if (filters.to) { where.push("al.created_at <= ?"); args.push(`${filters.to}T23:59:59.999Z`); }
  const whereSql = where.join(" AND ");

  const totalRow = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id WHERE ${whereSql}`,
    ...args
  );
  const total = totalRow?.n || 0;
  const rows = await all<AuditRow>(
    `SELECT al.id, al.action, al.target, al.meta, al.created_at,
            u.name AS actor_name, u.email AS actor_email, u.role AS actor_role
     FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
     WHERE ${whereSql}
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT ? OFFSET ?`,
    ...args, pageSize, (page - 1) * pageSize
  );
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const exportQuery = filterQuery(filters);
  const hasFilters = Object.values(filters).some(Boolean);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School operations"
        title="Audit history"
        subtitle={`${user.school_name || "Your school"} · ${total} matching protected actions. Entries are read-only and school-scoped.`}
        actions={
          <div className="row wrap" style={{ gap: 6 }}>
            <Link href="/admin?tab=audit" className="btn btn-sm">Admin summary</Link>
            <a className="btn btn-sm btn-primary" href={`/api/audit/export${exportQuery ? `?${exportQuery}` : ""}`}>
              <Icon name="download" /> Export CSV
            </a>
          </div>
        }
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <div className="grid grid-3 mb-3">
        <Stat label="Matching entries" value={total} hint="Current filters" icon="shield" tone="blue" />
        <Stat label="Page" value={`${page} of ${pages}`} hint={`${pageSize} entries per page`} icon="reports" />
        <Stat label="Scope" value="School" hint="Another school is never included" icon="lock" tone="green" />
      </div>

      <Card>
        <CardHeader title="Filter audit entries" subtitle="Search the action, actor, target or free text. Dates use UTC." />
        <form method="get" action="/admin/audit" className="card-body row wrap" style={{ alignItems: "flex-end", gap: 8 }}>
          <div style={{ flex: "1 1 220px" }}><Field label="Search" htmlFor="audit-q"><input id="audit-q" name="q" defaultValue={filters.q} placeholder="Action, actor, target or detail" /></Field></div>
          <div style={{ flex: "1 1 150px" }}><Field label="Action" htmlFor="audit-action"><input id="audit-action" name="action" defaultValue={filters.action} placeholder="e.g. consent" /></Field></div>
          <div style={{ flex: "1 1 150px" }}><Field label="Actor" htmlFor="audit-actor"><input id="audit-actor" name="actor" defaultValue={filters.actor} placeholder="Name or email" /></Field></div>
          <div style={{ flex: "1 1 150px" }}><Field label="Target" htmlFor="audit-target"><input id="audit-target" name="target" defaultValue={filters.target} placeholder="Record or user id" /></Field></div>
          <div style={{ flex: "1 1 130px" }}><Field label="From" htmlFor="audit-from"><input id="audit-from" name="from" type="date" defaultValue={filters.from} /></Field></div>
          <div style={{ flex: "1 1 130px" }}><Field label="To" htmlFor="audit-to"><input id="audit-to" name="to" type="date" defaultValue={filters.to} /></Field></div>
          <button className="btn btn-primary" type="submit" style={{ marginBottom: 13 }}><Icon name="search" /> Apply</button>
          {hasFilters ? <Link href="/admin/audit" className="btn" style={{ marginBottom: 13 }}>Clear</Link> : null}
        </form>
      </Card>

      <Card>
        <CardHeader title="Entries" subtitle={`${rows.length} shown on this page`} />
        <TableWrap>
          <table className="data">
            <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th /></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="small" style={{ whiteSpace: "nowrap" }}>{formatDateTime(row.created_at)}</td>
                  <td>
                    {row.actor_name || "System"}
                    <div className="tiny muted">{row.actor_role ? ROLE_LABELS[row.actor_role] || row.actor_role : row.actor_email || ""}</div>
                  </td>
                  <td><Badge tone="blue">{row.action}</Badge></td>
                  <td className="mono tiny">{row.target || "—"}</td>
                  <td className="tiny muted" style={{ maxWidth: 300, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.meta || "—"}</td>
                  <td><Link className="btn btn-sm btn-ghost" href={`/admin/audit/${row.id}`}>Open</Link></td>
                </tr>
              ))}
              {!rows.length ? <tr><td colSpan={6}><Empty icon="search" title="No audit entries match" message="Try a different action, actor, target or date range." /></td></tr> : null}
            </tbody>
          </table>
        </TableWrap>
        <div className="card-foot row-between wrap">
          <span className="tiny muted">Audit entries cannot be edited or deleted from this interface.</span>
          <div className="row" style={{ gap: 6 }}>
            {page > 1 ? <Link className="btn btn-sm" href={`/admin/audit?${filterQuery(filters, page - 1)}`}>Previous</Link> : null}
            {page < pages ? <Link className="btn btn-sm" href={`/admin/audit?${filterQuery(filters, page + 1)}`}>Next</Link> : null}
          </div>
        </div>
      </Card>
    </div>
  );
}
