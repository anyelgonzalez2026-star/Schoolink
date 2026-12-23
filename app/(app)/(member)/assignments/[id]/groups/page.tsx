import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import {
  autoSplitAssignmentGroupsAction, createAssignmentGroupAction, notifyAssignmentGroupsAction,
  reviewAssignmentGroupsAction, shareAssignmentGroupsAction, updateAssignmentGroupAction,
} from "@/app/actions/assignments-extra";
import { Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Group assignment" };

type Assignment = {
  id: string; class_id: string; school_id: string; title: string; points: number;
  class_name: string; teacher_id: string; teacher_name: string;
};
type Group = {
  id: string; title: string; subtitle: string | null; status: string; visibility: string;
  meta: string | null; created_at: string; updated_at: string;
};
type Student = { id: string; name: string; avatar_color: string; grade_level: string | null };
type GroupMeta = {
  assignment_id?: string; member_ids?: string[]; reviewed_by_name?: string;
  reviewed_at?: string; review_note?: string;
};
type AuditRow = { id: string; action: string; created_at: string; actor_name: string | null };

function metaOf(value: string | null): GroupMeta {
  try { return JSON.parse(value || "{}") as GroupMeta; } catch { return {}; }
}

export default async function AssignmentGroupsPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const q = String(sp.q || "").trim().toLowerCase().slice(0, 80);
  const assignment = await one<Assignment>(
    `SELECT a.id, a.class_id, a.school_id, a.title, a.points, c.name AS class_name,
       c.teacher_id, u.name AS teacher_name
     FROM assignments a JOIN classes c ON c.id = a.class_id JOIN users u ON u.id = c.teacher_id
     WHERE a.id = ?`,
    id
  );
  if (!assignment || !user.school_id || assignment.school_id !== user.school_id) notFound();
  const canManage = assignment.teacher_id === user.id || isSchoolAdmin(user);
  const coTeacher = !canManage && !!(await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'co_teacher' AND status = 'enrolled'",
    assignment.class_id, user.id
  ));
  const enrolled = user.role === "student" && !!(await one(
    "SELECT 1 FROM enrollments WHERE class_id = ? AND user_id = ? AND role = 'student' AND status = 'enrolled'",
    assignment.class_id, user.id
  ));
  let childIds: string[] = [];
  if (user.role === "parent") {
    childIds = (await all<{ id: string }>(
      `SELECT pl.student_id AS id FROM parent_links pl
       JOIN enrollments e ON e.user_id = pl.student_id AND e.class_id = ? AND e.status = 'enrolled'
       WHERE pl.parent_id = ? AND pl.status = 'verified'`,
      assignment.class_id, user.id
    )).map((row) => row.id);
  }
  const observer = ["counselor", "librarian", "it_admin", "principal", "assistant", "substitute"].includes(user.role);
  const canSee = canManage || coTeacher || enrolled || observer || childIds.length > 0;
  if (!canSee) notFound();

  const groups = await all<Group>(
    `SELECT id, title, subtitle, status, visibility, meta, created_at, updated_at
     FROM records WHERE app = 'assignment_group' AND school_id = ?
       AND (meta::jsonb ->> 'assignment_id') = ? ORDER BY created_at`,
    assignment.school_id, assignment.id
  );
  const visibleGroups = canManage ? groups : groups.filter((group) => {
    if (group.status !== "published") return false;
    const members = metaOf(group.meta).member_ids || [];
    return members.includes(user.id) || childIds.some((childId) => members.includes(childId));
  });
  const roster = await all<Student>(
    `SELECT u.id, u.name, u.avatar_color, u.grade_level
     FROM enrollments e JOIN users u ON u.id = e.user_id
     WHERE e.class_id = ? AND e.role = 'student' AND e.status = 'enrolled'
     ORDER BY u.name`,
    assignment.class_id
  );
  const rosterLookup = new Map(roster.map((student) => [student.id, student]));
  const filteredGroups = q
    ? visibleGroups.filter((group) => {
      const members = metaOf(group.meta).member_ids || [];
      const names = members.map((memberId) => rosterLookup.get(memberId)?.name || "").join(" ");
      return `${group.title} ${group.subtitle || ""} ${names}`.toLowerCase().includes(q);
    })
    : visibleGroups;
  const history = canManage ? await all<AuditRow>(
    `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.action LIKE 'assignment.group.%' AND a.target = ?
     ORDER BY a.created_at DESC LIMIT 20`,
    assignment.school_id, assignment.id
  ) : [];
  const groupedIds = new Set(groups.flatMap((group) => metaOf(group.meta).member_ids || []));
  const published = groups.filter((group) => group.status === "published").length;
  const reviewed = groups.filter((group) => metaOf(group.meta).reviewed_at).length;

  return (
    <div className="fade-in">
      <div className="crumbs">
        <Link href="/assignments">Assignments</Link><Icon name="chevron-right" size={12} />
        <Link href={`/assignments/${assignment.id}`}>{assignment.title}</Link><Icon name="chevron-right" size={12} />
        <span>Groups</span>
      </div>
      <PageHeader
        eyebrow={`Group assignment · ${assignment.class_name}`}
        title={assignment.title}
        subtitle={canManage
          ? "Place every enrolled student in one group, share the groups, review them and notify the class."
          : "Your group for this assignment. Other groups are not shown."}
        actions={<Link className="btn btn-sm" href={`/assignments/${assignment.id}`}><Icon name="arrowLeft" /> Assignment</Link>}
      />
      {sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div> : null}
      {sp.saved ? <div className="alert alert-success mb-2">{sp.saved === "notified" ? "Group notifications sent to students and verified guardians." : sp.saved === "reviewed" ? "Group review saved." : sp.saved === "shared" ? "Groups shared with the class." : sp.saved === "organized" ? "Groups replaced with a balanced split." : "Group saved."}</div> : null}

      {canManage ? (
        <div className="grid grid-4 mb-3">
          <Stat label="Groups" value={groups.length} hint="Draft or shared" icon="users" />
          <Stat label="Students grouped" value={groupedIds.size} hint={`${roster.length} enrolled`} icon="classroom" tone={groupedIds.size === roster.length ? "green" : "amber"} />
          <Stat label="Shared" value={published} hint="Visible to members" icon="share" tone={published ? "green" : "blue"} />
          <Stat label="Reviewed" value={reviewed} hint="Teacher approval" icon="shield" tone={reviewed ? "green" : "amber"} />
        </div>
      ) : null}

      {canManage ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader
                title="Groups"
                subtitle={`${filteredGroups.length} shown · ${groups.length} total`}
                action={
                  <form method="get" className="row" style={{ gap: 6 }}>
                    <input name="q" defaultValue={sp.q || ""} placeholder="Search groups or students" aria-label="Search groups" style={{ width: 210 }} />
                    <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
                  </form>
                }
              />
              {filteredGroups.length ? (
                <div className="list">
                  {filteredGroups.map((group, index) => {
                    const meta = metaOf(group.meta);
                    const members = (meta.member_ids || []).map((memberId) => rosterLookup.get(memberId)).filter(Boolean) as Student[];
                    return (
                      <div key={group.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="users" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <strong>{group.title}</strong>
                            <Badge tone={group.status === "published" ? "green" : "default"}>{group.status}</Badge>
                            {meta.reviewed_at ? <Badge tone="blue">Reviewed</Badge> : null}
                            <span className="tiny muted">{members.length} member{members.length === 1 ? "" : "s"}</span>
                          </div>
                          <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                            {members.map((member) => (
                              <span key={member.id} className="badge" style={{ padding: "4px 8px" }}><Avatar name={member.name} color={member.avatar_color} size="sm" /> {member.name}</span>
                            ))}
                            {!members.length ? <span className="small muted">No members</span> : null}
                          </div>
                          {meta.review_note ? <p className="tiny muted" style={{ margin: "6px 0 0" }}>Review: {meta.review_note} · {meta.reviewed_by_name || "Teacher"} {meta.reviewed_at ? `· ${formatDateTime(meta.reviewed_at)}` : ""}</p> : null}
                          <details style={{ marginTop: 6 }}>
                            <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit group</summary>
                            <form action={updateAssignmentGroupAction} className="stack-sm" style={{ marginTop: 8 }}>
                              <input type="hidden" name="assignment_id" value={assignment.id} />
                              <input type="hidden" name="group_id" value={group.id} />
                              <Field label="Group name" htmlFor={`group-name-${group.id}`}>
                                <input id={`group-name-${group.id}`} name="name" defaultValue={group.title} required maxLength={100} />
                              </Field>
                              <div className="field">
                                <label>Members</label>
                                <div className="stack-sm" style={{ maxHeight: 220, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                                  {roster.map((student) => (
                                    <label key={student.id} className="check">
                                      <input type="checkbox" name="members" value={student.id} defaultChecked={meta.member_ids?.includes(student.id)} /> {student.name}
                                    </label>
                                  ))}
                                </div>
                              </div>
                              <button className="btn btn-sm" type="submit">Save group {index + 1}</button>
                            </form>
                          </details>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : <div className="card-body"><Empty icon="users" title={q ? "No matching groups" : "No groups yet"} message={q ? "Clear the search or try a student name." : "Create a group or split the class automatically."} /></div>}
            </Card>

            <Card>
              <CardHeader title="Create a group" subtitle="Only enrolled students from this class can be added." />
              <form action={createAssignmentGroupAction}>
                <input type="hidden" name="assignment_id" value={assignment.id} />
                <div className="card-body">
                  <Field label="Group name" htmlFor="new_group_name" required>
                    <input id="new_group_name" name="name" required maxLength={100} placeholder="e.g. Cell lab team A" />
                  </Field>
                  <div className="field">
                    <label>Students</label>
                    <div className="stack-sm" style={{ maxHeight: 260, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                      {roster.map((student) => <label key={student.id} className="check"><input type="checkbox" name="members" value={student.id} /> {student.name}</label>)}
                      {!roster.length ? <span className="small muted">No enrolled students.</span> : null}
                    </div>
                  </div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create group</button>
                </div>
              </form>
            </Card>
          </div>

          <div className="stack">
            <Card>
              <CardHeader title="Share and review" subtitle="Students see only their own published group. Verified guardians see their child's group." />
              <div className="card-body stack-sm">
                <form action={autoSplitAssignmentGroupsAction}>
                  <input type="hidden" name="assignment_id" value={assignment.id} />
                  <Field label="Students per group" htmlFor="group_size">
                    <select id="group_size" name="group_size" defaultValue="4">
                      {[2, 3, 4, 5, 6, 7, 8].map((size) => <option key={size} value={size}>{size} students</option>)}
                    </select>
                  </Field>
                  <button className="btn btn-sm" type="submit"><Icon name="refresh" /> Replace with balanced groups</button>
                  <p className="hint">This replaces draft groups. Published groups must be unshared first.</p>
                </form>
                <div className="divider" />
                <form action={shareAssignmentGroupsAction}>
                  <input type="hidden" name="assignment_id" value={assignment.id} />
                  <button className="btn btn-sm btn-primary" type="submit"><Icon name="share" /> Share groups with class</button>
                </form>
                <form action={reviewAssignmentGroupsAction} className="stack-sm">
                  <input type="hidden" name="assignment_id" value={assignment.id} />
                  <Field label="Review note" htmlFor="review_note"><input id="review_note" name="review_note" maxLength={1000} placeholder="e.g. Checked balance and student needs" /></Field>
                  <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Save review</button>
                </form>
                <form action={notifyAssignmentGroupsAction}>
                  <input type="hidden" name="assignment_id" value={assignment.id} />
                  <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify students and guardians</button>
                </form>
                <a className="btn btn-sm" href={`/api/assignments/${assignment.id}/groups/export`}><Icon name="download" /> Export groups CSV</a>
              </div>
            </Card>

            <Card>
              <CardHeader title="Group rules" />
              <div className="card-body small muted stack-sm">
                <p>Every enrolled student must be in exactly one group before sharing.</p>
                <p>Draft groups are teacher-only. Sharing exposes each group only to its student members and their verified guardians.</p>
                <p>Review records the teacher and time. Notifications are in-app and school scoped.</p>
              </div>
            </Card>

            {history.length ? (
              <Card>
                <CardHeader title="Group history" subtitle="Create, edit, split, share, review and notify actions." />
                <div className="list">
                  {history.map((entry) => (
                    <div key={entry.id} className="list-item">
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title tiny">{entry.action.replaceAll(".", " · ")}</div>
                        <div className="sub">{entry.actor_name || "Teacher"} · {formatDateTime(entry.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="stack">
          <Card>
            <CardHeader title="Your group" subtitle="Shared groups only. Draft grouping stays private to the teacher." />
            {filteredGroups.length ? filteredGroups.map((group) => {
              const meta = metaOf(group.meta);
              const members = (meta.member_ids || []).map((memberId) => rosterLookup.get(memberId)).filter(Boolean) as Student[];
              return (
                <div key={group.id} className="card-body stack-sm">
                  <div className="row-between wrap">
                    <strong>{group.title}</strong>
                    <Badge tone="green">Shared</Badge>
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    {members.map((member) => <span key={member.id} className="badge" style={{ padding: "4px 8px" }}><Avatar name={member.name} color={member.avatar_color} size="sm" /> {member.name}</span>)}
                  </div>
                  {meta.review_note ? <p className="small muted" style={{ margin: 0 }}>Teacher note: {meta.review_note}</p> : null}
                  <Link className="btn btn-sm" href={`/assignments/${assignment.id}`}><Icon name="assignments" /> Open assignment</Link>
                </div>
              );
            }) : <div className="card-body"><Empty icon="users" title="No shared group yet" message="Your teacher has not shared groups for this assignment." /></div>}
          </Card>
          <Card>
            <CardHeader title="Privacy" />
            <div className="card-body small muted">
              <p style={{ margin: 0 }}>Students see only their own shared group. Verified guardians see the group for their linked child. Classmates cannot use this page to see another group.</p>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
