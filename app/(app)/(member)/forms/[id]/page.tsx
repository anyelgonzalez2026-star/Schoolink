import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, isSchoolAdmin, type SessionUser } from "@/lib/auth";
import { all, one } from "@/lib/db";
import { submitFormResponse, setFormStatus, deleteForm } from "@/app/actions/workspace";
import { duplicateFormAction, notifyFormOpenAction, updateFormDetailsAction } from "@/app/actions/forms-extra";
import { Alert, Avatar, Badge, Card, CardHeader, Empty, Field, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDateTime, timeAgo } from "@/lib/utils";

type FormField = { label: string; type: string; required?: boolean; options?: string[] };
type FormRecord = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; visibility: string; meta: string | null; updated_at: string; created_at: string; owner_name: string;
};

function parseFields(meta: string | null): FormField[] {
  try {
    const parsed = JSON.parse(meta || "{}") as { fields?: FormField[] };
    return Array.isArray(parsed.fields) ? parsed.fields : [];
  } catch { return []; }
}

function canView(user: SessionUser, form: FormRecord): boolean {
  if (!user.school_id || user.school_id !== form.school_id) return false;
  if (user.role === "district_admin") return false;
  if (form.owner_id === user.id || isSchoolAdmin(user)) return true;
  return form.visibility === "school";
}

