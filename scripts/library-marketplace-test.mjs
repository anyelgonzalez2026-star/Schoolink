/**
 * Library reservations/renewals/catalog and Marketplace ratings/reports/moderation.
 * Usage: SMOKE_BASE=https://... node --env-file=.env.local scripts/library-marketplace-test.mjs
 */
import pg from "pg";

const BASE = (process.env.SMOKE_BASE || "http://127.0.0.1:3000").replace(/\/$/, "");
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
let passed = 0;
let failed = 0;
function check(name, ok, detail = "") {
  if (ok) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
}
const suffix = Math.random().toString(36).slice(2, 9);
const marker = `Library Market Audit ${suffix}`;
const bookTitle = `${marker} Book`;
const itemTitle = `${marker} Resource`;
const tokens = {
  teacher: `lm-teacher-${suffix}`,
  student: `lm-student-${suffix}`,
  student2: `lm-student2-${suffix}`,
  librarian: `lm-librarian-${suffix}`,
  admin: `lm-admin-${suffix}`,
  parent: `lm-parent-${suffix}`,
  other: `lm-other-${suffix}`,
};
const cookie = (role) => `schoolink_session=${tokens[role]}`;
const headers = (role) => ({ Cookie: cookie(role) });

function parseForms(html) {
  const out = [];
  for (const match of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const actionId = match[1].match(/\$ACTION_ID_([a-f0-9]+)/)?.[0];
    if (!actionId) continue;
    const inputs = {};
    for (const tag of match[1].matchAll(/<input\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      const value = tag[0].match(/value="([^"]*)"/)?.[1] || "";
      if (name) inputs[name] = value;
    }
    for (const tag of match[1].matchAll(/<(textarea|select)\b[^>]*>/g)) {
      const name = tag[0].match(/name="([^"]+)"/)?.[1];
      if (name && !(name in inputs)) inputs[name] = "";
    }
    out.push({ actionId, inputs, html: match[1] });
  }
  return out;
}
function findForm(html, required = [], mustContain = "") {
  return parseForms(html).find((form) =>
    required.every((name) => Object.prototype.hasOwnProperty.call(form.inputs, name)) &&
    (!mustContain || form.html.includes(mustContain))
  );
}
async function get(path, role = "teacher") {
  const res = await fetch(BASE + path, { headers: headers(role), redirect: "manual" });
  return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
}
async function post(path, role, form, fields = {}) {
  if (!form) throw new Error(`No form found for ${path}`);
  const fd = new FormData();
  fd.append(form.actionId, "");
  for (const [key, value] of Object.entries({ ...form.inputs, ...fields })) fd.append(key, String(value));
  const res = await fetch(BASE + path, { method: "POST", headers: { Cookie: cookie(role), Origin: BASE }, body: fd, redirect: "manual" });
  return { status: res.status, location: res.headers.get("location"), text: await res.text().catch(() => "") };
}
async function one(sql, ...params) { return (await pool.query(sql, params)).rows[0]; }

