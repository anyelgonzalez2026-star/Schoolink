import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Card, CardHeader, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { ReadingStudio } from "@/components/learning/ReadingStudio";
import { PracticeSection } from "../math/practice-section";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Read" };

export default async function ReadPage({ searchParams }: { searchParams: Promise<{ saved?: string; passage?: string; q?: string; error?: string; submitted?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const notes = await all<{ id: string; title: string; body: string | null; updated_at: string; meta: string | null }>(
    "SELECT id, title, body, updated_at, meta FROM records WHERE owner_id = ? AND app = 'read' ORDER BY updated_at DESC LIMIT 6", user.id
  );
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Read"
        title="Reading studio"
        subtitle="Read, listen, annotate, and check understanding. Your annotations stay private."
        actions={<Link href="/library" className="btn">School library <Icon name="library" /></Link>}
      />
      {qp.error ? <div className="mb-2"><Alert tone="danger">{qp.error}</Alert></div> : null}
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "1" ? "Reading note saved to your private records." : qp.saved === "activity" ? "Practice published or saved." : qp.saved === "notified" ? "Class notified." : qp.saved === "organized" ? "Practice status updated." : "Practice feedback saved."}</Alert></div> : null}
      {qp.submitted ? <div className="mb-2"><Alert tone="success">Practice response submitted.</Alert></div> : null}
      <ReadingStudio initialPassage={qp.passage} />
      <PracticeSection user={user} subject="read" title="Reading practice" basePath="/read" q={qp.q} />
      <div className="grid grid-wide mt-3">
        <Card>
          <CardHeader title="Recent reading notes" subtitle="Private to you" />
          <div className="list">
            {notes.map((n) => (
              <div key={n.id} className="list-item">
                <div className="list-icon"><Icon name="read" /></div>
                <div style={{ minWidth: 0 }}><div className="title">{n.title}</div><div className="sub truncate">{n.body || "No notes"}</div><div className="tiny muted">Saved {formatDate(n.updated_at)}</div></div>
              </div>
            ))}
            {!notes.length ? <p className="small muted" style={{ padding: 16 }}>No saved reading notes yet. Write an annotation and save it.</p> : null}
          </div>
        </Card>
        <Card>
          <CardHeader title="Reading supports" />
          <div className="card-body small muted">
            <ul style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
              <li>Listen to any passage with browser text to speech.</li>
              <li>Change text size and spacing for comfort.</li>
              <li>Check answers and read the explanation.</li>
              <li>Save notes privately to your records.</li>
            </ul>
            <div className="divider" />
            <Link href="/special-learning" className="btn btn-sm"><Icon name="accessibility" /> Open support tools</Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
