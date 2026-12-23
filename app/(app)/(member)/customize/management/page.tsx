import Link from "next/link";
import { redirect } from "next/navigation";
import { isSchoolAdmin, isStaff, requireUser } from "@/lib/auth";
import { all } from "@/lib/db";
import { saveCustomizeRecord, archiveCustomizeRecord } from "@/app/actions/customize-wave13";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Tabs } from "@/components/ui";
import { formatDate } from "@/lib/utils";
import {
  CUSTOMIZE_KINDS, CUSTOMIZE_KIND_KEYS, parseCustomizeMeta, type CustomizeKind, type CustomizeRecordView,
} from "@/lib/customize-wave13";

export const metadata = { title: "Customization management" };

export default async function CustomizeManagementPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; saved?: string; error?: string }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || user.role === "parent" || user.role === "student") redirect("/dashboard");
  const params = await searchParams;
  const kind: CustomizeKind = CUSTOMIZE_KIND_KEYS.includes(params.tab as CustomizeKind)
    ? (params.tab as CustomizeKind) : "workspace_custom";
  const config = CUSTOMIZE_KINDS[kind];
  const q = (params.q || "").trim().slice(0, 80);
  const schoolId = user.school_id || "";
  const rows = schoolId
    ? await all<CustomizeRecordView>(
      `SELECT r.*, u.name AS owner_name FROM records r LEFT JOIN users u ON u.id = r.owner_id
       WHERE r.app = ? AND r.school_id = ? AND r.status <> 'archived'
         AND (? = '' OR r.title ILIKE ? OR COALESCE(r.subtitle,'') ILIKE ? OR COALESCE(r.body,'') ILIKE ?)
       ORDER BY r.updated_at DESC LIMIT 50`,
      kind, schoolId, q, `%${q}%`, `%${q}%`, `%${q}%`
    )
    : [];
  const admin = isSchoolAdmin(user);

  return (
    <div className="fade-in">
      <PageHeader
        title="Customization management"
        subtitle="Workspace presets, role dashboards, marketplace entries, school libraries, sharing agreements, extension approvals and workflows."
        actions={<Link className="btn" href="/customize">Customization studio</Link>}
      />
      {params.saved ? <Alert tone="success">Saved. The change is stored and audited.</Alert> : null}
      {params.error ? <Alert tone="danger">{params.error}</Alert> : null}

      <Tabs
        items={CUSTOMIZE_KIND_KEYS.map((key) => ({
          href: `/customize/management?tab=${key}`,
          label: CUSTOMIZE_KINDS[key].label,
          active: key === kind,
        }))}
      />

      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <Card>
          <CardHeader title={`Create ${config.label.toLowerCase()} record`} subtitle={config.blurb} />
          <form action={saveCustomizeRecord} className="card-body grid">
            <input type="hidden" name="kind" value={kind} />
            <Field label="Title" required><input className="input" name="title" required maxLength={160} /></Field>
            <Field label="Summary"><input className="input" name="summary" maxLength={300} /></Field>
            <Field label="Details"><textarea className="input" name="body" rows={4} maxLength={4000} /></Field>
            <Field label="Audience" hint="For example: all staff, science department, new teachers.">
              <input className="input" name="audience" placeholder="school, department or role" maxLength={80} />
            </Field>
            <Field label="Visibility">
              <select className="input" name="visibility" defaultValue="school">
                <option value="private">Only me</option>
                <option value="school">My school</option>
                <option value="inter_school">Partner schools</option>
                <option value="public">Public catalogue</option>
              </select>
            </Field>
            <button className="btn btn-primary" type="submit">Save customization record</button>
          </form>
        </Card>

        <Card>
          <CardHeader
            title={`${config.label} records`}
            subtitle={`${rows.length} active record${rows.length === 1 ? "" : "s"} in your school.`}
            action={admin ? <Link prefetch={false} className="btn btn-sm" href={`/api/customize/management/export?kind=${kind}`}>Export CSV</Link> : null}
          />
          <div className="card-body">
            <form className="row" method="get" action="/customize/management">
              <input type="hidden" name="tab" value={kind} />
              <input className="input" name="q" defaultValue={q} placeholder="Search title, summary or details" maxLength={80} />
              <button className="btn" type="submit">Search</button>
              {q ? <Link className="btn btn-ghost" href={`/customize/management?tab=${kind}`}>Clear</Link> : null}
            </form>
            <div className="stack" style={{ marginTop: 12 }}>
              {rows.length === 0 ? (
                <Empty title="No records yet" message={q ? "No record matches this search." : "Create the first record with the form on the left."} />
              ) : rows.map((row) => {
                const meta = parseCustomizeMeta(row.meta);
                return (
                  <div key={row.id} className="card" style={{ padding: 14 }}>
                    <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
                      <div>
                        <Link href={`/customize/management/${row.id}`}><strong>{row.title}</strong></Link>
                        {meta.pinned ? <Badge tone="blue">Pinned</Badge> : null}
                        <div className="muted" style={{ fontSize: 13 }}>{row.subtitle || "No summary"}</div>
                      </div>
                      <Badge tone={row.status === "approved" ? "green" : row.status === "changes_requested" ? "red" : "amber"}>{row.status.replace("_", " ")}</Badge>
                    </div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                      {row.visibility.replace("_", " ")} · {meta.labels?.length || 0} label(s) · {meta.shared_with?.length || 0} share(s) · updated {formatDate(row.updated_at)}
                    </div>
                    <div className="row" style={{ marginTop: 8 }}>
                      <Link className="btn btn-sm" href={`/customize/management/${row.id}`}>View</Link>
                      {admin || row.owner_id === user.id ? (
                        <form action={archiveCustomizeRecord}>
                          <input type="hidden" name="kind" value={kind} />
                          <input type="hidden" name="id" value={row.id} />
                          <button className="btn btn-sm btn-ghost" type="submit">Archive</button>
                        </form>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
