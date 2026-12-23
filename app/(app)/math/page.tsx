import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { Alert, Card, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { MathTools } from "@/components/learning/MathTools";
import { PracticeSection } from "./practice-section";

export const metadata = { title: "Math" };

export default async function MathPage({ searchParams }: { searchParams: Promise<{ q?: string; saved?: string; submitted?: string; error?: string }> }) {
  const user = await requireUser();
  const qp = await searchParams;
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Mathematics"
        title="Math workspace"
        subtitle="Graph functions, solve quadratics, and practise fractions with real answer checking."
        actions={<Link href="/assess" className="btn">Math assessments <Icon name="assess" /></Link>}
      />
      <MathTools />
      {qp.error ? <div className="alert alert-danger mt-2">{qp.error}</div> : null}
      {qp.saved ? <div className="mb-2"><Alert tone="success">{qp.saved === "activity" ? "Practice published or saved." : qp.saved === "notified" ? "Class notified." : qp.saved === "organized" ? "Practice status updated." : "Practice feedback saved."}</Alert></div> : null}
      {qp.submitted ? <div className="mb-2"><Alert tone="success">Practice response submitted.</Alert></div> : null}
      <PracticeSection user={user} subject="math" title="Math practice" basePath="/math" q={qp.q} />
      <div className="grid grid-3 mt-3">
        <Card><div className="card-pad"><div className="stat-icon"><Icon name="target" /></div><h3 style={{ fontSize: 14, marginTop: 8 }}>Show your method</h3><p className="small muted" style={{ margin: 0 }}>The solver shows the discriminant and vertex, not only the answer. Use it to check your working.</p></div></Card>
        <Card><div className="card-pad"><div className="stat-icon green"><Icon name="activity" /></div><h3 style={{ fontSize: 14, marginTop: 8 }}>Explore functions</h3><p className="small muted" style={{ margin: 0 }}>Change one value at a time to see how the graph moves. Try a, b, and c in the quadratic solver.</p></div></Card>
        <Card><div className="card-pad"><div className="stat-icon purple"><Icon name="study" /></div><h3 style={{ fontSize: 14, marginTop: 8 }}>Practise daily</h3><p className="small muted" style={{ margin: 0 }}>Fraction practice checks value, so an unsimplified correct answer still counts.</p></div></Card>
      </div>
    </div>
  );
}
