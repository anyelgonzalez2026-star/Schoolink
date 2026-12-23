import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { copyStudySetAction, createStudySet } from "@/app/actions/learning";
import { organizeStudySetAction } from "@/app/actions/flashcards-wave11";
import { visibleStudySets } from "@/lib/flashcards";
import { toolMeta } from "@/lib/study-tools";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Study" };

type SetRow = { id: string; title: string; subject: string | null; description: string | null; visibility: string; owner_id: string; owner_name: string; card_count: number; due_count: number; created_at: string };

export default async function StudyPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string; subject?: string; show?: string; organized?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim();
  const subject = params.subject || "";
  const showArchived = params.show === "archived";
  const visible: SetRow[] = await visibleStudySets(user, { q, subject });
  const flagRows = user.school_id
    ? await all<{ meta: string | null }>(
      "SELECT meta FROM records WHERE app = 'study_set_flag' AND school_id = ? AND owner_id = ?",
      user.school_id, user.id
    )
    : [];
  const flags = new Map<string, { pinned: boolean; archived: boolean; favorite: boolean }>();
  for (const row of flagRows) {
    const meta = toolMeta(row.meta);
    if (meta.set_id) flags.set(meta.set_id, { pinned: !!meta.pinned, archived: !!meta.archived, favorite: !!meta.favorite });
  }
  const ordered = [...visible].sort((a, b) => Number(!!flags.get(b.id)?.pinned) - Number(!!flags.get(a.id)?.pinned));
  const sets: SetRow[] = ordered.filter((set) => (flags.get(set.id)?.archived ? showArchived : !showArchived));
  const allVisible: SetRow[] = q || subject ? await visibleStudySets(user) : visible;
  const subjects = [...new Set(allVisible.map((set) => set.subject).filter((value): value is string => !!value))].sort();
  const dueTotal = sets.reduce((n, s) => n + s.due_count, 0);
  const mySets = sets.filter((s) => s.owner_id === user.id);
  const reviewed = (await one<{ c: number }>("SELECT COUNT(*) as c FROM card_reviews WHERE user_id = ?", user.id))?.c ?? 0;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Study sets and flashcards"
        subtitle="Build recall with spaced repetition. Sets you own stay private unless you share them."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/study/toolkit"><Icon name="study" /> Study toolkit</Link><a className="btn btn-sm" href="/api/study/sets/export"><Icon name="download" /> CSV</a>{user.role !== "parent" ? <a href="#new-set" className="btn btn-primary"><Icon name="plus" /> New study set</a> : <Badge tone="blue"><Icon name="lock" size={12} /> Read-only family view</Badge>}</div>}
      />
      <StudyTabs active="sets" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.organized ? <div className="alert alert-success mb-2">Study set organization saved.</div> : null}
      <div className="row wrap mb-2">
        <Link className={`btn btn-sm${showArchived ? "" : " btn-primary"}`} href="/study">Active sets</Link>
        <Link className={`btn btn-sm${showArchived ? " btn-primary" : ""}`} href="/study?show=archived">Archived sets</Link>
      </div>
      <div className="grid grid-4 mb-3">
        <Stat label="Study sets" value={sets.length} hint={`${mySets.length} created by you`} icon="study" />
        <Stat label="Cards due" value={dueTotal} hint="Ready for review now" icon="clock" tone={dueTotal ? "amber" : "green"} />
        <Stat label="Reviews" value={reviewed} hint="Cards you have rated" icon="activity" tone="purple" />
        <Stat label="Owned sets" value={mySets.length} hint="Private by default" icon="lock" tone="blue" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Find a set" subtitle="Search your sets and shared sets by title, subject or description." />
        <div className="card-body">
          <form method="get" action="/study" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 220px" }}>
              <label htmlFor="study-q">Search</label>
              <input id="study-q" name="q" defaultValue={q} placeholder="Cell biology, Spanish verbs, exam review" />
            </div>
            <div style={{ flex: "0 1 180px" }}>
              <label htmlFor="study-subject">Subject</label>
              <select id="study-subject" name="subject" defaultValue={subject}>
                <option value="">All subjects</option>
                {subjects.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
            {q || subject ? <Link className="btn" href="/study">Clear</Link> : null}
          </form>
        </div>
      </Card>

      {user.role !== "parent" ? <Card id="new-set" className="mb-2">
        <CardHeader title="Create a study set" subtitle="Add cards after the set is created. You choose who can see it." />
        <form action={createStudySet}>
          <div className="card-body">
            <div className="form-grid">
              <div className="field"><label htmlFor="title">Set title</label><input id="title" name="title" required placeholder="e.g. Biology cell terms" /></div>
              <div className="field"><label htmlFor="subject">Subject</label><input id="subject" name="subject" placeholder="Biology" /></div>
            </div>
            <div className="form-grid">
              <div className="field"><label htmlFor="description">Description</label><input id="description" name="description" placeholder="What this set covers" /></div>
              <div className="field"><label htmlFor="visibility">Who can see it</label>
                <select id="visibility" name="visibility" defaultValue="private">
                  <option value="private">Only me</option>
                  <option value="class">Students and staff in my school</option>
                  <option value="school">Everyone in my school</option>
                </select>
              </div>
            </div>
            <button className="btn btn-primary" type="submit">Create study set</button>
          </div>
        </form>
      </Card> : null}

      <div className="grid grid-auto">
        {sets.map((s) => (
          <Card key={s.id}>
            <div className="card-body">
              <div className="row-between"><Badge tone={s.owner_id === user.id ? "blue" : "default"}>{s.owner_id === user.id ? "Yours" : s.visibility === "school" ? "School" : "Shared"}</Badge><span className="tiny muted">{s.card_count} cards</span></div>
              {flags.get(s.id)?.pinned || flags.get(s.id)?.favorite || flags.get(s.id)?.archived ? (
                <div className="pill-row" style={{ marginTop: 6 }}>
                  {flags.get(s.id)?.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                  {flags.get(s.id)?.favorite ? <Badge tone="purple">Favourite</Badge> : null}
                  {flags.get(s.id)?.archived ? <Badge tone="default">Archived</Badge> : null}
                </div>
              ) : null}
              <h3 style={{ fontSize: 16, marginTop: 8 }}><Link href={`/study/${s.id}`} style={{ color: "var(--text)" }}>{s.title}</Link></h3>
              <div className="small muted">{s.subject || "General"} · by {s.owner_name}</div>
              <p className="small muted truncate" style={{ marginTop: 6 }}>{s.description || "No description."}</p>
              <div className="row-between mt-2">
                <span className={`badge ${s.due_count ? "badge-amber" : "badge-green"}`}>{s.due_count ? `${s.due_count} due` : "Scheduled"}</span>
                <Link href={`/study/${s.id}`} className="btn btn-sm">Study <Icon name="arrowRight" /></Link>
              </div>
            </div>
            <div className="card-foot row-between">
              <span>Created {formatDate(s.created_at)}</span>
              {s.owner_id === user.id ? (
                <form action={organizeStudySetAction} className="row" style={{ gap: 4 }}>
                  <input type="hidden" name="set_id" value={s.id} />
                  <select name="flag" aria-label={`Organize ${s.title}`} defaultValue="pin" style={{ fontSize: 11, padding: "3px 5px" }}>
                    <option value="pin">Pin</option>
                    <option value="unpin">Unpin</option>
                    <option value="favorite">Favourite</option>
                    <option value="unfavorite">Remove favourite</option>
                    <option value="archive">Archive</option>
                    <option value="restore">Restore</option>
                  </select>
                  <button className="btn btn-sm" type="submit">Organize</button>
                </form>
              ) : s.owner_id !== user.id && user.role !== "parent" ? (
                <form action={copyStudySetAction}>
                  <input type="hidden" name="set_id" value={s.id} />
                  <button className="btn-link" type="submit">Copy to my sets</button>
                </form>
              ) : null}
            </div>
          </Card>
        ))}
      </div>
      {!sets.length ? (
        <Card><Empty icon="study" title="No study sets yet" message="Create your first set, or ask your teacher to share one with the class." /></Card>
      ) : null}
    </div>
  );
}
