import Link from "next/link";
import { requireUser, isStaff, ROLE_LABELS } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { classesFor } from "@/lib/queries";
import { Avatar, Badge, Card, Empty, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { toggleDirectoryContactAction } from "@/app/actions/directory-extra";

export const metadata = { title: "Directory" };

type Person = {
  id: string; name: string; email: string; role: string; avatar_color: string;
  grade_level: string | null; subjects: string | null; phone: string | null;
};

export default async function DirectoryPage({ searchParams }: { searchParams: Promise<{ q?: string; role?: string; saved?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const roleFilter = params.role || "";
  if (!user.school_id || user.role === "district_admin") {
    return <div className="fade-in"><PageHeader eyebrow="School community" title="Directory" subtitle="The directory is available inside a verified school." /><Card><Empty icon="lock" title="No school directory" message="District administrators cannot browse private school directories. Use district reports instead." /></Card></div>;
  }
  const allPeople = await all<Person>(
    "SELECT id, name, email, role, avatar_color, grade_level, subjects, phone FROM users WHERE school_id = ? AND status = 'active' ORDER BY role, name",
    user.school_id
  );
  const staffViewer = isStaff(user);
  const savedContacts = new Set((await all<{ title: string }>(
    "SELECT title FROM records WHERE app = 'directory_contact' AND owner_id = ? AND status = 'saved'", user.id
  )).map((row) => row.title));
  const classes = await classesFor(user);
  const myClassmateIds = new Set<string>([user.id]);
  if (user.role === "student") {
    for (const c of classes) {
      for (const row of await all<{ user_id: string }>("SELECT user_id FROM enrollments WHERE class_id = ? AND role = 'student'", c.id)) {
        myClassmateIds.add(row.user_id);
      }
    }
  }
  let visible = allPeople.filter((p) => {
    if (p.id === user.id) return true;
    if (staffViewer) return p.role !== "district_admin";
    if (user.role === "student") return ["teacher", "principal", "admin", "counselor", "librarian", "assistant", "substitute"].includes(p.role) || myClassmateIds.has(p.id);
    if (user.role === "parent") return ["teacher", "principal", "admin", "counselor", "assistant", "substitute"].includes(p.role);
    return false;
  });
  if (roleFilter) visible = visible.filter((p) => p.role === roleFilter);
  if (q) visible = visible.filter((p) => p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q) || (p.subjects || "").toLowerCase().includes(q));
  const teacherClasses = new Map<string, string[]>();
  for (const c of classes) {
    const list = teacherClasses.get(c.teacher_id) || [];
    list.push(c.name);
    teacherClasses.set(c.teacher_id, list);
  }
  const roleOptions = Array.from(new Set(allPeople.map((p) => p.role))).filter((r) => {
    if (staffViewer) return true;
    if (user.role === "parent") return ["teacher", "principal", "admin", "counselor", "assistant", "substitute"].includes(r);
    return ["teacher", "principal", "admin", "counselor", "librarian", "assistant", "substitute", "student"].includes(r);
  });
  const school = await one<{ name: string; city: string | null; country: string | null }>("SELECT name, city, country FROM schools WHERE id = ?", user.school_id);

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School community"
        title="Directory"
        subtitle={`${school?.name || "Your school"}${school?.city ? ` · ${school.city}` : ""}. Contact details follow your role and school policy.`}
        actions={<div className="row wrap"><a className="btn btn-sm" href="/api/directory/export"><Icon name="download" /> Contact report</a><Badge tone="blue"><Icon name="school" size={12} /> {visible.length} people</Badge></div>}
      />
      {params.saved ? <div className="mb-2"><div className="alert alert-success">Saved contacts updated.</div></div> : null}
      <Card className="mb-2">
        <form method="get" className="card-body row wrap" style={{ gap: 8 }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <label htmlFor="q" className="sr-only">Search people</label>
            <input id="q" name="q" defaultValue={params.q || ""} placeholder="Search by name, email, or subject…" />
          </div>
          <select name="role" defaultValue={roleFilter} aria-label="Filter by role" style={{ maxWidth: 200 }}>
            <option value="">All roles</option>
            {roleOptions.map((r) => <option key={r} value={r}>{ROLE_LABELS[r] || r}</option>)}
          </select>
          <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
          <Link href="/directory" className="btn">Reset</Link>
        </form>
      </Card>
      {visible.length ? (
        <div className="grid grid-auto">
          {visible.map((p) => {
            const classesTaught = teacherClasses.get(p.id) || [];
            const isMe = p.id === user.id;
            const showEmail = staffViewer || isMe || ["teacher", "principal", "admin", "counselor", "librarian"].includes(p.role);
            const showPhone = (staffViewer || isMe) && !!p.phone && p.role !== "student";
            return (
              <Card key={p.id}>
                <div className="card-body">
                  <div className="row" style={{ gap: 12, alignItems: "flex-start" }}>
                    <Avatar name={p.name} color={p.avatar_color} size="lg" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="truncate">{p.name}</strong>
                        {isMe ? <Badge tone="blue">You</Badge> : null}
                      </div>
                      <div className="small muted">{ROLE_LABELS[p.role] || p.role}{p.grade_level ? ` · ${p.grade_level}` : ""}</div>
                      {p.subjects ? <div className="tiny muted" style={{ marginTop: 2 }}>{p.subjects}</div> : null}
                      <div className="stack-sm" style={{ marginTop: 8 }}>
                        {showEmail ? <div className="tiny"><Icon name="send" size={11} /> <a href={`mailto:${p.email}`}>{p.email}</a></div> : null}
                        {showPhone ? <div className="tiny muted"><Icon name="connect" size={11} /> {p.phone}</div> : null}
                        {classesTaught.length ? (
                          <div className="tiny muted"><Icon name="classroom" size={11} /> {classesTaught.slice(0, 3).join(" · ")}{classesTaught.length > 3 ? ` +${classesTaught.length - 3}` : ""}</div>
                        ) : null}
                      </div>
                      {!isMe ? <div className="row wrap" style={{ marginTop: 9, gap: 5 }}>
                        <Link href="/connect" className="btn btn-sm"><Icon name="connect" /> New message</Link>
                        <form action={toggleDirectoryContactAction}>
                          <input type="hidden" name="target_id" value={p.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">{savedContacts.has(p.id) ? "Remove saved" : "Save contact"}</button>
                        </form>
                      </div> : null}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : <Card><Empty icon="directory" title="No people found" message="Try a different name or role filter." /></Card>}
      <Card className="mt-3">
        <div className="card-body small">
          <Icon name="shield" size={13} /> <strong>Privacy:</strong> students cannot see private phone numbers. Classmates see only school-approved contact fields. School membership is verified before any listing appears. Saved contacts are private to you.
        </div>
      </Card>
    </div>
  );
}
