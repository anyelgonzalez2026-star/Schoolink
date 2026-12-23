import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { Alert, Badge, Card, CardHeader, Empty, PageHeader, Stat } from "@/components/ui";
import { FormBuilder } from "@/components/workspace/FormBuilder";
import { Icon } from "@/components/icons";
import { timeAgo } from "@/lib/utils";

export const metadata = { title: "Forms" };

type FormRow = {
  id: string; title: string; subtitle: string | null; status: string; visibility: string; owner_id: string;
  owner_name: string; updated_at: string; meta: string | null; responses: number;
};

export default async function FormsPage({ searchParams }: { searchParams: Promise<{ error?: string; q?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const q = (params.q || "").trim().toLowerCase();
  const canCreate = isStaff(user) && !!user.school_id;
  const allForms = user.school_id && user.role !== "district_admin"
    ? await all<FormRow>(
      `SELECT r.id, r.title, r.subtitle, r.status, r.visibility, r.owner_id, r.updated_at, r.meta,
         u.name AS owner_name,
         (SELECT COUNT(*) FROM record_responses rr WHERE rr.record_id = r.id) AS responses
       FROM records r JOIN users u ON u.id = r.owner_id
       WHERE r.app = 'forms' AND r.school_id = ? AND (r.visibility = 'school' OR r.owner_id = ?)
       ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.updated_at DESC`,
      user.school_id, user.id
    )
    : [];
  const forms = q
    ? allForms.filter((f) => `${f.title} ${f.subtitle || ""} ${f.owner_name}`.toLowerCase().includes(q))
    : allForms;
  const mine = forms.filter((f) => f.owner_id === user.id);
  const open = forms.filter((f) => f.status === "open");
  const responses = forms.reduce((n, f) => n + Number(f.responses), 0);
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Schoolink Forms"
        title="Forms"
        subtitle="Collect registrations, requests, and family information. Responses stay inside your school."
        actions={canCreate ? <a className="btn btn-primary" href="#new-form"><Icon name="plus" /> New form</a> : null}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      <form method="get" className="row wrap mb-3" style={{ gap: 6 }}>
        <input name="q" defaultValue={params.q || ""} placeholder="Search forms" aria-label="Search forms" style={{ flex: 1, minWidth: 180 }} />
        <button className="btn btn-sm" type="submit"><Icon name="search" /> Search</button>
        {q ? <Link className="btn btn-sm" href="/forms">Clear</Link> : null}
      </form>

      <div className="grid grid-4 mb-3">
        <Stat label="Available forms" value={forms.length} hint={`${open.length} open`} icon="forms" />
        <Stat label="Responses" value={responses} hint="Visible to form owners" icon="comment" tone="green" />
        <Stat label="Forms you own" value={mine.length} hint="Manage and export" icon="user" tone="purple" />
        <Stat label="School" value={user.school_name || "—"} hint="Responses are school-scoped" icon="school" tone="blue" />
      </div>

      {forms.length ? (
        <div className="grid grid-auto mb-3">
          {forms.map((f) => {
            let fieldCount = 0;
            try { fieldCount = (JSON.parse(f.meta || "{}").fields || []).length; } catch {}
            return (
              <Card key={f.id}>
                <div className="card-body">
                  <div className="row-between" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon"><Icon name="forms" /></div>
                    <Badge tone={f.status === "open" ? "green" : "default"}>{f.status}</Badge>
                  </div>
                  <h3 style={{ fontSize: 14, margin: "10px 0 3px" }}>{f.title}</h3>
                  <p className="small muted" style={{ margin: "0 0 8px", minHeight: 34 }}>{f.subtitle || "School form"}</p>
                  <div className="row wrap tiny muted" style={{ gap: 8 }}>
                    <span>{fieldCount} fields</span><span>·</span><span>{f.responses} responses</span><span>·</span><span>{f.owner_name}</span>
                  </div>
                  <div className="row-between" style={{ marginTop: 12 }}>
                    <span className="tiny muted">{timeAgo(f.updated_at)}</span>
                    <Link href={`/forms/${f.id}`} className="btn btn-sm">{f.owner_id === user.id ? "Open responses" : "Open form"} <Icon name="arrowRight" /></Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mb-3"><Empty icon="forms" title="No forms yet" message={canCreate ? "Create a form for your school, a class project, or an event." : "School forms will appear here when staff publish them."} /></Card>
      )}

      {canCreate ? (
        <Card id="new-form">
          <CardHeader title="Create a form" subtitle="Fields are saved with the form. Required fields are checked on the server." action={<Badge tone="blue">School visible</Badge>} />
          <div className="card-body"><FormBuilder /></div>
        </Card>
      ) : (
        <Alert tone="info">Only school staff can publish school-wide forms. Ask a teacher or administrator if you need one.</Alert>
      )}
      <p className="tiny muted" style={{ marginTop: 18 }}>Form responses are stored in your school database. Exporting is limited to the form owner and school administrators.</p>
    </div>
  );
}
