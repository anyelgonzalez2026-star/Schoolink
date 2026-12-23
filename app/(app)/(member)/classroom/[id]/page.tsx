import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classById, roster } from "@/lib/queries";
import {
  createAssignment, saveAttendance, updateClass, archiveClass, removeClassMember,
  createClassResource, deleteClassResource, createClassGroup, deleteClassGroup, saveParticipation,
} from "@/app/actions/core";
import { Avatar, Badge, Card, CardHeader, DueBadge, Empty, Field, Progress, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { LiveClassroomMount } from "@/components/live/LiveClassroomMount";
import { formatDate, formatDateTime, percent } from "@/lib/utils";
import { saveClassSettings } from "@/app/actions/classroom-settings";
import { ClassManagePanel, type ManageRow } from "@/components/classroom/ClassManagePanel";
import { parseClassMeta } from "@/lib/classroom-tools";


export const metadata = { title: "Class" };

function letter(pct: number | null) {
  if (pct == null) return "—";
  if (pct >= 90) return "A";
  if (pct >= 80) return "B";
  if (pct >= 70) return "C";
  if (pct >= 60) return "D";
  return "F";
}

export default async function ClassPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; error?: string; saved?: string; date?: string; q?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const tab = sp.tab || "overview";
  const manageQuery = (sp.q || "").trim().toLowerCase().slice(0, 120);
  const cls = await classById(id);
  if (!cls) notFound();
  const access = await one<{ member_role: string | null; linked: boolean }>(
    `SELECT e.role AS member_role,
       EXISTS(SELECT 1 FROM parent_links pl WHERE pl.parent_id = ? AND pl.status = 'verified'
         AND pl.student_id IN (SELECT user_id FROM enrollments WHERE class_id = ? AND status = 'enrolled')) AS linked
     FROM classes c LEFT JOIN enrollments e ON e.class_id = c.id AND e.user_id = ? AND e.status = 'enrolled'
     WHERE c.id = ?`,
    user.id, id, user.id, id
  );
  const memberRole = access?.member_role || null;
  const adminLike = ["admin", "principal", "counselor", "it_admin", "librarian"].includes(user.role);
  const allowed = user.role !== "district_admin" && !!user.school_id && cls.school_id === user.school_id && (
    adminLike || cls.teacher_id === user.id || memberRole === "student" || memberRole === "co_teacher" ||
    memberRole === "teacher" || (user.role === "parent" && access?.linked === true) || (isStaff(user) && !!memberRole)
  );
  if (!allowed) notFound();
  const role: "teacher" | "student" | "parent" | "observer" =
    cls.teacher_id === user.id || memberRole === "co_teacher" || memberRole === "teacher" ? "teacher"
      : memberRole === "student" ? "student" : user.role === "parent" ? "parent" : "observer";
  const canManage = cls.teacher_id === user.id || isSchoolAdmin(user);
  const manageTab = canManage && tab === "manage";
  const showLive = role !== "parent";
  const settingsRow = await one<{ id: string; meta: string | null; updated_at: string }>(
    `SELECT id, meta, updated_at FROM records WHERE app = 'class_settings' AND school_id = ?
       AND (meta::jsonb ->> 'class_id') = ? ORDER BY updated_at DESC LIMIT 1`, cls.school_id, id
  );
  let settingsMeta: { syllabus?: string; grading_policy?: string; late_policy?: string; family_note?: string; share_guide?: boolean; updated_by_name?: string } = {};
  try { settingsMeta = JSON.parse(settingsRow?.meta || "{}") as typeof settingsMeta; } catch {}
  const classGuide = {
    syllabus: settingsMeta.syllabus || "",
    gradingPolicy: settingsMeta.grading_policy || "",
    latePolicy: settingsMeta.late_policy || "accept",
    familyNote: settingsMeta.family_note || "",
    shareGuide: settingsMeta.share_guide !== false,
    updatedBy: settingsMeta.updated_by_name || "",
  };
  const rosterRows = await roster(id);
  const students = rosterRows.filter((r) => r.role === "student");
  const staff = rosterRows.filter((r) => r.role !== "student");
  const assignments = manageTab ? [] : await all<{ id: string; title: string; type: string; points: number; due_at: string | null; submission_id: string | null; submission_status: string | null; grade: number | null; submitted_count: number; graded_count: number }>(
    `SELECT a.id, a.title, a.type, a.points, a.due_at,
       (SELECT s.id FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) AS submission_id,
       (SELECT s.status FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) AS submission_status,
       (SELECT s.grade FROM submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) AS grade,
       (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id) AS submitted_count,
       (SELECT COUNT(*) FROM submissions s WHERE s.assignment_id = a.id AND s.status = 'graded') AS graded_count
     FROM assignments a WHERE a.class_id = ? ORDER BY (a.due_at IS NULL), a.due_at DESC`,
    user.id, user.id, user.id, id
  );
  const gradeAvg = manageTab ? undefined : await one<{ avg: number | null }>(
    `SELECT AVG(s.grade * 100.0 / NULLIF(a.points, 0)) AS avg FROM submissions s JOIN assignments a ON a.id = s.assignment_id
     WHERE a.class_id = ? AND s.status = 'graded'`, id
  );
  const attStats = manageTab ? undefined : await one<{ present: number; total: number }>(
    `SELECT SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) AS present, COUNT(*) AS total FROM attendance WHERE class_id = ?`, id
  );
  const attendanceRate = attStats && attStats.total ? percent(attStats.present, attStats.total) : null;
  const events = manageTab ? [] : await all<Record<string, string>>("SELECT * FROM events WHERE class_id = ? AND starts_at > ? ORDER BY starts_at LIMIT 4", id, new Date().toISOString());
  const classThread = manageTab ? undefined : await one<{ id: string }>("SELECT id FROM threads WHERE class_id = ? ORDER BY created_at DESC LIMIT 1", id);
  const announcements = manageTab ? [] : await all<{ id: string; body: string; created_at: string; sender: string }>(
    `SELECT m.id, m.body, m.created_at, u.name AS sender FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.thread_id = ? ORDER BY m.created_at DESC LIMIT 3`, classThread?.id || ""
  );
  const myAtt = role === "student" ? await all<{ date: string; status: string }>("SELECT date, status FROM attendance WHERE class_id = ? AND student_id = ? ORDER BY date DESC LIMIT 10", id, user.id) : [];
  const today = new Date().toISOString().slice(0, 10);
  const attDate = sp.date || today;
  const dayAtt = canManage && !manageTab ? await all<{ student_id: string; status: string }>("SELECT student_id, status FROM attendance WHERE class_id = ? AND date = ?", id, attDate) : [];
  const attMap = new Map(dayAtt.map((a) => [a.student_id, a.status]));
  const classGradebook = (canManage || isSchoolAdmin(user)) && !manageTab ? await all<{ student_id: string; name: string; avg: number | null; graded: number; missing: number }>(
    `SELECT u.id AS student_id, u.name,
       AVG(s.grade * 100.0 / NULLIF(a.points, 0)) AS avg,
       COUNT(s.id) AS graded,
       (SELECT COUNT(*) FROM assignments a2 WHERE a2.class_id = ? AND a2.due_at < ? AND NOT EXISTS (
          SELECT 1 FROM submissions s2 WHERE s2.assignment_id = a2.id AND s2.student_id = u.id)) AS missing
     FROM enrollments e JOIN users u ON u.id = e.user_id
     LEFT JOIN submissions s ON s.student_id = u.id AND s.assignment_id IN (SELECT id FROM assignments WHERE class_id = ?)
     LEFT JOIN assignments a ON a.id = s.assignment_id
     WHERE e.class_id = ? AND e.role = 'student'
     GROUP BY u.id ORDER BY u.name`,
    id, new Date().toISOString(), id, id
  ) : [];
  const kids = role === "parent" ? await all<{ id: string; name: string; avatar_color: string }>(
    `SELECT u.id, u.name, u.avatar_color FROM enrollments e JOIN users u ON u.id = e.user_id
     JOIN parent_links pl ON pl.student_id = u.id AND pl.parent_id = ? AND pl.status = 'verified'
     WHERE e.class_id = ?`, user.id, id
  ) : [];
  const canPostResources = canManage || role === "teacher";
  type Resource = { id: string; owner_id: string; title: string; body: string | null; meta: string | null; created_at: string; owner_name: string };
  const resourceRows = manageTab ? [] : await all<Resource>(
    `SELECT r.id, r.owner_id, r.title, r.body, r.meta, r.created_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'class_resource' AND r.school_id = ? AND r.meta::jsonb ->> 'class_id' = ?
     ORDER BY r.created_at DESC`, cls.school_id, id
  );
  const resources = resourceRows.map((r) => {
    let meta: { url?: string | null } = {};
    try { meta = JSON.parse(r.meta || "{}"); } catch {}
    return { ...r, url: meta.url || null };
  });
  const groupRows = canManage && !manageTab ? await all<{ id: string; title: string; meta: string | null; created_at: string }>(
    `SELECT id, title, meta, created_at FROM records
     WHERE app = 'class_group' AND school_id = ? AND meta::jsonb ->> 'class_id' = ? ORDER BY created_at`, cls.school_id, id
  ) : [];
  const studentNames = new Map(students.map((s) => [s.id, s.name]));
  const groups = groupRows.map((g) => {
    let meta: { members?: string[] } = {};
    try { meta = JSON.parse(g.meta || "{}"); } catch {}
    const members = (meta.members || []).filter((m) => typeof m === "string");
    return { ...g, members, member_names: members.map((m) => studentNames.get(m) || "Former student") };
  });
  type Participation = { id: string; owner_id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; created_at: string };
  const participationRows = !manageTab && (canManage || role === "student" || role === "parent")
    ? await all<Participation>(
      `SELECT id, owner_id, title, subtitle, body, meta, created_at FROM records
       WHERE app = 'class_participation' AND school_id = ? AND meta::jsonb ->> 'class_id' = ? ORDER BY created_at DESC`, cls.school_id, id
    )
    : [];
  const participationRecords = participationRows.map((r) => {
    let meta: { student_id?: string; points?: number; date?: string } = {};
    try { meta = JSON.parse(r.meta || "{}"); } catch {}
    return { ...r, student_id: meta.student_id || "", points: Number(meta.points || 0), date: meta.date || r.created_at.slice(0, 10) };
  });
  const participants = canManage
    ? students.map((s) => ({ id: s.id, name: s.name, avatar_color: s.avatar_color }))
    : role === "student"
      ? students.filter((s) => s.id === user.id).map((s) => ({ id: s.id, name: s.name, avatar_color: s.avatar_color }))
      : kids;
  const participationFor = (studentId: string) => participationRecords.filter((r) => r.student_id === studentId);
  const participationTotal = (studentId: string) => participationFor(studentId).reduce((n, r) => n + r.points, 0);

  // Classroom management toolkit records for the Manage tab.
  const manageRows = new Map<string, ManageRow[]>();
  let manageHistory: Array<{ id: string; action: string; target: string | null; actor_name: string | null; created_at: string }> = [];
  if (manageTab) {
    const apps = ["class_setup_plan", "class_roster_note", "class_invitation", "class_resource", "class_group", "class_participation", "class_settings"];
    const appMarks = apps.map(() => "?").join(",");
    const rows = await all<ManageRow>(
      `SELECT r.id, r.app, r.title, r.subtitle, r.body, r.status, u.name AS owner_name, r.meta, r.created_at, r.updated_at
       FROM records r LEFT JOIN users u ON u.id = r.owner_id
       WHERE r.school_id = ? AND r.app IN (${appMarks}) AND (r.meta::jsonb ->> 'class_id') = ?
       ORDER BY r.updated_at DESC LIMIT 600`,
      cls.school_id, ...apps, id
    );
    const filtered = manageQuery
      ? rows.filter((row) => {
        const meta = parseClassMeta(row.meta);
        return [row.title, row.subtitle, row.body, row.owner_name, (meta.labels || []).join(" "), String(meta.review?.note || "")]
          .some((value) => String(value || "").toLowerCase().includes(manageQuery));
      })
      : rows;
    for (const row of filtered) {
      const bucket = manageRows.get(row.app) || [];
      bucket.push(row);
      manageRows.set(row.app, bucket);
    }
    const targets = rows.map((row) => row.id);
    const targetMarks = targets.length ? targets.map(() => "?").join(",") : "NULL";
    manageHistory = await all<{ id: string; action: string; target: string | null; actor_name: string | null; created_at: string }>(
      `SELECT a.id, a.action, a.target, u.name AS actor_name, a.created_at
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND (a.action LIKE 'class.setup.%' OR a.action LIKE 'class.roster.%'
         OR a.action LIKE 'class.invite.%' OR a.action LIKE 'class.resource.%' OR a.action LIKE 'class.group.%'
         OR a.action LIKE 'class.participation.%' OR a.action LIKE 'class.settings.%')
         AND (a.target = ? OR a.target IN (${targetMarks}))
       ORDER BY a.created_at DESC LIMIT 40`,
      cls.school_id, id, ...targets
    );
  }

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} /><span>{cls.name}</span></div>
      <div className="hero mb-3" style={{ background: `linear-gradient(120deg, ${cls.color} 0%, #0b1f3f 130%)` }}>
        <div className="row wrap" style={{ marginBottom: 8 }}>
          <span className="badge">{cls.subject}</span><span className="badge">{cls.term || "Current term"}</span>
          {canManage ? <span className="badge">Join code: {cls.join_code}</span> : null}
        </div>
        <div className="row-between wrap" style={{ gap: 12 }}>
          <div>
            <h1>{cls.name}</h1>
            <p>{cls.teacher_name} · {cls.room || "No room"} · {cls.period || cls.section || ""} · {students.length} students</p>
          </div>
          <div className="row wrap">
            <Link href={`/connect${classThread ? `/${classThread.id}` : ""}`} className="btn" style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}><Icon name="connect" /> Class messages</Link>
            <Link href="/assignments" className="btn" style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}><Icon name="assignments" /> Assignments</Link>
            {canManage || role === "student" || role === "parent" ? <Link href={`/classroom/${id}/routines`} className="btn" style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}><Icon name="classroom" /> Routines</Link> : null}
            {canManage || role === "student" || role === "parent" ? <Link href={`/classroom/${id}/discussion`} className="btn" style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}><Icon name="connect" /> Discussion</Link> : null}
            {canManage || role === "student" || role === "parent" ? <Link href={`/classroom/${id}/spaces`} className="btn" style={{ background: "rgba(255,255,255,.12)", borderColor: "rgba(255,255,255,.2)", color: "#fff" }}><Icon name="classroom" /> Spaces</Link> : null}
          </div>
        </div>
      </div>

      {sp.error ? <div className="alert alert-danger mb-2">{sp.error}</div> : null}
      {sp.saved ? <div className="alert alert-success mb-2">{tab === "attendance" ? "Attendance saved." : tab === "resources" ? "Class resource published." : tab === "participation" ? "Participation recorded." : "Saved."}</div> : null}

      <Tabs wrap items={[
        { href: `/classroom/${id}`, label: "Overview", active: tab === "overview" },
        { href: `/classroom/${id}?tab=assignments`, label: "Assignments", active: tab === "assignments", count: assignments.length },
        { href: `/classroom/${id}?tab=roster`, label: "Roster", active: tab === "roster", count: students.length },
        { href: `/classroom/${id}?tab=resources`, label: "Resources", active: tab === "resources", count: resources.length },
        ...(canManage ? [{ href: `/classroom/${id}?tab=groups`, label: "Groups", active: tab === "groups", count: groups.length }] : []),
        ...(canManage || role === "student" || role === "parent" ? [{ href: `/classroom/${id}?tab=participation`, label: "Participation", active: tab === "participation" }] : []),
        ...(canManage || role === "student" || role === "parent" ? [{ href: `/classroom/${id}?tab=attendance`, label: "Attendance", active: tab === "attendance" }] : []),
        ...(canManage ? [{ href: `/classroom/${id}?tab=settings`, label: "Settings", active: tab === "settings" }] : []),
        ...(canManage ? [{ href: `/classroom/${id}?tab=manage`, label: "Manage", active: tab === "manage" }] : []),
      ]} />

      {showLive ? <div className="mb-3"><LiveClassroomMount classId={id} currentUserId={user.id} /></div> : null}

      {tab === "overview" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <div className="grid grid-3">
              <Stat label="Students" value={students.length} icon="users" />
              <Stat label="Class average" value={gradeAvg?.avg != null ? `${Math.round(gradeAvg.avg)}%` : "—"} hint={letter(gradeAvg?.avg ?? null)} icon="progress" tone="green" />
              <Stat label="Attendance" value={attendanceRate != null ? `${attendanceRate}%` : "—"} hint="All recorded days" icon="attendance" tone="amber" />
            </div>
            <Card>
              <CardHeader title="Recent assignments" action={<Link href={`/classroom/${id}?tab=assignments`} className="btn btn-sm">All</Link>} />
              {assignments.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Assignment</th><th>Due</th><th>{canManage ? "Submitted" : "Status"}</th></tr></thead>
                    <tbody>
                      {assignments.slice(0, 6).map((a) => (
                        <tr key={a.id}>
                          <td><Link href={`/assignments/${a.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{a.title}</Link><div className="tiny muted">{a.type} · {a.points} pts</div></td>
                          <td>{formatDate(a.due_at)}</td>
                          <td>{canManage ? <span>{a.submitted_count}/{students.length} submitted · {a.graded_count} graded</span> : a.submission_status === "graded" ? <Badge tone="green">{a.grade}/{a.points}</Badge> : a.submission_status ? <Badge tone="amber">Submitted</Badge> : <DueBadge due={a.due_at} />}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty icon="assignments" title="No assignments yet" message={canManage ? "Create the first assignment in the Assignments tab." : "Your teacher has not posted an assignment yet."} />}
            </Card>
            <Card>
              <CardHeader title="Class messages" subtitle="School-controlled communication" action={<Link href={`/connect${classThread ? `/${classThread.id}` : ""}`} className="btn btn-sm">Open</Link>} />
              <div className="list">
                {announcements.length ? announcements.map((m) => (
                  <div key={m.id} className="list-item">
                    <div className="list-icon"><Icon name="connect" /></div>
                    <div><div className="title">{m.sender}</div><div className="sub" style={{ whiteSpace: "pre-line" }}>{m.body.slice(0, 220)}</div><div className="tiny muted" style={{ marginTop: 2 }}>{formatDateTime(m.created_at)}</div></div>
                  </div>
                )) : <div className="card-body small muted">No class messages yet. The class conversation is created from Connect.</div>}
              </div>
            </Card>
            {kids.length ? (
              <Card>
                <CardHeader title="Your children in this class" />
                <div className="card-body stack-sm">
                  {kids.map((k) => <div key={k.id} className="row"><Avatar name={k.name} color={k.avatar_color} /><div style={{ flex: 1 }}><strong className="small">{k.name}</strong></div><Link href="/progress" className="btn btn-sm">Progress</Link></div>)}
                </div>
              </Card>
            ) : null}
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Class details" />
              <div className="card-body stack-sm small">
                <div className="row-between"><span>Teacher</span><strong>{cls.teacher_name}</strong></div>
                <div className="row-between"><span>Room</span><span>{cls.room || "—"}</span></div>
                <div className="row-between"><span>Period</span><span>{cls.period || "—"}</span></div>
                <div className="row-between"><span>Term</span><span>{cls.term || "—"}</span></div>
                {role === "student" ? <div className="row-between"><span>Your attendance</span><span>{myAtt.length ? `${percent(myAtt.filter((a) => ["present", "late"].includes(a.status)).length, myAtt.length)}%` : "—"}</span></div> : null}
              </div>
            </Card>
            {(canManage || (settingsRow && classGuide.shareGuide)) ? (
              <Card>
                <CardHeader
                  title="Class guide"
                  subtitle={settingsRow ? (classGuide.updatedBy ? `Updated by ${classGuide.updatedBy}` : "Shared by your teacher") : "No guide published yet"}
                  action={canManage ? <Link href={`/classroom/${id}?tab=settings`} className="btn btn-sm">Edit</Link> : undefined}
                />
                <div className="card-body stack-sm small">
                  {settingsRow ? (
                    <>
                      {classGuide.syllabus ? <div><strong>Overview</strong><p style={{ margin: "3px 0 0", whiteSpace: "pre-wrap" }}>{classGuide.syllabus}</p></div> : null}
                      {classGuide.gradingPolicy ? <div><strong>Grading</strong><p style={{ margin: "3px 0 0", whiteSpace: "pre-wrap" }}>{classGuide.gradingPolicy}</p></div> : null}
                      <div className="row-between"><span>Late work</span><Badge>{classGuide.latePolicy === "penalty" ? "Accepted with penalty" : classGuide.latePolicy === "not_accepted" ? "Not accepted" : "Accepted"}</Badge></div>
                      {classGuide.familyNote ? <div><strong>For families</strong><p style={{ margin: "3px 0 0", whiteSpace: "pre-wrap" }}>{classGuide.familyNote}</p></div> : null}
                    </>
                  ) : <p style={{ margin: 0 }}>The teacher has not published a class guide. Class messages and assignments remain available.</p>}
                </div>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Upcoming" />
              <div className="card-body stack-sm">
                {events.length ? events.map((e) => (
                  <div key={e.id} className="row small" style={{ alignItems: "flex-start" }}>
                    <Icon name="calendar" />
                    <div><strong>{e.title}</strong><div className="tiny muted">{formatDateTime(e.starts_at)} · {e.location || ""}</div></div>
                  </div>
                )) : <p className="small muted">No upcoming class events.</p>}
              </div>
            </Card>
            {staff.length ? (
              <Card>
                <CardHeader title="Teaching team" />
                <div className="card-body stack-sm">
                  <div className="row"><Avatar name={cls.teacher_name} color={cls.color} size="sm" /><span className="small">{cls.teacher_name}</span><Badge tone="blue">teacher</Badge></div>
                  {staff.map((s) => <div key={s.id} className="row"><Avatar name={s.name} color={s.avatar_color} size="sm" /><span className="small">{s.name}</span><Badge>{s.role.replace("_", " ")}</Badge></div>)}
                </div>
              </Card>
            ) : null}
          </div>
        </div>
      ) : null}

      {tab === "assignments" ? (
        <div className="grid grid-wide">
          <div className="stack">
            {canManage ? (
              <Card>
                <CardHeader title="Create an assignment" subtitle="Students and verified guardians are notified." />
                <form action={createAssignment}>
                  <div className="card-body">
                    <input type="hidden" name="class_id" value={id} />
                    <Field label="Title" htmlFor="title" required><input id="title" name="title" required placeholder="e.g. Cell Structure Lab Report" /></Field>
                    <Field label="Instructions" htmlFor="instructions"><textarea id="instructions" name="instructions" rows={4} placeholder="What should students do?" /></Field>
                    <div className="form-grid">
                      <Field label="Type" htmlFor="type"><select id="type" name="type"><option value="homework">Homework</option><option value="lab">Lab</option><option value="worksheet">Worksheet</option><option value="project">Project</option><option value="reading">Reading</option><option value="quiz">Quiz prep</option></select></Field>
                      <Field label="Points" htmlFor="points"><input id="points" name="points" type="number" min="1" max="1000" defaultValue={100} /></Field>
                    </div>
                    <div className="form-grid">
                      <Field label="Due date" htmlFor="due_at"><input id="due_at" name="due_at" type="datetime-local" /></Field>
                      <label className="check" style={{ marginTop: 24 }}><input type="checkbox" name="allow_late" defaultChecked /> Accept late submissions</label>
                    </div>
                    <Field label="Rubric (optional)" htmlFor="rubric" hint="One criterion per line: Criterion | Points. The total cannot exceed the assignment points.">
                      <textarea id="rubric" name="rubric" rows={3} placeholder={"Argument | 40\nEvidence | 40\nWriting | 20"} />
                    </Field>
                    <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create assignment</button>
                  </div>
                </form>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="All assignments" subtitle={`${assignments.length} posted`} />
              {assignments.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Assignment</th><th>Due</th><th>Points</th><th>{canManage ? "Progress" : "Status"}</th></tr></thead>
                    <tbody>
                      {assignments.map((a) => (
                        <tr key={a.id}>
                          <td><Link href={`/assignments/${a.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{a.title}</Link><div className="tiny muted">{a.type}</div></td>
                          <td>{formatDate(a.due_at)}</td>
                          <td className="num">{a.points}</td>
                          <td>{canManage ? <span className="small">{a.submitted_count}/{students.length} · {a.graded_count} graded</span> : a.submission_status === "graded" ? <Badge tone="green">{a.grade}/{a.points}</Badge> : a.submission_status ? <Badge tone="amber">Submitted</Badge> : <DueBadge due={a.due_at} />}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <Empty icon="assignments" title="No assignments" />}
            </Card>
          </div>
          <Card>
            <CardHeader title="Class gradebook" subtitle={canManage ? "Live grades across graded work" : "Your visible grade summary"} />
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Student</th><th>Average</th><th>Missing</th></tr></thead>
                <tbody>
                  {canManage ? classGradebook.map((g) => (
                    <tr key={g.student_id}><td>{g.name}</td><td><Badge tone={g.avg != null && g.avg >= 70 ? "green" : g.avg != null ? "amber" : "default"}>{g.avg != null ? `${Math.round(g.avg)}%` : "—"}</Badge></td><td>{g.missing}</td></tr>
                  )) : students.slice(0, 1).map((s) => <tr key={s.id}><td>{s.name}</td><td>{gradeAvg?.avg != null ? `${Math.round(gradeAvg.avg)}%` : "—"}</td><td>—</td></tr>)}
                  {canManage && !classGradebook.length ? <tr><td colSpan={3} className="muted">No students enrolled.</td></tr> : null}
                </tbody>
              </table>
            </div>
            {canManage ? <div className="card-foot"><Link href="/reports" className="small">Open full reports</Link></div> : null}
          </Card>
        </div>
      ) : null}

      {tab === "roster" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Roster" subtitle={`${students.length} students, ${staff.length} staff`} action={canManage ? <span className="badge badge-blue">Code {cls.join_code}</span> : undefined} />
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Name</th><th>Role</th>{canManage ? <th>Email</th> : null}<th></th></tr></thead>
                <tbody>
                  {[...staff, ...students].map((r) => (
                    <tr key={r.id}>
                      <td><span className="avatar-name"><Avatar name={r.name} color={r.avatar_color} size="sm" /><span><strong>{r.name}</strong><span>{r.grade_level || ""}</span></span></span></td>
                      <td><Badge tone={r.role === "student" ? "blue" : "purple"}>{r.role.replace("_", " ")}</Badge></td>
                      {canManage ? <td className="small muted">{r.email}</td> : null}
                      <td>{canManage && r.role !== "student" ? null : canManage ? <form action={removeClassMember}><input type="hidden" name="class_id" value={id} /><input type="hidden" name="user_id" value={r.id} /><button className="btn btn-sm btn-ghost" type="submit">Remove</button></form> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card>
            <CardHeader title="Roster access" />
            <div className="card-body small muted stack-sm">
              <p>Student email addresses are hidden from classmates. Staff in the same school can view the roster.</p>
              <p>Guardians only see a child after the school verifies the family link.</p>
              <p>Students join with the class code; they cannot add other students.</p>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "resources" ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Class resources" subtitle={`${resources.length} link${resources.length === 1 ? "" : "s"} and note${resources.length === 1 ? "" : "s"} shared with this class`} />
              {resources.length ? (
                <div className="list">
                  {resources.map((r) => (
                    <div key={r.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name={r.url ? "link" : "docs"} /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">
                          {r.url ? <a href={r.url} target="_blank" rel="noreferrer" style={{ color: "var(--blue)" }}>{r.title}</a> : r.title}
                        </div>
                        {r.body ? <div className="sub" style={{ whiteSpace: "pre-line" }}>{r.body}</div> : null}
                        <div className="tiny muted" style={{ marginTop: 3 }}>Shared by {r.owner_name} · {formatDateTime(r.created_at)}</div>
                      </div>
                      {canManage || r.owner_id === user.id ? (
                        <form action={deleteClassResource}>
                          <input type="hidden" name="class_id" value={id} />
                          <input type="hidden" name="resource_id" value={r.id} />
                          <button className="icon-btn" type="submit" aria-label={`Remove ${r.title}`} title="Remove resource"><Icon name="trash" size={15} /></button>
                        </form>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : <Empty icon="library" title="No class resources yet" message={canPostResources ? "Share a link or a note for this class." : "Your teacher has not shared a class resource yet."} />}
            </Card>
          </div>
          <div className="stack">
            {canPostResources ? (
              <Card>
                <CardHeader title="Share a resource" subtitle="Visible only to this class." />
                <form action={createClassResource}>
                  <input type="hidden" name="class_id" value={id} />
                  <div className="card-body">
                    <Field label="Title" htmlFor="resource-title" required><input id="resource-title" name="title" placeholder="e.g. Chapter 4 review guide" required /></Field>
                    <Field label="Link (optional)" htmlFor="resource-url"><input id="resource-url" name="url" type="url" placeholder="https://…" /></Field>
                    <Field label="Description" htmlFor="resource-body"><textarea id="resource-body" name="body" rows={4} placeholder="What is this resource for?" /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Publish resource</button>
                  </div>
                </form>
              </Card>
            ) : null}
            <Card>
              <CardHeader title="Class-only access" />
              <div className="card-body small muted stack-sm">
                <p>Resources are stored against this class and shown only to enrolled students, the teaching team, verified guardians, and school administrators.</p>
                <p>Links open in a new tab. Schoolink does not fetch the destination or track who clicks.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "groups" && canManage ? (
        <div className="grid grid-wide">
          <div className="stack">
            <Card>
              <CardHeader title="Class groups" subtitle={`${groups.length} group${groups.length === 1 ? "" : "s"} saved for this class`} />
              {groups.length ? (
                <div className="list">
                  {groups.map((g) => (
                    <div key={g.id} className="list-item" style={{ alignItems: "flex-start" }}>
                      <div className="list-icon"><Icon name="users" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title">{g.title}</div>
                        <div className="sub">{g.member_names.join(", ") || "No members"}</div>
                        <div className="tiny muted" style={{ marginTop: 3 }}>{g.members.length} student{g.members.length === 1 ? "" : "s"} · created {formatDate(g.created_at)}</div>
                      </div>
                      <form action={deleteClassGroup}>
                        <input type="hidden" name="class_id" value={id} />
                        <input type="hidden" name="group_id" value={g.id} />
                        <button className="icon-btn" type="submit" aria-label={`Delete ${g.title}`} title="Delete group"><Icon name="trash" size={15} /></button>
                      </form>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="users" title="No groups yet" message="Choose students below, or split the class automatically." />}
            </Card>
            <Card>
              <CardHeader title="Create a group" subtitle="Pick the students who should work together." />
              <form action={createClassGroup}>
                <input type="hidden" name="class_id" value={id} />
                <div className="card-body">
                  <Field label="Group name" htmlFor="group-name" required><input id="group-name" name="name" placeholder="e.g. Lab team A" required /></Field>
                  <div className="field">
                    <label>Students</label>
                    <div className="stack-sm" style={{ maxHeight: 260, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 10, padding: 10 }}>
                      {students.map((s) => (
                        <label key={s.id} className="check"><input type="checkbox" name="members" value={s.id} /> {s.name}</label>
                      ))}
                      {!students.length ? <span className="small muted">No enrolled students.</span> : null}
                    </div>
                  </div>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create group</button>
                </div>
              </form>
            </Card>
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Split the class automatically" subtitle="Creates balanced groups and shuffles the order." />
              <form action={createClassGroup}>
                <input type="hidden" name="class_id" value={id} />
                <input type="hidden" name="auto_split" value="1" />
                <div className="card-body">
                  <Field label="Students per group" htmlFor="group-size">
                    <select id="group-size" name="group_size" defaultValue="4">
                      <option value="2">2 students</option>
                      <option value="3">3 students</option>
                      <option value="4">4 students</option>
                      <option value="5">5 students</option>
                      <option value="6">6 students</option>
                    </select>
                  </Field>
                  <button className="btn" type="submit"><Icon name="refresh" /> Create groups</button>
                  <p className="hint">The split uses every enrolled student once. You can delete a group at any time.</p>
                </div>
              </form>
            </Card>
            <Card>
              <CardHeader title="Group rules" />
              <div className="card-body small muted stack-sm">
                <p>Only the class teacher and school administrators can create or delete groups.</p>
                <p>Members must be enrolled students of this class. Students from another school or class cannot be added.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "participation" && (canManage || role === "student" || role === "parent") ? (
        <div className="grid grid-wide">
          <div className="stack">
            {canManage ? (
              <Card>
                <CardHeader title="Participation totals" subtitle="Points awarded by the teaching team for this class" />
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Student</th><th>Total</th><th>Awards</th><th>Latest note</th></tr></thead>
                    <tbody>
                      {participants.map((p) => {
                        const rows = participationFor(p.id);
                        const total = participationTotal(p.id);
                        return (
                          <tr key={p.id}>
                            <td><span className="avatar-name"><Avatar name={p.name} color={p.avatar_color} size="sm" /><strong>{p.name}</strong></span></td>
                            <td><Badge tone={total > 0 ? "green" : total < 0 ? "red" : "default"}>{total > 0 ? `+${total}` : total}</Badge></td>
                            <td>{rows.length}</td>
                            <td className="small muted">{rows[0]?.body || rows[0]?.title || "—"}</td>
                          </tr>
                        );
                      })}
                      {!participants.length ? <tr><td colSpan={4} className="muted">No students are enrolled yet.</td></tr> : null}
                    </tbody>
                  </table>
                </div>
              </Card>
            ) : participants.length ? participants.map((p) => {
              const rows = participationFor(p.id);
              const total = participationTotal(p.id);
              return (
                <Card key={p.id}>
                  <CardHeader title={`${p.name}'s participation`} action={<Badge tone={total > 0 ? "green" : total < 0 ? "red" : "default"}>{total > 0 ? `+${total}` : total} points</Badge>} />
                  {rows.length ? (
                    <div className="list">
                      {rows.slice(0, 12).map((r) => (
                        <div key={r.id} className="list-item" style={{ alignItems: "flex-start" }}>
                          <div className="list-icon"><Icon name="activity" /></div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="title">{r.title}</div>
                            {r.body ? <div className="sub">{r.body}</div> : null}
                            <div className="tiny muted" style={{ marginTop: 2 }}>{formatDate(r.date)}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : <Empty icon="activity" title="No participation records yet" message="Your teacher has not recorded participation for this class." />}
                </Card>
              );
            }) : <Card><Empty icon="users" title="No linked child" message="The school must verify your family link before participation appears." /></Card>}
          </div>
          <div className="stack">
            {canManage ? (
              <Card>
                <CardHeader title="Record participation" subtitle="Award or deduct points for one student." />
                <form action={saveParticipation}>
                  <input type="hidden" name="class_id" value={id} />
                  <div className="card-body">
                    <Field label="Student" htmlFor="participation-student" required>
                      <select id="participation-student" name="student_id" required>
                        <option value="">Choose a student</option>
                        {students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select>
                    </Field>
                    <Field label="Points (-5 to 5)" htmlFor="participation-points" required><input id="participation-points" name="points" type="number" min={-5} max={5} step={1} defaultValue={1} required /></Field>
                    <Field label="Note (optional)" htmlFor="participation-note"><input id="participation-note" name="note" placeholder="e.g. Led the group discussion" maxLength={300} /></Field>
                    <button className="btn btn-primary" type="submit"><Icon name="checkCircle" /> Save award</button>
                  </div>
                </form>
              </Card>
            ) : (
              <Card>
                <CardHeader title="How participation works" />
                <div className="card-body small muted stack-sm">
                  <p>The teaching team records points for contributions, teamwork, and class routines. Positive and negative points are both shown.</p>
                  <p>Only the class teacher and school administrators can change participation records. Students see their own history; verified guardians see their child's.</p>
                </div>
              </Card>
            )}
          </div>
        </div>
      ) : null}

      {tab === "attendance" ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Attendance" subtitle={`Class record for ${formatDate(attDate)}`} action={
              <form method="get" className="row" style={{ gap: 6 }}>
                <input type="hidden" name="tab" value="attendance" />
                <input type="date" name="date" defaultValue={attDate} max={today} style={{ width: 150 }} />
                <button className="btn btn-sm" type="submit">View</button>
              </form>
            } />
            {canManage ? (
              <form action={saveAttendance}>
                <input type="hidden" name="class_id" value={id} />
                <input type="hidden" name="date" value={attDate} />
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Student</th><th>Present</th><th>Late</th><th>Absent</th><th>Excused</th></tr></thead>
                    <tbody>
                      {students.map((s) => {
                        const current = attMap.get(s.id) || "present";
                        return (
                          <tr key={s.id}>
                            <td><span className="avatar-name"><Avatar name={s.name} color={s.avatar_color} size="sm" /><strong>{s.name}</strong></span></td>
                            {["present", "late", "absent", "excused"].map((st) => (
                              <td key={st}><input type="radio" name={`status_${s.id}`} value={st} defaultChecked={current === st} aria-label={`${s.name}: ${st}`} /></td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="card-foot row-between"><span className="small muted">Saving writes one record per student for this date.</span><button className="btn btn-primary" type="submit">Save attendance</button></div>
              </form>
            ) : role === "student" ? (
              <div className="list">{myAtt.length ? myAtt.map((a) => <div key={a.date} className="list-item"><div className="list-icon"><Icon name="attendance" /></div><div style={{ flex: 1 }}><div className="title">{formatDate(a.date)}</div></div><Badge tone={a.status === "present" ? "green" : a.status === "absent" ? "red" : "amber"}>{a.status}</Badge></div>) : <Empty icon="attendance" title="No attendance recorded" />}</div>
            ) : (
              <div className="list">
                {await Promise.all(kids.map(async (k) => {
                  const rows = await all<{ date: string; status: string }>("SELECT date, status FROM attendance WHERE class_id = ? AND student_id = ? ORDER BY date DESC LIMIT 10", id, k.id);
                  const present = rows.filter((r) => ["present", "late"].includes(r.status)).length;
                  return <div key={k.id} className="list-item"><Avatar name={k.name} color={k.avatar_color} size="sm" /><div style={{ flex: 1 }}><div className="title">{k.name}</div><div className="sub">{rows.length ? `${percent(present, rows.length)}% present · last ${rows.length} records` : "No records"}</div></div><Link href="/progress" className="btn btn-sm">Progress</Link></div>;
                }))}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Attendance summary" />
            <div className="card-body stack-sm">
              <Progress value={attendanceRate ?? 0} tone={(attendanceRate ?? 0) >= 90 ? "green" : "amber"} label="Class attendance (present or late)" />
              <div className="row-between small"><span>Records</span><strong>{attStats?.total ?? 0}</strong></div>
              <div className="row-between small"><span>Present or late</span><strong>{attStats?.present ?? 0}</strong></div>
              <p className="tiny muted">Attendance is visible to the class teacher, school administrators, the student, and verified guardians. Other students cannot see it.</p>
            </div>
          </Card>
        </div>
      ) : null}

      {tab === "settings" && canManage ? (
        <div className="stack mb-3">
          <Card>
            <CardHeader title="Class guide and policies" subtitle="Publish the syllabus, grading rules and a note for verified families. The guide is visible only inside this class." />
            <form action={saveClassSettings}>
              <input type="hidden" name="class_id" value={id} />
              <div className="card-body stack-sm">
                <Field label="Class overview" htmlFor="syllabus" hint="What the class covers and how it runs.">
                  <textarea id="syllabus" name="syllabus" rows={4} maxLength={4000} defaultValue={classGuide.syllabus} placeholder="Course outline, weekly routine, and expectations." />
                </Field>
                <Field label="Grading policy" htmlFor="grading_policy" hint="How grades are calculated and what feedback students receive.">
                  <textarea id="grading_policy" name="grading_policy" rows={3} maxLength={2000} defaultValue={classGuide.gradingPolicy} placeholder="e.g. 40% assignments, 30% labs, 30% assessments." />
                </Field>
                <div className="form-grid">
                  <Field label="Late work" htmlFor="late_policy">
                    <select id="late_policy" name="late_policy" defaultValue={classGuide.latePolicy}>
                      <option value="accept">Accepted</option><option value="penalty">Accepted with penalty</option><option value="not_accepted">Not accepted</option>
                    </select>
                  </Field>
                  <Field label="Note for families" htmlFor="family_note" hint="Visible to verified guardians and enrolled students when sharing is on.">
                    <input id="family_note" name="family_note" maxLength={1200} defaultValue={classGuide.familyNote} placeholder="How families can support this class." />
                  </Field>
                </div>
                <label className="check"><input type="checkbox" name="share_guide" defaultChecked={settingsRow ? classGuide.shareGuide : true} /> Show this guide to enrolled students and verified guardians</label>
                <label className="check"><input type="checkbox" name="notify_class" /> Notify the class and verified guardians that the guide changed</label>
                <div className="form-actions"><button className="btn btn-primary" type="submit"><Icon name="save" /> Save class guide</button></div>
              </div>
            </form>
          </Card>
          <div className="grid grid-wide">
            <Card>
              <CardHeader title="Guide readiness" subtitle="A quick review before sharing with families." />
              <div className="card-body stack-sm">
                <div className="row-between small"><span>Class overview</span><Badge tone={classGuide.syllabus ? "green" : "amber"}>{classGuide.syllabus ? "Ready" : "Missing"}</Badge></div>
                <div className="row-between small"><span>Grading policy</span><Badge tone={classGuide.gradingPolicy ? "green" : "amber"}>{classGuide.gradingPolicy ? "Ready" : "Missing"}</Badge></div>
                <div className="row-between small"><span>Late-work policy</span><Badge tone="green">{classGuide.latePolicy === "penalty" ? "Penalty" : classGuide.latePolicy === "not_accepted" ? "Not accepted" : "Accepted"}</Badge></div>
                <div className="row-between small"><span>Family sharing</span><Badge tone={classGuide.shareGuide ? "green" : "default"}>{classGuide.shareGuide ? "On" : "Off"}</Badge></div>
                <p className="tiny muted" style={{ margin: 0 }}>Only the class teacher or a school administrator can edit this guide. Co-teachers can read it on the overview.</p>
              </div>
            </Card>
            <Card>
              <CardHeader title="Settings history" subtitle="Creates, edits and class notifications are kept in the school audit log." />
              <div className="card-body">
                <p className="small muted" style={{ margin: "0 0 10px" }}>Open the separate class record to review saved guide changes.</p>
                <Link className="btn btn-sm" href={`/classroom/${id}/history`}><Icon name="activity" /> Open class history</Link>
              </div>
            </Card>
          </div>
        </div>
      ) : null}

      {tab === "settings" && canManage ? (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="Class settings" />
            <form action={updateClass}>
              <input type="hidden" name="class_id" value={id} />
              <div className="card-body">
                <div className="form-grid">
                  <Field label="Class name" htmlFor="name"><input id="name" name="name" defaultValue={cls.name} required /></Field>
                  <Field label="Subject" htmlFor="subject"><input id="subject" name="subject" defaultValue={cls.subject || ""} /></Field>
                </div>
                <div className="form-grid">
                  <Field label="Section" htmlFor="section"><input id="section" name="section" defaultValue={cls.section || ""} /></Field>
                  <Field label="Room" htmlFor="room"><input id="room" name="room" defaultValue={cls.room || ""} /></Field>
                </div>
                <div className="form-grid">
                  <Field label="Period" htmlFor="period"><input id="period" name="period" defaultValue={cls.period || ""} /></Field>
                  <Field label="Term" htmlFor="term"><input id="term" name="term" defaultValue={cls.term || ""} /></Field>
                </div>
                <Field label="Banner colour" htmlFor="color"><input id="color" name="color" type="color" defaultValue={cls.color} style={{ width: 60, height: 36, padding: 2 }} /></Field>
                <div className="form-actions">
                  <button className="btn btn-primary" type="submit">Save class</button>
                </div>
              </div>
            </form>
          </Card>
          <Card>
            <CardHeader title="Danger zone" />
            <div className="card-body">
              <p className="small muted">Archiving hides the class from active lists. Records stay available to administrators for school reporting.</p>
              <form action={archiveClass}><input type="hidden" name="class_id" value={id} /><button className="btn btn-danger" type="submit">Archive class</button></form>
            </div>
          </Card>
        </div>
      ) : null}
      {tab === "settings" && !canManage ? <Card><Empty icon="lock" title="Only the class teacher can change settings" /></Card> : null}

      {tab === "manage" && canManage ? (
        <div className="stack">
          <Card>
            <CardHeader title="Search classroom management records" subtitle="Filter setup plans, roster notes, invitations, resources, groups, participation and settings." />
            <form method="get" action={`/classroom/${id}`} className="card-body row wrap" style={{ alignItems: "end" }}>
              <input type="hidden" name="tab" value="manage" />
              <label className="field" style={{ flex: "1 1 240px", margin: 0 }}>
                <span>Search</span>
                <input name="q" defaultValue={sp.q || ""} placeholder="Search management records" />
              </label>
              <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
              {manageQuery ? <Link className="btn" href={`/classroom/${id}?tab=manage`}>Clear</Link> : null}
            </form>
          </Card>
          <ClassManagePanel
            classId={id}
            className={cls.name}
            students={students.map((student) => ({ id: student.id, name: student.name }))}
            staff={staff.map((member) => ({ id: member.id, name: member.name, role: member.role }))}
            setup={manageRows.get("class_setup_plan") || []}
            roster={manageRows.get("class_roster_note") || []}
            invites={manageRows.get("class_invitation") || []}
            resources={manageRows.get("class_resource") || []}
            groups={manageRows.get("class_group") || []}
            participation={manageRows.get("class_participation") || []}
            settings={manageRows.get("class_settings") || []}
            history={manageHistory}
          />
        </div>
      ) : null}
    </div>
  );
}
