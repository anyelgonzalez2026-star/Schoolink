import Link from "next/link";
import { requireUser, isSchoolAdmin, ROLE_LABELS } from "@/lib/auth";
import { all } from "@/lib/db";
import { addSupportReply, createSupportTicket } from "@/app/actions/admin-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime } from "@/lib/utils";

export const metadata = { title: "Help and support" };

type Ticket = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string;
  meta: string | null; created_at: string; updated_at: string;
};
type Reply = { id: string; title: string; body: string | null; subtitle: string | null; created_at: string };

const STATUS_TONE: Record<string, "blue" | "green" | "amber" | "default"> = {
  open: "amber",
  in_progress: "blue",
  resolved: "green",
  closed: "default",
};

export default async function HelpPage({ searchParams }: { searchParams: Promise<{ q?: string; created?: string; replied?: string; error?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const tickets = user.school_id
    ? await all<Ticket>(
      `SELECT id, title, subtitle, body, status, meta, created_at, updated_at
       FROM records WHERE app = 'support_ticket' AND school_id = ? AND owner_id = ?
         AND (? = '' OR lower(title) LIKE ? OR lower(coalesce(body, '')) LIKE ?)
       ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END,
         created_at DESC LIMIT 40`,
      user.school_id, user.id, q, `%${q}%`, `%${q}%`
    )
    : [];
  const replies = tickets.length
    ? await all<Reply>(
      `SELECT id, title, body, subtitle, created_at FROM records
       WHERE app = 'support_reply' AND school_id = ? AND title IN (${tickets.map(() => "?").join(",")})
       ORDER BY created_at`,
      user.school_id, ...tickets.map((ticket) => ticket.id)
    )
    : [];
  const repliesByTicket = new Map<string, Reply[]>();
  for (const reply of replies) {
    const list = repliesByTicket.get(reply.title) || [];
    list.push(reply);
    repliesByTicket.set(reply.title, list);
  }
  const openCount = tickets.filter((ticket) => ["open", "in_progress"].includes(ticket.status)).length;
  const resolvedCount = tickets.filter((ticket) => ticket.status === "resolved").length;

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Help center"
        title="How can we help?"
        subtitle="Read the school help guide, manage your own support tickets, and reach your school administrator."
        actions={
          <div className="row wrap">
            {isSchoolAdmin(user) ? <Link className="btn btn-sm" href="/admin?tab=support"><Icon name="admin" /> School help desk</Link> : null}
            {isSchoolAdmin(user) ? <Link className="btn btn-sm" href="/admin?tab=audit"><Icon name="shield" /> Audit log</Link> : null}
          </div>
        }
      />
      {params.created ? <div className="mb-2"><Alert tone="success">Support ticket created. Your school administrator can review it.</Alert></div> : null}
      {params.replied ? <div className="mb-2"><Alert tone="success">Reply saved on your ticket.</Alert></div> : null}
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}

      <div className="grid grid-3 mb-3">
        <Stat label="Your open tickets" value={openCount} hint="Open or in progress" icon="comment" tone={openCount ? "amber" : "green"} />
        <Stat label="Resolved" value={resolvedCount} hint="Your resolved tickets" icon="checkCircle" tone="green" />
        <Stat label="School" value={user.school_name || "—"} hint={ROLE_LABELS[user.role]} icon="school" tone="blue" />
      </div>

      <div className="grid grid-wide">
        <div className="stack">
          <Card>
            <CardHeader title="Create a support ticket" subtitle="Describe one problem or question. Do not include passwords or another person's private records." />
            {user.school_id ? (
              <form action={createSupportTicket}>
                <div className="card-body stack-sm">
                  <Field label="Subject" htmlFor="support-subject" required>
                    <input id="support-subject" name="subject" required maxLength={160} placeholder="e.g. Cannot open a class assignment" />
                  </Field>
                  <div className="form-grid">
                    <Field label="Category" htmlFor="support-category">
                      <select id="support-category" name="category" defaultValue="technical">
                        <option value="account">Account and sign-in</option>
                        <option value="classroom">Classes and assignments</option>
                        <option value="technical">Technical problem</option>
                        <option value="privacy">Privacy and data</option>
                        <option value="accessibility">Accessibility</option>
                        <option value="other">Other</option>
                      </select>
                    </Field>
                    <Field label="Urgency" htmlFor="support-urgency">
                      <select id="support-urgency" name="urgency" defaultValue="normal">
                        <option value="normal">Normal</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    </Field>
                  </div>
                  <Field label="Details" htmlFor="support-details" hint="What happened, what did you expect, and what have you tried?" required>
                    <textarea id="support-details" name="details" rows={6} required maxLength={6000} placeholder="Include the page name and the exact error message if you saw one." />
                  </Field>
                  <button className="btn btn-primary" type="submit"><Icon name="send" /> Send to school support</button>
                </div>
              </form>
            ) : <div className="card-body"><Empty icon="school" title="No school membership" message="A school account is required to create a ticket." /></div>}
          </Card>

          <Card>
            <CardHeader
              title="Your tickets"
              subtitle={`${tickets.length} matching ticket${tickets.length === 1 ? "" : "s"}`}
              action={
                <form method="get" action="/help" className="row" style={{ gap: 5 }}>
                  <input name="q" defaultValue={params.q || ""} placeholder="Search tickets" aria-label="Search your support tickets" style={{ width: 170 }} />
                  <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
                </form>
              }
            />
            {tickets.length ? (
              <div className="list">
                {tickets.map((ticket) => {
                  let meta: { urgency?: string; category?: string } = {};
                  try { meta = JSON.parse(ticket.meta || "{}"); } catch {}
                  const ticketReplies = repliesByTicket.get(ticket.id) || [];
                  return (
                    <div key={ticket.id} id={`ticket-${ticket.id}`} className="list-item" style={{ alignItems: "flex-start", flexDirection: "column" }}>
                      <div className="row-between wrap" style={{ width: "100%", gap: 8 }}>
                        <div style={{ minWidth: 0 }}>
                          <div className="title">{ticket.title}</div>
                          <div className="sub">{meta.category || ticket.subtitle || "other"} · opened {formatDateTime(ticket.created_at)}</div>
                        </div>
                        <div className="row wrap" style={{ gap: 5 }}>
                          {meta.urgency && meta.urgency !== "normal" ? <Badge tone={meta.urgency === "urgent" ? "red" : "amber"}>{meta.urgency}</Badge> : null}
                          <Badge tone={STATUS_TONE[ticket.status] || "default"}>{ticket.status.replace("_", " ")}</Badge>
                        </div>
                      </div>
                      <p className="small" style={{ whiteSpace: "pre-wrap", margin: "10px 0 0" }}>{ticket.body}</p>
                      {ticketReplies.length ? (
                        <div className="stack-sm" style={{ width: "100%", marginTop: 10 }}>
                          {ticketReplies.map((reply) => (
                            <div key={reply.id} className="comment" style={{ margin: 0 }}>
                              <div className="list-icon"><Icon name={reply.subtitle === "admin" || reply.subtitle === "principal" ? "shield" : "comment"} /></div>
                              <div style={{ minWidth: 0 }}>
                                <div className="small"><strong>{reply.subtitle === "admin" || reply.subtitle === "principal" ? "School support" : "You"}</strong> <span className="tiny muted">· {formatDateTime(reply.created_at)}</span></div>
                                <div className="small" style={{ whiteSpace: "pre-wrap" }}>{reply.body}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : null}
                      {ticket.status !== "closed" ? (
                        <form action={addSupportReply} className="row wrap" style={{ width: "100%", marginTop: 10, alignItems: "flex-end" }}>
                          <input type="hidden" name="ticket_id" value={ticket.id} />
                          <div style={{ flex: "1 1 240px" }}>
                            <Field label="Add a reply" htmlFor={`reply-${ticket.id}`}>
                              <input id={`reply-${ticket.id}`} name="body" maxLength={6000} placeholder="Add information for your school support team" required />
                            </Field>
                          </div>
                          <button className="btn btn-sm" type="submit" style={{ marginBottom: 13 }}><Icon name="send" /> Reply</button>
                        </form>
                      ) : <p className="tiny muted" style={{ margin: "8px 0 0" }}>This ticket is closed. Open a new ticket if you need more help.</p>}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="card-body">
                <Empty icon="comment" title={q ? "No matching tickets" : "No support tickets yet"} message={q ? "Try a shorter search, or clear the search to see all your tickets." : "Create a ticket when you need help from your school support team."} />
              </div>
            )}
          </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="School help guide" subtitle="Start with the guide for common questions." />
            <div className="list">
              <Link href="/settings" className="list-item"><div className="list-icon"><Icon name="user" /></div><div style={{ flex: 1 }}><div className="title">Account and sign-in</div><div className="sub">Profile, password, sessions and school membership.</div></div><Icon name="chevron-right" size={15} /></Link>
              <Link href="/classroom" className="list-item"><div className="list-icon"><Icon name="classroom" /></div><div style={{ flex: 1 }}><div className="title">Classes and assignments</div><div className="sub">Open your classes, assignments, grades and class guide.</div></div><Icon name="chevron-right" size={15} /></Link>
              <Link href="/settings?tab=data" className="list-item"><div className="list-icon"><Icon name="shield" /></div><div style={{ flex: 1 }}><div className="title">Privacy and data</div><div className="sub">Export your account data and review privacy choices.</div></div><Icon name="chevron-right" size={15} /></Link>
              <Link href="/accessibility" className="list-item"><div className="list-icon"><Icon name="accessibility" /></div><div style={{ flex: 1 }}><div className="title">Accessibility</div><div className="sub">Reading, keyboard, contrast, captions and focus tools.</div></div><Icon name="chevron-right" size={15} /></Link>
              <Link href="/notifications?tab=preferences" className="list-item"><div className="list-icon"><Icon name="bell" /></div><div style={{ flex: 1 }}><div className="title">Notifications</div><div className="sub">Inbox, quiet hours, digest and browser alerts.</div></div><Icon name="chevron-right" size={15} /></Link>
            </div>
          </Card>
          <Card>
            <CardHeader title="What to include" />
            <div className="card-body stack-sm small muted">
              <p style={{ margin: 0 }}><strong>Do:</strong> name the page, describe the expected result, and paste the error text without private information.</p>
              <p style={{ margin: 0 }}><strong>Do not:</strong> send passwords, full student records, or another family&apos;s information through a support ticket.</p>
              <p style={{ margin: 0 }}>Your school administrator can see school support tickets. Your school controls access and retention.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Need urgent help?" />
            <div className="card-body small muted">
              <p style={{ marginTop: 0 }}>For an immediate safety concern, contact your school office through its approved emergency channel. A support ticket is not an emergency service.</p>
              <div className="credit"><Icon name="shield" size={12} /> School-scoped support · Made By Anyel Gonzalez</div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
