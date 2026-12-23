import Link from "next/link";
import { requireUser, isStaff, isSchoolAdmin } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { saveAccommodationNoteAction } from "@/app/actions/learning";
import { updateSupportNoteAction, setSupportNoteStatusAction } from "@/app/actions/special-learning-extra";
import { acknowledgeAccommodation } from "@/app/actions/accessibility-extra";
import { Alert, Badge, Card, CardHeader, Empty, PageHeader } from "@/components/ui";
import { SpecialLearningTools } from "@/components/learning/SpecialLearningTools";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";
import { accommodationType, parseJsonObject } from "@/lib/accessibility";

export const metadata = { title: "Special Learning" };

type OfficialSupport = {
  id: string;
  title: string;
  subtitle: string | null;
  body: string | null;
  status: string;
  meta: string | null;
  updated_at: string;
  acknowledged: boolean;
};

export default async function SpecialLearningPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string; acknowledged?: string; q?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const canManage = ["teacher", "assistant", "counselor", "admin", "principal"].includes(user.role);
  const query = (qp.q || "").trim().toLowerCase();
  const broadNoteAccess = ["admin", "principal", "counselor"].includes(user.role);
  const students = canManage && user.school_id ? await all<{ id: string; name: string; grade_level: string | null }>(
    "SELECT id, name, grade_level FROM users WHERE school_id = ? AND role = 'student' AND status = 'active' ORDER BY name", user.school_id
  ) : [];
  const noteRows = canManage && user.school_id ? await all<{ id: string; title: string; body: string | null; subtitle: string | null; status: string; owner_id: string; updated_at: string }>(
    `SELECT id, title, body, subtitle, status, owner_id, updated_at FROM records
     WHERE app = 'special' AND school_id = ? AND (? = 1 OR owner_id = ?)
     ORDER BY updated_at DESC LIMIT 60`,
    user.school_id, broadNoteAccess ? 1 : 0, user.id
  ) : [];
  const notes = query
    ? noteRows.filter((note) => [note.title, note.body || "", note.subtitle || ""].some((value) => value.toLowerCase().includes(query)))
    : noteRows;
  const officialCount = canManage && user.school_id
    ? (await one<{ c: number }>(
      isSchoolAdmin(user)
        ? "SELECT COUNT(*)::int AS c FROM records WHERE app = 'accommodation' AND school_id = ?"
        : "SELECT COUNT(*)::int AS c FROM records WHERE app = 'accommodation' AND school_id = ? AND owner_id = ?",
      ...(isSchoolAdmin(user) ? [user.school_id] : [user.school_id, user.id])
    ))?.c || 0
    : 0;
  let officialSupports: OfficialSupport[] = [];
  if (user.role === "student" && user.school_id) {
    officialSupports = await all<OfficialSupport>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.meta, r.updated_at,
        EXISTS (SELECT 1 FROM record_responses rr WHERE rr.record_id = r.id AND rr.user_id = ?) AS acknowledged
       FROM records r WHERE r.app = 'accommodation' AND r.school_id = ?
         AND (r.meta::jsonb ->> 'student_id') = ? ORDER BY r.updated_at DESC LIMIT 30`,
      user.id, user.school_id, user.id
    );
  } else if (user.role === "parent" && user.school_id) {
    officialSupports = await all<OfficialSupport>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.meta, r.updated_at,
        EXISTS (SELECT 1 FROM record_responses rr WHERE rr.record_id = r.id AND rr.user_id = ?) AS acknowledged
       FROM records r WHERE r.app = 'accommodation' AND r.school_id = ?
         AND (r.meta::jsonb ->> 'student_id') IN (
           SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified'
         ) ORDER BY r.updated_at DESC LIMIT 30`,
      user.id, user.school_id, user.id
    );
  }

  const noteIds = notes.map((note) => note.id);
  const history = canManage && user.school_id && noteIds.length ? await all<{ id: string; action: string; created_at: string; actor_name: string | null }>(
    `SELECT a.id, a.action, a.created_at, u.name AS actor_name FROM audit_logs a
     LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.school_id = ? AND a.action LIKE 'special.note.%' AND a.target IN (${noteIds.map(() => "?").join(",")})
     ORDER BY a.created_at DESC LIMIT 10`,
    user.school_id, ...noteIds
  ) : [];

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Special Learning"
        title="Learning supports"
        subtitle="Reading, speech, and a private device profile. Official accommodation records stay with authorized staff and are never shown as student labels."
        actions={<div className="row wrap"><Badge tone="blue"><Icon name="accessibility" size={12} /> No student labels</Badge>{canManage ? <a className="btn btn-sm" href="/api/special-learning/export"><Icon name="download" /> Support report</a> : null}<Link className="btn btn-sm" href="/accessibility?tab=accommodations">Official supports</Link></div>}
      />
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "updated" ? "Support note updated." : qp.saved === "archived" ? "Support note archived." : qp.saved === "restored" ? "Support note restored." : "Support note saved. Only authorized staff can see it."}</Alert></div> : null}
      {qp.acknowledged ? <div className="mb-2"><Alert tone="success">Support acknowledged.</Alert></div> : null}
      {qp.error ? <div className="mb-2"><Alert tone="warn">{qp.error}</Alert></div> : null}
      <SpecialLearningTools studentName={user.name} />

      {isStaff(user) ? (
        <Card className="mt-3">
          <form action="/special-learning" className="card-body row wrap" style={{ gap: 8 }}>
            <input name="q" defaultValue={qp.q || ""} placeholder="Search support notes by student, area or detail" aria-label="Search support notes" style={{ flex: 1, minWidth: 220 }} />
            <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
            {qp.q ? <Link className="btn btn-sm" href="/special-learning">Clear</Link> : null}
          </form>
        </Card>
      ) : null}

      <div className="grid grid-wide mt-3">
        <Card>
          <CardHeader title={isStaff(user) ? "Accommodation records" : "How supports are managed"} subtitle={isStaff(user) ? "Visible only to authorized staff. These records never appear on a student's profile." : "Your school decides which supports apply. Records are private and staff-managed."} />
          <div className="card-body">
            {isStaff(user) ? (
              notes.length ? (
                <div className="stack">
                  {notes.map((n) => (
                    <div key={n.id} className="card card-pad" style={{ boxShadow: "none", opacity: n.status === "archived" ? 0.72 : 1 }}>
                      <div className="row-between wrap" style={{ gap: 6 }}><strong className="small">{n.title}</strong><div className="row" style={{ gap: 5 }}><Badge tone="purple">{n.subtitle}</Badge><Badge tone={n.status === "archived" ? "default" : "green"}>{n.status}</Badge></div></div>
                      <p className="small muted" style={{ margin: "4px 0 0" }}>{n.body}</p>
                      <div className="tiny muted" style={{ marginTop: 4 }}>Updated {formatDate(n.updated_at)} · staff only</div>
                      <details style={{ marginTop: 8 }}>
                        <summary className="tiny" style={{ cursor: "pointer", color: "var(--blue)" }}>Edit or archive</summary>
                        <form action={updateSupportNoteAction} className="stack-sm" style={{ marginTop: 8 }}>
                          <input type="hidden" name="note_id" value={n.id} />
                          <div className="field"><label htmlFor={`support-category-${n.id}`}>Support area</label><select id={`support-category-${n.id}`} name="category" defaultValue={n.subtitle || "General"}><option>Reading support</option><option>Speech and language</option><option>Extended time</option><option>Attention and focus</option><option>Visual access</option><option>Hearing access</option><option>Movement and sensory</option><option>General</option></select></div>
                          <div className="field"><label htmlFor={`support-detail-${n.id}`}>Support detail</label><textarea id={`support-detail-${n.id}`} name="detail" rows={4} defaultValue={n.body || ""} required /></div>
                          <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save note</button>
                        </form>
                        <form action={setSupportNoteStatusAction} style={{ marginTop: 6 }}>
                          <input type="hidden" name="note_id" value={n.id} />
                          <input type="hidden" name="status" value={n.status === "archived" ? "active" : "archived"} />
                          <button className="btn btn-sm" type="submit"><Icon name={n.status === "archived" ? "refresh" : "trash"} /> {n.status === "archived" ? "Restore note" : "Archive note"}</button>
                        </form>
                      </details>
                    </div>
                  ))}
                </div>
              ) : <Empty icon="accessibility" title={query ? "No matching support notes" : "No support notes yet"} message={query ? "Try a different student, support area or detail." : "Authorized staff can record a support plan below."} />
            ) : (
              <div className="small muted">
                <p>Supports are chosen by the student and the school team. Your private notes are not shared as labels.</p>
                <ul style={{ paddingLeft: 18 }}>
                  <li>Text to speech and speech to text are available above.</li>
                  <li>Change text size and motion in Settings → Accessibility.</li>
                  <li>Ask your teacher for extra time or a quieter room.</li>
                </ul>
              </div>
            )}
          </div>
        </Card>
        {isStaff(user) ? (
          <Card>
            <CardHeader title="Add a support note" subtitle="Authorized staff only. Recorded in the audit log." />
            <form action={saveAccommodationNoteAction}>
              <div className="card-body">
                <div className="field">
                  <label htmlFor="student_id">Student</label>
                  <select id="student_id" name="student_id" required defaultValue="">
                    <option value="" disabled>Select a student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.name}{s.grade_level ? ` · ${s.grade_level}` : ""}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="category">Support area</label>
                  <select id="category" name="category">
                    <option>Reading support</option><option>Speech and language</option><option>Extended time</option><option>Attention and focus</option><option>Visual access</option><option>Hearing access</option><option>Movement and sensory</option><option>General</option>
                  </select>
                </div>
                <div className="field"><label htmlFor="detail">Support detail</label><textarea id="detail" name="detail" rows={4} required placeholder="Describe the support, not a diagnosis or label." /></div>
                <button className="btn btn-primary btn-block" type="submit"><Icon name="save" /> Save private note</button>
              </div>
            </form>
          </Card>
        ) : (
          <Card>
            <CardHeader title="Learning supports" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Text to speech</span><Badge tone="green">Available</Badge></div>
              <div className="row-between"><span>Speech to text</span><Badge tone="green">Browser support</Badge></div>
              <div className="row-between"><span>Adjustable reading</span><Badge tone="green">Available</Badge></div>
              <div className="row-between"><span>Keyboard access</span><Badge tone="green">On</Badge></div>
            </div>
          </Card>
        )}
      </div>

      {canManage && history.length ? (
        <Card className="mt-3">
          <CardHeader title="Support note history" subtitle="Recent edits and archive decisions for the notes shown above." />
          <div className="list">
            {history.map((entry) => (
              <div key={entry.id} className="list-item"><div className="list-icon"><Icon name="activity" /></div><div style={{ flex: 1, minWidth: 0 }}><div className="title tiny">{entry.action.replaceAll(".", " · ")}</div><div className="sub">{entry.actor_name || "System"} · {formatDate(entry.created_at)}</div></div></div>
            ))}
          </div>
        </Card>
      ) : null}

      <Card className="mt-3" id="official-supports">
        <CardHeader
          title="Official accommodations"
          subtitle={canManage
            ? "Private records are managed on the Accessibility page. Staff see only authorized students; students and verified family see their own supports."
            : "Your school team records these supports. They are never shown as public labels."}
        />
        <div className="card-body">
          {canManage ? (
            <div className="row-between wrap" style={{ gap: 12 }}>
              <div>
                <strong className="small">{isSchoolAdmin(user) ? `${officialCount} school support record${officialCount === 1 ? "" : "s"}` : `${officialCount} support record${officialCount === 1 ? "" : "s"} you created`}</strong>
                <p className="small muted" style={{ margin: "3px 0 0" }}>Add, link to an assessment, change status, or review acknowledgements on the Accessibility page.</p>
              </div>
              <Link className="btn btn-sm btn-primary" href="/accessibility?tab=accommodations"><Icon name="accessibility" /> Manage accommodations</Link>
            </div>
          ) : officialSupports.length ? (
            <div className="list">
              {officialSupports.map((support) => {
                const meta = parseJsonObject(support.meta);
                const type = accommodationType(String(meta.type || "other"));
                const statusTone = support.status === "active" ? "green" : support.status === "planned" ? "amber" : "default";
                return (
                  <div key={support.id} className="list-item" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="accessibility" /></div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <strong className="small">{String(meta.student_name || support.title)}</strong>
                        <Badge tone={statusTone as "green" | "amber" | "default"}>{support.status}</Badge>
                        <Badge tone="blue">{type.label}</Badge>
                        {meta.extra_minutes ? <Badge tone="purple">+{String(meta.extra_minutes)} min</Badge> : null}
                        {meta.quiz_title ? <Badge>{String(meta.quiz_title)}</Badge> : null}
                      </div>
                      <p className="small" style={{ margin: "5px 0 0", whiteSpace: "pre-wrap" }}>{support.body || "No details recorded."}</p>
                      <div className="tiny muted" style={{ marginTop: 4 }}>
                        {String(meta.start_date || "No start date")}{meta.end_date ? ` to ${String(meta.end_date)}` : ""} · updated {formatDate(support.updated_at)}
                      </div>
                      {support.acknowledged ? (
                        <div className="mt-1"><Badge tone="green"><Icon name="check" size={11} /> Acknowledged</Badge></div>
                      ) : support.status !== "ended" ? (
                        <form action={acknowledgeAccommodation} style={{ marginTop: 8 }}>
                          <input type="hidden" name="accommodation_id" value={support.id} />
                          <input type="hidden" name="return_to" value="special-learning" />
                          <button className="btn btn-sm" type="submit"><Icon name="check" /> I have read this support</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty icon="accessibility" title="No official accommodations" message="Your school has not recorded an official support for you yet. The device tools on this page are still available." />
          )}
        </div>
      </Card>
    </div>
  );
}
