import Link from "next/link";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { visibleStudySets } from "@/lib/flashcards";
import {
  notifyMistakeNoteAction,
  organizeMistakeNoteAction,
  reviewMistakeNoteAction,
  saveMistakeNoteAction,
  shareMistakeNoteAction,
} from "@/app/actions/flashcards-wave11";
import { toolMeta } from "@/lib/study-tools";
import { StudyClient } from "@/components/learning/StudyClient";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Mistake review" };

type MistakeCard = {
  id: string;
  front: string;
  back: string;
  due_at: string | null;
  reps: number;
  interval_days: number;
  ease: number;
  lapses: number;
  my_avg: number | null;
  set_id: string;
  set_title: string;
};

type NoteRow = {
  id: string;
  owner_id: string;
  owner_name: string;
  title: string;
  body: string | null;
  status: string;
  meta: string | null;
  updated_at: string;
};

export default async function StudyMistakesPage({ searchParams }: {
  searchParams: Promise<{ q?: string; saved?: string; shared?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);
  const schoolId = user.school_id || "";
  const children = user.role === "parent"
    ? (await all<{ id: string }>("SELECT student_id AS id FROM parent_links WHERE parent_id = ? AND status = 'verified'", user.id)).map((row) => row.id)
    : [];
  const sets = await visibleStudySets(user);
  const ids = sets.map((set) => set.id);
  const sharedNoteCard = staff
    ? admin
      ? "OR EXISTS (SELECT 1 FROM records n WHERE n.app = 'study_mistake_note' AND n.school_id = ? AND (n.meta::jsonb ->> 'card_id') = c.id)"
      : "OR EXISTS (SELECT 1 FROM records n WHERE n.app = 'study_mistake_note' AND n.school_id = ? AND (n.meta::jsonb ->> 'card_id') = c.id AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(n.meta::jsonb -> 'shared_with', '[]'::jsonb)) shared WHERE shared = ?))"
    : "";
  const sharedNoteParams = staff ? (admin ? [schoolId] : [schoolId, user.id]) : [];
  const cards = ids.length
    ? await all<MistakeCard>(
      `SELECT c.id, c.front, c.back, c.due_at, c.reps, c.interval_days, c.ease, c.lapses,
         (SELECT AVG(cr.rating) FROM card_reviews cr WHERE cr.card_id = c.id AND cr.user_id = ?) AS my_avg,
         ss.id AS set_id, ss.title AS set_title
       FROM cards c JOIN study_sets ss ON ss.id = c.set_id
       WHERE c.set_id IN (${ids.map(() => "?").join(",")})
         AND (
           EXISTS (SELECT 1 FROM card_reviews cr WHERE cr.card_id = c.id AND cr.user_id = ? AND cr.rating <= 2)
           OR c.lapses > 0
           ${sharedNoteCard}
         )
         ${q ? "AND (lower(c.front) LIKE ? OR lower(c.back) LIKE ? OR lower(ss.title) LIKE ?)" : ""}
       ORDER BY my_avg NULLS LAST, c.lapses DESC, c.position
       LIMIT 100`,
      user.id, ...ids, user.id, ...sharedNoteParams, ...(q ? [`%${q}%`, `%${q}%`, `%${q}%`] : [])
    )
    : [];

  const noteOwnerScope = user.role === "student"
    ? "r.owner_id = ?"
    : user.role === "parent"
      ? `r.owner_id IN (${children.length ? children.map(() => "?").join(",") : "''"})`
      : admin
        ? "1 = 1"
        : `(
            EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(r.meta::jsonb -> 'shared_with', '[]'::jsonb)) shared WHERE shared = ?)
            OR EXISTS (
              SELECT 1 FROM enrollments e JOIN classes c ON c.id = e.class_id
              WHERE e.user_id = r.owner_id AND e.role = 'student' AND c.archived = 0
                AND (c.teacher_id = ? OR EXISTS (
                  SELECT 1 FROM enrollments t WHERE t.class_id = c.id AND t.user_id = ? AND t.role = 'co_teacher'
                ))
            )
          )`;
  const noteParams: unknown[] = [];
  if (user.role === "student") noteParams.push(user.id);
  else if (user.role === "parent") noteParams.push(...children);
  else if (staff && !admin) noteParams.push(user.id, user.id, user.id);
  const notes = schoolId && noteOwnerScope !== `r.owner_id IN ('')`
    ? await all<NoteRow>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.body, r.status, r.meta, r.updated_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_mistake_note' AND r.school_id = ? AND (${noteOwnerScope})
       ORDER BY r.updated_at DESC LIMIT 200`,
      schoolId, ...noteParams
    )
    : [];
  const noteByCard = new Map<string, NoteRow>();
  for (const note of notes) {
    const cardId = String(toolMeta(note.meta).card_id || "");
    if (cardId && !noteByCard.has(cardId)) noteByCard.set(cardId, note);
  }
  const teachers = user.role === "student" && schoolId
    ? await all<{ id: string; name: string }>(
      `SELECT DISTINCT t.id, t.name FROM enrollments e
       JOIN classes c ON c.id = e.class_id JOIN users t ON t.id = c.teacher_id
       WHERE e.user_id = ? AND e.status = 'enrolled' AND t.school_id = ? AND t.status = 'active'
       ORDER BY t.name`,
      user.id, schoolId
    )
    : [];
  const audits = schoolId
    ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'study.mistake.%'
         ${staff ? "" : "AND a.actor_id = ?"}
       ORDER BY a.created_at DESC LIMIT 30`,
      schoolId, ...(staff ? [] : [user.id])
    )
    : [];

  const bySet = new Map<string, { title: string; cards: MistakeCard[] }>();
  for (const card of cards) {
    const entry = bySet.get(card.set_id) || { title: card.set_title, cards: [] };
    entry.cards.push(card);
    bySet.set(card.set_id, entry);
  }
  const readOnly = user.role === "parent";
  const pinned = notes.filter((note) => toolMeta(note.meta).pinned).length;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Mistake review"
        subtitle="Cards you rated Again or Hard, plus cards that have lapsed. Add a note, share it with a teacher and keep the feedback with the card."
        actions={<div className="row wrap"><Badge tone={cards.length ? "amber" : "green"}>{cards.length} card{cards.length === 1 ? "" : "s"}</Badge><a className="btn btn-sm" href="/api/study/tools/export?type=mistakes"><Icon name="download" /> Notes CSV</a></div>}
      />
      <StudyTabs active="mistakes" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Mistake note saved.</div> : null}
      {params.shared ? <div className="alert alert-success mb-2">Mistake note shared with {params.shared}.</div> : null}
      {params.notified ? <div className="alert alert-success mb-2">The teacher was notified in the app.</div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Cards to revisit" value={cards.length} hint="From real review history" icon="warning" tone={cards.length ? "amber" : "green"} />
        <Stat label="Saved notes" value={notes.length} hint={`${pinned} pinned`} icon="edit" tone="purple" />
        <Stat label="Sets involved" value={bySet.size} hint="Across your library" icon="study" tone="blue" />
        <Stat label="Shared with staff" value={notes.filter((note) => (toolMeta(note.meta).shared_with || []).length).length} hint="Teacher support" icon="share" tone="green" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Search mistakes" subtitle="Search card text and set titles. Notes and feedback stay attached to the card." />
        <div className="card-body">
          <form method="get" action="/study/mistakes" className="row wrap" style={{ alignItems: "flex-end" }}>
            <div style={{ flex: "1 1 240px" }}>
              <label htmlFor="mistakes-q">Search</label>
              <input id="mistakes-q" name="q" defaultValue={params.q || ""} placeholder="Mitochondrion, osmosis, cell terms" />
            </div>
            <button className="btn btn-primary" type="submit"><Icon name="search" /> Search</button>
            {q ? <Link className="btn" href="/study/mistakes">Clear</Link> : null}
          </form>
        </div>
      </Card>

      {readOnly ? (
        <div className="alert alert-info mb-2">
          <Icon name="lock" />
          <div>Parents can read the mistake list and teacher feedback. Only a student or staff member can write a note.</div>
        </div>
      ) : null}

      {cards.length ? (
        <div className="grid grid-wide">
          <div className="stack">
            {!readOnly ? <StudyClient title="Mistake review" cards={cards} /> : null}
            {[...bySet.entries()].map(([setId, entry]) => (
              <Card key={setId}>
                <CardHeader
                  title={entry.title}
                  subtitle={`${entry.cards.length} card${entry.cards.length === 1 ? "" : "s"} need another pass`}
                  action={<Link href={`/study/${setId}`} className="btn btn-sm">Open set</Link>}
                />
                <div className="list">
                  {entry.cards.map((card) => {
                    const note = noteByCard.get(card.id);
                    const meta = note ? toolMeta(note.meta) : {};
                    const isNoteOwner = note?.owner_id === user.id;
                    return (
                      <div key={card.id} className="list-item" style={{ alignItems: "flex-start" }}>
                        <div className="list-icon"><Icon name="study" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="title">{card.front}</div>
                          <div className="sub">{card.back}</div>
                          <div className="tiny muted">Average rating {card.my_avg ? Number(card.my_avg).toFixed(1) : "—"} / 4 · lapses {card.lapses} · interval {card.interval_days}d</div>
                          {note ? (
                            <div className="mt-1" style={{ padding: "6px 8px", background: "var(--surface-2, rgba(0,0,0,0.03))", borderRadius: 6 }}>
                              <div className="row wrap" style={{ gap: 5 }}>
                                <Badge tone={note.status === "reviewed" ? "green" : note.status === "needs_work" ? "red" : "amber"}>Note: {note.status}</Badge>
                                {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                                {(meta.tags || []).map((tag) => <Badge key={tag} tone="blue">{tag}</Badge>)}
                                {note.owner_id !== user.id ? <span className="tiny muted">by {note.owner_name}</span> : null}
                              </div>
                              {note.body ? <p className="small" style={{ margin: "4px 0 0" }}>{note.body}</p> : null}
                              {meta.feedback ? <p className="small muted" style={{ margin: "3px 0 0" }}>Teacher feedback: {meta.feedback}</p> : null}
                            </div>
                          ) : null}
                          {!readOnly && user.role === "student" ? (
                            <details style={{ marginTop: 6 }}>
                              <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>{note ? "Edit note" : "Add a mistake note"}</summary>
                              <form action={saveMistakeNoteAction} className="stack-sm mt-1">
                                <input type="hidden" name="set_id" value={card.set_id} />
                                <input type="hidden" name="card_id" value={card.id} />
                                {note && isNoteOwner ? <input type="hidden" name="note_id" value={note.id} /> : null}
                                <textarea name="mistake_note" rows={2} maxLength={1000} defaultValue={note?.body || ""} aria-label={`Mistake note for ${card.front}`} placeholder="What confused you? What will you try next?" />
                                <input name="mistake_tags" maxLength={200} defaultValue={(meta.tags || []).join(", ")} aria-label={`Mistake tags for ${card.front}`} placeholder="Tags, separated by commas" />
                                <button className="btn btn-sm" type="submit">Save mistake note</button>
                              </form>
                            </details>
                          ) : null}
                          {note && isNoteOwner && !readOnly ? (
                            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                              <form action={organizeMistakeNoteAction} className="row" style={{ gap: 4 }}>
                                <input type="hidden" name="note_id" value={note.id} />
                                <select name="note_flag" aria-label={`Organize note for ${card.front}`} defaultValue="pin">
                                  <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                                </select>
                                <button className="btn btn-sm" type="submit">Organize note</button>
                              </form>
                              {user.role === "student" && teachers.length ? (
                                <details>
                                  <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share with teacher</summary>
                                  <form action={shareMistakeNoteAction} className="stack-sm mt-1">
                                    <input type="hidden" name="note_id" value={note.id} />
                                    <select name="share_teacher" aria-label={`Share note for ${card.front}`} defaultValue="" required>
                                      <option value="">Choose a teacher</option>
                                      {teachers.map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
                                    </select>
                                    <button className="btn btn-sm" type="submit">Share note</button>
                                  </form>
                                </details>
                              ) : null}
                              {(meta.shared_with || []).length ? (
                                <form action={notifyMistakeNoteAction}>
                                  <input type="hidden" name="note_id" value={note.id} />
                                  <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify teacher</button>
                                </form>
                              ) : null}
                            </div>
                          ) : null}
                          {staff && note && note.owner_id !== user.id ? (
                            <details style={{ marginTop: 6 }}>
                              <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review note</summary>
                              <form action={reviewMistakeNoteAction} className="stack-sm mt-1">
                                <input type="hidden" name="note_id" value={note.id} />
                                <select name="mistake_review" aria-label={`Review note for ${card.front}`} defaultValue="reviewed">
                                  <option value="reviewed">Reviewed</option><option value="needs_work">Needs work</option>
                                </select>
                                <input name="mistake_feedback" placeholder="Feedback for the learner" aria-label={`Feedback for ${card.front}`} maxLength={1000} />
                                <button className="btn btn-sm" type="submit">Save note review</button>
                              </form>
                            </details>
                          ) : null}
                        </div>
                        <Badge tone={Number(card.my_avg) < 2 ? "red" : "amber"}>{card.my_avg ? `${Number(card.my_avg).toFixed(1)} avg` : "Lapsed"}</Badge>
                      </div>
                    );
                  })}
                </div>
              </Card>
            ))}
          </div>
          <div className="stack">
            <Card>
              <CardHeader title="Mistake history" subtitle="Notes, sharing and teacher review activity." />
              {audits.length ? (
                <div className="list">
                  {audits.map((entry) => (
                    <div key={entry.id} className="list-item" style={{ alignItems: "center" }}>
                      <div className="list-icon"><Icon name="activity" /></div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="title tiny">{entry.action.replaceAll(".", " · ")}</div>
                        <div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No mistake-note activity yet.</p></div>}
            </Card>
            <Card>
              <CardHeader title="Why these cards" />
              <div className="card-body small muted stack-sm">
                <p style={{ margin: 0 }}>A rating of 1 (Again) or 2 (Hard) marks a card for extra practice.</p>
                <p style={{ margin: 0 }}>A lapse is a card you previously knew but rated Again. It returns sooner in the schedule.</p>
                <p style={{ margin: 0 }}>A note is private until you share it with a teacher. Feedback stays with the card.</p>
              </div>
            </Card>
          </div>
        </div>
      ) : (
        <Card>
          <Empty
            icon="trophy"
            title="No mistakes waiting"
            message={readOnly ? "No cards for the children in your family are currently marked weak." : "Cards rated Again or Hard, or cards that lapse, will appear here after a study session."}
            action={!readOnly ? <Link href="/study" className="btn btn-primary">Open study sets</Link> : undefined}
          />
        </Card>
      )}
    </div>
  );
}
