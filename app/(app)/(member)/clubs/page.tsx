import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { createClub } from "@/app/actions/workspace";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Clubs" };

type ClubRow = { id: string; title: string; subtitle: string | null; body: string | null; meta: string | null; owner_name: string };

function memberIds(meta: string | null): string[] {
  try {
    const parsed = JSON.parse(meta || "{}") as { members?: unknown };
    return Array.isArray(parsed.members) ? parsed.members.filter((m): m is string => typeof m === "string") : [];
  } catch { return []; }
}

export default async function ClubsPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string; saved?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const query = (params.q || "").trim().toLowerCase();
  const clubs = user.school_id && user.role !== "district_admin"
    ? await all<ClubRow>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.meta, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'clubs' AND r.school_id = ? AND r.visibility = 'school' ORDER BY r.title`, user.school_id
    )
    : [];
  const matching = query
    ? clubs.filter((club) => `${club.title} ${club.body || ""} ${club.subtitle || ""}`.toLowerCase().includes(query))
    : clubs;
  const joined = clubs.filter((c) => memberIds(c.meta).includes(user.id));
  const advised = clubs.filter((c) => c.owner_name && c.meta && (() => { try { return JSON.parse(c.meta || "{}").advisor === user.name; } catch { return false; } })());
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="School community"
        title="Clubs"
        subtitle="Find a club, meet the advisor, and join. Membership is stored in your school workspace."
        actions={<div className="row wrap">
          {isStaff(user) && user.role !== "district_admin" ? <a className="btn btn-sm" href="/api/clubs/export"><Icon name="download" /> Club report</a> : null}
          {isStaff(user) && user.role !== "district_admin" ? <a className="btn btn-primary" href="#create-club"><Icon name="plus" /> Create club</a> : null}
        </div>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Club details saved.</Alert></div> : null}
      <form method="get" className="row wrap mb-2" style={{ gap: 8 }}>
        <input name="q" defaultValue={params.q || ""} placeholder="Search clubs" aria-label="Search clubs" style={{ flex: 1, minWidth: 200 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {query ? <Link href="/clubs" className="btn btn-sm">Reset</Link> : null}
      </form>

      <div className="grid grid-4 mb-3">
        <Stat label="School clubs" value={clubs.length} hint="Open to your school" icon="clubs" />
        <Stat label="Your clubs" value={joined.length} hint="Memberships" icon="checkCircle" tone="green" />
        <Stat label="You advise" value={advised.length} hint="Managed by you" icon="badgeCheck" tone="purple" />
        <Stat label="School" value={user.school_name || "—"} hint="Club data is school-scoped" icon="school" />
      </div>

      {matching.length ? (
        <div className="grid grid-auto mb-3">
          {matching.map((c) => {
            const ids = memberIds(c.meta);
            let meta: Record<string, unknown> = {};
            try { meta = JSON.parse(c.meta || "{}"); } catch {}
            return (
              <Card key={c.id}>
                <div className="card-body">
                  <div className="row-between" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="clubs" /></div>
                    {ids.includes(user.id) ? <Badge tone="green">Joined</Badge> : <Badge>Open</Badge>}
                  </div>
                  <h3 style={{ fontSize: 15, margin: "10px 0 3px" }}>{c.title}</h3>
                  <div className="small muted">{String(meta.meeting || c.subtitle || "Meeting time not set")}</div>
                  <p className="small muted" style={{ margin: "8px 0", minHeight: 36 }}>{c.body ? `${c.body.slice(0, 110)}${c.body.length > 110 ? "…" : ""}` : "No description yet."}</p>
                  <div className="row-between">
                    <span className="tiny muted">{ids.length} member{ids.length === 1 ? "" : "s"} · {String(meta.advisor || c.owner_name)}</span>
                    <Link href={`/clubs/${c.id}`} className="btn btn-sm">Open <Icon name="arrowRight" /></Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mb-3"><Empty icon="clubs" title={query ? "No matching clubs" : "No clubs yet"} message={query ? "Try another club name or meeting time." : isStaff(user) ? "Create the first club for your school." : "Clubs will appear here when staff create them."} /></Card>
      )}

      {isStaff(user) && user.role !== "district_admin" ? (
        <Card id="create-club">
          <CardHeader title="Create a club" subtitle="You become the advisor and first member. Students can join from the club page." />
          <form action={createClub}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Club name" htmlFor="club_title" required><input id="club_title" name="title" required maxLength={120} placeholder="e.g. Robotics Club" /></Field>
                <Field label="Meeting time and place" htmlFor="club_meeting"><input id="club_meeting" name="meeting" maxLength={200} placeholder="Thursdays, 3:30 PM, Room 118" /></Field>
              </div>
              <Field label="Description" htmlFor="club_description"><textarea id="club_description" name="description" rows={3} maxLength={3000} placeholder="What does this club do?" /></Field>
              <Field label="Member limit" htmlFor="club_capacity" hint="New members cannot join after the limit is reached."><input id="club_capacity" name="capacity" type="number" min={1} max={999} defaultValue={40} /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="clubs" /> Create club</button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
