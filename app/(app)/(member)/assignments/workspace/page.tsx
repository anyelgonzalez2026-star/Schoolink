import { redirect } from "next/navigation";
import { all } from "@/lib/db";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { AssignmentWorkspace, type WorkspaceRow } from "@/components/assignments/AssignmentWorkspace";
import { ASSIGNMENT_TOPICS, parseAssignmentMeta, topicByKey } from "@/lib/assignment-tools";

export const metadata = { title: "Assignment workspace" };
export const dynamic = "force-dynamic";

type ClassRow = { id: string; name: string };

export default async function AssignmentWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) redirect("/dashboard");
  const sp = await searchParams;
  const topic = topicByKey(sp.tab || "creation") || ASSIGNMENT_TOPICS[0];
  const q = (sp.q || "").trim().slice(0, 120);

  const classes = isSchoolAdmin(user)
    ? await all<ClassRow>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)
    : await all<ClassRow>(
      `SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 AND (
         teacher_id = ? OR id IN (
           SELECT class_id FROM enrollments WHERE user_id = ? AND role IN ('co_teacher','teacher') AND status = 'enrolled'
         )
       ) ORDER BY name`,
      user.school_id, user.id, user.id
    );
  const classIds = new Set(classes.map((cls) => cls.id));

  const apps = ASSIGNMENT_TOPICS.map((item) => item.app);
  const appMarks = apps.map(() => "?").join(",");
  const raw = await all<WorkspaceRow & { app: string } & { owner_id: string }>(
    `SELECT r.id, r.app, r.title, r.body, r.visibility, r.meta, r.owner_id, r.created_at, r.updated_at, u.name AS owner_name
     FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.school_id = ? AND r.app IN (${appMarks}) AND r.status = 'active'
     ORDER BY r.updated_at DESC LIMIT 400`,
    user.school_id, ...apps
  );

  const visible = raw.filter((row) => {
    if (isSchoolAdmin(user) || row.owner_id === user.id) return true;
    const meta = parseAssignmentMeta(row.meta);
    if ((meta.shared_with || []).includes(user.id)) return true;
    return !!meta.class_id && classIds.has(meta.class_id);
  });

  const topicCounts: Record<string, number> = {};
  for (const item of ASSIGNMENT_TOPICS) {
    topicCounts[item.key] = visible.filter((row) => row.app === item.app).length;
  }

  let rows = visible.filter((row) => row.app === topic.app);
  if (q) {
    const needle = q.toLowerCase();
    rows = rows.filter((row) => {
      const meta = parseAssignmentMeta(row.meta);
      return row.title.toLowerCase().includes(needle) ||
        (row.body || "").toLowerCase().includes(needle) ||
        (meta.labels || []).join(" ").toLowerCase().includes(needle) ||
        (meta.student_name || "").toLowerCase().includes(needle);
    });
  }

  const staff = await all<{ id: string; name: string; role: string }>(
    `SELECT id, name, role FROM users WHERE school_id = ? AND status = 'active' AND id <> ?
     AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin')
     ORDER BY name LIMIT 60`,
    user.school_id, user.id
  );

  const assignments = classIds.size
    ? await all<{ id: string; title: string; class_id: string }>(
      `SELECT id, title, class_id FROM assignments WHERE class_id IN (${[...classIds].map(() => "?").join(",")})
       ORDER BY created_at DESC LIMIT 200`,
      ...[...classIds]
    )
    : [];

  return (
    <AssignmentWorkspace
      topic={topic}
      topicCounts={topicCounts}
      q={q}
      rows={rows.slice(0, 200)}
      classes={classes}
      staff={staff}
      assignments={assignments}
      saved={sp.saved}
      error={sp.error}
    />
  );
}
