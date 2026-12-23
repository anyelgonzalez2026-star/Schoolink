import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { all, one } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { Badge, Card, CardHeader, Empty } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseAssignmentMeta, topicByKey, ASSIGNMENT_TOPICS } from "@/lib/assignment-tools";

export const metadata = { title: "Assignment history" };
export const dynamic = "force-dynamic";

type RecordRow = {
  id: string; app: string; title: string; body: string | null; meta: string | null;
  owner_id: string; school_id: string | null; created_at: string; updated_at: string; owner_name: string;
};

export default async function AssignmentHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; record?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) redirect("/dashboard");
  const sp = await searchParams;
  const topic = topicByKey(sp.topic || "") || ASSIGNMENT_TOPICS[0];
  const id = (sp.record || "").slice(0, 80);
  if (!id) notFound();

  const record = await one<RecordRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = ? AND r.school_id = ?`,
    id, topic.app, user.school_id
  );
  if (!record) notFound();
  const meta = parseAssignmentMeta(record.meta);
  if (!isSchoolAdmin(user) && record.owner_id !== user.id) {
    const shared = (meta.shared_with || []).includes(user.id);
    const cls = meta.class_id
      ? await one<{ ok: number }>(
        `SELECT 1 AS ok FROM classes WHERE id = ? AND school_id = ? AND (
           teacher_id = ? OR id IN (SELECT class_id FROM enrollments WHERE user_id = ? AND role IN ('co_teacher','teacher') AND status = 'enrolled')
         )`,
        meta.class_id, user.school_id, user.id, user.id
      )
      : undefined;
    if (!shared && !cls) notFound();
  }

  const history = await all<{ id: string; action: string; actor_name: string | null; meta: string | null; created_at: string }>(
    `SELECT a.id, a.action, a.meta, a.created_at, u.name AS actor_name
     FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.target = ? AND a.school_id = ? ORDER BY a.created_at DESC LIMIT 100`,
    record.id, user.school_id
  );

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/assignments">Assignments</Link> / <Link href={`/assignments/workspace?tab=${topic.key}`}>Workspace</Link> / History
      </div>
      <div className="page-head">
        <div>
          <div className="eyebrow">{topic.plural}</div>
          <h1>{record.title}</h1>
          <p className="muted">Stored by {record.owner_name} · updated {formatDateTime(record.updated_at)}</p>
        </div>
        <Link className="btn" href={`/assignments/workspace?tab=${topic.key}`}><Icon name="chevron-left" /> Back to workspace</Link>
      </div>

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <Card>
          <CardHeader title="Record details" subtitle="This is the data another school cannot read." />
          <div className="card-body stack-sm">
            {record.body ? <p className="small" style={{ whiteSpace: "pre-wrap" }}>{record.body}</p> : <p className="small muted">No notes.</p>}
            <div className="row wrap" style={{ gap: 6 }}>
              <Badge>{topic.plural}</Badge>
              {meta.class_id ? <Badge tone="blue">class {meta.class_id}</Badge> : null}
              {meta.due_at ? <Badge tone="amber">due {meta.due_at}</Badge> : null}
              {meta.points ? <Badge tone="green">{meta.points} points</Badge> : null}
              {meta.review?.status ? <Badge tone={meta.review.status === "approved" ? "green" : "red"}>{meta.review.status}</Badge> : null}
              {(meta.labels || []).map((label) => <Badge key={label}>{label}</Badge>)}
            </div>
            {meta.criteria ? <p className="small"><strong>Criteria:</strong> {meta.criteria}</p> : null}
            {meta.policy ? <p className="small"><strong>Policy:</strong> {meta.policy.replace("_", " ")}</p> : null}
            {meta.review?.note ? <p className="small"><strong>Review:</strong> {meta.review.note} ({meta.review.reviewer_name})</p> : null}
          </div>
        </Card>

        <Card>
          <CardHeader title="Change history" subtitle="Every audited action for this record." />
          <div className="card-body">
            {!history.length ? <Empty title="No history" message="Actions appear here after a change." /> : (
              <div className="list">
                {history.map((entry) => (
                  <div key={entry.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title" style={{ fontSize: 14 }}>{entry.action}</div>
                      <div className="tiny muted">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
