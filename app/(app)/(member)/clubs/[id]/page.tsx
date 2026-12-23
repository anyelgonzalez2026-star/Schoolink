import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { updateClub, deleteClub } from "@/app/actions/workspace";
import { joinClubSafeAction, leaveClubSafeAction, setClubOfficerAction, transferClubAction } from "@/app/actions/clubs-extra";
import { Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

type ClubRecord = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  meta: string | null; owner_name: string; updated_at: string;
};
type Meta = { members?: string[]; meeting?: string; advisor?: string; capacity?: number; officers?: Array<{ id: string; name: string; position: string }> };

export default async function ClubDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; saved?: string; joined?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const notice = await searchParams;
  const club = await one<ClubRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id
     WHERE r.id = ? AND r.app = 'clubs'`, id
  );
  if (!club || !user.school_id || user.school_id !== club.school_id || user.role === "district_admin") notFound();
  let meta: Meta = {};
  try { meta = JSON.parse(club.meta || "{}"); } catch {}
  const ids = Array.isArray(meta.members) ? meta.members.filter((m): m is string => typeof m === "string") : [];
  const members = ids.length
    ? await all<{ id: string; name: string; role: string; avatar_color: string; grade_level: string | null }>(
      `SELECT id, name, role, avatar_color, grade_level FROM users WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY name`, ...ids
    )
    : [];
  const isMember = ids.includes(user.id);
  const canManage = club.owner_id === user.id || isSchoolAdmin(user);
  const capacity = Number(meta.capacity || 0);
  const officers = Array.isArray(meta.officers) ? meta.officers.filter((officer) => officer && typeof officer.id === "string" && typeof officer.position === "string") : [];
  const officerFor = new Map(officers.map((officer) => [officer.id, officer.position]));
  const full = capacity > 0 && members.length >= capacity;
  const history = await all<{ action: string; created_at: string }>(
    "SELECT action, created_at FROM audit_logs WHERE target = ? AND school_id = ? AND action LIKE 'club.%' ORDER BY created_at DESC LIMIT 10",
    club.id, club.school_id
  );
  const advisors = canManage
    ? await all<{ id: string; name: string }>(
      "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role IN ('teacher','principal','admin','librarian','counselor','assistant','substitute') AND id != ? ORDER BY name",
      club.school_id, user.id
    )
    : [];
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/clubs">Clubs</Link><Icon name="chevron-right" size={12} /><span>{club.title}</span></div>
      {notice.error ? <div className="alert alert-danger mb-2">{notice.error}</div> : null}
      {notice.saved || notice.joined ? <div className="alert alert-success mb-2">{notice.joined ? "You joined the club." : "Club record saved."}</div> : null}
      <PageHeader
        eyebrow="School club"
        title={club.title}
        subtitle={String(meta.meeting || club.subtitle || "Meeting time not set")}
        actions={
          <div className="row">
            {!isMember ? (
              full ? <Badge tone="amber">Membership full</Badge> : <form action={joinClubSafeAction}><input type="hidden" name="club_id" value={club.id} /><button className="btn btn-primary" type="submit"><Icon name="plus" /> Join club</button></form>
            ) : club.owner_id !== user.id ? (
              <form action={leaveClubSafeAction}><input type="hidden" name="club_id" value={club.id} /><button className="btn" type="submit">Leave club</button></form>
            ) : <Badge tone="blue">You advise this club</Badge>}
            {canManage ? <a className="btn btn-sm" href="#manage"><Icon name="edit" /> Manage</a> : null}
            {canManage ? <a className="btn btn-sm" href="/api/clubs/export"><Icon name="download" /> Report</a> : null}
          </div>
        }
      />
      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="About this club" subtitle={`Advisor: ${String(meta.advisor || club.owner_name)}`} />
            <div className="card-body">
              <p className="small" style={{ whiteSpace: "pre-wrap" }}>{club.body || "No description yet."}</p>
              <div className="row wrap mt-2">
                <Badge tone="blue"><Icon name="clubs" size={11} /> {members.length} member{members.length === 1 ? "" : "s"}</Badge>
                {meta.meeting ? <Badge><Icon name="calendar" size={11} /> {String(meta.meeting)}</Badge> : null}
                {capacity ? <Badge><Icon name="users" size={11} /> limit {capacity}</Badge> : null}
              </div>
              {capacity ? <div className="mt-2"><Progress value={(members.length / capacity) * 100} label="Membership against planning limit" /></div> : null}
            </div>
          </Card>

          <Card>
            <CardHeader title="Members" subtitle={`${members.length} with a saved membership`} />
            {members.length ? (
              <div className="list">
                {members.map((m) => (
                  <div key={m.id} className="list-item" style={{ alignItems: "center" }}>
                    <Avatar name={m.name} color={m.avatar_color} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{m.name}</div>
                      <div className="sub">{m.role.replace("_", " ")}{m.grade_level ? ` · ${m.grade_level}` : ""}</div>
                    </div>
                    {m.id === club.owner_id ? <Badge tone="purple">Advisor</Badge> : officerFor.has(m.id) ? <Badge tone="blue">{officerFor.get(m.id)}</Badge> : m.id === user.id ? <Badge tone="blue">You</Badge> : null}
                  </div>
                ))}
              </div>
            ) : <Empty icon="users" title="No saved memberships" message="Join the club to become the first recorded member. A seeded club may show a reported count without a member roster." />}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Club details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>School</span><span>{user.school_name}</span></div>
              <div className="row-between"><span>Advisor</span><span>{String(meta.advisor || club.owner_name)}</span></div>
              <div className="row-between"><span>Meeting</span><span>{String(meta.meeting || "Not set")}</span></div>
              <div className="row-between"><span>Members</span><span>{members.length}</span></div>
              <div className="row-between"><span>Your status</span><Badge tone={isMember ? "green" : "default"}>{isMember ? "Member" : "Not a member"}</Badge></div>
            </div>
          </Card>
          {canManage ? (
            <Card>
              <CardHeader title="Officers" subtitle="Give members a saved club role." />
              <div className="card-body stack-sm">
                {members.length ? members.map((member) => (
                  <form action={setClubOfficerAction} key={member.id} className="row wrap" style={{ gap: 6 }}>
                    <input type="hidden" name="club_id" value={club.id} />
                    <input type="hidden" name="member_id" value={member.id} />
                    <span className="small" style={{ flex: 1, minWidth: 120 }}>{member.name}</span>
                    <select name="position" defaultValue={officerFor.get(member.id) || ""} aria-label={`Officer position for ${member.name}`} style={{ maxWidth: 160 }}>
                      <option value="">Member</option><option value="President">President</option><option value="Vice President">Vice President</option><option value="Secretary">Secretary</option><option value="Treasurer">Treasurer</option>
                    </select>
                    <button className="btn btn-sm" type="submit">Save</button>
                  </form>
                )) : <p className="small muted" style={{ margin: 0 }}>No members yet.</p>}
              </div>
            </Card>
          ) : null}
          {canManage ? (
            <Card id="manage">
              <CardHeader title="Manage club" subtitle="Only the advisor and school administrators can edit." />
              <form action={updateClub}>
                <div className="card-body">
                  <input type="hidden" name="club_id" value={club.id} />
                  <Field label="Club name" htmlFor="edit_title" required><input id="edit_title" name="title" defaultValue={club.title} required maxLength={120} /></Field>
                  <Field label="Meeting time and place" htmlFor="edit_meeting"><input id="edit_meeting" name="meeting" defaultValue={String(meta.meeting || "")} maxLength={200} /></Field>
                  <Field label="Description" htmlFor="edit_description"><textarea id="edit_description" name="description" rows={4} defaultValue={club.body || ""} maxLength={3000} /></Field>
                  <button className="btn btn-primary btn-sm" type="submit"><Icon name="save" /> Save changes</button>
                </div>
              </form>
              <div className="card-foot stack-sm">
                <form action={transferClubAction} className="row wrap" style={{ gap: 6 }}>
                  <input type="hidden" name="club_id" value={club.id} />
                  <select name="advisor_id" aria-label="New club advisor" required style={{ flex: 1, minWidth: 170 }}>
                    <option value="">Choose a new advisor</option>
                    {advisors.map((advisor) => <option key={advisor.id} value={advisor.id}>{advisor.name}</option>)}
                  </select>
                  <button className="btn btn-sm" type="submit">Transfer club</button>
                </form>
                <form action={deleteClub}>
                  <input type="hidden" name="club_id" value={club.id} />
                  <button className="btn btn-sm btn-danger" type="submit"><Icon name="trash" /> Close and delete club</button>
                </form>
              </div>
            </Card>
          ) : null}
          {history.length ? (
            <Card>
              <CardHeader title="Club history" subtitle="Recent changes and memberships." />
              <div className="list">
                {history.map((entry, index) => (
                  <div key={`${entry.created_at}-${index}`} className="list-item">
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div><div className="title tiny">{entry.action.replace("club.", "").replaceAll(".", " · ")}</div><div className="sub">{formatDateTime(entry.created_at)}</div></div>
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
