import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  deleteStudyGroup,
  joinStudyGroup,
  leaveStudyGroup,
  learningContext,
  postStudyGroupMessage,
  updateStudyGroup,
} from "@/app/actions/learning-paths";
import {
  canManageGroup,
  canViewGroup,
  groupMeta,
  type StudyGroupRow,
} from "@/components/learning-paths/access";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, timeAgo } from "@/lib/utils";

export const metadata = { title: "Study Group" };

type Member = { id: string; name: string; role: string; avatar_color: string };
type MessageRow = { id: string; user_id: string; name: string; data: string | null; created_at: string };

function messageBody(value: string | null): string {
  try { return String(JSON.parse(value || "{}").body || ""); } catch { return ""; }
}

export default async function StudyGroupPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const group = await one<StudyGroupRow>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = 'study_group'`, id
  );
  if (!group) notFound();
  const context = await learningContext(user);
  if (!canViewGroup(user, group, context)) notFound();
  const meta = groupMeta(group.meta);
  const canManage = canManageGroup(user, group);
  const joined = !!meta.members?.includes(user.id);
  const canPost = joined && user.role !== "parent";

  const [classInfo, members, messages] = await Promise.all([
    meta.class_id ? one<{ name: string; subject: string | null }>("SELECT name, subject FROM classes WHERE id = ? AND school_id = ?", meta.class_id, group.school_id) : Promise.resolve(undefined),
    meta.members?.length
      ? all<Member>(`SELECT id, name, role, avatar_color FROM users WHERE id IN (${meta.members.map(() => "?").join(",")}) ORDER BY name`, ...meta.members)
      : Promise.resolve([]),
    all<MessageRow>(
      `SELECT rr.id, rr.user_id, u.name, rr.data, rr.created_at FROM record_responses rr JOIN users u ON u.id = rr.user_id
       WHERE rr.record_id = ? AND rr.data::jsonb ->> 'kind' = 'message' ORDER BY rr.created_at ASC LIMIT 200`, group.id
    ),
  ]);

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/learning-paths?tab=groups">Study groups</Link><Icon name="chevron-right" size={12} /><span>{group.title}</span></div>
      <PageHeader
        eyebrow="Collaborative learning"
        title={group.title}
        subtitle={`${meta.focus || group.subtitle || "Study group"} · ${classInfo?.name || "Class group"} · ${group.owner_name}`}
        actions={<div className="row wrap"><Badge tone={joined ? "green" : "blue"}>{joined ? "Joined" : "Open"}</Badge><Badge>{meta.members?.length || 0} members</Badge></div>}
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Group focus" subtitle={group.body || "No group description yet."} />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Class</span><strong>{classInfo?.name || "Class group"}</strong></div>
              <div className="row-between"><span>Focus</span><span>{meta.focus || "Not set"}</span></div>
              <div className="row-between"><span>Next meeting</span><span>{meta.meeting_at ? formatDate(meta.meeting_at) : "Not scheduled"}</span></div>
              <div className="row-between"><span>Owner</span><span>{group.owner_name}</span></div>
              <div className="row-between"><span>Updated</span><span>{timeAgo(group.updated_at)}</span></div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Group discussion" subtitle="Only class members can read and post." />
            <div className="card-body">
              {messages.length ? (
                <div className="stack-sm">
                  {messages.map((message) => (
                    <div key={message.id} className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                      <Avatar name={message.name} size="sm" />
                      <div style={{ minWidth: 0 }}>
                        <div className="tiny muted">{message.name} · {timeAgo(message.created_at)}</div>
                        <div className="small" style={{ whiteSpace: "pre-wrap" }}>{messageBody(message.data)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="connect" title="No messages yet" message="Start the group with a question or a plan." />}
              {canPost ? (
                <form action={postStudyGroupMessage} style={{ marginTop: 12 }}>
                  <input type="hidden" name="group_id" value={group.id} />
                  <Field label="Message" htmlFor="group_message"><textarea id="group_message" name="body" rows={3} maxLength={3000} required placeholder="Share a question, a resource, or a plan." /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="connect" /> Post message</button>
                </form>
              ) : null}
            </div>
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Members" subtitle={`${members.length} class member${members.length === 1 ? "" : "s"}`} />
            <div className="card-body stack-sm">
              {members.map((member) => (
                <div key={member.id} className="row-between">
                  <div className="row" style={{ gap: 8 }}><Avatar name={member.name} color={member.avatar_color} size="sm" /><span className="small">{member.name}</span></div>
                  <Badge>{member.role}</Badge>
                </div>
              ))}
              {!members.length ? <p className="small muted">No members yet.</p> : null}
              {user.role !== "parent" && !joined ? (
                <form action={joinStudyGroup}><input type="hidden" name="group_id" value={group.id} /><button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Join group</button></form>
              ) : null}
              {joined && group.owner_id !== user.id ? (
                <form action={leaveStudyGroup}><input type="hidden" name="group_id" value={group.id} /><button className="btn btn-sm" type="submit">Leave group</button></form>
              ) : null}
            </div>
          </Card>

          {canManage ? (
            <Card>
              <CardHeader title="Manage group" />
              <form action={updateStudyGroup}>
                <input type="hidden" name="group_id" value={group.id} />
                <div className="card-body">
                  <Field label="Title" htmlFor="sg_edit_title" required><input id="sg_edit_title" name="title" defaultValue={group.title} required maxLength={160} /></Field>
                  <Field label="Focus" htmlFor="sg_edit_focus"><input id="sg_edit_focus" name="focus" defaultValue={meta.focus || ""} maxLength={300} /></Field>
                  <Field label="Next meeting" htmlFor="sg_edit_meeting"><input id="sg_edit_meeting" name="meeting_at" type="datetime-local" defaultValue={meta.meeting_at ? meta.meeting_at.slice(0, 16) : ""} /></Field>
                  <Field label="Description" htmlFor="sg_edit_body"><textarea id="sg_edit_body" name="description" rows={3} defaultValue={group.body || ""} maxLength={3000} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save group</button>
                </div>
              </form>
              <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                <form action={deleteStudyGroup}><input type="hidden" name="group_id" value={group.id} /><button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Close group</button></form>
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