export default async function FormDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; submitted?: string; saved?: string; notified?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const query = await searchParams;
  const form = await one<FormRecord>(
    `SELECT r.*, u.name AS owner_name FROM records r JOIN users u ON u.id = r.owner_id WHERE r.id = ? AND r.app = 'forms'`, id
  );
  if (!form || !canView(user, form)) notFound();
  const fields = parseFields(form.meta);
  const owner = form.owner_id === user.id || isSchoolAdmin(user);
  const responses = await all<{ id: string; user_id: string; name: string; email: string; avatar_color: string; data: string; created_at: string }>(
    `SELECT rr.id, rr.user_id, u.name, u.email, u.avatar_color, rr.data, rr.created_at
     FROM record_responses rr LEFT JOIN users u ON u.id = rr.user_id
     WHERE rr.record_id = ? ORDER BY rr.created_at DESC`, form.id
  );
  const myResponse = responses.find((r) => r.user_id === user.id);
  const labels = fields.map((f) => f.label);
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/forms">Forms</Link><Icon name="chevron-right" size={12} /><span>{form.title}</span></div>
      <PageHeader
        eyebrow="Schoolink Forms"
        title={form.title}
        subtitle={form.subtitle || "School form"}
        actions={
          <div className="row">
            <Badge tone={form.status === "open" ? "green" : "default"}>{form.status}</Badge>
            {owner ? <a className="btn btn-sm" href={`/forms/${form.id}/export`}><Icon name="download" /> CSV</a> : null}
            {owner ? (
              <form action={setFormStatus}>
                <input type="hidden" name="form_id" value={form.id} />
                <button className="btn btn-sm" type="submit">{form.status === "open" ? "Close form" : "Reopen form"}</button>
              </form>
            ) : null}
            {owner ? (
              <form action={duplicateFormAction}>
                <input type="hidden" name="form_id" value={form.id} />
                <button className="btn btn-sm" type="submit"><Icon name="plus" /> Duplicate</button>
              </form>
            ) : null}
            {owner && form.status === "open" ? (
              <form action={notifyFormOpenAction}>
                <input type="hidden" name="form_id" value={form.id} />
                <button className="btn btn-sm" type="submit"><Icon name="send" /> Notify school</button>
              </form>
            ) : null}
            {owner ? (
              <form action={deleteForm}>
                <input type="hidden" name="form_id" value={form.id} />
                <button className="btn btn-sm btn-danger" type="submit">Delete</button>
              </form>
            ) : null}
          </div>
        }
      />
      {query.error ? <div className="mb-2"><Alert tone="danger">{query.error}</Alert></div> : null}
      {query.submitted ? <div className="mb-2"><Alert tone="success">Your response was saved. The form owner can see it.</Alert></div> : null}
      {query.saved === "details" ? <div className="mb-2"><Alert tone="success">Form details updated.</Alert></div> : null}
      {query.saved === "duplicate" ? <div className="mb-2"><Alert tone="success">Form duplicated as a closed copy.</Alert></div> : null}
      {query.notified ? <div className="mb-2"><Alert tone="success">School notification sent to {query.notified} active member{query.notified === "1" ? "" : "s"}.</Alert></div> : null}

      <div className="grid grid-wide">
        <div className="stack">
          {owner ? (
            <Card>
              <CardHeader title="Responses" subtitle={`${responses.length} submitted · ${form.owner_name}`} />
              {responses.length ? (
                <div className="table-wrap">
                  <table className="data">
                    <thead><tr><th>Person</th>{labels.map((l) => <th key={l}>{l}</th>)}<th>Submitted</th></tr></thead>
                    <tbody>
                      {responses.map((r) => {
                        let data: Record<string, string> = {};
                        try { data = JSON.parse(r.data); } catch {}
                        return (
                          <tr key={r.id}>
                            <td><div className="avatar-name"><Avatar name={r.name || "Unknown"} color={r.avatar_color} size="sm" /><div><strong>{r.name || "Deleted user"}</strong><span>{r.email}</span></div></div></td>
                            {labels.map((l) => <td key={l} style={{ maxWidth: 240 }}>{data[l] || "—"}</td>)}
                            <td className="tiny muted">{formatDateTime(r.created_at)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <Empty icon="comment" title="No responses yet" message="Share the form link with your school community." />}
            </Card>
          ) : null}

          {!owner ? (
            <Card>
              <CardHeader title={myResponse ? "Your response" : form.status === "open" ? "Fill in this form" : "This form is closed"} subtitle={form.body || undefined} />
              <div className="card-body">
                {myResponse ? (
                  <div className="stack-sm">
                    <Alert tone="success">You submitted this form {timeAgo(myResponse.created_at)}. Contact the owner if you need to correct it.</Alert>
                    {(() => { let data: Record<string, string> = {}; try { data = JSON.parse(myResponse.data); } catch {}; return fields.map((f) => (
                      <div key={f.label}><div className="label">{f.label}</div><div className="small">{data[f.label] || "—"}</div></div>
                    )); })()}
                  </div>
                ) : form.status !== "open" ? (
                  <Empty icon="lock" title="No longer accepting responses" message="The form owner has closed this form." />
                ) : (
                  <form action={submitFormResponse}>
                    <input type="hidden" name="form_id" value={form.id} />
                    {fields.map((f, i) => (
                      <Field key={`${f.label}-${i}`} label={f.label} htmlFor={`field_${i}`} required={f.required}>
                        {f.type === "textarea" ? (
                          <textarea id={`field_${i}`} name={`field_${i}`} rows={4} required={f.required} />
                        ) : f.type === "select" ? (
                          <select id={`field_${i}`} name={`field_${i}`} required={f.required} defaultValue="">
                            <option value="" disabled>Choose an option</option>
                            {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                          </select>
                        ) : f.type === "checkbox" ? (
                          <label className="check" style={{ marginTop: 0 }}><input id={`field_${i}`} type="checkbox" name={`field_${i}`} /> Yes</label>
                        ) : (
                          <input id={`field_${i}`} name={`field_${i}`} type={f.type === "number" ? "number" : f.type === "date" ? "date" : "text"} required={f.required} />
                        )}
                      </Field>
                    ))}
                    <button className="btn btn-primary" type="submit"><Icon name="send" /> Submit response</button>
                    <p className="hint">One response per person. Your name is attached to this response.</p>
                  </form>
                )}
              </div>
            </Card>
          ) : null}
        </div>

        <div className="stack">
          <Card>
            <CardHeader title="Form details" />
            <div className="card-body stack-sm small">
              <div className="row-between"><span>Owner</span><strong>{form.owner_name}</strong></div>
              <div className="row-between"><span>Status</span><Badge tone={form.status === "open" ? "green" : "default"}>{form.status}</Badge></div>
              <div className="row-between"><span>Audience</span><span>{form.visibility === "school" ? "School members" : "Owner only"}</span></div>
              <div className="row-between"><span>Fields</span><span>{fields.length}</span></div>
              <div className="row-between"><span>Created</span><span>{formatDateTime(form.created_at)}</span></div>
              <div className="row-between"><span>Responses</span><span>{responses.length}</span></div>
            </div>
          </Card>
          {owner ? (
            <Card>
              <CardHeader title="Edit form details" subtitle="Question fields stay unchanged, so existing responses remain valid." />
              <form action={updateFormDetailsAction} className="card-body stack-sm">
                <input type="hidden" name="form_id" value={form.id} />
                <Field label="Form title" htmlFor="edit-form-title" required><input id="edit-form-title" name="title" defaultValue={form.title} required maxLength={140} /></Field>
                <Field label="Description" htmlFor="edit-form-description"><textarea id="edit-form-description" name="description" rows={3} defaultValue={form.subtitle || ""} maxLength={2000} /></Field>
                <button className="btn btn-sm btn-primary" type="submit"><Icon name="save" /> Save details</button>
              </form>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Questions" />
            <div className="card-body stack-sm">
              {fields.length ? fields.map((f, i) => (
                <div key={`${f.label}-${i}`} className="row-between small" style={{ alignItems: "flex-start" }}>
                  <span>{i + 1}. {f.label}{f.required ? <span style={{ color: "var(--red)" }}> *</span> : null}</span>
                  <Badge>{f.type}</Badge>
                </div>
              )) : <p className="small muted">No fields.</p>}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
