import { requireUser, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import { addBookAction, borrowBookAction, returnBookAction, updateReadingProgressAction } from "@/app/actions/learning";
import {
  archiveBookAction, cancelReservationAction, issueReservationAction, renewLoanAction,
  reserveBookAction, updateBookAction,
} from "@/app/actions/library-extra";
import { Badge, Card, CardHeader, Empty, PageHeader, Progress, Stat, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Library" };

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; error?: string; borrowed?: string; returned?: string; saved?: string; reserved?: string; cancelled?: string; issued?: string; renewed?: string; updated?: string; archived?: string; restored?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const view = qp.view === "loans" ? "loans" : "catalog";
  const q = (qp.q || "").trim();
  const canManage = ["librarian", "admin", "principal"].includes(user.role);
  const books = user.school_id ? await all<{ id: string; title: string; author: string | null; isbn: string | null; genre: string | null; description: string | null; copies: number; digital: number; cover: string; active_loans: number; my_loan: string | null; my_page: number | null; my_total: number | null; my_reservation: string | null; reservation_count: number }>(
    `SELECT b.*, 
      (SELECT COUNT(*) FROM loans l WHERE l.book_id = b.id AND l.returned_at IS NULL) AS active_loans,
      (SELECT l.id FROM loans l WHERE l.book_id = b.id AND l.user_id = ? AND l.returned_at IS NULL LIMIT 1) AS my_loan,
      (SELECT rp.page FROM reading_progress rp WHERE rp.book_id = b.id AND rp.user_id = ?) AS my_page,
      (SELECT rp.total FROM reading_progress rp WHERE rp.book_id = b.id AND rp.user_id = ?) AS my_total,
      (SELECT r.id FROM records r WHERE r.app = 'library_reservation' AND r.title = b.id AND r.owner_id = ? AND r.status = 'active' LIMIT 1) AS my_reservation,
      (SELECT COUNT(*) FROM records r WHERE r.app = 'library_reservation' AND r.title = b.id AND r.status = 'active') AS reservation_count
     FROM books b WHERE b.school_id = ?
       AND NOT EXISTS (SELECT 1 FROM records a WHERE a.app = 'library_book_archive' AND a.title = b.id AND a.school_id = b.school_id AND a.status = 'active')
       AND (? = '' OR lower(b.title) LIKE ? OR lower(b.author) LIKE ? OR lower(b.genre) LIKE ?)
     ORDER BY b.title`,
    user.id, user.id, user.id, user.id, user.school_id, q, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`, `%${q.toLowerCase()}%`
  ) : [];
  const myLoans = await all<{ id: string; title: string; author: string | null; due_at: string; returned_at: string | null; borrowed_at: string; book_id: string }>(
    `SELECT l.id, b.title, b.author, l.due_at, l.returned_at, l.borrowed_at, l.book_id
     FROM loans l JOIN books b ON b.id = l.book_id WHERE l.user_id = ? ORDER BY l.returned_at IS NULL DESC, l.borrowed_at DESC`, user.id
  );
  const libraryLoans = canManage ? await all<{ id: string; title: string; name: string; due_at: string; returned_at: string | null }>(
    `SELECT l.id, b.title, u.name, l.due_at, l.returned_at FROM loans l JOIN books b ON b.id = l.book_id JOIN users u ON u.id = l.user_id
     WHERE b.school_id = ? ORDER BY l.returned_at IS NULL DESC, l.due_at LIMIT 80`, user.school_id
  ) : [];
  const myReservations = await all<{ id: string; title: string; author: string | null; created_at: string }>(
    `SELECT r.id, b.title, b.author, r.created_at FROM records r JOIN books b ON b.id = r.title
     WHERE r.app = 'library_reservation' AND r.owner_id = ? AND r.status = 'active' ORDER BY r.created_at`, user.id
  );
  const reservationQueue = canManage && user.school_id ? await all<{ id: string; title: string; name: string; created_at: string }>(
    `SELECT r.id, b.title, u.name, r.created_at FROM records r JOIN books b ON b.id = r.title JOIN users u ON u.id = r.owner_id
     WHERE r.app = 'library_reservation' AND r.school_id = ? AND r.status = 'active' ORDER BY r.created_at LIMIT 80`, user.school_id
  ) : [];
  const activeLoans = myLoans.filter((l) => !l.returned_at);
  const overdue = activeLoans.filter((l) => new Date(l.due_at) < new Date());

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Library"
        title="School library"
        subtitle="Find books, borrow copies, follow reading progress, and keep a reading list."
        actions={<div className="row wrap"><form action="/library" className="row" role="search"><input name="q" defaultValue={q} placeholder="Search title, author, genre" aria-label="Search library" style={{ width: 220 }} /><button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button></form>{canManage ? <a className="btn btn-sm" href="/api/library/export"><Icon name="download" /> CSV report</a> : null}</div>}
      />
      {qp.error ? <div className="alert alert-warn mb-2">{qp.error}</div> : null}
      {qp.borrowed ? <div className="alert alert-success mb-2"><Icon name="checkCircle" /> Book borrowed. It is due in 14 days.</div> : null}
      {qp.returned ? <div className="alert alert-success mb-2"><Icon name="checkCircle" /> Book returned.</div> : null}
      {qp.saved ? <div className="alert alert-success mb-2">Reading progress saved.</div> : null}
      {qp.reserved ? <div className="alert alert-success mb-2"><Icon name="clock" /> Reserved. The librarian will notify you when a copy is ready.</div> : null}
      {qp.cancelled ? <div className="alert alert-success mb-2">Reservation cancelled.</div> : null}
      {qp.issued ? <div className="alert alert-success mb-2">Reserved copy issued as a 14-day loan.</div> : null}
      {qp.renewed ? <div className="alert alert-success mb-2">Loan renewed for 14 more days.</div> : null}
      {qp.updated ? <div className="alert alert-success mb-2">Book details saved.</div> : null}
      {qp.archived ? <div className="alert alert-success mb-2">Book archived. Its history is kept.</div> : null}
      {qp.restored ? <div className="alert alert-success mb-2">Book restored to the catalog.</div> : null}
      <div className="grid grid-4 mb-3">
        <Stat label="Catalog" value={books.length} hint="Titles at this school" icon="library" />
        <Stat label="Your loans" value={activeLoans.length} hint={`${overdue.length} overdue`} icon="bookOpen" tone={overdue.length ? "red" : "blue"} />
        <Stat label="Read complete" value={myLoans.filter((l) => l.returned_at).length} hint="Returned books" icon="checkCircle" tone="green" />
        <Stat label="Available now" value={books.filter((b) => b.active_loans < b.copies).length} hint="Titles with a free copy" icon="star" tone="purple" />
      </div>
      <Tabs items={[
        { href: "/library", label: "Catalog", active: view === "catalog" },
        { href: "/library?view=loans", label: "My reading", active: view === "loans", count: activeLoans.length },
      ]} />

      {view === "catalog" ? (
        <>
          <div className="grid grid-auto">
            {books.map((b) => {
              const available = b.active_loans < b.copies;
              const pct = b.my_page != null && b.my_total ? Math.min(100, Math.round((b.my_page / b.my_total) * 100)) : 0;
              return (
                <Card key={b.id}>
                  <div style={{ height: 76, background: `linear-gradient(125deg, ${b.cover}, ${b.cover}cc)`, borderRadius: "14px 14px 0 0", padding: "12px 15px", display: "flex", alignItems: "flex-end", color: "#fff" }}>
                    <div><div className="tiny" style={{ opacity: .75 }}>{b.genre || "General"}</div><strong style={{ fontSize: 14 }}>{b.title}</strong></div>
                  </div>
                  <div className="card-body">
                    <div className="small muted">{b.author || "Unknown author"}</div>
                    <p className="tiny muted" style={{ minHeight: 30, marginTop: 5 }}>{b.description || "No description."}</p>
                    <div className="row-between">
                      <Badge tone={available ? "green" : b.my_reservation ? "blue" : "amber"}>{available ? `${b.copies - b.active_loans} available` : b.my_reservation ? "Reserved" : "All borrowed"}</Badge>
                      <div className="row" style={{ gap: 4 }}>{b.reservation_count ? <Badge tone="amber">{b.reservation_count} waiting</Badge> : null}{b.digital ? <Badge tone="purple">Digital</Badge> : <Badge>{b.copies} copies</Badge>}</div>
                    </div>
                    {b.my_page != null && b.my_total ? <div className="mt-1"><Progress value={pct} label={`Page ${b.my_page} of ${b.my_total}`} /></div> : null}
                    <div className="form-actions" style={{ marginTop: 10 }}>
                      {b.my_loan ? (
                        <form action={returnBookAction}><input type="hidden" name="loan_id" value={b.my_loan} /><button className="btn btn-sm btn-block" type="submit">Return book</button></form>
                      ) : available ? (
                        <form action={borrowBookAction}><input type="hidden" name="book_id" value={b.id} /><button className="btn btn-sm btn-primary" type="submit" disabled={user.role === "parent"}>{user.role === "parent" ? "Students borrow" : "Borrow"}</button></form>
                      ) : b.my_reservation ? (
                        <form action={cancelReservationAction}><input type="hidden" name="reservation_id" value={b.my_reservation} /><button className="btn btn-sm btn-block" type="submit">Cancel reservation</button></form>
                      ) : user.role === "parent" ? (
                        <span className="tiny muted">Students reserve books.</span>
                      ) : (
                        <form action={reserveBookAction}><input type="hidden" name="book_id" value={b.id} /><button className="btn btn-sm btn-block" type="submit"><Icon name="clock" /> Reserve a copy</button></form>
                      )}
                      {b.digital ? (
                        <form action={updateReadingProgressAction} className="row" style={{ gap: 4 }}>
                          <input type="hidden" name="book_id" value={b.id} />
                          <input type="hidden" name="total" value={b.my_total || 300} />
                          <input name="page" type="number" min="0" defaultValue={b.my_page || 0} style={{ width: 64 }} aria-label="Current page" />
                          <button className="btn btn-sm" type="submit">Save page</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
          {!books.length ? <Card><Empty icon="library" title={q ? "No matching books" : "No books yet"} message={q ? "Try another title, author, or genre." : "Library staff can add the first title."} /></Card> : null}
          {canManage ? (
            <Card className="mt-3">
              <CardHeader title="Add a book" subtitle={`Library staff only · ${ROLE_LABELS[user.role]}`} />
              <form action={addBookAction}>
                <div className="card-body">
                  <div className="form-grid">
                    <div className="field"><label htmlFor="title">Title</label><input id="title" name="title" required /></div>
                    <div className="field"><label htmlFor="author">Author</label><input id="author" name="author" /></div>
                  </div>
                  <div className="form-grid">
                    <div className="field"><label htmlFor="genre">Genre</label><input id="genre" name="genre" placeholder="Science fiction" /></div>
                    <div className="field"><label htmlFor="copies">Copies</label><input id="copies" name="copies" type="number" min="1" defaultValue={1} /></div>
                  </div>
                  <div className="form-grid">
                    <div className="field"><label htmlFor="cover">Cover colour</label><input id="cover" name="cover" type="color" defaultValue="#2563eb" /></div>
                    <div className="field"><label className="check" style={{ marginTop: 24 }}><input type="checkbox" name="digital" /> Digital copy available</label></div>
                  </div>
                  <div className="field"><label htmlFor="description">Description</label><textarea id="description" name="description" rows={2} /></div>
                  <button className="btn btn-primary" type="submit">Add book</button>
                </div>
              </form>
            </Card>
          ) : null}
          {canManage ? (
            <Card className="mt-3">
              <CardHeader title="Manage catalog" subtitle="Edit details, copy counts or archive a title. Archive keeps loan history." />
              <div className="list">
                {books.map((b) => (
                  <details key={b.id} className="list-item" style={{ display: "block" }}>
                    <summary style={{ cursor: "pointer" }}><strong className="small">{b.title}</strong><span className="tiny muted"> · {b.author || "Unknown author"} · {b.copies} copies · {b.active_loans} on loan</span></summary>
                    <form action={updateBookAction} className="stack-sm" style={{ marginTop: 10 }}>
                      <input type="hidden" name="book_id" value={b.id} />
                      <div className="form-grid">
                        <div className="field"><label htmlFor={`edit-title-${b.id}`}>Title</label><input id={`edit-title-${b.id}`} name="title" defaultValue={b.title} required /></div>
                        <div className="field"><label htmlFor={`edit-author-${b.id}`}>Author</label><input id={`edit-author-${b.id}`} name="author" defaultValue={b.author || ""} /></div>
                      </div>
                      <div className="form-grid">
                        <div className="field"><label htmlFor={`edit-genre-${b.id}`}>Genre</label><input id={`edit-genre-${b.id}`} name="genre" defaultValue={b.genre || ""} /></div>
                        <div className="field"><label htmlFor={`edit-copies-${b.id}`}>Copies</label><input id={`edit-copies-${b.id}`} name="copies" type="number" min={Math.max(1, b.active_loans)} defaultValue={b.copies} /></div>
                      </div>
                      <div className="form-grid">
                        <div className="field"><label htmlFor={`edit-isbn-${b.id}`}>ISBN</label><input id={`edit-isbn-${b.id}`} name="isbn" defaultValue={b.isbn || ""} /></div>
                        <div className="field"><label htmlFor={`edit-cover-${b.id}`}>Cover colour</label><input id={`edit-cover-${b.id}`} name="cover" type="color" defaultValue={b.cover} /></div>
                      </div>
                      <div className="field"><label htmlFor={`edit-description-${b.id}`}>Description</label><textarea id={`edit-description-${b.id}`} name="description" rows={2} defaultValue={b.description || ""} /></div>
                      <label className="check"><input type="checkbox" name="digital" defaultChecked={!!b.digital} /> Digital copy available</label>
                      <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save book</button>
                    </form>
                    <form action={archiveBookAction} style={{ marginTop: 6 }}>
                      <input type="hidden" name="book_id" value={b.id} />
                      <button className="btn btn-sm btn-danger" type="submit">Archive book</button>
                    </form>
                  </details>
                ))}
                {!books.length ? <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No catalog titles to manage.</p></div> : null}
              </div>
            </Card>
          ) : null}
        </>
      ) : (
        <div className="grid grid-wide">
          <Card>
            <CardHeader title="My reading" subtitle="Active and past loans" />
            <div className="list">
              {myLoans.map((l) => (
                <div key={l.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="bookOpen" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="title">{l.title}</div>
                    <div className="sub">{l.author || ""} · {l.returned_at ? `Returned ${formatDate(l.returned_at)}` : `Due ${formatDate(l.due_at)}`}</div>
                  </div>
                  {l.returned_at ? <Badge>Returned</Badge> : (
                    <>
                      {new Date(l.due_at) < new Date() ? <Badge tone="red">Overdue</Badge> : <Badge tone="green">Active</Badge>}
                      <form action={returnBookAction}><input type="hidden" name="loan_id" value={l.id} /><button className="btn btn-sm" type="submit">Return</button></form>
                      <form action={renewLoanAction}><input type="hidden" name="loan_id" value={l.id} /><button className="btn btn-sm" type="submit">Renew</button></form>
                    </>
                  )}
                </div>
              ))}
              {!myLoans.length ? <Empty icon="bookOpen" title="No loans yet" message="Borrow a book from the catalog to start your reading list." /> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="My reservations" subtitle="Titles you are waiting to borrow" action={<Badge tone={myReservations.length ? "amber" : "default"}>{myReservations.length}</Badge>} />
            <div className="list">
              {myReservations.map((r) => (
                <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                  <div className="list-icon"><Icon name="clock" /></div>
                  <div style={{ flex: 1, minWidth: 0 }}><div className="title">{r.title}</div><div className="sub">{r.author || "Unknown author"} · reserved {formatDate(r.created_at)}</div></div>
                  <form action={cancelReservationAction}><input type="hidden" name="reservation_id" value={r.id} /><button className="btn btn-sm" type="submit">Cancel</button></form>
                </div>
              ))}
              {!myReservations.length ? <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No active reservations. Reserve a title when every copy is on loan.</p></div> : null}
            </div>
          </Card>
          <Card>
            <CardHeader title="Reading progress" subtitle="Digital titles you are reading" />
            <div className="card-body stack">
              {books.filter((b) => b.my_page != null && b.my_total).map((b) => (
                <div key={b.id}>
                  <div className="row-between small"><span>{b.title}</span><span>{b.my_page}/{b.my_total}</span></div>
                  <Progress value={Math.round(((b.my_page || 0) / (b.my_total || 1)) * 100)} />
                </div>
              ))}
              {!books.some((b) => b.my_page != null) ? <p className="small muted">No digital reading progress yet. Borrow a digital title to track pages.</p> : null}
            </div>
          </Card>
          {canManage ? (
            <Card>
              <CardHeader title="Reservation queue" subtitle="Issue the oldest reservation when a copy is free" action={<Badge tone={reservationQueue.length ? "amber" : "default"}>{reservationQueue.length}</Badge>} />
              <div className="list">
                {reservationQueue.map((r) => (
                  <div key={r.id} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="clock" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}><div className="title">{r.title}</div><div className="sub">{r.name} · waiting since {formatDate(r.created_at)}</div></div>
                    <form action={issueReservationAction}><input type="hidden" name="reservation_id" value={r.id} /><button className="btn btn-sm btn-primary" type="submit">Issue copy</button></form>
                  </div>
                ))}
                {!reservationQueue.length ? <div className="card-body"><p className="small muted" style={{ margin: 0 }}>No readers are waiting.</p></div> : null}
              </div>
            </Card>
          ) : null}
          {canManage ? (
            <Card>
              <CardHeader title="Library loans" subtitle="All active and returned loans" />
              <div className="list">
                {libraryLoans.map((l) => (
                  <div key={l.id} className="list-item" style={{ alignItems: "center" }}>
                    <div className="list-icon"><Icon name="users" /></div>
                    <div style={{ flex: 1 }}><div className="title">{l.title}</div><div className="sub">{l.name} · due {formatDate(l.due_at)}</div></div>
                    <Badge tone={l.returned_at ? "default" : "green"}>{l.returned_at ? "Returned" : "Active"}</Badge>
                  </div>
                ))}
                {!libraryLoans.length ? <p className="small muted" style={{ padding: 14 }}>No loans recorded.</p> : null}
              </div>
            </Card>
          ) : null}
        </div>
      )}
    </div>
  );
}
