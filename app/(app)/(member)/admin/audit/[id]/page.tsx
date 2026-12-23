import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { Badge, Card, CardHeader, PageHeader, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Audit entry" };

type AuditEntry = {
  id: string;
  action: string;
  target: string | null;
  meta: string | null;
  created_at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  actor_role: string | null;
  school_name: string | null;
};

function prettyMeta(raw: string | null): string {
  if (!raw) return "No structured details were recorded.";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2) ?? raw;
  } catch {
    return raw;
  }
}

export default async function AuditEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!isSchoolAdmin(user) || !user.school_id) redirect("/dashboard");
  const { id } = await params;
  const entry = await one<AuditEntry>(
    `SELECT al.id, al.action, al.target, al.meta, al.created_at, al.actor_id,
            u.name AS actor_name, u.email AS actor_email, u.role AS actor_role,
            s.name AS school_name
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.actor_id
     LEFT JOIN schools s ON s.id = al.school_id
     WHERE al.id = ? AND al.school_id = ?`,
    id, user.school_id
  );
  if (!entry) notFound();

  const related = entry.target
    ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
      `SELECT al.id, al.action, al.created_at, u.name AS actor_name
       FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id
       WHERE al.school_id = ? AND al.target = ? AND al.id <> ?
       ORDER BY al.created_at DESC LIMIT 10`,
      user.school_id, entry.target, entry.id
    )
    : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Audit history"
        title={entry.action}
        subtitle={`${entry.school_name || user.school_name || "School"} · ${formatDateTime(entry.created_at)} · read-only entry`}
        actions={<Link className="btn btn-sm" href="/admin/audit"><Icon name="arrowLeft" /> All audit entries</Link>}
      />
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Entry details" action={<Badge tone="blue">{entry.action}</Badge>} />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Entry ID</span><strong className="mono tiny">{entry.id}</strong></div>
              <div className="row-between small"><span>When</span><strong>{formatDateTime(entry.created_at)}</strong></div>
              <div className="row-between small"><span>Target</span><strong className="mono tiny">{entry.target || "—"}</strong></div>
              <div className="row-between small"><span>Actor</span><strong>{entry.actor_name || "System"}</strong></div>
              <div className="row-between small"><span>Actor email</span><strong>{entry.actor_email || "—"}</strong></div>
              <div className="row-between small"><span>Actor role</span><strong>{entry.actor_role ? ROLE_LABELS[entry.actor_role] || entry.actor_role : "—"}</strong></div>
              <div className="row-between small"><span>School</span><strong>{entry.school_name || "—"}</strong></div>
            </div>
          </Card>
          <Card>
            <CardHeader title="Structured details" subtitle="Stored JSON, shown without changes." />
            <div className="card-body">
              <pre className="mono small" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", background: "var(--surface-2)", border: "1px solid var(--line)", borderRadius: 8, padding: 12 }}>{prettyMeta(entry.meta)}</pre>
            </div>
          </Card>
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="Related entries" subtitle={entry.target ? `Other actions for ${entry.target}` : "No target to match."} />
            {related.length ? (
              <TableWrap>
                <table className="data">
                  <thead><tr><th>When</th><th>Action</th><th>Actor</th></tr></thead>
                  <tbody>
                    {related.map((row) => (
                      <tr key={row.id}>
                        <td className="small">{formatDateTime(row.created_at)}</td>
                        <td><Link href={`/admin/audit/${row.id}`}><Badge tone="blue">{row.action}</Badge></Link></td>
                        <td className="small">{row.actor_name || "System"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No related entries in this school.</p></div>}
          </Card>
          <Card>
            <CardHeader title="Integrity" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>This view is restricted to school administrators. The query includes the school boundary, so an entry from another school returns 404.</p>
              <p style={{ margin: 0 }}>Audit rows are append-only from the application. No edit or delete control is exposed.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
