import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { addCard, copyStudySetAction, deleteCard, updateCard } from "@/app/actions/learning";
import { bulkAddCardsAction, generateQuizFromSetAction, moveCardAction, revokeStudyShareAction, shareStudySetAction, updateStudySetAction } from "@/app/actions/flashcards";
import { notifyCardChangesAction, reviewStudyCardAction } from "@/app/actions/flashcards-wave11";
import { canViewStudySet, studyShares } from "@/lib/flashcards";
import { toolMeta } from "@/lib/study-tools";
import { classesFor } from "@/lib/queries";
import { Badge, Card, CardHeader, Empty, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { StudyClient } from "@/components/learning/StudyClient";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { formatDate, formatDateTime } from "@/lib/utils";

export const metadata = { title: "Study set" };

export default async function StudySetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; saved?: string; mode?: string; bulk?: string; shared?: string; unshared?: string; q?: string; notified?: string; reviewed?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const qp = await searchParams;
  const mode = qp.mode === "weak" ? "weak" : "all";
  const q = (qp.q || "").trim();
  const set = await one<{ id: string; school_id: string; owner_id: string; title: string; subject: string | null; description: string | null; visibility: string; created_at: string; owner_name: string }>(
    `SELECT ss.*, u.name AS owner_name FROM study_sets ss JOIN users u ON u.id = ss.owner_id WHERE ss.id = ?`, id
  );
  if (!set) notFound();
  if (!(await canViewStudySet(user, set))) notFound();
  const cards = await all<{ id: string; front: string; back: string; due_at: string | null; reps: number; interval_days: number; ease: number; lapses: number; position: number; my_avg: number | null }>(
    `SELECT c.id, c.front, c.back, c.due_at, c.reps, c.interval_days, c.ease, c.lapses, c.position,
       (SELECT AVG(cr.rating) FROM card_reviews cr WHERE cr.card_id = c.id AND cr.user_id = ?) AS my_avg
     FROM cards c WHERE c.set_id = ? ${q ? "AND (lower(c.front) LIKE ? OR lower(c.back) LIKE ?)" : ""}
     ORDER BY c.position`, user.id, id, ...(q ? [`%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`] : [])
  );
  const weakCards = cards.filter((c) => (c.my_avg != null && Number(c.my_avg) < 3) || Number(c.lapses) > 0);
  const sessionCards = mode === "weak" ? weakCards : cards;
  const isOwner = set.owner_id === user.id || isSchoolAdmin(user);
  const classes = isOwner ? (await classesFor(user)).filter((cls) => cls.my_role !== "observer") : [];
  const shares = isOwner && user.school_id ? await studyShares(set.id, user.school_id) : [];
  const reviews = await one<{ c: number; avg: number | null }>(
    "SELECT COUNT(*) as c, AVG(rating) as avg FROM card_reviews cr JOIN cards c ON c.id = cr.card_id WHERE c.set_id = ? AND cr.user_id = ?", id, user.id
  );
  const history = isOwner ? await all<{ action: string; created_at: string; actor_name: string | null }>(
    `SELECT l.action, l.created_at, u.name AS actor_name FROM audit_logs l
     LEFT JOIN users u ON u.id = l.actor_id
     WHERE l.school_id = ? AND l.target = ? AND (l.action LIKE 'study.set.%' OR l.action LIKE 'study.cards.%' OR l.action LIKE 'study.card.%' OR l.action LIKE 'study.quiz.%')
     ORDER BY l.created_at DESC LIMIT 30`,
    set.school_id, set.id
  ) : [];
  const due = cards.filter((c) => !c.due_at || new Date(c.due_at) <= new Date()).length;
  const mastered = cards.filter((c) => c.interval_days >= 21).length;
  const reviewRows = user.school_id
    ? await all<{ id: string; status: string; body: string | null; meta: string | null }>(
      `SELECT id, status, body, meta FROM records WHERE app = 'study_card_review' AND school_id = ?
         AND (meta::jsonb ->> 'set_id') = ? ORDER BY updated_at DESC`,
      user.school_id, set.id
    )
    : [];
  const cardReviews = new Map<string, { status: string; note: string }>();
  for (const row of reviewRows) {
    const meta = toolMeta(row.meta);
    if (meta.card_id && !cardReviews.has(String(meta.card_id))) {
      cardReviews.set(String(meta.card_id), { status: row.status, note: row.body || "" });
    }
  }

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/study">Study</Link><Icon name="chevron-right" size={12} /><span>{set.title}</span></div>
      <PageHeader
        eyebrow={`${set.subject || "Study"} · ${set.visibility === "private" ? "Private" : "Shared"}`}
        title={set.title}
        subtitle={set.description || `Created by ${set.owner_name}.`}
        actions={<div className="row wrap"><Badge tone="blue">{cards.length} cards</Badge><Badge tone={due ? "amber" : "green"}>{due} due</Badge><Badge tone={weakCards.length ? "amber" : "green"}>{weakCards.length} weak</Badge><Link prefetch={false} className="btn btn-sm" href={`/api/study/tools/export?type=cards&set=${set.id}`}><Icon name="download" /> Card report</Link><Link href="/study" className="btn btn-sm">All sets</Link></div>}
      />
      <StudyTabs active="sets" />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {qp.bulk ? <div className="alert alert-success mb-2">{qp.bulk} cards added in one batch.</div> : null}
      {qp.shared ? <div className="alert alert-success mb-2">Set shared with {qp.shared}. Enrolled students were notified.</div> : null}
      {qp.unshared ? <div className="alert alert-success mb-2">Class share removed.</div> : null}
      {qp.saved === "set" ? <div className="alert alert-success mb-2">Set details saved.</div> : null}
      {qp.saved === "order" ? <div className="alert alert-success mb-2">Card order saved.</div> : null}
      {qp.notified ? <div className="alert alert-success mb-2">The class was notified about the updated cards.</div> : null}
      {qp.reviewed ? <div className="alert alert-success mb-2">Card review saved. The set owner was notified when another staff member reviewed it.</div> : null}
      {user.role === "parent" ? <div className="alert alert-info mb-2"><Icon name="lock" /><div>Read-only family view. Card editing and review are disabled for parent accounts.</div></div> : null}
      <Tabs items={[
        { href: `/study/${id}`, label: "All cards", active: mode === "all", count: cards.length },
        { href: `/study/${id}?mode=weak`, label: "Weak cards", active: mode === "weak", count: weakCards.length },
      ]} />
      <div className="grid grid-wide">
        <div className="stack">
          {mode === "weak" && !sessionCards.length ? (
            <Card><Empty icon="trophy" title="No weak cards" message="Cards you rate Again or Hard, or cards that lapse, appear here for extra practice." /></Card>
          ) : user.role === "parent" ? (
            <Card><Empty icon="study" title="Read-only set" message={`${cards.length} cards are available to read below. Only students and staff can run a review session.`} /></Card>
          ) : (
            <StudyClient title={mode === "weak" ? `${set.title} — weak cards` : set.title} cards={sessionCards} />
          )}
          {cards.length ? (
            <Card>
              <CardHeader
                title="Card library"
                subtitle={q ? `${cards.length} card${cards.length === 1 ? "" : "s"} match “${q}”.` : "Owners can edit cards. Changes apply to every learner."}
                action={<form method="get" action={`/study/${id}`} className="row" style={{ gap: 4 }}><input name="q" defaultValue={q} placeholder="Search cards" aria-label="Search cards" style={{ width: 120, fontSize: 11 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{q ? <Link className="btn btn-sm btn-ghost" href={`/study/${id}`}>Clear</Link> : null}</form>}
              />
              <div className="list">
                {cards.map((c, cardIndex) => (
                  <div key={c.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="study" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="title">{c.front}</div>
                      <div className="sub">{c.back}</div>
                      <div className="tiny muted" style={{ marginTop: 3 }}>Next review {c.due_at ? formatDate(c.due_at) : "now"} · interval {c.interval_days}d · ease {c.ease.toFixed(2)}</div>
                      {cardReviews.get(c.id) ? (
                        <div className="tiny" style={{ marginTop: 4 }}>
                          <Badge tone={cardReviews.get(c.id)?.status === "approved" ? "green" : "red"}>Card review: {cardReviews.get(c.id)?.status === "approved" ? "approved" : "needs work"}</Badge>
                          {cardReviews.get(c.id)?.note ? <span className="muted"> {cardReviews.get(c.id)?.note}</span> : null}
                        </div>
                      ) : null}
                      {isStaff(user) && !isOwner ? (
                        <details style={{ marginTop: 6 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Review this card</summary>
                          <form action={reviewStudyCardAction} className="mt-1">
                            <input type="hidden" name="set_id" value={set.id} />
                            <input type="hidden" name="card_id" value={c.id} />
                            <div className="stack-sm">
                              <select name="decision" aria-label={`Card review decision for ${c.front}`} defaultValue="approved">
                                <option value="approved">Approved</option>
                                <option value="needs_work">Needs work</option>
                              </select>
                              <input name="review_note" placeholder="Review note" aria-label={`Card review note for ${c.front}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save card review</button>
                            </div>
                          </form>
                        </details>
                      ) : null}
                      {isOwner ? (
                        <details style={{ marginTop: 6 }}>
                          <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit card</summary>
                          <form action={updateCard} className="mt-1">
                            <input type="hidden" name="card_id" value={c.id} />
                            <div className="stack-sm">
                              <input name="front" defaultValue={c.front} aria-label="Card front" />
                              <textarea name="back" defaultValue={c.back} rows={2} aria-label="Card back" />
                              <button className="btn btn-sm" type="submit">Save card</button>
                            </div>
                          </form>
                        </details>
                      ) : null}
                    </div>
                    {isOwner ? (
                      <div className="row" style={{ gap: 2 }}>
                        <form action={moveCardAction}>
                          <input type="hidden" name="set_id" value={set.id} />
                          <input type="hidden" name="card_id" value={c.id} />
                          <input type="hidden" name="direction" value="up" />
                          <button className="icon-btn" type="submit" aria-label="Move card up" title="Move card up" disabled={cardIndex === 0}>↑</button>
                        </form>
                        <form action={moveCardAction}>
                          <input type="hidden" name="set_id" value={set.id} />
                          <input type="hidden" name="card_id" value={c.id} />
                          <input type="hidden" name="direction" value="down" />
                          <button className="icon-btn" type="submit" aria-label="Move card down" title="Move card down" disabled={cardIndex === cards.length - 1}>↓</button>
                        </form>
                        <form action={deleteCard}><input type="hidden" name="card_id" value={c.id} /><button className="icon-btn" type="submit" aria-label="Delete card" title="Delete card"><Icon name="trash" size={15} /></button></form>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </Card>
          ) : null}
        </div>
        <div className="stack">
          <Card>
            <CardHeader title="Your progress" />
            <div className="card-body stack-sm">
              <div className="row-between small"><span>Cards in set</span><strong>{cards.length}</strong></div>
              <div className="row-between small"><span>Due now</span><strong>{due}</strong></div>
              <div className="row-between small"><span>Mastered (21d+)</span><strong>{mastered}</strong></div>
              <div className="row-between small"><span>Your reviews</span><strong>{reviews?.c ?? 0}</strong></div>
              <div className="row-between small"><span>Average rating</span><strong>{reviews?.avg ? Number(reviews.avg).toFixed(1) : "—"}</strong></div>
              <p className="tiny muted">Spaced repetition schedules each card further apart as your answers improve. Hard cards return sooner.</p>
            </div>
          </Card>
          {isOwner ? (
            <>
              <Card>
                <CardHeader title="Set history" subtitle="Creation, sharing, card and generation activity for this set." />
                {history.length ? (
                  <div className="list">
                    {history.map((entry, index) => (
                      <div key={`${entry.action}-${entry.created_at}-${index}`} className="list-item" style={{ alignItems: "center" }}>
                        <div className="list-icon"><Icon name="activity" /></div>
                        <div style={{ flex: 1, minWidth: 0 }}><div className="title tiny">{entry.action.replaceAll(".", " · ")}</div><div className="sub">{entry.actor_name || "System"} · {formatDateTime(entry.created_at)}</div></div>
                      </div>
                    ))}
                  </div>
                ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No activity recorded for this set yet.</p></div>}
              </Card>
              <Card>
                <CardHeader title="Set details" subtitle="Change the title, subject, description or who can see this set." />
                <form action={updateStudySetAction}>
                  <input type="hidden" name="set_id" value={set.id} />
                  <div className="card-body stack-sm">
                    <div className="field"><label htmlFor="edit-set-title">Title</label><input id="edit-set-title" name="title" required maxLength={160} defaultValue={set.title} /></div>
                    <div className="field"><label htmlFor="edit-set-subject">Subject</label><input id="edit-set-subject" name="subject" maxLength={80} defaultValue={set.subject || ""} /></div>
                    <div className="field"><label htmlFor="edit-set-description">Description</label><textarea id="edit-set-description" name="description" rows={2} maxLength={2000} defaultValue={set.description || ""} /></div>
                    <div className="field"><label htmlFor="edit-set-visibility">Who can see it</label>
                      <select id="edit-set-visibility" name="visibility" defaultValue={set.visibility}>
                        <option value="private">Only me</option>
                        <option value="class">Students and staff in my school</option>
                        <option value="school">Everyone in my school</option>
                      </select>
                    </div>
                    <button className="btn btn-primary btn-block" type="submit"><Icon name="save" /> Save set details</button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Add a card" subtitle={`${set.owner_name === user.name ? "You own" : "Admin access to"} this set`} />
                <form action={addCard}>
                  <input type="hidden" name="set_id" value={set.id} />
                  <div className="card-body">
                    <div className="field"><label htmlFor="front">Front</label><input id="front" name="front" required placeholder="Term or question" /></div>
                    <div className="field"><label htmlFor="back">Back</label><textarea id="back" name="back" required rows={3} placeholder="Definition or answer" /></div>
                    <button className="btn btn-primary btn-block" type="submit"><Icon name="plus" /> Add card</button>
                  </div>
                </form>
              </Card>
              <Card>
                <CardHeader title="Bulk add cards" subtitle="One card per line: Front | Back. A tab also works." />
                <form action={bulkAddCardsAction}>
                  <input type="hidden" name="set_id" value={set.id} />
                  <div className="card-body">
                    <div className="field">
                      <label htmlFor="bulk-cards">Card lines</label>
                      <textarea id="bulk-cards" name="cards" rows={7} maxLength={40000} placeholder={"Mitochondrion | Makes ATP\nNucleus | Stores DNA\nRibosome | Builds proteins"} />
                      <div className="hint">Up to 200 cards. Blank lines and lines starting with # are ignored.</div>
                    </div>
                    <button className="btn btn-primary btn-block" type="submit"><Icon name="plus" /> Add cards in bulk</button>
                  </div>
                </form>
              </Card>
              {isStaff(user) ? (
                <Card>
                  <CardHeader title="Share with a class" subtitle="Only students enrolled in the selected class can open a targeted share." />
                  <form action={shareStudySetAction}>
                    <input type="hidden" name="set_id" value={set.id} />
                    <div className="card-body">
                      <div className="field">
                        <label htmlFor="share-class">Class</label>
                        <select id="share-class" name="class_id" defaultValue="" required>
                          <option value="">Choose a class</option>
                          {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                        </select>
                      </div>
                      <button className="btn btn-primary btn-block" type="submit"><Icon name="share" /> Share set</button>
                    </div>
                  </form>
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <form action={notifyCardChangesAction} className="stack-sm">
                      <input type="hidden" name="set_id" value={set.id} />
                      <div className="field">
                        <label htmlFor="notify-cards-class">Tell a class the cards changed</label>
                        <select id="notify-cards-class" name="class_id" defaultValue="" required>
                          <option value="">Choose a class</option>
                          {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                        </select>
                      </div>
                      <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify class</button>
                    </form>
                  </div>
                  {shares.length ? (
                    <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                      <div className="label">Shared with</div>
                      <div className="stack-sm">
                        {shares.map((share) => (
                          <div key={share.id} className="row-between">
                            <span className="small">{share.title}</span>
                            <form action={revokeStudyShareAction}>
                              <input type="hidden" name="share_id" value={share.id} />
                              <button className="btn btn-sm btn-ghost" type="submit">Remove</button>
                            </form>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </Card>
              ) : null}
              {isStaff(user) ? (
                <Card>
                  <CardHeader title="Generate a quiz" subtitle="Create a real assessment from this set. Multiple choice, true/false and written answers are supported." />
                  <form action={generateQuizFromSetAction}>
                    <input type="hidden" name="set_id" value={set.id} />
                    <div className="card-body">
                      <div className="field"><label htmlFor="quiz-title">Quiz title</label><input id="quiz-title" name="title" maxLength={180} placeholder={`${set.title} — practice quiz`} /></div>
                      <div className="form-grid">
                        <div className="field">
                          <label htmlFor="quiz-format">Question format</label>
                          <select id="quiz-format" name="format" defaultValue="mcq">
                            <option value="mcq">Multiple choice</option>
                            <option value="tf">True / false</option>
                            <option value="short">Written answer</option>
                          </select>
                        </div>
                        <div className="field"><label htmlFor="quiz-count">Questions</label><input id="quiz-count" name="count" type="number" min={1} max={50} defaultValue={Math.min(10, cards.length)} /></div>
                      </div>
                      <div className="field">
                        <label htmlFor="quiz-class">Class (optional)</label>
                        <select id="quiz-class" name="class_id" defaultValue="">
                          <option value="">No class</option>
                          {classes.map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                        </select>
                      </div>
                      <button className="btn btn-primary btn-block" type="submit" disabled={cards.length < 2}><Icon name="assess" /> Generate quiz</button>
                      <p className="hint">The quiz is created in Assess. Answers stay on the server.</p>
                    </div>
                  </form>
                </Card>
              ) : null}
            </>
          ) : (
            <Card>
              <CardHeader title="Shared set" subtitle="Only the owner can add or edit cards. Your review progress is private." />
              <form action={copyStudySetAction} className="card-body stack-sm">
                <input type="hidden" name="set_id" value={set.id} />
                <p className="small muted" style={{ margin: 0 }}>Copy this set to practise a private version you can edit.</p>
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Copy to my sets</button>
              </form>
            </Card>
          )}
          <Card>
            <div className="card-body small muted">
              <strong style={{ color: "var(--text)" }}>Using this set well</strong>
              <p style={{ margin: "5px 0 0" }}>Say the answer before you reveal it. Rate honestly: “Again” should feel difficult. Short daily sessions beat one long session.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
