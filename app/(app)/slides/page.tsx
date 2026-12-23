import Link from "next/link";
import { requireUser, canAccessClass, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { createDeckAction } from "@/app/actions/productivity";
import { PageHeader, Card, CardHeader, Empty, Badge, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import { SLIDE_THEMES } from "@/components/productivity/types";

export const metadata = { title: "Slides" };

type Deck = {
  id: string; school_id: string | null; owner_id: string; title: string; theme: string; visibility: string;
  class_id: string | null; updated_at: string; owner_name: string; slide_count: number;
};

export default async function SlidesPage({ searchParams }: { searchParams: Promise<{ deleted?: string; q?: string }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const q = (sp.q || "").trim().toLowerCase();
  const decks: Deck[] = [];
  if (user.school_id) {
    const rows = await all<Deck>(
      `SELECT d.*, u.name AS owner_name, (SELECT COUNT(*) FROM slides s WHERE s.deck_id = d.id) AS slide_count
       FROM decks d JOIN users u ON u.id = d.owner_id WHERE d.school_id = ? ORDER BY d.updated_at DESC`, user.school_id
    );
    for (const d of rows) {
      if (d.owner_id === user.id || isSchoolAdmin(user) || d.visibility === "school" || (d.visibility === "class" && !!d.class_id && (await canAccessClass(user, d.class_id)))) {
        decks.push(d);
      }
    }
  }
  const visibleDecks = q
    ? decks.filter((deck) => deck.title.toLowerCase().includes(q) || deck.owner_name.toLowerCase().includes(q))
    : decks;
  const classes: Array<{ id: string; name: string }> = [];
  if (user.school_id) {
    for (const c of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, c.id)) classes.push(c);
    }
  }
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Presentations"
        title="Slides"
        subtitle="Build, edit, and present lessons with themes, notes, and a presenter view."
        actions={<a className="btn btn-sm" href="/api/docs/slides-export"><Icon name="download" /> CSV report</a>}
      />
      {sp.deleted ? <div className="mb-2"><Alert tone="success">Presentation deleted.</Alert></div> : null}
      <div className="grid grid-wide">
        <div>
          <form action="/slides" className="row mb-2" style={{ maxWidth: 480 }}>
            <input name="q" defaultValue={sp.q || ""} placeholder="Search presentations" aria-label="Search presentations" />
            <button className="btn" type="submit" aria-label="Search"><Icon name="search" /></button>
          </form>
          {visibleDecks.length ? (
            <div className="grid grid-auto">
              {visibleDecks.map((d) => {
                const t = SLIDE_THEMES[d.theme] || SLIDE_THEMES.ocean;
                return (
                  <Link key={d.id} href={`/slides/${d.id}`} className="card" style={{ overflow: "hidden", textDecoration: "none", color: "inherit" }}>
                    <div className="slide" style={{ background: t.bg, color: t.fg, borderRadius: 0, boxShadow: "none", aspectRatio: "16/8", padding: 18 }}>
                      <div style={{ fontSize: 10, opacity: 0.7, letterSpacing: ".1em", textTransform: "uppercase", marginBottom: 5 }}>Presentation</div>
                      <h2 style={{ fontSize: 18, marginBottom: 4 }}>{d.title}</h2>
                      <p style={{ fontSize: 11, opacity: 0.75 }}>{d.slide_count} slide{d.slide_count === 1 ? "" : "s"}</p>
                    </div>
                    <div className="card-pad">
                      <div className="row-between">
                        <span className="small strong">{d.owner_name}{d.owner_id === user.id ? " (you)" : ""}</span>
                        <Badge tone={d.visibility === "class" ? "purple" : d.visibility === "school" ? "blue" : "default"}>{d.visibility}</Badge>
                      </div>
                      <div className="tiny muted" style={{ marginTop: 4 }}>Updated {formatDate(d.updated_at)}</div>
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : (
            <Card><Empty icon="slides" title={q ? "No matching presentations" : "No presentations yet"} message={q ? "Try a different title or owner name." : "Create a deck for a lesson, a family night, or a staff meeting."} /></Card>
          )}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="New presentation" />
            <form action={createDeckAction} className="card-body stack-sm">
              <div><label htmlFor="title">Title</label><input id="title" name="title" required placeholder="e.g. Cell structure" /></div>
              <div>
                <label htmlFor="template">Start from</label>
                <select id="template" name="template" defaultValue="blank">
                  <option value="blank">Blank slide</option>
                  <option value="lesson">Lesson deck (5 slides)</option>
                  <option value="project-pitch">Project pitch (5 slides)</option>
                  <option value="staff-meeting">Staff meeting (4 slides)</option>
                </select>
              </div>
              <div>
                <label htmlFor="theme">Theme</label>
                <select id="theme" name="theme" defaultValue="ocean">
                  {Object.keys(SLIDE_THEMES).map((t) => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}
                </select>
              </div>
              {classes.length ? (
                <div>
                  <label htmlFor="class_id">Share with class</label>
                  <select id="class_id" name="class_id" defaultValue=""><option value="">Private</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                </div>
              ) : null}
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create presentation</button>
            </form>
          </Card>
          <Card>
            <CardHeader title="Presenter tools" />
            <div className="card-body stack-sm small muted">
              <div className="row" style={{ gap: 8 }}><Icon name="screen" size={15} /><span>Fullscreen presenter mode with keyboard navigation.</span></div>
              <div className="row" style={{ gap: 8 }}><Icon name="docs" size={15} /><span>Speaker notes stay private to editors.</span></div>
              <div className="row" style={{ gap: 8 }}><Icon name="download" size={15} /><span>Print the deck or save it as PDF from the browser.</span></div>
              <div className="row" style={{ gap: 8 }}><Icon name="shield" size={15} /><span>Class sharing respects class membership.</span></div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