let bookId = "";
let reservationId = "";
let itemId = "";
const started = new Date().toISOString();
try {
  const users = await pool.query("SELECT id, email FROM users WHERE id = ANY($1)", [["u-teacher", "u-student", "u-student2", "u-librarian", "u-admin", "u-parent", "u-teacher2"]]);
  const byId = new Map(users.rows.map((row) => [row.id, row]));
  for (const id of ["u-teacher", "u-student", "u-student2", "u-librarian", "u-admin", "u-parent", "u-teacher2"]) {
    if (!byId.get(id)) throw new Error(`Missing fixture ${id}`);
  }
  await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
  for (const [token, userId] of [
    [tokens.teacher, "u-teacher"], [tokens.student, "u-student"], [tokens.student2, "u-student2"],
    [tokens.librarian, "u-librarian"], [tokens.admin, "u-admin"], [tokens.parent, "u-parent"], [tokens.other, "u-teacher2"],
  ]) {
    await pool.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2,now()+interval '2 hours')", [token, userId]);
  }

  // Library catalog and one-copy circulation.
  const libPage = await get("/library", "librarian");
  check("librarian opens the library catalog", libPage.status === 200 && libPage.text.includes("Add a book"), String(libPage.status));
  const addForm = findForm(libPage.text, ["title", "author", "genre", "copies"], "Add book");
  check("library add form has real fields", !!addForm);
  const added = await post("/library", "librarian", addForm, {
    title: bookTitle, author: "Audit Author", genre: "Science", copies: "1", cover: "#2563eb", description: `${marker} description`,
  });
  const book = await one("SELECT * FROM books WHERE title = $1 AND school_id = 's-northfield' ORDER BY created_at DESC LIMIT 1", bookTitle);
  bookId = book?.id || "";
  check("librarian creates a school book", [200, 302, 303, 307].includes(added.status) && !!book?.id && book.copies === 1, `${added.status} copies=${book?.copies}`);

  const managePage = await get("/library", "librarian");
  const editForm = findForm(managePage.text, ["book_id", "title", "copies", "isbn"], "Save book");
  check("catalog editor renders for staff", !!editForm);
  const edited = await post("/library", "librarian", editForm, { book_id: bookId, title: bookTitle, copies: "1", author: "Audit Author", genre: "Science", isbn: "AUDIT-1", description: `${marker} edited` });
  const editedBook = await one("SELECT title, isbn, copies FROM books WHERE id = $1", bookId);
  check("librarian edits catalog details", [302, 303, 307].includes(edited.status) && editedBook?.isbn === "AUDIT-1" && editedBook?.title === bookTitle);

  const studentPage = await get("/library", "student");
  const borrowForm = findForm(studentPage.text, ["book_id"], "Borrow");
  check("student sees a borrow form for an available title", !!borrowForm);
  const borrowed = await post("/library", "student", borrowForm, { book_id: bookId });
  const loan = await one("SELECT * FROM loans WHERE book_id = $1 AND user_id = 'u-student' AND returned_at IS NULL", bookId);
  check("student borrows the only copy", [302, 303, 307].includes(borrowed.status) && !!loan?.id);

  const studentRenewPage = await get("/library?view=loans", "student");
  const renewForm = findForm(studentRenewPage.text, ["loan_id"], "Renew");
  check("active loan has a renewal form", !!renewForm);
  const renewOne = await post("/library?view=loans", "student", renewForm, { loan_id: loan.id });
  const renewed = await one("SELECT due_at FROM loans WHERE id = $1", loan.id);
  check("first renewal extends the loan", [302, 303, 307].includes(renewOne.status) && new Date(renewed.due_at).getTime() > new Date(loan.due_at).getTime());
  await post("/library?view=loans", "student", renewForm, { loan_id: loan.id });
  const beforeBlocked = await one("SELECT due_at FROM loans WHERE id = $1", loan.id);
  const renewBlocked = await post("/library?view=loans", "student", renewForm, { loan_id: loan.id });
  const stillLoan = await one("SELECT due_at FROM loans WHERE id = $1", loan.id);
  check("third renewal is rejected", [302, 303].includes(renewBlocked.status) && new Date(stillLoan.due_at).getTime() === new Date(beforeBlocked.due_at).getTime(), `${renewBlocked.status}`);

  const student2Page = await get("/library", "student2");
  const reserveForm = findForm(student2Page.text, ["book_id"], "Reserve a copy");
  check("student can reserve when all copies are on loan", !!reserveForm);
  const reserved = await post("/library", "student2", reserveForm, { book_id: bookId });
  const reservation = await one("SELECT * FROM records WHERE app = 'library_reservation' AND title = $1 AND owner_id = 'u-student2' AND status = 'active'", bookId);
  reservationId = reservation?.id || "";
  check("reservation persists with an active queue row", [302, 303, 307].includes(reserved.status) && !!reservationId);

  const librarianLoans = await get("/library?view=loans", "librarian");
  const issueForm = findForm(librarianLoans.text, ["reservation_id"], "Issue copy");
  check("librarian sees the reservation queue", !!issueForm);
  const issueBlocked = await post("/library?view=loans", "librarian", issueForm, { reservation_id: reservationId });
  check("issue is blocked while the copy is on loan", [302, 303].includes(issueBlocked.status) && (await one("SELECT status FROM records WHERE id = $1", reservationId))?.status === "active");

  const studentLoanPage = await get("/library?view=loans", "student");
  const returnForm = findForm(studentLoanPage.text, ["loan_id"], "Return");
  check("student has a return form", !!returnForm);
  const returned = await post("/library?view=loans", "student", returnForm, { loan_id: loan.id });
  check("student returns the copy", [302, 303, 307].includes(returned.status) && !!(await one("SELECT returned_at FROM loans WHERE id = $1", loan.id))?.returned_at);

  const issued = await post("/library?view=loans", "librarian", issueForm, { reservation_id: reservationId });
  const issuedLoan = await one("SELECT * FROM loans WHERE book_id = $1 AND user_id = 'u-student2' AND returned_at IS NULL", bookId);
  const fulfilled = await one("SELECT status FROM records WHERE id = $1", reservationId);
  check("librarian issues the reserved copy", [302, 303, 307].includes(issued.status) && !!issuedLoan?.id && fulfilled?.status === "fulfilled");
  check("reservation issue notifies the reader", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-student2' AND title LIKE $1 AND created_at >= $2", `%${bookTitle}%`, started)));

  const blockedArchive = await post("/library", "librarian", findForm(await get("/library", "librarian").then((p) => p.text), ["book_id"], "Archive book"), { book_id: bookId });
  check("book with an active loan cannot be archived", [302, 303].includes(blockedArchive.status) && !!(await one("SELECT 1 FROM books WHERE id = $1", bookId)));

  const secondReturnPage = await get("/library?view=loans", "student2");
  const secondReturn = findForm(secondReturnPage.text, ["loan_id"], "Return");
  await post("/library?view=loans", "student2", secondReturn, { loan_id: issuedLoan.id });
  const archivePage = await get("/library", "librarian");
  const archiveForm = findForm(archivePage.text, ["book_id"], "Archive book");
  const archived = await post("/library", "librarian", archiveForm, { book_id: bookId });
  check("librarian archives a returned title", [302, 303, 307].includes(archived.status) && !!(await one("SELECT 1 FROM records WHERE app = 'library_book_archive' AND title = $1 AND status = 'active'", bookId)));

  const libCsv = await get("/api/library/export", "librarian");
  check("library CSV is scoped and private", libCsv.status === 200 && libCsv.headers.get("cache-control")?.includes("no-store") && libCsv.text.includes(bookTitle));
  const parentCsv = await get("/api/library/export", "parent");
  const studentCsv = await get("/api/library/export", "student");
  check("non-staff cannot export the library report", parentCsv.status === 403 && studentCsv.status === 403, `${parentCsv.status}/${studentCsv.status}`);
  const studentIssue = await post("/library?view=loans", "student", issueForm, { reservation_id: reservationId });
  check("student cannot issue another reader's reservation", [302, 303, 500].includes(studentIssue.status) && (await one("SELECT status FROM records WHERE id = $1", reservationId))?.status === "fulfilled");

  // Marketplace lifecycle, reviews, reports, archive and report scoping.
  const marketPage = await get("/marketplace", "teacher");
  check("teacher opens the marketplace composer", marketPage.status === 200 && marketPage.text.includes("Publish a resource"), String(marketPage.status));
  const createForm = findForm(marketPage.text, ["title", "description", "type", "body"], "Submit for approval");
  const submitted = await post("/marketplace", "teacher", createForm, {
    title: itemTitle, description: `${marker} description`, type: "template", subject: "Science", grade: "Grades 9-10", body: `${marker} body content`,
  });
  const item = await one("SELECT * FROM marketplace_items WHERE title = $1 AND owner_id = 'u-teacher' ORDER BY created_at DESC LIMIT 1", itemTitle);
  itemId = item?.id || "";
  check("teacher submits a marketplace resource", [302, 303, 307].includes(submitted.status) && item?.status === "pending");

  const adminDetail = await get(`/marketplace?item=${itemId}`, "admin");
  const reviewForm = findForm(adminDetail.text, ["item_id", "note"], "Review note");
  check("administrator gets a review note form", !!reviewForm);
  const approved = await post(`/marketplace?item=${itemId}`, "admin", reviewForm, { item_id: itemId, decision: "approved", note: "Approved for the audit." });
  const approvedItem = await one("SELECT status FROM marketplace_items WHERE id = $1", itemId);
  const moderation = await one("SELECT * FROM records WHERE app = 'marketplace_moderation' AND title = $1 AND status = 'approved'", itemId);
  check("administrator approves with a persisted note", [302, 303, 307].includes(approved.status) && approvedItem?.status === "approved" && !!moderation?.id);

  const studentDetail = await get(`/marketplace?item=${itemId}`, "student");
  const favoriteForm = findForm(studentDetail.text, ["item_id"], "Save resource");
  const reviewRateForm = findForm(studentDetail.text, ["item_id", "rating", "review"], "Save review");
  const reportForm = findForm(studentDetail.text, ["item_id", "reason"], "Send report");
  const installForm = findForm(studentDetail.text, ["item_id"], "Use this resource");
  check("approved resource exposes save, review, report and use controls", !!favoriteForm && !!reviewRateForm && !!reportForm && !!installForm);

  const favorite = await post(`/marketplace?item=${itemId}`, "student", favoriteForm, { item_id: itemId });
  const favoriteRow = await one("SELECT status FROM records WHERE app = 'marketplace_favorite' AND owner_id = 'u-student' AND title = $1", itemId);
  check("student saves a resource", [302, 303, 307].includes(favorite.status) && favoriteRow?.status === "active");

  const rated = await post(`/marketplace?item=${itemId}`, "student", reviewRateForm, { item_id: itemId, rating: "5", review: `${marker} first review` });
  const ratingRow = await one("SELECT id, body, meta FROM records WHERE app = 'marketplace_rating' AND owner_id = 'u-student' AND title = $1 AND status = 'active'", itemId);
  check("student rating and review persist", [302, 303, 307].includes(rated.status) && !!ratingRow?.id && ratingRow.body.includes("first review") && JSON.parse(ratingRow.meta || "{}").rating === 5);
  check("rating notifies the resource owner", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-teacher' AND title = 'New resource review' AND created_at >= $1", started)));

  const reported = await post(`/marketplace?item=${itemId}`, "student", reportForm, { item_id: itemId, reason: `${marker} report reason` });
  const reportRow = await one("SELECT status FROM records WHERE app = 'marketplace_report' AND title = $1 AND owner_id = 'u-student' AND status = 'open'", itemId);
  check("student can report a resource to administrators", [302, 303, 307].includes(reported.status) && reportRow?.status === "open");
  check("report notifies a school administrator", !!(await one("SELECT 1 FROM notifications WHERE user_id = 'u-admin' AND title = 'Marketplace resource reported' AND created_at >= $1", started)));

  const installed = await post(`/marketplace?item=${itemId}`, "student", installForm, { item_id: itemId });
  const copiedDoc = await one("SELECT id FROM docs WHERE title = $1 AND owner_id = 'u-student' ORDER BY created_at DESC LIMIT 1", `${itemTitle} (copy)`);
  check("student uses the resource into Docs", [302, 303, 307].includes(installed.status) && !!copiedDoc?.id);
  const afterUse = await one("SELECT downloads FROM marketplace_items WHERE id = $1", itemId);
  check("resource use increments the count", Number(afterUse?.downloads || 0) >= 1);

  const editedReview = await post(`/marketplace?item=${itemId}`, "student", reviewRateForm, { item_id: itemId, rating: "4", review: `${marker} edited review` });
  const editedRating = await one("SELECT id, body, meta FROM records WHERE app = 'marketplace_rating' AND owner_id = 'u-student' AND title = $1 AND status = 'active'", itemId);
  check("editing a review updates the same row", [302, 303, 307].includes(editedReview.status) && editedRating?.id === ratingRow?.id && editedRating.body.includes("edited review") && JSON.parse(editedRating.meta || "{}").rating === 4);

  const marketCsv = await get("/api/marketplace/export", "admin");
  check("marketplace CSV is private and school-scoped", marketCsv.status === 200 && marketCsv.headers.get("cache-control")?.includes("no-store") && marketCsv.text.includes(itemTitle));
  const studentMarketCsv = await get("/api/marketplace/export", "student");
  const otherMarketCsv = await get("/api/marketplace/export", "other");
  check("student cannot export marketplace data and another school sees only its own", studentMarketCsv.status === 403 && otherMarketCsv.status === 200 && !otherMarketCsv.text.includes(itemTitle), `${studentMarketCsv.status}/${otherMarketCsv.status}`);
  const otherDetail = await get(`/marketplace?item=${itemId}`, "other");
  check("another school cannot read a school-only approved resource", otherDetail.status === 200 && !otherDetail.text.includes(`${marker} body content`));

  const archiveFormTeacher = findForm((await get(`/marketplace?item=${itemId}`, "teacher")).text, ["item_id"], "Archive resource");
  const studentArchive = await post(`/marketplace?item=${itemId}`, "student", archiveFormTeacher, { item_id: itemId });
  check("student cannot archive the resource", [302, 303, 500].includes(studentArchive.status) && (await one("SELECT status FROM marketplace_items WHERE id = $1", itemId))?.status === "approved");
  const archivedMarket = await post(`/marketplace?item=${itemId}`, "teacher", archiveFormTeacher, { item_id: itemId });
  check("owner archives the resource", [302, 303, 307].includes(archivedMarket.status) && (await one("SELECT status FROM marketplace_items WHERE id = $1", itemId))?.status === "archived");
} catch (error) {
  failed++;
  console.error("Library/marketplace audit crashed:", error);
} finally {
  try {
    await pool.query("DELETE FROM sessions WHERE token = ANY($1)", [Object.values(tokens)]);
    if (itemId) {
      await pool.query("DELETE FROM doc_revisions WHERE doc_id IN (SELECT id FROM docs WHERE title = $1)", [`${itemTitle} (copy)`]);
      await pool.query("DELETE FROM docs WHERE title = $1", [`${itemTitle} (copy)`]);
      await pool.query("DELETE FROM records WHERE app = ANY($1) AND title = $2", [["marketplace_favorite", "marketplace_rating", "marketplace_report", "marketplace_moderation"], itemId]);
      await pool.query("DELETE FROM notifications WHERE link = $1 OR title LIKE $2 OR body LIKE $2", [`/marketplace?item=${itemId}`, `%${marker}%`]);
      await pool.query("DELETE FROM audit_logs WHERE target = $1 AND created_at >= $2", [itemId, started]);
      await pool.query("DELETE FROM marketplace_items WHERE id = $1", [itemId]);
    }
    if (bookId) {
      await pool.query("DELETE FROM loans WHERE book_id = $1", [bookId]);
      await pool.query("DELETE FROM reading_progress WHERE book_id = $1", [bookId]);
      await pool.query("DELETE FROM records WHERE title = $1 AND app = ANY($2)", [bookId, ["library_reservation", "library_book_archive"]]);
      await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
      await pool.query("DELETE FROM audit_logs WHERE target IN ($1, $2) AND created_at >= $3", [bookId, reservationId, started]);
      await pool.query("DELETE FROM books WHERE id = $1", [bookId]);
    }
    await pool.query("DELETE FROM notifications WHERE title LIKE $1 OR body LIKE $1", [`%${marker}%`]);
  } catch (error) {
    console.error("Cleanup warning:", error.message);
  }
  await pool.end();
}
console.log(`\nLibrary/marketplace suite: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
