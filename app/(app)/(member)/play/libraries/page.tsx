import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isSchoolAdmin, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import {
  archivePlayItemAction, notifyPlayItemAction, restorePlayItemAction,
  reviewPlayItemAction, saveGameLibraryAction, sharePlayItemAction,
} from "@/app/actions/play-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";
import { parseGameMeta, type GameMeta } from "@/lib/games";

export const metadata = { title: "Subject game libraries" };

type Library = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null;
  body: string | null; status: string; visibility: string; meta: string | null; created_at: string; updated_at: string;
};
type LibraryMeta = {
  subject?: string; grade_band?: string; game_ids?: string[]; shared_with?: string[];
  review_note?: string; reviewed_by?: string; reviewed_at?: string; notified_at?: string;
};
type Game = { id: string; title: string; status: string; meta: string | null };
type Audit = { action: string; actor_name: string; created_at: string };

export default async function GameLibrariesPage({ searchParams }: {
  searchParams: Promise<{ q?: string; subject?: string; library?: string; error?: string; saved?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user)) redirect("/play");
  const params = await searchParams;
  const q = (params.q || "").trim();
  const subject = params.subject || "";
  const schoolId = user.school_id || "";
  const staff = isStaff(user);
  const admin = isSchoolAdmin(user);

  const where = ["school_id = ?", "app = 'game_library'"];
  const args: unknown[] = [schoolId];
  if (q) { where.push("(title ILIKE ? OR COALESCE(subtitle,'') ILIKE ? OR COALESCE(body,'') ILIKE ?)"); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (subject) { where.push("subtitle = ?"); args.push(subject); }
  const libraries = await all<Library>(`SELECT * FROM records WHERE ${where.join(" AND ")} ORDER BY updated_at DESC LIMIT 100`, ...args);
  const games = await all<Game>("SELECT id, title, status, meta FROM records WHERE app = 'game_config' AND school_id = ? AND status <> 'archived' ORDER BY title", schoolId);
  const staffRows = await all<{ id: string; name: string }>(
    "SELECT id, name FROM users WHERE school_id = ? AND status = 'active' AND role NOT IN ('student','parent','district_admin') AND id <> ? ORDER BY name",
    schoolId, user.id
  );
  const selected = params.library ? libraries.find((library) => library.id === params.library) : undefined;
  const selectedMeta: LibraryMeta = selected ? parseGameMeta<LibraryMeta>(selected.meta, {}) : {};
  const selectedGames = selected && selectedMeta.game_ids?.length
    ? await all<Game>(`SELECT id, title, status, meta FROM records WHERE id IN (${selectedMeta.game_ids.map(() => "?").join(",")}) AND app = 'game_config'`, ...selectedMeta.game_ids)
    : [];
  const selectedManager = !!selected && (selected.owner_id === user.id || admin);
  const history = selected && selectedManager
    ? await all<Audit>(
      `SELECT a.action, u.name AS actor_name, a.created_at FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       WHERE a.target = ? AND a.action LIKE 'game.library.%' ORDER BY a.created_at DESC LIMIT 30`,
      selected.id
    )
    : [];
  const subjects = [...new Set(libraries.map((library) => parseGameMeta<LibraryMeta>(library.meta, {}).subject).filter(Boolean))] as string[];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Play"
        title="Subject game libraries"
        subtitle="Collect real games into a subject and grade-band shelf, review it with staff, and publish it to the school."
        actions={<Link href="/play/games" className="btn btn-sm"><Icon name="play" /> Game library</Link>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">{params.saved === "created" ? "Library created." : params.saved === "edited" ? "Library updated." : params.saved === "shared" ? "Library shared with staff." : params.saved === "notified" ? "Library notification sent in-app." : params.saved === "reviewed" ? "Review saved." : params.saved === "archived" ? "Library archived." : "Library restored."}</Alert></div> : null}
      <Tabs items={[
        { href: "/play", label: "Live rooms", active: false },
        { href: "/play/games", label: "Games", active: false },
        { href: "/play/puzzles", label: "Puzzles", active: false },
        { href: "/play/tournaments", label: "Tournaments", active: false },
        { href: "/play/libraries", label: "Libraries", active: true, count: libraries.length },
        { href: "/play/reports", label: "Reports", active: false },
      ]} wrap />
      <div className="grid grid-4 mb-3">
        <Stat label="Libraries" value={libraries.length} hint="Subject shelves" icon="library" tone="purple" />
        <Stat label="Published" value={libraries.filter((library) => library.status === "published").length} hint="Visible to staff" icon="checkCircle" tone="green" />
        <Stat label="Games available" value={games.length} hint="Can be added" icon="play" tone="blue" />
        <Stat label="Your shelves" value={libraries.filter((library) => library.owner_id === user.id).length} hint="Including drafts" icon="user" />
      </div>

      <Card className="mb-2">
        <CardHeader title="Find a library" subtitle={`${libraries.length} shelf${libraries.length === 1 ? "" : "s"}`} action={
          <form method="get" action="/play/libraries" className="row wrap" style={{ gap: 6, flexBasis: "100%", minWidth: 0 }}>
            <input name="q" defaultValue={q} placeholder="Search libraries" aria-label="Search libraries" style={{ width: "100%", maxWidth: 170, minWidth: 0 }} />
            <select name="subject" defaultValue={subject} aria-label="Filter by subject" style={{ maxWidth: 150 }}>
              <option value="">All subjects</option>
              {subjects.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
            <button className="btn btn-sm" type="submit" aria-label="Search"><Icon name="search" /></button>
              <a className="btn btn-sm" href="/api/play/libraries/export"><Icon name="download" /> CSV</a>
          </form>
        } />
        {libraries.length ? (
          <div className="list">
            {libraries.map((library) => {
              const meta = parseGameMeta<LibraryMeta>(library.meta, {});
              return (
                <div key={library.id} className="list-item">
                  <div className="list-icon"><Icon name="library" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="row wrap" style={{ gap: 6 }}>
                      <Link href={`/play/libraries?library=${library.id}`} style={{ fontWeight: 600, color: "var(--text)" }}>{library.title}</Link>
                      <Badge tone={library.status === "published" ? "green" : library.status === "archived" ? "default" : "amber"}>{library.status}</Badge>
                      {meta.grade_band ? <Badge>{meta.grade_band}</Badge> : null}
                    </div>
                    <div className="sub">{meta.subject || library.subtitle || "General"} · {meta.game_ids?.length || 0} games{meta.shared_with?.length ? ` · shared with ${meta.shared_with.length}` : ""}</div>
                  </div>
                  <Link href={`/play/libraries?library=${library.id}`} className="btn btn-sm">Open</Link>
                </div>
              );
            })}
          </div>
        ) : <Empty icon="library" title="No libraries match" message="Create a subject shelf from real games, or clear the filters." />}
      </Card>

      <div className="grid grid-wide">
        <div className="stack">
          {selected ? (
            <Card>
              <CardHeader title={selected.title} subtitle={`${selectedMeta.subject || "General"}${selectedMeta.grade_band ? ` · ${selectedMeta.grade_band}` : ""} · ${selectedGames.length} games`} action={<Link className="btn btn-sm" href="/play/libraries">Close</Link>} />
              <div className="card-body stack-sm">
                <p className="small" style={{ margin: 0 }}>{selected.body || "No description."}</p>
                <div className="row-between small"><span>Status</span><strong>{selected.status}</strong></div>
                <div className="row-between small"><span>Updated</span><span>{formatDateTime(selected.updated_at)}</span></div>
                {selectedMeta.review_note ? <div className="row-between small"><span>Review</span><span>{selectedMeta.review_note}</span></div> : null}
                {selectedMeta.notified_at ? <div className="row-between small"><span>Notified</span><span>{formatDateTime(selectedMeta.notified_at)}</span></div> : null}
                <div className="stack-sm">
                  {selectedGames.map((game) => (
                    <div key={game.id} className="row-between" style={{ gap: 8 }}>
                      <Link href={`/play/games/${game.id}`} className="small" style={{ color: "var(--text)" }}>{game.title}</Link>
                      <Badge>{parseGameMeta<GameMeta>(game.meta, {}).subject || "General"}</Badge>
                    </div>
                  ))}
                  {!selectedGames.length ? <p className="small muted">No games in this shelf.</p> : null}
                </div>
              </div>
              {selectedManager ? (
                <>
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <h3 style={{ fontSize: 13, marginBottom: 8 }}>Edit library</h3>
                    <form action={saveGameLibraryAction} className="stack-sm">
                      <input type="hidden" name="library_id" value={selected.id} />
                      <Field label="Title" htmlFor="edit-library-title"><input id="edit-library-title" name="title" defaultValue={selected.title} required maxLength={160} /></Field>
                      <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
                        <Field label="Subject" htmlFor="edit-library-subject"><input id="edit-library-subject" name="subject" defaultValue={selectedMeta.subject || ""} maxLength={80} /></Field>
                        <Field label="Grade band" htmlFor="edit-library-grade"><input id="edit-library-grade" name="grade_band" defaultValue={selectedMeta.grade_band || ""} maxLength={40} /></Field>
                      </div>
                      <Field label="Description" htmlFor="edit-library-body"><textarea id="edit-library-body" name="description" rows={3} defaultValue={selected.body || ""} maxLength={3000} /></Field>
                      <Field label="Games" htmlFor="edit-library-games" hint="Hold Ctrl or ⌘ to select more than one.">
                        <select id="edit-library-games" name="game_ids" multiple size={Math.min(8, Math.max(3, games.length))} defaultValue={selectedMeta.game_ids || []}>
                          {games.map((game) => <option key={game.id} value={game.id}>{game.title}</option>)}
                        </select>
                      </Field>
                      <Field label="Status" htmlFor="edit-library-status"><select id="edit-library-status" name="status" defaultValue={selected.status === "published" ? "published" : "draft"}><option value="draft">Draft</option><option value="published">Published</option></select></Field>
                      <button className="btn btn-primary btn-sm" type="submit"><Icon name="check" /> Save library</button>
                    </form>
                  </div>
                  <div className="card-body stack-sm" style={{ borderTop: "1px solid var(--line)" }}>
                    <h3 style={{ fontSize: 13, margin: 0 }}>Share, review and organize</h3>
                    <form action={sharePlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                      <input type="hidden" name="app" value="game_library" />
                      <input type="hidden" name="item_id" value={selected.id} />
                      <Field label="Share with staff" htmlFor="library-share"><select id="library-share" name="target_user_id" required defaultValue=""><option value="" disabled>Choose staff</option>{staffRows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                      <input name="note" placeholder="Optional note" aria-label="Share note" style={{ maxWidth: 180 }} />
                      <button className="btn btn-sm" type="submit"><Icon name="share" /> Share</button>
                    </form>
                    <form action={notifyPlayItemAction}>
                      <input type="hidden" name="app" value="game_library" />
                      <input type="hidden" name="item_id" value={selected.id} />
                      <button className="btn btn-sm" type="submit"><Icon name="bell" /> Notify school staff</button>
                    </form>
                    <form action={reviewPlayItemAction} className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
                      <input type="hidden" name="app" value="game_library" />
                      <input type="hidden" name="item_id" value={selected.id} />
                      <input name="review_note" placeholder="Review note" aria-label="Review note" required style={{ flex: "1 1 180px" }} />
                      <button className="btn btn-sm" type="submit"><Icon name="checkCircle" /> Mark reviewed</button>
                    </form>
                    {selected.status === "archived" ? (
                      <form action={restorePlayItemAction}><input type="hidden" name="app" value="game_library" /><input type="hidden" name="item_id" value={selected.id} /><button className="btn btn-sm" type="submit">Restore library</button></form>
                    ) : (
                      <form action={archivePlayItemAction}><input type="hidden" name="app" value="game_library" /><input type="hidden" name="item_id" value={selected.id} /><button className="btn btn-sm btn-danger" type="submit">Archive library</button></form>
                    )}
                  </div>
                  <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
                    <h3 style={{ fontSize: 13, marginBottom: 8 }}>Library history</h3>
                    {history.length ? history.map((entry, index) => (
                      <div key={`${entry.action}-${index}`} className="row-between small" style={{ padding: "3px 0" }}><span>{entry.action}</span><span className="muted">{entry.actor_name || "Staff"} · {formatDateTime(entry.created_at)}</span></div>
                    )) : <p className="small muted" style={{ margin: 0 }}>No library changes yet.</p>}
                  </div>
                </>
              ) : <div className="card-body"><p className="small muted">Read-only library. Only the owner or a school administrator can edit it.</p></div>}
            </Card>
          ) : null}
        </div>

        <div className="stack">
          {staff ? (
            <Card>
              <CardHeader title="Create a subject library" subtitle="Choose real games from this school." />
              <form action={saveGameLibraryAction}>
                <div className="card-body stack-sm">
                  <Field label="Title" htmlFor="library-title" required><input id="library-title" name="title" required maxLength={160} placeholder="e.g. Grade 8 biology review shelf" /></Field>
                  <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
                    <Field label="Subject" htmlFor="library-subject"><input id="library-subject" name="subject" maxLength={80} defaultValue="General" /></Field>
                    <Field label="Grade band" htmlFor="library-grade"><input id="library-grade" name="grade_band" maxLength={40} placeholder="e.g. Grades 6-8" /></Field>
                  </div>
                  <Field label="Description" htmlFor="library-body"><textarea id="library-body" name="description" rows={3} maxLength={3000} /></Field>
                  <Field label="Games" htmlFor="library-games" hint="Select one or more games.">
                    <select id="library-games" name="game_ids" multiple required size={Math.min(8, Math.max(3, games.length))}>
                      {games.map((game) => <option key={game.id} value={game.id}>{game.title}</option>)}
                    </select>
                  </Field>
                  <Field label="Status" htmlFor="library-status"><select id="library-status" name="status" defaultValue="draft"><option value="draft">Save as draft</option><option value="published">Publish to staff</option></select></Field>
                  <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create library</button>
                  {!games.length ? <p className="hint">Create a game first, then add it to a subject library.</p> : null}
                </div>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="How libraries work" />
            <div className="card-body small muted stack-sm">
              <p style={{ margin: 0 }}>A library groups real games by subject and grade band. It does not copy games or scores.</p>
              <p style={{ margin: 0 }}>Only school staff can open this page. Students play through the original game links.</p>
              <p style={{ margin: 0 }}>Sharing notifies one staff member; notify reaches the whole school staff in-app.</p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
