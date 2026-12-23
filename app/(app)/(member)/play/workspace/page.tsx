import Link from "next/link";
import { redirect } from "next/navigation";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { createPlayRecord } from "@/app/actions/play-wave13";
import { PLAY_KINDS, kindByKey, parsePlayMeta } from "@/lib/play-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Game workspace" };

type Row = { id: string; app: string; owner_id: string; title: string; body: string | null; meta: string | null; created_at: string; owner_name: string };

export default async function PlayWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; ok?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id) redirect("/dashboard");
  const params = await searchParams;
  const kind = kindByKey(params.tab) || PLAY_KINDS[0];
  const q = (params.q || "").trim();
  const rows = await all<Row>(
    `SELECT r.id, r.app, r.owner_id, r.title, r.body, r.meta, r.created_at, u.name AS owner_name
       FROM records r JOIN users u ON u.id = r.owner_id
      WHERE r.app = ? AND r.school_id = ? AND (? = '' OR r.title LIKE ? OR COALESCE(r.body,'') LIKE ?)
      ORDER BY r.created_at DESC LIMIT 60`,
    kind.app, user.school_id, q, `%${q}%`, `%${q}%`
  );
  const tabs = PLAY_KINDS.map((item) => ({ href: `/play/workspace?tab=${item.kind}`, label: item.topic.replace("Game ", "").replace("Teacher ", ""), active: item.kind === kind.kind }));
  const createVerb = kind.verbs.includes("create");

  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Learning games workspace"
        title={kind.topic}
        subtitle={`${kind.hint} School staff only. Every change is audited and school-scoped.`}
        actions={<Link className="btn btn-sm" href="/play"><Icon name="play" /> Play home</Link>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.ok ? <div className="mb-2"><Alert tone="success">{params.ok}</Alert></div> : null}

      <div className="mb-3"><Tabs items={tabs} wrap /></div>

      <Card className="mb-3">
        <form method="get" className="card-body row wrap" style={{ alignItems: "end" }}>
          <input type="hidden" name="tab" value={kind.kind} />
          <Field label="Search records" htmlFor="play_q">
            <input id="play_q" name="q" defaultValue={q} placeholder="Title or detail" />
          </Field>
          <div className="row">
            <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
            <Link className="btn btn-sm" href={`/play/workspace?tab=${kind.kind}`}>Reset</Link>
            {kind.verbs.includes("report") ? <a className="btn btn-sm" href={`/api/play/workspace/export?tab=${kind.kind}`}><Icon name="download" /> Report CSV</a> : null}
          </div>
        </form>
      </Card>

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <div className="stack">
          <Card>
            <CardHeader title={`${kind.topic} records`} subtitle={`${rows.length} record${rows.length === 1 ? "" : "s"} in your school`} />
            <div className="card-body stack">
              {rows.length ? rows.map((row) => {
                const meta = parsePlayMeta(row.meta);
                return (
                  <div key={row.id} className="card" style={{ padding: 12 }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "start" }}>
                      <div>
                        <strong>{row.title}</strong>
                        <div className="muted text-sm">{row.owner_name} · {timeAgo(row.created_at)}</div>
                      </div>
                      <div className="row wrap" style={{ gap: 4 }}>
                        {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                        {meta.archived_at ? <Badge tone="red">Archived</Badge> : null}
                        <Badge tone={meta.review?.status === "approved" ? "green" : "default"}>{meta.review?.status || "unreviewed"}</Badge>
                      </div>
                    </div>
                    {row.body ? <p className="text-sm muted" style={{ marginTop: 6 }}>{row.body.slice(0, 180)}</p> : null}
                    <div className="row wrap" style={{ marginTop: 8, gap: 6 }}>
                      <Link className="btn btn-sm" href={`/play/workspace/${row.id}`}>Open</Link>
                      {meta.labels?.length ? <span className="muted text-sm">{meta.labels.join(" · ")}</span> : null}
                    </div>
                  </div>
                );
              }) : <Empty title="No records yet" message={createVerb ? "Create the first record with the form on the right." : "Records appear here after a teacher creates one."} />}
            </div>
          </Card>
        </div>

        <Card>
          <CardHeader title={createVerb ? `New ${kind.label.toLowerCase()}` : kind.label} subtitle={createVerb ? "Saved to this school and audited." : "This type is created from a game record."} />
          <div className="card-body">
            {createVerb ? (
              <form action={createPlayRecord} className="stack">
                <input type="hidden" name="kind" value={kind.kind} />
                <Field label="Title" htmlFor="play_title" required><input id="play_title" name="title" maxLength={160} required /></Field>
                <Field label="Detail" htmlFor="play_body"><textarea id="play_body" name="body" rows={4} maxLength={4000} placeholder="Rules, scoring, class or notes" /></Field>
                <div className="row wrap">
                  <Field label="Mode" htmlFor="play_mode"><select id="play_mode" name="mode" defaultValue="solo"><option value="solo">Solo</option><option value="teams">Teams</option><option value="live">Live</option></select></Field>
                  <Field label="Audience" htmlFor="play_audience"><select id="play_audience" name="audience" defaultValue="staff"><option value="staff">Staff</option><option value="class">Class</option><option value="families">Families</option></select></Field>
                  <Field label="Grade band" htmlFor="play_grade"><input id="play_grade" name="grade" maxLength={40} placeholder="e.g. 9-10" /></Field>
                </div>
                <button className="btn" type="submit"><Icon name="plus" /> Create record</button>
              </form>
            ) : (
              <p className="muted text-sm">Open a record and use its forms to edit it. This record type has no separate create step in the registry.</p>
            )}
            <p className="muted text-sm" style={{ marginTop: 12 }}>
              {isSchoolAdmin(user) ? "As a school administrator you can review records in the detail page." : "A school administrator reviews this content before it is used with a class."}
            </p>
          </div>
        </Card>
      </div>
    </div>
  );
}
