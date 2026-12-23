import Link from "next/link";
import { requireUser, isStaff } from "@/lib/auth";
import { all } from "@/lib/db";
import { issueCertificateWithCodeAction } from "@/app/actions/certificates-extra";
import { Alert, Badge, Card, CardHeader, Empty, Field, PageHeader, Stat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Certificates" };

type CertRow = {
  id: string; title: string; subtitle: string | null; meta: string | null; status: string; created_at: string;
  owner_name: string; student_id: string | null;
};

export default async function CertificatesPage({ searchParams }: { searchParams: Promise<{ error?: string; issued?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const canIssue = !!user.school_id && ["teacher", "counselor", "admin", "principal"].includes(user.role);
  let certs: CertRow[] = [];
  if (user.school_id && user.role !== "district_admin") {
    if (isStaff(user)) {
      certs = await all<CertRow>(
        `SELECT r.id, r.title, r.subtitle, r.meta, r.status, r.created_at, u.name AS owner_name,
           (r.meta::jsonb ->> 'student_id') AS student_id
         FROM records r JOIN users u ON u.id = r.owner_id
         WHERE r.app = 'certificates' AND r.school_id = ? ORDER BY r.created_at DESC`, user.school_id
      );
    } else if (user.role === "parent") {
      certs = await all<CertRow>(
        `SELECT r.id, r.title, r.subtitle, r.meta, r.status, r.created_at, u.name AS owner_name,
           (r.meta::jsonb ->> 'student_id') AS student_id
         FROM records r JOIN users u ON u.id = r.owner_id
         WHERE r.app = 'certificates' AND r.school_id = ? AND r.status <> 'revoked'
           AND ((r.meta::jsonb ->> 'student_id') IN (SELECT student_id FROM parent_links WHERE parent_id = ? AND status = 'verified')
             OR ((r.meta::jsonb ->> 'student_id') IS NULL AND r.subtitle IN
               (SELECT u.name FROM parent_links pl JOIN users u ON u.id = pl.student_id WHERE pl.parent_id = ? AND pl.status = 'verified')))
         ORDER BY r.created_at DESC`, user.school_id, user.id, user.id
      );
    } else {
      certs = await all<CertRow>(
        `SELECT r.id, r.title, r.subtitle, r.meta, r.status, r.created_at, u.name AS owner_name,
           (r.meta::jsonb ->> 'student_id') AS student_id
         FROM records r JOIN users u ON u.id = r.owner_id
         WHERE r.app = 'certificates' AND r.school_id = ? AND r.status <> 'revoked'
           AND ((r.meta::jsonb ->> 'student_id') = ? OR ((r.meta::jsonb ->> 'student_id') IS NULL AND r.subtitle = ?))
         ORDER BY r.created_at DESC`, user.school_id, user.id, user.name
      );
    }
  }
  const students = canIssue && user.school_id
    ? await all<{ id: string; name: string }>("SELECT id, name FROM users WHERE school_id = ? AND role = 'student' AND status = 'active' ORDER BY name", user.school_id)
    : [];
  const recipients = new Set(certs.map((c) => c.student_id)).size;
  return (
    <div className="fade-in">
      <PageHeader
        eyebrow="Recognition"
        title="Certificates"
        subtitle="Issue and keep school certificates. Students and verified guardians only see their own awards."
        actions={<Link href="/certificates/verify" className="btn btn-sm"><Icon name="shield" /> Verify a certificate</Link>}
      />
      {params.error ? <div className="mb-2"><Alert tone="danger">{params.error}</Alert></div> : null}
      {params.issued ? <div className="mb-2"><Alert tone="success">Certificate issued and shared with the student and verified guardians.</Alert></div> : null}

      <div className="grid grid-4 mb-3">
        <Stat label="Certificates" value={certs.length} hint="Visible to you" icon="certificates" />
        <Stat label="Recipients" value={recipients} hint="Students recognized" icon="users" tone="green" />
        <Stat label="This school year" value={certs.length} hint="Issued records" icon="calendar" tone="purple" />
        <Stat label="Printable" value={certs.length} hint="Print or save as PDF" icon="download" tone="amber" />
      </div>

      {certs.length ? (
        <div className="grid grid-auto mb-3">
          {certs.map((c) => {
            let meta: Record<string, string> = {};
            try { meta = JSON.parse(c.meta || "{}"); } catch {}
            return (
              <Card key={c.id}>
                <div className="card-body">
                  <div className="row-between" style={{ alignItems: "flex-start" }}>
                    <div className="list-icon" style={{ background: "var(--amber-soft)", color: "var(--amber)" }}><Icon name="certificates" /></div>
                    <Badge tone={c.status === "revoked" ? "red" : "green"}>{c.status === "revoked" ? "Revoked" : "Issued"}</Badge>
                  </div>
                  <h3 style={{ fontSize: 14, margin: "10px 0 3px" }}>{c.title}</h3>
                  <div className="small muted">Awarded to {c.subtitle || meta.student_name || "Student"}</div>
                  <div className="row-between" style={{ marginTop: 12 }}>
                    <span className="tiny muted">{formatDate(meta.issued || c.created_at)} · {c.owner_name}{meta.verification_code ? ` · ${meta.verification_code}` : ""}</span>
                    <Link href={`/certificates/${c.id}`} className="btn btn-sm"><Icon name="eye" /> View</Link>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card className="mb-3"><Empty icon="certificates" title="No certificates yet" message={canIssue ? "Recognize a student's work, participation, or progress with a printable certificate." : "Certificates issued to you will appear here."} /></Card>
      )}

      {canIssue ? (
        <Card id="issue">
          <CardHeader title="Issue a certificate" subtitle="Sent to the student's Schoolink notifications and visible to verified guardians." />
          <form action={issueCertificateWithCodeAction}>
            <div className="card-body">
              <div className="form-grid">
                <Field label="Student" htmlFor="student_id" required>
                  <select id="student_id" name="student_id" required defaultValue=""><option value="" disabled>Choose a student</option>{students.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                </Field>
                <Field label="Certificate title" htmlFor="cert_title" required><input id="cert_title" name="title" required maxLength={140} placeholder="e.g. Science Fair Participation" /></Field>
              </div>
              <Field label="Citation" htmlFor="cert_note"><textarea id="cert_note" name="description" rows={3} maxLength={1500} placeholder="What is this certificate for?" /></Field>
              <Field label="Template" htmlFor="cert_template">
                <select id="cert_template" name="template" defaultValue="classic">
                  <option value="classic">Classic gold</option>
                  <option value="modern">Modern teal</option>
                  <option value="formal">Formal navy</option>
                </select>
              </Field>
              <div className="form-grid">
                <Field label="Signer" htmlFor="signer" hint="Defaults to your name."><input id="signer" name="signer" maxLength={120} placeholder={user.name} /></Field>
                <Field label="Issue date"><input value={new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })} disabled /></Field>
              </div>
              <button className="btn btn-primary" type="submit"><Icon name="certificates" /> Issue certificate</button>
            </div>
          </form>
        </Card>
      ) : null}
      <p className="tiny muted" style={{ marginTop: 18 }}>Certificates are school records. Each new certificate gets a school-scoped verification code. Printing uses your browser's print dialog, so a PDF copy never leaves the device through a third party.</p>
    </div>
  );
}
