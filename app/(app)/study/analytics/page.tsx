import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all } from "@/lib/db";
import { lastDays, reviewStats, visibleStudySets } from "@/lib/flashcards";
import {
  createAnalyticsViewAction,
  notifyAnalyticsViewAction,
  organizeAnalyticsViewAction,
  reviewAnalyticsViewAction,
  shareAnalyticsViewAction,
  updateAnalyticsViewAction,
} from "@/app/actions/flashcards-wave11";
import { metricLabel, toolMeta, ANALYTICS_METRICS } from "@/lib/study-tools";
import { StudyTabs } from "@/components/flashcards/StudyTabs";
import { Badge, Card, CardHeader, Empty, PageHeader, Stat, TableWrap } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Study analytics" };

type ReviewRow = { rating: number; created_at: string };
type SetStat = { id: string; title: string; reviews: number; average: number | null; learners: number };

export default async function StudyAnalyticsPage({ searchParams }: {
  searchParams: Promise<{ child?: string; q?: string; saved?: string; shared?: string; notified?: string; error?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const staff = isStaff(user) && user.role !== "parent";
  const admin = isSchoolAdmin(user);
  const children = user.role === "parent"
    ? await all<{ id: string; name: string }>(
      "SELECT u.id, u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id WHERE pl.parent_id = ? AND pl.status = 'verified' ORDER BY u.name",
      user.id
    )
    : [];
  const selectedChild = user.role === "parent"
    ? children.find((child) => child.id === params.child) || children[0]
    : undefined;
  const learnerId = user.role === "student" ? user.id : selectedChild?.id;
  const staffView = isStaff(user) && user.role !== "parent";
  const adminView = isSchoolAdmin(user);

  const reviews = user.school_id
    ? learnerId
      ? await all<ReviewRow>(
        `SELECT cr.rating, cr.created_at FROM card_reviews cr
         WHERE cr.user_id = ? ORDER BY cr.created_at DESC LIMIT 3000`,
        learnerId
      )
      : staffView
        ? await all<ReviewRow>(
          `SELECT cr.rating, cr.created_at FROM card_reviews cr
           JOIN cards c ON c.id = cr.card_id JOIN study_sets ss ON ss.id = c.set_id
           WHERE ss.school_id = ? AND (? = 1 OR ss.owner_id = ?)
           ORDER BY cr.created_at DESC LIMIT 3000`,
          user.school_id, adminView ? 1 : 0, user.id
        )
        : []
    : [];
  const stats = reviewStats(reviews);
  const days = lastDays(14);
  const counts = new Map<string, number>();
  for (const review of reviews) {
    const day = String(review.created_at).slice(0, 10);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const peak = Math.max(1, ...days.map((day) => counts.get(day) ?? 0));
  const setStats = learnerId
    ? await all<SetStat>(
      `SELECT ss.id, ss.title,
         COUNT(cr.id)::int AS reviews,
         ROUND(AVG(cr.rating)::numeric, 2)::float AS average,
         COUNT(DISTINCT cr.user_id)::int AS learners
       FROM card_reviews cr JOIN cards c ON c.id = cr.card_id JOIN study_sets ss ON ss.id = c.set_id
       WHERE cr.user_id = ? AND ss.school_id = ?
       GROUP BY ss.id, ss.title ORDER BY reviews DESC LIMIT 20`,
      learnerId, user.school_id
    )
    : staffView
      ? await all<SetStat>(
        `SELECT ss.id, ss.title,
           COUNT(cr.id)::int AS reviews,
           ROUND(AVG(cr.rating)::numeric, 2)::float AS average,
           COUNT(DISTINCT cr.user_id)::int AS learners
         FROM study_sets ss JOIN cards c ON c.set_id = ss.id LEFT JOIN card_reviews cr ON cr.card_id = c.id
         WHERE ss.school_id = ? AND (? = 1 OR ss.owner_id = ?)
         GROUP BY ss.id, ss.title ORDER BY reviews DESC LIMIT 20`,
        user.school_id, adminView ? 1 : 0, user.id
      )
      : [];
  const sets = await visibleStudySets(user);
  const setIds = sets.map((set) => set.id);
  const colleagues = staff && user.school_id
    ? await all<{ id: string; name: string }>(
      `SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND id <> ?
       AND role IN ('teacher','assistant','substitute','counselor','librarian','it_admin','principal','admin') ORDER BY name`,
      user.school_id, user.id
    )
    : [];
  const savedViews = user.school_id && user.role !== "parent"
    ? (await all<{ id: string; owner_id: string; owner_name: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string; meta: string | null; updated_at: string }>(
      `SELECT r.id, r.owner_id, u.name AS owner_name, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.updated_at
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'study_analytics_view' AND r.school_id = ?
       ORDER BY r.updated_at DESC LIMIT 100`,
      user.school_id
    )).filter((view) => {
      const meta = toolMeta(view.meta);
      if (view.owner_id === user.id || admin) return true;
      if (meta.archived) return false;
      return (meta.shared_with || []).includes(user.id) || view.visibility === "school";
    }).filter((view) => {
      if (!q) return true;
      const meta = toolMeta(view.meta);
      return [view.title, view.body, view.owner_name, meta.note, meta.metric].some((value) => String(value || "").toLowerCase().includes(q));
    })
    : [];
  const viewAudits = user.school_id
    ? await all<{ id: string; action: string; target: string | null; created_at: string; actor_name: string | null }>(
      `SELECT a.id, a.action, a.target, a.created_at, u.name AS actor_name FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.school_id = ? AND a.action LIKE 'study.analytics.%' ORDER BY a.created_at DESC LIMIT 30`,
      user.school_id
    )
    : [];
  const due = setIds.length
    ? (await all<{ c: number }>(
      `SELECT COUNT(*)::int AS c FROM cards WHERE set_id IN (${setIds.map(() => "?").join(",")})
       AND (due_at IS NULL OR due_at <= now())`,
      ...setIds
    ))[0]?.c ?? 0
    : 0;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Study"
        title="Study analytics"
        subtitle="Review accuracy, consistency and due cards, calculated from saved card reviews."
        actions={<div className="row wrap"><Badge tone="blue"><Icon name="activity" size={12} /> {reviews.length} reviews</Badge><a className="btn btn-sm" href="/api/study/export"><Icon name="download" /> Export CSV</a><a className="btn btn-sm" href="/api/study/tools/export?type=analytics"><Icon name="download" /> Saved views CSV</a></div>}
      />
      <StudyTabs active="analytics" />
      {params.error ? <div className="alert alert-warn mb-2">{params.error}</div> : null}
      {params.saved ? <div className="alert alert-success mb-2">Saved analytics view updated.</div> : null}
      {params.shared ? <div className="alert alert-success mb-2">Saved view shared with {params.shared}.</div> : null}
      {params.notified ? <div className="alert alert-success mb-2">Colleagues were notified in the app.</div> : null}
      {user.role === "parent" && children.length ? (
        <Card className="mb-2">
          <div className="card-body">
            <form method="get" action="/study/analytics" className="row wrap" style={{ alignItems: "flex-end" }}>
              <div style={{ flex: "0 1 240px" }}>
                <label htmlFor="analytics-child">Child</label>
                <select id="analytics-child" name="child" defaultValue={selectedChild?.id || ""}>
                  {children.map((child) => <option key={child.id} value={child.id}>{child.name}</option>)}
                </select>
              </div>
              <button className="btn btn-sm" type="submit">View child</button>
            </form>
          </div>
        </Card>
      ) : null}

      {user.role !== "parent" ? (
        <Card className="mb-2">
          <CardHeader
            title="Saved analytics views"
            subtitle="Save a named view, share it with a colleague and keep the review note with it."
            action={<form method="get" action="/study/analytics" className="row" style={{ gap: 4 }}><input name="q" defaultValue={params.q || ""} placeholder="Search views" aria-label="Search saved analytics views" style={{ width: 130, fontSize: 11.5 }} /><button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" size={13} /></button>{q ? <Link className="btn btn-sm btn-ghost" href="/study/analytics">Clear</Link> : null}</form>}
          />
          {savedViews.length ? (
            <div className="list">
              {savedViews.map((view) => {
                const meta = toolMeta(view.meta);
                const isOwner = view.owner_id === user.id || admin;
                return (
                  <div key={view.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="activity" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="small">{view.title}</strong>
                        <Badge tone="blue">{metricLabel(meta.metric)}</Badge>
                        <Badge tone="purple">{String(meta.scope || "self")}</Badge>
                        <Badge tone="amber">{Number(meta.range_days) || 14}d</Badge>
                        {meta.pinned ? <Badge tone="amber">Pinned</Badge> : null}
                        {meta.archived ? <Badge tone="default">Archived</Badge> : null}
                        {meta.review_status ? <Badge tone={meta.review_status === "needs_work" ? "red" : "green"}>Review: {String(meta.review_status)}</Badge> : null}
                      </div>
                      <div className="sub">{view.body || "No note."} · owner {view.owner_name}</div>
                      {isOwner ? (
                        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
                          <details>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Edit view</summary>
                            <form action={updateAnalyticsViewAction} className="stack-sm mt-1">
                              <input type="hidden" name="view_id" value={view.id} />
                              <input name="view_name" defaultValue={view.title} aria-label={`View name for ${view.title}`} maxLength={120} />
                              <select name="view_metric" aria-label={`Metric for ${view.title}`} defaultValue={String(meta.metric || "reviews")}>
                                {ANALYTICS_METRICS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                              </select>
                              <input name="view_range" type="number" min={7} max={120} defaultValue={Number(meta.range_days) || 14} aria-label={`Range for ${view.title}`} />
                              <input name="view_note" defaultValue={String(meta.note || "")} aria-label={`Note for ${view.title}`} maxLength={1000} />
                              <button className="btn btn-sm" type="submit">Save view</button>
                            </form>
                          </details>
                          <details>
                            <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Share view</summary>
                            <form action={shareAnalyticsViewAction} className="stack-sm mt-1">
                              <input type="hidden" name="view_id" value={view.id} />
                              <select name="share_teacher" aria-label={`Share ${view.title}`} defaultValue="" required>
                                <option value="">Choose a colleague</option>
                                {colleagues.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                              </select>
                              <button className="btn btn-sm" type="submit">Share view</button>
                            </form>
                          </details>
                          <form action={organizeAnalyticsViewAction} className="row" style={{ gap: 4 }}>
                            <input type="hidden" name="view_id" value={view.id} />
                            <select name="view_flag" aria-label={`Organize ${view.title}`} defaultValue="pin">
                              <option value="pin">Pin</option><option value="unpin">Unpin</option><option value="archive">Archive</option><option value="restore">Restore</option>
                            </select>
                            <button className="btn btn-sm" type="submit">Organize view</button>
                          </form>
                          <form action={notifyAnalyticsViewAction}>
                            <input type="hidden" name="view_id" value={view.id} />
                            <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify view readers</button>
                          </form>
                        </div>
                      ) : null}
                      {staff && view.owner_id !== user.id ? (
                        <details style={{ marginTop: 8 }}>
                          <summary className="btn btn-sm" style={{ display: "inline-flex", listStyle: "none" }}>Review view</summary>
                          <form action={reviewAnalyticsViewAction} className="stack-sm mt-1">
                            <input type="hidden" name="view_id" value={view.id} />
                            <select name="view_review" aria-label={`Review ${view.title}`} defaultValue="approved">
                              <option value="approved">Approve</option><option value="needs_work">Needs work</option>
                            </select>
                            <input name="view_review_note" placeholder="Review note" aria-label={`Review note for ${view.title}`} maxLength={1000} />
                            <button className="btn btn-sm" type="submit">Save view review</button>
                          </form>
                        </details>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No saved views yet.</p></div>}
          <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
            <form action={createAnalyticsViewAction} className="stack-sm">
              <div className="form-grid">
                <div className="field"><label htmlFor="view-name">View name</label><input id="view-name" name="view_name" required maxLength={120} placeholder="e.g. Year 10 exam readiness" /></div>
                <div className="field"><label htmlFor="view-metric">Metric</label>
                  <select id="view-metric" name="view_metric" defaultValue="reviews">
                    {ANALYTICS_METRICS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                  </select>
                </div>
              </div>
              <div className="form-grid">
                <div className="field"><label htmlFor="view-scope">Scope</label>
                  <select id="view-scope" name="view_scope" defaultValue="self">
                    <option value="self">Only me</option>
                    <option value="class">One class</option>
                    {admin ? <option value="school">Whole school</option> : null}
                  </select>
                </div>
                <div className="field"><label htmlFor="view-range">Days</label><input id="view-range" name="view_range" type="number" min={7} max={120} defaultValue={14} /></div>
              </div>
              <div className="field"><label htmlFor="view-note">Note</label><input id="view-note" name="view_note" maxLength={1000} placeholder="What decision does this view support?" /></div>
              <button className="btn btn-primary btn-sm" type="submit"><Icon name="plus" /> Save analytics view</button>
            </form>
            {viewAudits.length ? (
              <div className="mt-2">
                <div className="label">View history</div>
                <div className="stack-sm" style={{ marginTop: 4 }}>
                  {viewAudits.slice(0, 8).map((entry) => (
                    <div key={entry.id} className="row-between tiny">
                      <span>{entry.action.replaceAll(".", " · ")}</span>
                      <span className="muted">{entry.actor_name || "System"} · {new Date(entry.created_at).toISOString().slice(0, 10)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Reviews" value={stats.total} hint={learnerId ? "Saved ratings" : "Across visible sets"} icon="study" />
        <Stat label="Accuracy" value={stats.accuracy == null ? "—" : `${stats.accuracy}%`} hint="Good or Easy ratings" icon="target" tone="green" />
        <Stat label="Average rating" value={stats.average ?? "—"} hint="Out of 4" icon="activity" tone="purple" />
        <Stat label="Study streak" value={`${stats.streak}d`} hint="Consecutive active days" icon="trophy" tone={stats.streak ? "amber" : "blue"} />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Reviews, last 14 days" subtitle="Each bar is a saved card rating." />
            <div className="card-body">
              <div className="row" style={{ alignItems: "flex-end", gap: 6, minHeight: 150 }}>
                {days.map((day) => {
                  const value = counts.get(day) ?? 0;
                  return (
                    <div key={day} style={{ flex: 1, textAlign: "center" }} title={`${day}: ${value} reviews`}>
                      <div style={{ height: 110, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
                        <div style={{ width: "70%", minHeight: value ? 5 : 2, height: `${Math.max(2, (value / peak) * 100)}%`, background: value ? "var(--blue)" : "var(--line)", borderRadius: 4 }} />
                      </div>
                      <div className="tiny muted" style={{ marginTop: 4 }}>{day.slice(5)}</div>
                    </div>
                  );
                })}
              </div>
              <p className="tiny muted" style={{ marginBottom: 0 }}>{stats.days.length ? `Last review ${stats.days[0]}.` : "No saved reviews yet."}</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="By study set" subtitle={learnerId ? "Your review history" : "Aggregate activity for sets you own"} />
            {setStats.length ? (
              <TableWrap>
                <table className="data">
                  <thead><tr><th>Set</th><th className="num">Reviews</th><th className="num">Average</th><th className="num">Learners</th></tr></thead>
                  <tbody>
                    {setStats.map((row) => (
                      <tr key={row.id}>
                        <td><Link href={`/study/${row.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{row.title}</Link></td>
                        <td className="num">{row.reviews}</td>
                        <td className="num">{row.average ?? "—"}</td>
                        <td className="num">{row.learners}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            ) : <div className="card-body"><Empty icon="study" title="No review history" message="Save a study session to build the analytics view." /></div>}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Due now" subtitle="Cards across sets you can study." />
            <div className="card-body">
              <div className="stat-value">{due}</div>
              <div className="stat-label">cards ready for review</div>
              <Link href="/study/mistakes" className="btn btn-sm mt-2">Review weak cards</Link>
            </div>
          </Card>
          <Card>
            <CardHeader title="What this measures" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>Accuracy is the share of ratings at Good or Easy. It is not a grade.</p>
              <p style={{ margin: 0 }}>A streak counts days with at least one saved card review. It resets after a missed day.</p>
              <p style={{ margin: 0 }}>Staff see aggregate activity for sets they own. They do not see another learner&apos;s private review history.</p>
              <p style={{ margin: 0 }}>Parent accounts are limited to verified children and cannot change study data.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Next step" />
            <div className="card-body">
              <Link href="/study/goals" className="btn btn-primary btn-sm">Set a goal</Link>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
