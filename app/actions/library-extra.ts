"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { addDays, db, now, one, uid } from "@/lib/db";
import { requireUser, logAudit, type SessionUser } from "@/lib/auth";
import { notify } from "@/lib/notify";

const LIBRARY_STAFF = ["librarian", "admin", "principal"];

function libraryStaff(user: SessionUser): boolean {
  return LIBRARY_STAFF.includes(user.role);
}

async function schoolBook(user: SessionUser, bookId: string) {
  if (!user.school_id) throw new Error("School membership required.");
  const book = await one<{ id: string; school_id: string; title: string; copies: number; digital: number }>(
    "SELECT id, school_id, title, copies, digital FROM books WHERE id = ?",
    bookId
  );
  if (!book || book.school_id !== user.school_id) throw new Error("Book not found in your school.");
  return book;
}

async function activeLoanCount(bookId: string): Promise<number> {
  return Number((await one<{ c: number }>("SELECT COUNT(*)::int AS c FROM loans WHERE book_id = ? AND returned_at IS NULL", bookId))?.c || 0);
}

async function activeReservationCount(bookId: string): Promise<number> {
  return Number((await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM records WHERE app = 'library_reservation' AND title = ? AND status = 'active'",
    bookId
  ))?.c || 0);
}

/** Reserve a title only when every physical copy is on loan. */
export async function reserveBookAction(formData: FormData) {
  const user = await requireUser();
  if (user.role === "parent") throw new Error("Guardian accounts can view the catalog but students borrow and reserve.");
  const bookId = String(formData.get("book_id") || "");
  const book = await schoolBook(user, bookId);
  const active = await activeLoanCount(bookId);
  const mine = await one("SELECT 1 FROM loans WHERE book_id = ? AND user_id = ? AND returned_at IS NULL", bookId, user.id);
  if (mine) redirect("/library?error=You+already+have+this+book");
  if (active < book.copies) redirect("/library?error=A+copy+is+available.+Borrow+it+now");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'library_reservation' AND title = ? AND owner_id = ? AND status = 'active'",
    bookId, user.id
  );
  if (existing) redirect("/library?error=You+already+reserved+this+book");
  const id = uid("resv_");
  const queue = await activeReservationCount(bookId) + 1;
  await db.prepare(
    `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, user.school_id, "library_reservation", user.id, bookId, book.title, `Queue position ${queue}`, "active", "school", JSON.stringify({ queue_at: now() }), now(), now());
  await logAudit(user.id, user.school_id, "library.reservation.create", id, { bookId, queue });
  revalidatePath("/library");
  redirect("/library?view=loans&reserved=1");
}

export async function cancelReservationAction(formData: FormData) {
  const user = await requireUser();
  const id = String(formData.get("reservation_id") || "");
  const reservation = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string }>(
    "SELECT id, school_id, owner_id, title, status FROM records WHERE id = ? AND app = 'library_reservation'",
    id
  );
  if (!reservation || !user.school_id || reservation.school_id !== user.school_id) throw new Error("Reservation not found in your school.");
  if (reservation.owner_id !== user.id && !libraryStaff(user)) throw new Error("You cannot cancel another person's reservation.");
  if (reservation.status !== "active") redirect("/library?view=loans");
  await db.prepare("UPDATE records SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), id);
  await logAudit(user.id, user.school_id, "library.reservation.cancel", id, { bookId: reservation.title });
  revalidatePath("/library");
  redirect("/library?view=loans&cancelled=1");
}

/** Staff turn the oldest reservation into a loan when a copy is free. */
export async function issueReservationAction(formData: FormData) {
  const user = await requireUser();
  if (!libraryStaff(user) || !user.school_id) throw new Error("Only library staff can issue a reserved copy.");
  const id = String(formData.get("reservation_id") || "");
  const reservation = await one<{ id: string; school_id: string; owner_id: string; title: string; status: string }>(
    "SELECT id, school_id, owner_id, title, status FROM records WHERE id = ? AND app = 'library_reservation'",
    id
  );
  if (!reservation || reservation.school_id !== user.school_id) throw new Error("Reservation not found in your school.");
  if (reservation.status !== "active") redirect("/library?view=loans&error=This+reservation+is+not+active");
  const book = await schoolBook(user, reservation.title);
  if (await activeLoanCount(book.id) >= book.copies) redirect("/library?view=loans&error=No+copy+is+available+yet");
  const existing = await one("SELECT 1 FROM loans WHERE book_id = ? AND user_id = ? AND returned_at IS NULL", book.id, reservation.owner_id);
  if (existing) redirect("/library?view=loans&error=That+reader+already+has+this+book");
  await db.prepare("INSERT INTO loans (id, book_id, user_id, borrowed_at, due_at, created_at) VALUES (?,?,?,?,?,?)")
    .run(uid("loan_"), book.id, reservation.owner_id, now(), addDays(14), now());
  await db.prepare("UPDATE records SET status = 'fulfilled', updated_at = ? WHERE id = ?").run(now(), reservation.id);
  await notify([reservation.owner_id], {
    category: "library",
    title: `Reserved book ready: ${book.title}`,
    body: "Library staff issued your reserved copy. It is due in 14 days.",
    link: "/library?view=loans",
    priority: "normal",
  });
  await logAudit(user.id, user.school_id, "library.reservation.issue", reservation.id, { bookId: book.id, readerId: reservation.owner_id });
  revalidatePath("/library");
  redirect("/library?view=loans&issued=1");
}

/** Renew one active loan. Two renewals are allowed per loan. */
export async function renewLoanAction(formData: FormData) {
  const user = await requireUser();
  const loanId = String(formData.get("loan_id") || "");
  const loan = await one<{ id: string; book_id: string; user_id: string; due_at: string; returned_at: string | null }>(
    "SELECT id, book_id, user_id, due_at, returned_at FROM loans WHERE id = ?",
    loanId
  );
  if (!loan) throw new Error("Loan not found.");
  const book = await schoolBook(user, loan.book_id);
  if (loan.user_id !== user.id && !libraryStaff(user)) throw new Error("You cannot renew another person's loan.");
  if (loan.returned_at) redirect("/library?view=loans&error=This+book+was+already+returned");
  const renewals = Number((await one<{ c: number }>(
    "SELECT COUNT(*)::int AS c FROM audit_logs WHERE action = 'library.loan.renew' AND target = ?",
    loanId
  ))?.c || 0);
  if (renewals >= 2) redirect("/library?view=loans&error=This+loan+has+used+both+renewals");
  const base = Math.max(Date.now(), new Date(loan.due_at).getTime());
  const newDue = new Date(base + 14 * 86400000).toISOString();
  await db.prepare("UPDATE loans SET due_at = ? WHERE id = ? AND returned_at IS NULL").run(newDue, loanId);
  await logAudit(user.id, user.school_id, "library.loan.renew", loanId, { bookId: book.id, dueAt: newDue, renewal: renewals + 1 });
  revalidatePath("/library");
  redirect("/library?view=loans&renewed=1");
}

export async function updateBookAction(formData: FormData) {
  const user = await requireUser();
  if (!libraryStaff(user) || !user.school_id) throw new Error("Only library staff can edit the catalog.");
  const bookId = String(formData.get("book_id") || "");
  await schoolBook(user, bookId);
  const title = String(formData.get("title") || "").trim().slice(0, 180);
  if (!title) redirect("/library?error=Book+title+is+required");
  const copies = Math.max(1, Math.min(999, Math.round(Number(formData.get("copies") || 1))));
  if (copies < await activeLoanCount(bookId)) redirect("/library?error=Copies+cannot+be+lower+than+the+number+on+loan");
  await db.prepare(
    "UPDATE books SET title = ?, author = ?, genre = ?, description = ?, copies = ?, cover = ?, digital = ?, isbn = ? WHERE id = ? AND school_id = ?"
  ).run(
    title,
    String(formData.get("author") || "").trim().slice(0, 160) || null,
    String(formData.get("genre") || "").trim().slice(0, 80) || null,
    String(formData.get("description") || "").trim().slice(0, 1200) || null,
    copies,
    String(formData.get("cover") || "#2563eb").slice(0, 20),
    formData.get("digital") ? 1 : 0,
    String(formData.get("isbn") || "").trim().slice(0, 40) || null,
    bookId, user.school_id
  );
  await logAudit(user.id, user.school_id, "library.book.update", bookId, { title, copies });
  revalidatePath("/library");
  redirect("/library?view=catalog&updated=1");
}

/** Archive hides a title without deleting its loan history. */
export async function archiveBookAction(formData: FormData) {
  const user = await requireUser();
  if (!libraryStaff(user) || !user.school_id) throw new Error("Only library staff can archive books.");
  const bookId = String(formData.get("book_id") || "");
  const book = await schoolBook(user, bookId);
  if (await activeLoanCount(bookId)) redirect("/library?error=Return+all+copies+before+archiving+this+book");
  if (await activeReservationCount(bookId)) redirect("/library?error=Cancel+active+reservations+before+archiving+this+book");
  const existing = await one<{ id: string }>(
    "SELECT id FROM records WHERE app = 'library_book_archive' AND title = ? AND school_id = ? AND status = 'active'",
    bookId, user.school_id
  );
  if (!existing) {
    await db.prepare(
      `INSERT INTO records (id, school_id, app, owner_id, title, subtitle, body, status, visibility, meta, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(uid("archive_"), user.school_id, "library_book_archive", user.id, bookId, book.title, "Archived from the catalog", "active", "school", "{}", now(), now());
  }
  await logAudit(user.id, user.school_id, "library.book.archive", bookId, { title: book.title });
  revalidatePath("/library");
  redirect("/library?view=catalog&archived=1");
}

export async function restoreBookAction(formData: FormData) {
  const user = await requireUser();
  if (!libraryStaff(user) || !user.school_id) throw new Error("Only library staff can restore books.");
  const bookId = String(formData.get("book_id") || "");
  await db.prepare("UPDATE records SET status = 'restored', updated_at = ? WHERE app = 'library_book_archive' AND title = ? AND school_id = ? AND status = 'active'")
    .run(now(), bookId, user.school_id);
  await logAudit(user.id, user.school_id, "library.book.restore", bookId, {});
  revalidatePath("/library");
  redirect("/library?view=catalog&restored=1");
}
