import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { Icon } from "@/components/icons";
import { Badge, Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Class history" };

type Entry = { id: string; action: string; created_at: string; actor_name: string | null };

export default async function ClassHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  if (!(await canAccessClass(user, id))) notFound();
  const cls = await one<{ id: string; school_id: string; teacher_id: string; name: string }>(
    "SELECT id, school_id, teacher_id, name FROM classes WHERE id = ?",
    id
  );
  if (!cls || !user.school_id || cls.school_id !== user.school_id) notFound();
  if (cls.teacher_id !== user.id && !isSchoolAdmin(user)) notFound();
  const history = await all<Entry>(
    `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.target = ? AND a.action LIKE 'class.settings.%'
     ORDER BY a.created_at DESC LIMIT 40`,
    cls.school_id, cls.id
  );

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} />
        <Link href={`/classroom/${cls.id}`}>{cls.name}</Link><Icon name="chevron-right" size={12} />
        <span>History</span>
      </div>
      <PageHeader
        eyebrow="Class record"
        title="Class guide history"
        subtitle={`Saved changes for ${cls.name}. Only the class teacher and school administrators can read this record.`}
        actions={<Link className="btn btn-sm" href={`/classroom/${cls.id}?tab=settings`}><Icon name="classroom" /> Back to settings</Link>}
      />
      <Card>
        <CardHeader title="Recent changes" subtitle="Creates, edits and class notifications from the real audit log." action={<Badge tone="blue">{history.length}</Badge>} />
        {history.length ? (
          <div className="list">
            {history.map((entry) => (
              <div key={entry.id} className="list-item">
                <div className="list-icon"><Icon name="activity" /></div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="title tiny">{entry.action.replace("class.settings.", "").replaceAll(".", " · ")}</div>
                  <div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>
                </div>
              </div>
            ))}
          </div>
        ) : <div className="card-body"><Empty icon="activity" title="No class guide changes yet" message="Save the class guide to start the history." /></div>}
      </Card>
    </div>
  );
}
