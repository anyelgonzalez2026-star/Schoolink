import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { PageHeader, Card, CardHeader, Empty, Badge, Field, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import {
  createDiscussionTopic, updateDiscussionTopic, organizeDiscussionTopic,
  shareDiscussionTopic, reviewDiscussionTopic, notifyDiscussionTopic, createDiscussionPost,
} from "@/app/actions/classroom-admin";

export const metadata = { title: "Class discussion" };

type TopicRow = {
  id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; created_at: string; owner_name: string;
};
type PostRow = { id: string; body: string | null; created_at: string; owner_name: string; owner_id: string };

function metaOf(value: string | null): { pinned?: boolean; locked?: boolean; archived?: boolean; review_note?: string } {
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

export default async function ClassDiscussionPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ topic?: string; q?: string; created?: string; updated?: string; organized?: string; shared?: string; reviewed?: string; notified?: string; posted?: string; error?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const cls = await one<{ id: string; name: string; school_id: string; teacher_id: string }>(
    "SELECT id, name, school_id, teacher_id FROM classes WHERE id = ? AND archived = 0", id
  );
  if (!cls || !user.school_id || cls.school_id !== user.school_id) notFound();
  const member = await one<{ role: string }>(
    "SELECT role FROM enrollments WHERE class_id = ? AND user_id = ? AND status = 'enrolled'", id, user.id
  );
  const staff = cls.teacher_id === user.id || member?.role === "co_teacher" || member?.role === "teacher" || isSchoolAdmin(user);
  const student = member?.role === "student";
  const family = user.role === "parent" && !!(await one(
    `SELECT 1 FROM enrollments e JOIN parent_links pl ON pl.student_id = e.user_id
     WHERE e.class_id = ? AND pl.parent_id = ? AND pl.status = 'verified'`, id, user.id
  ));
  if (!staff && !student && !family) notFound();

  const q = (sp.q || "").trim().toLowerCase();
  const topicRows = await all<TopicRow>(
    `SELECT r.id, r.owner_id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.created_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'class_discussion_topic' AND r.school_id = ? AND (r.meta::jsonb ->> 'class_id') = ?
     ORDER BY r.created_at DESC`, cls.school_id, id
  );
  let topics = topicRows;
  if (!staff) topics = topics.filter((topic) => topic.status === "published" && !metaOf(topic.meta).archived);
  if (q) topics = topics.filter((topic) => topic.title.toLowerCase().includes(q) || (topic.body || "").toLowerCase().includes(q) || (topic.subtitle || "").toLowerCase().includes(q));
  topics.sort((a, b) => Number(!!metaOf(b.meta).pinned) - Number(!!metaOf(a.meta).pinned) || b.created_at.localeCompare(a.created_at));
  const selected = sp.topic ? topics.find((topic) => topic.id === sp.topic) : topics[0];
  const posts = selected ? await all<PostRow>(
    `SELECT r.id, r.body, r.created_at, r.owner_id, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'class_discussion_post' AND r.school_id = ? AND (r.meta::jsonb ->> 'topic_id') = ? ORDER BY r.created_at`, cls.school_id, selected.id
  ) : [];
  const selectedMeta = selected ? metaOf(selected.meta) : {};
  const canReply = (staff || student) && selected?.status === "published" && !selectedMeta.locked && !selectedMeta.archived;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} /><Link href={`/classroom/${id}`}>{cls.name}</Link><Icon name="chevron-right" size={12} /><span>Discussion</span></div>
      <PageHeader
        eyebrow={cls.name}
        title="Class discussion"
        subtitle="Staff prompt, review and moderate. Students reply when the discussion is open. Verified families read published threads."
        actions={<div className="row wrap" style={{ gap: 6 }}>{staff ? <a className="btn btn-sm" href={`/api/classroom/${id}/discussion/export`}><Icon name="download" /> Report CSV</a> : null}<Link href={`/classroom/${id}`} className="btn btn-sm"><Icon name="classroom" /> Back to class</Link></div>}
      />
      {sp.error ? <div className="mb-2"><Alert tone="danger">{sp.error}</Alert></div> : null}
      {sp.created ? <div className="mb-2"><Alert tone="success">Discussion draft created.</Alert></div> : null}
      {sp.updated ? <div className="mb-2"><Alert tone="success">Discussion updated.</Alert></div> : null}
      {sp.organized ? <div className="mb-2"><Alert tone="success">Discussion layout updated.</Alert></div> : null}
      {sp.shared ? <div className="mb-2"><Alert tone="success">Audience saved.</Alert></div> : null}
      {sp.reviewed ? <div className="mb-2"><Alert tone="success">Review decision saved.</Alert></div> : null}
      {sp.notified ? <div className="mb-2"><Alert tone="success">Notification sent to {sp.notified} people.</Alert></div> : null}
      {sp.posted ? <div className="mb-2"><Alert tone="success">Reply posted.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Discussions" subtitle={`${topics.length} thread${topics.length === 1 ? "" : "s"}`} action={
              <form action={`/classroom/${id}/discussion`} className="row" style={{ gap: 6 }}>
                <input name="q" defaultValue={sp.q || ""} placeholder="Search discussions" style={{ width: 160 }} aria-label="Search discussions" />
                <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              </form>
            } />
            {topics.length ? (
              <div className="list">
                {topics.map((topic) => {
                  const meta = metaOf(topic.meta);
                  return (
                    <div key={topic.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="connect" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <Link href={`/classroom/${id}/discussion?topic=${topic.id}`} className="title" style={{ color: "inherit" }}>{topic.title}</Link>
                          {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                          {meta.locked ? <Badge tone="amber">Locked</Badge> : null}
                          {topic.status !== "published" ? <Badge>{topic.status}</Badge> : null}
                          {meta.archived ? <Badge tone="red">Archived</Badge> : null}
                        </div>
                        <div className="sub">{topic.subtitle || "General"} · started by {topic.owner_name} · {formatDateTime(topic.created_at)}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : <Empty icon="connect" title="No discussions yet" message={staff ? "Start a prompt for the class." : "Your teacher has not published a discussion yet."} />}
          </Card>

          {staff ? (
            <Card>
              <CardHeader title="Start a discussion" subtitle="It starts as a draft. Review and publish it before students can reply." />
              <form action={createDiscussionTopic}>
                <input type="hidden" name="class_id" value={id} />
                <div className="card-body stack-sm">
                  <Field label="Prompt title" htmlFor="disc-topic-title" required><input id="disc-topic-title" name="title" required maxLength={160} placeholder="e.g. How does the cell membrane control transport?" /></Field>
                  <Field label="Category" htmlFor="disc-topic-category"><input id="disc-topic-category" name="category" maxLength={60} placeholder="e.g. Lab reflection" /></Field>
                  <Field label="Prompt" htmlFor="disc-topic-body" required><textarea id="disc-topic-body" name="body" rows={4} required placeholder="Give students a clear question or task." /></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create draft</button>
                </div>
              </form>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selected.subtitle || "General"} · ${selected.owner_name} · ${formatDateTime(selected.created_at)}`} action={<Badge tone={selected.status === "published" ? "green" : "default"}>{selected.status}</Badge>} />
              <div className="card-body stack-sm">
                <p className="small" style={{ whiteSpace: "pre-wrap", margin: 0 }}>{selected.body}</p>
                {selectedMeta.review_note ? <div className="alert alert-info"><strong>Review note.</strong> {selectedMeta.review_note}</div> : null}
                <div className="row wrap" style={{ gap: 6 }}>
                  <Badge>{selected.visibility} audience</Badge>
                  {selectedMeta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                  {selectedMeta.locked ? <Badge tone="amber">Replies locked</Badge> : null}
                </div>
                {staff ? (
                  <>
                    <form action={organizeDiscussionTopic} className="row wrap" style={{ gap: 6 }}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="topic_id" value={selected.id} />
                      <button className="btn btn-sm" name="organize_action" value="pin" type="submit">{selectedMeta.pinned ? "Unpin" : "Pin"}</button>
                      <button className="btn btn-sm" name="organize_action" value="lock" type="submit">{selectedMeta.locked ? "Unlock replies" : "Lock replies"}</button>
                      <button className="btn btn-sm" name="organize_action" value="archive" type="submit">{selectedMeta.archived ? "Restore" : "Archive"}</button>
                    </form>
                    <form action={shareDiscussionTopic} className="row wrap" style={{ gap: 6 }}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="topic_id" value={selected.id} />
                      <select name="audience" defaultValue={selected.visibility} aria-label="Discussion audience">
                        <option value="class">Class and families</option>
                        <option value="families">Verified families</option>
                        <option value="staff">Class staff</option>
                      </select>
                      <button className="btn btn-sm" type="submit">Save audience</button>
                    </form>
                    <form action={reviewDiscussionTopic} className="stack-sm" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
                      <input type="hidden" name="class_id" value={id} />
                      <input type="hidden" name="topic_id" value={selected.id} />
                      <Field label="Review note" htmlFor="disc-review"><input id="disc-review" name="review_note" maxLength={1000} defaultValue={selectedMeta.review_note || ""} placeholder="Moderation or quality note" /></Field>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button className="btn btn-sm btn-primary" name="decision" value="publish" type="submit">Publish</button>
                        <button className="btn btn-sm" name="decision" value="draft" type="submit">Return to draft</button>
                        <button className="btn btn-sm btn-danger" name="decision" value="archived" type="submit">Archive</button>
                      </div>
                    </form>
                    {selected.status === "published" && !selectedMeta.archived ? (
                      <form action={notifyDiscussionTopic}>
                        <input type="hidden" name="class_id" value={id} />
                        <input type="hidden" name="topic_id" value={selected.id} />
                        <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify audience</button>
                      </form>
                    ) : null}
                    <details>
                      <summary className="small" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit discussion</summary>
                      <form action={updateDiscussionTopic} className="stack-sm" style={{ marginTop: 8 }}>
                        <input type="hidden" name="class_id" value={id} />
                        <input type="hidden" name="topic_id" value={selected.id} />
                        <Field label="Title" htmlFor="disc-edit-title"><input id="disc-edit-title" name="title" defaultValue={selected.title} required maxLength={160} /></Field>
                        <Field label="Category" htmlFor="disc-edit-category"><input id="disc-edit-category" name="category" defaultValue={selected.subtitle || ""} maxLength={60} /></Field>
                        <Field label="Prompt" htmlFor="disc-edit-body"><textarea id="disc-edit-body" name="body" rows={4} defaultValue={selected.body || ""} required /></Field>
                        <button className="btn btn-sm" type="submit">Save changes</button>
                      </form>
                    </details>
                  </>
                ) : null}

                <div className="divider" />
                <h3 style={{ fontSize: 13, margin: 0 }}>Replies ({posts.length})</h3>
                {posts.length ? (
                  <div className="stack-sm">
                    {posts.map((post) => (
                      <div key={post.id} className="card card-pad" style={{ background: "var(--surface-2)" }}>
                        <div className="row-between"><strong className="small">{post.owner_name}</strong><span className="tiny muted">{formatDateTime(post.created_at)}</span></div>
                        <p className="small" style={{ whiteSpace: "pre-wrap", margin: "5px 0 0" }}>{post.body}</p>
                      </div>
                    ))}
                  </div>
                ) : <p className="small muted" style={{ margin: 0 }}>No replies yet.</p>}
                {canReply ? (
                  <form action={createDiscussionPost} className="stack-sm">
                    <input type="hidden" name="class_id" value={id} />
                    <input type="hidden" name="topic_id" value={selected.id} />
                    <Field label="Your reply" htmlFor="disc-reply"><textarea id="disc-reply" name="body" rows={3} required maxLength={5000} placeholder="Reply to the class prompt." /></Field>
                    <button className="btn btn-primary btn-sm" type="submit"><Icon name="send" /> Post reply</button>
                  </form>
                ) : selected.status === "published" ? <p className="tiny muted" style={{ margin: 0 }}>Replies are closed for this discussion.</p> : null}
              </div>
            </Card>
          ) : <Card><Empty icon="connect" title="Choose a discussion" message="Select a thread from the list or start a new draft." /></Card>}
        </div>
      </div>
    </div>
  );
}
