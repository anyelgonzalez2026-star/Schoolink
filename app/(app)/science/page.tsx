import { requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, PageHeader } from "@/components/ui";
import { ScienceTools } from "@/components/learning/ScienceTools";
import { PracticeSection } from "../math/practice-section";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Science" };

export default async function SciencePage({ searchParams }: { searchParams: Promise<{ saved?: string; q?: string; error?: string; submitted?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  const labs = await all<{ id: string; title: string; body: string | null; updated_at: string }>(
    "SELECT id, title, body, updated_at FROM records WHERE owner_id = ? AND app = 'science' ORDER BY updated_at DESC LIMIT 5", user.id
  );
  return (
    <div className="fade-in">
      <PageHeader eyebrow="Science" title="Science lab" subtitle="Explore particles, elements, and concepts. Save your observations as lab records." actions={<Badge tone="blue"><Icon name="science" size={12} /> Interactive models</Badge>} />
      {qp.error ? <div className="mb-2"><Alert tone="danger">{qp.error}</Alert></div> : null}
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "1" ? "Lab record saved." : qp.saved === "activity" ? "Practice published or saved." : qp.saved === "notified" ? "Class notified." : qp.saved === "organized" ? "Practice status updated." : "Practice feedback saved."}</Alert></div> : null}
      {qp.submitted ? <div className="mb-2"><Alert tone="success">Practice response submitted.</Alert></div> : null}
      <ScienceTools />
      <PracticeSection user={user} subject="science" title="Science practice" basePath="/science" q={qp.q} />
      <div className="grid grid-wide mt-3">
        <Card>
          <CardHeader title="Your lab records" subtitle="Saved privately to your account" />
          <div className="list">
            {labs.map((l) => (
              <div key={l.id} className="list-item">
                <div className="list-icon"><Icon name="science" /></div>
                <div style={{ minWidth: 0 }}><div className="title">{l.title}</div><div className="sub truncate">{l.body}</div><div className="tiny muted">{formatDate(l.updated_at)}</div></div>
              </div>
            ))}
            {!labs.length ? <p className="small muted" style={{ padding: 16 }}>No lab records yet. Run the states-of-matter lab and save an observation.</p> : null}
          </div>
        </Card>
        <Card>
          <CardHeader title="Lab notebook tips" />
          <div className="card-body small muted">
            <ol style={{ paddingLeft: 18, margin: 0, lineHeight: 1.9 }}>
              <li>Write what you changed, what you saw, and why.</li>
              <li>Use evidence, not opinion, in observations.</li>
              <li>Compare your model with a real experiment.</li>
              <li>Link your record to the class lab report in Classroom.</li>
            </ol>
          </div>
        </Card>
      </div>
    </div>
  );
}
