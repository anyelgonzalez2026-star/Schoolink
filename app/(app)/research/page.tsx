import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { createResearchProject } from "@/app/actions/workspace";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Progress, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Research" };

type Project = {
  id: string; title: string; subtitle: string | null; body: string | null; status: string; visibility: string;
  meta: string | null; updated_at: string; owner_name: string; owner_id: string;
};

export default async function ResearchPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string; saved?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().slice(0, 120);
  const search = `%${q}%`;
  const canUse = !!user.school_id && user.role !== "district_admin" && user.role !== "parent";
  const projects = canUse && user.school_id
    ? await all<Project>(
      `SELECT r.id, r.title, r.subtitle, r.body, r.status, r.visibility, r.meta, r.updated_at, r.owner_id,
         u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'research' AND r.school_id = ?
         AND (r.owner_id = ? OR (r.visibility = 'school' AND ? = 1))
         AND (? = '' OR r.title ILIKE ? OR COALESCE(r.subtitle, '') ILIKE ? OR COALESCE(r.body, '') ILIKE ?)
       ORDER BY r.updated_at DESC`,
      user.school_id, user.id, isStaff(user) ? 1 : 0, q, search, search, search
    )
    : [];
  const mine = projects.filter((p) => p.owner_id === user.id);
  const sources = projects.reduce((n, p) => {
    try { return n + (JSON.parse(p.meta || "{}").sources || []).length; } catch { return n; }
  }, 0);
  const complete = mine.filter((p) => p.status === "complete" || p.status === "submitted").length;
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Inquiry and research"
        title="Research"
        subtitle="Plan a project, keep sources together, and generate citations. Your draft stays private until you share it."
        actions={<a className="btn btn-sm" href="/api/research/export"><Icon name="download" /> CSV report</a>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.saved ? <div className="mb-2"><Alert tone="success">Saved.</Alert></div> : null}
      {canUse ? (
        <form action="/research" className="row mb-2" style={{ gap: 6 }}>
          <input name="q" defaultValue={q} placeholder="Search projects" aria-label="Search research projects" style={{ maxWidth: 320 }} />
          <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
          {q ? <Link className="btn btn-sm btn-ghost" href="/research">Clear</Link> : null}
        </form>
      ) : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Projects" value={projects.length} hint={`${mine.length} yours`} icon="bookOpen" />
        <Stat label="Sources saved" value={sources} hint="Across visible projects" icon="library" tone="green" />
        <Stat label="Submitted or complete" value={complete} hint="Your projects" icon="checkCircle" tone="purple" />
        <Stat label="School" value={user.school_name || "—"} hint="Private drafts are protected" icon="shield" />
      </div>

      {projects.length ? (
        <div className="grid grid-auto mb-3">
          {projects.map((p) => {
            let meta: Record<string, unknown> = {};
            try { meta = JSON.parse(p.meta || "{}"); } catch {}
            const progress = Number(meta.progress || 0);
            const count = Array.isArray(meta.sources) ? meta.sources.length : 0;
            return (
              <Card key={p.id}>
                <div className="card-body">
                  <div className="row-between" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="bookOpen" /></div>
                    <Badge tone={p.status === "complete" ? "green" : p.status === "submitted" ? "blue" : "amber"}>{p.status}</Badge>
                  </div>
                  <h3 style={{ fontSize: 14, margin: "10px 0 2px" }}>{p.title}</h3>
                  <div className="small muted">{p.subtitle || "Research project"} · {p.owner_name}</div>
                  <div className="mt-2"><Progress value={progress} label="Draft progress" /></div>
                  <div className="row-between" style={{ marginTop: 10 }}>
                    <span className="tiny muted">{count} source{count === 1 ? "" : "s"} · {formatDate(p.updated_at)}</span>
                    <Link href={`/research/${p.id}`} className="btn btn-sm">Open <Icon name="arrowRight" /></Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mb-3"><Empty icon="bookOpen" title={q ? "No matching projects" : "No research projects"} message={q ? "Try another title or topic." : canUse ? "Start with a question you want to answer. Add sources as you go." : "Research is available to students and staff."} /></Card>
      )}

      {canUse ? (
        <Card id="new-project">
          <CardHeader title="Start a research project" subtitle="The project opens as a private draft. You can share it with staff later." />
          <form action={createResearchProject}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Research title" htmlFor="res_title" required><input id="res_title" name="title" required maxLength={160} placeholder="e.g. Plastic Pollution in Local Waters" /></Field>
                <Field label="Subject or topic" htmlFor="res_subject"><input id="res_subject" name="subject" maxLength={80} placeholder="e.g. Environmental science" /></Field>
              </div>
              <Field label="Research question and notes" htmlFor="res_body"><textarea id="res_body" name="body" rows={4} maxLength={8000} placeholder="What question are you investigating? What have you found so far?" /></Field>
              <Field label="Starting progress" htmlFor="res_progress"><input id="res_progress" name="progress" type="number" min={0} max={100} defaultValue={0} /></Field>
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create project</button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
