import Link from "next/link";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { copyStudySetAction } from "@/app/actions/learning";
import {
  createLibraryShelfAction,
  organizeLibraryShelfAction,
  reviewLibraryShelfAction,
  submitLibraryShelfAction,
  updateLibraryShelfAction,
} from "@/app/actions/flashcards-wave11";
import { visibleStudySets } from "@/lib/flashcards";
import { toolMeta } from "@/lib/study-tools";
import { classesFor } from "@/lib/queries";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Study library" };

export default async function StudyLibraryPage({ searchParams }: {
  searchParams: Promise<{ q?: string; subject?: string; class?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim();
  const subject = params.subject || "";
  const classId = params.class || "";
  const sets = await visibleStudySets(user, { q, subject, classId });
  const allVisible = q || subject || classId ? await visibleStudySets(user) : sets;
  const classes = await classesFor(user);
  const subjects = [...new Set(allVisible.map((set) => set.subject).filter((value): value is string => !!value))].sort();
  const shared = sets.filter((set) => set.owner_id !== user.id).length;
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);
  const shelfAudits = user.school_id
    ? await all<{ id: string; action: string; target: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'study.shelf.%' ORDER BY a.created_at DESC LIMIT 40`,
      user.school_id
    )
    : [];
  const shelves = user.school_id && user.role !== "parent"
    ? (await all<{ id: string; owner_id: string; owner_name: string; title: string; subtitle: string | null; body: string | null; status: string; meta: string | null; updated_at: string }>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.meta, r.updated_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_library_shelf' AND r.school_id = ?
       ORDER BY (r.status = 'published') DESC, r.updated_at DESC LIMIT 60`,
      user.school_id
    )).filter((shelf) => {
      const meta = toolMeta(shelf.meta);
      if (shelf.owner_id === user.id || admin) return true;
      if (meta.archived) return false;
      return shelf.status === "published" || shelf.status === "pending_review";
    })
    : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Shared study library"
        subtitle="Find sets from your school and your classes, then copy one into a private set you can edit."
        actions={<div className="row wrap"><Badge tone="blue"><Icon name="library" size={12} /> {sets.length} available</Badge><a className="btn btn-sm" href="/api/study/tools/export?type=shelves"><Icon name="download" /> Shelf CSV</a></div>}
      />
      <StudyTabs active="library" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Shared shelf saved.</div> : null}
      <div className="grid grid-3 mb-3">
        <Stat label="Shared sets" value={shared} hint="Owned by someone else" icon="library" />
        <Stat label="Cards available" value={sets.reduce((sum, set) => sum + set.card_count, 0)} hint="Across the library" icon="study" tone="purple" />
        <Stat label="Due now" value={sets.reduce((sum, set) => sum + set.due_count, 0)} hint="Across these sets" icon="clock" tone="amber" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Search the library" subtitle="Search titles, descriptions and subjects. Filters respect school and class access." />
        <div className="card-body">
          <form method="get" action="/study/library" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 220px" }}>
              <label htmlFor="library-q">Search</label>
              <input id="library-q" name="q" defaultValue={q} placeholder="Cell biology, Spanish verbs, exam review" />
            </div>
            <div style={{ flex: "0 1 170px" }}>
              <label htmlFor="library-subject">Subject</label>
              <select id="library-subject" name="subject" defaultValue={subject}>
                <option value="">All subjects</option>
                {subjects.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            {classes.length ? (
              <div style={{ flex: "0 1 180px" }}>
                <label htmlFor="library-class">Shared class</label>
                <select id="library-class" name="class" defaultValue={classId}>
                  <option value="">All classes</option>
                  {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                </select>
              </div>
            ) : null}
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
            {(q || subject || classId) ? <Link className="btn" href="/study/library">Clear</Link> : null}
          </form>
        </div>
      </Card>

      {user.role === "parent" ? (
        <div className="alert alert-info mb-2">
          <Icon name="lock" />
          <div>Parents can read school and class study sets. Review progress and copying are disabled for parent accounts.</div>
        </div>
      ) : null}

      {user.role !== "parent" ? (
        <Card className="mb-2">
          <CardHeader title="Shared shelves" subtitle="Curated shelves published to the school after administrator review. Owners can edit and submit; administrators approve." />
          {shelves.length ? (
            <div className="list">
              {shelves.map((shelf) => {
                const meta = toolMeta(shelf.meta);
                const isOwner = shelf.owner_id === user.id || admin;
                return (
                  <div key={shelf.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="library" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="small">{shelf.title}</strong>
                        <Badge tone={shelf.status === "published" ? "green" : shelf.status === "pending_review" ? "amber" : "default"}>{shelf.status.replace("_", " ")}</Badge>
                        {meta.subject ? <Badge tone="blue">{String(meta.subject)}</Badge> : null}
                        {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                        {meta.archived ? <Badge tone="default">Archived</Badge> : null}
                      </div>
                      <div className="sub">{shelf.body || "No shelf note."} · owner {shelf.owner_name}</div>
                      {meta.review_status ? <p className="tiny muted" style={{ margin: "3px 0 0" }}>Review: {String(meta.review_status)}{meta.feedback ? ` — ${String(meta.feedback)}` : ""}</p> : null}
                      {isOwner ? (
                        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                          <details>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Edit shelf</summary>
                            <form action={updateLibraryShelfAction} className="stack-sm mt-1">
                              <input type="hidden" name="shelf_id" value={shelf.id} />
                              <input name="shelf_title" defaultValue={shelf.title} aria-label={`Shelf title for ${shelf.title}`} maxLength={160} />
                              <input name="shelf_subject" defaultValue={String(meta.subject || "")} aria-label={`Shelf subject for ${shelf.title}`} maxLength={80} />
                              <textarea name="shelf_note" rows={2} defaultValue={shelf.body || ""} aria-label={`Shelf note for ${shelf.title}`} maxLength={1200} />
                              <button className="btn btn-sm" type="submit">Save shelf</button>
                            </form>
                          </details>
                          <form action={organizeLibraryShelfAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="shelf_id" value={shelf.id} />
                            <select name="shelf_flag" aria-label={`Organize ${shelf.title}`} defaultValue="pin">
                              <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                            </select>
                            <button className="btn btn-sm" type="submit">Organize shelf</button>
                          </form>
                          <form action={submitLibraryShelfAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="shelf_id" value={shelf.id} />
                            <select name="shelf_set" aria-label={`Add a set to ${shelf.title}`} defaultValue="">
                              <option value="">No set</option>
                              {sets.filter((set) => set.owner_id === user.id).map((set) => <option key={set.id} value={set.id}>{set.title}</option>)}
                            </select>
                            <button className="btn btn-sm" type="submit">Submit shelf</button>
                          </form>
                        </div>
                      ) : null}
                      {admin && shelf.owner_id !== user.id ? (
                        <details style={{ marginTop: 8 }}>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review shelf</summary>
                          <form action={reviewLibraryShelfAction} className="stack-sm mt-1">
                            <input type="hidden" name="shelf_id" value={shelf.id} />
                            <select name="shelf_review" aria-label={`Review ${shelf.title}`} defaultValue="published">
                              <option value="published">Publish</option><option value="rejected">Reject</option>
                            </select>
                            <input name="shelf_review_note" placeholder="Review note" aria-label={`Review note for ${shelf.title}`} maxLength={1000} />
                            <button className="btn btn-sm" type="submit">Save shelf review</button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No shared shelves yet.</p></div>}
          {staff ? (
            <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
              <form action={createLibraryShelfAction} className="stack-sm">
                <div className="form-grid">
                  <div className="field"><label htmlFor="shelf-title">Shelf title</label><input id="shelf-title" name="shelf_title" required maxLength={160} placeholder="e.g. Exam revision shelf" /></div>
                  <div className="field"><label htmlFor="shelf-subject">Subject</label><input id="shelf-subject" name="shelf_subject" maxLength={80} placeholder="Biology" /></div>
                </div>
                <div className="field"><label htmlFor="shelf-note">Shelf note</label><input id="shelf-note" name="shelf_note" maxLength={1200} placeholder="What belongs on this shelf?" /></div>
                <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Create shared shelf</button>
              </form>
            </div>
          ) : null}
          {shelfAudits.length ? (
            <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
              <div className="label">Shelf history</div>
              <div className="stack-sm" style={{ marginTop: 4 }}>
                {shelfAudits.slice(0, 12).map((entry) => (
                  <div key={entry.id} className="row-between tiny">
                    <span>{entry.action.replaceAll(".", " · ")}</span>
                    <span className="muted">{entry.actor_name || "System"} · {new Date(entry.created_at).toISOString().slice(0, 10)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </Card>
      ) : null}

      {sets.length ? (
        <div className="grid grid-auto">
          {sets.map((set) => (
            <Card key={set.id}>
              <div className="card-body">
                <div className="row-between">
                  <Badge tone={set.owner_id === user.id ? "blue" : set.class_name ? "purple" : "default"}>
                    {set.owner_id === user.id ? "Yours" : set.class_name ? set.class_name : set.visibility === "school" ? "School" : "Shared"}
                  </Badge>
                  <span className="tiny muted">{set.card_count} cards</span>
                </div>
                <h3 style={{ fontSize: 16, marginTop: 8 }}>
                  <Link href={`/study/${set.id}`} style={{ color: "var(--text)" }}>{set.title}</Link>
                </h3>
                <div className="small muted">{set.subject || "General"} · by {set.owner_name}</div>
                <p className="small muted" style={{ margin: "7px 0", minHeight: 34 }}>{set.description || "No description."}</p>
                <div className="row-between">
                  <Badge tone={set.due_count ? "amber" : "green"}>{set.due_count ? `${set.due_count} due` : "Scheduled"}</Badge>
                  <Link href={`/study/${set.id}`} className="btn btn-sm">Open <Icon name="arrowRight" /></Link>
                </div>
              </div>
              <div className="card-foot row-between">
                <span>Updated {formatDate(set.created_at)}</span>
                {user.role !== "parent" && set.owner_id !== user.id ? (
                  <form action={copyStudySetAction}>
                    <input type="hidden" name="set_id" value={set.id} />
                    <button className="btn-link" type="submit">Copy to my sets</button>
                  </form>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      ) : (
        <Card><Empty icon="library" title="No study sets match" message="Try another subject, class or search. Teachers can make a set visible to a class from the set page." /></Card>
      )}
    </div>
  );
}
