import Link from "next/link";
import { requireUser, canAccessClass } from "@/lib/auth";
import { all } from "@/lib/db";
import { canReadDoc, type DocRow } from "@/components/productivity/access";
import { createDocAction } from "@/app/actions/productivity";
import { PageHeader, Card, CardHeader, Empty, Badge, Tabs, Alert } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate, truncate } from "@/lib/utils";

export const metadata = { title: "Docs" };

export default async function DocsPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; deleted?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = params.tab || "all";
  const q = (params.q || "").toLowerCase();
  const allDocs = user.school_id
    ? await all<DocRow>(`SELECT d.*, u.name AS owner_name FROM docs d JOIN users u ON u.id = d.owner_id WHERE d.school_id = ? ORDER BY d.updated_at DESC`, user.school_id)
    : [];
  const readableDocs: DocRow[] = [];
  for (const d of allDocs) if (await canReadDoc(user, d)) readableDocs.push(d);
  let docs = readableDocs;
  if (tab === "mine") docs = docs.filter((d) => d.owner_id === user.id);
  else if (tab === "class") docs = docs.filter((d) => d.visibility === "class");
  else if (tab === "school") docs = docs.filter((d) => d.visibility === "school" && d.owner_id !== user.id);
  if (q) docs = docs.filter((d) => d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q) || (d.owner_name || "").toLowerCase().includes(q));
  const classes: Array<{ id: string; name: string }> = [];
  if (user.school_id) {
    for (const c of await all<{ id: string; name: string }>("SELECT id, name FROM classes WHERE school_id = ? AND archived = 0 ORDER BY name", user.school_id)) {
      if (await canAccessClass(user, c.id)) classes.push(c);
    }
  }

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Documents"
        title="Docs"
        subtitle="Rich documents with autosave, versions, comments, and controlled sharing."
        actions={<div className="row wrap"><Link className="btn btn-sm" href="/docs/workspace"><Icon name="docs" /> Workspace</Link><a className="btn btn-sm" href="/api/docs/export"><Icon name="download" /> CSV report</a></div>}
      />
      {params.deleted ? <div className="mb-2"><Alert tone="success">Document deleted.</Alert></div> : null}
      <div className="grid grid-wide">
        <div>
          <Tabs items={[
            { href: "/docs", label: "All", active: tab === "all" },
            { href: "/docs?tab=mine", label: "My docs", active: tab === "mine" },
            { href: "/docs?tab=class", label: "Class", active: tab === "class", count: readableDocs.filter((d) => d.visibility === "class").length },
            { href: "/docs?tab=school", label: "Shared by school", active: tab === "school" },
          ]} />
          <div className="row mb-2" style={{ maxWidth: 480 }}>
            <form action="/docs" className="row" style={{ width: "100%" }}>
              {tab !== "all" ? <input type="hidden" name="tab" value={tab} /> : null}
              <input name="q" defaultValue={params.q || ""} placeholder="Search documents" aria-label="Search documents" />
              <button className="btn" type="submit" aria-label="Search"><Icon name="search" /></button>
            </form>
          </div>
          {docs.length ? (
            <div className="grid grid-auto">
              {docs.map((d) => (
                <Link key={d.id} href={`/docs/${d.id}`} className="card card-pad" style={{ textDecoration: "none", color: "inherit" }}>
                  <div className="row-between" style={{ marginBottom: 8 }}>
                    <div className="list-icon"><Icon name="docs" /></div>
                    <Badge tone={d.visibility === "class" ? "purple" : d.visibility === "school" ? "blue" : "default"}>{d.visibility}</Badge>
                  </div>
                  <strong style={{ fontSize: 14, display: "block", marginBottom: 3 }}>{d.title}</strong>
                  <p className="small muted" style={{ margin: 0, minHeight: 36 }}>{truncate((d.content || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "Empty document", 110)}</p>
                  <div className="row-between tiny muted" style={{ marginTop: 10 }}>
                    <span>{d.owner_name}{d.owner_id === user.id ? " (you)" : ""}</span>
                    <span>{formatDate(d.updated_at)}</span>
                  </div>
                </Link>
              ))}
            </div>
          ) : <Card><Empty icon="docs" title="No documents" message={q ? "No document matches your search." : "Create a document to begin writing."} /></Card>}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="New document" subtitle="You can change sharing after you create it." />
            <form action={createDocAction} className="card-body stack-sm">
              <div><label htmlFor="title">Title</label><input id="title" name="title" placeholder="e.g. Unit 4 study guide" required /></div>
              <div>
                <label htmlFor="template">Start from</label>
                <select id="template" name="template" defaultValue="blank">
                  <option value="blank">Blank document</option>
                  <option value="lesson-plan">Lesson plan</option>
                  <option value="lab-report">Lab report</option>
                  <option value="essay-outline">Essay outline</option>
                </select>
              </div>
              <div>
                <label htmlFor="visibility">Access</label>
                <select id="visibility" name="visibility" defaultValue="private">
                  <option value="private">Private</option>
                  <option value="class">Class</option>
                  <option value="school">School</option>
                </select>
              </div>
              {classes.length ? (
                <div>
                  <label htmlFor="class_id">Class</label>
                  <select id="class_id" name="class_id" defaultValue=""><option value="">No class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
                </div>
              ) : null}
              <button className="btn btn-primary" type="submit"><Icon name="plus" /> Create document</button>
            </form>
          </Card>
          <Card>
            <CardHeader title="How Docs work" />
            <div className="card-body stack-sm small muted">
              <div className="row" style={{ alignItems: "flex-start", gap: 8 }}><Icon name="checkCircle" size={15} /><span>Autosave writes your changes after one second of inactivity.</span></div>
              <div className="row" style={{ alignItems: "flex-start", gap: 8 }}><Icon name="clock" size={15} /><span>Versions keep a recovery point. Restore any version from the document page.</span></div>
              <div className="row" style={{ alignItems: "flex-start", gap: 8 }}><Icon name="comment" size={15} /><span>Comments are stored separately and can be removed by their author.</span></div>
              <div className="row" style={{ alignItems: "flex-start", gap: 8 }}><Icon name="shield" size={15} /><span>School access is checked on every read, save, and comment.</span></div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
