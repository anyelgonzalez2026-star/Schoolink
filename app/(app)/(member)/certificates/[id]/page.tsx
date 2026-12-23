import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, canAccessStudent, isSchoolAdmin } from "@/lib/auth";
import { one } from "@/lib/db";
import { deleteCertificate } from "@/app/actions/workspace";
import { restoreCertificateAction, revokeCertificateAction } from "@/app/actions/certificates-extra";
import { Alert, Card, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { PrintButton } from "@/components/workspace/PrintButton";
import { formatDate } from "@/lib/utils";

type Cert = {
  id: string; school_id: string; owner_id: string; title: string; subtitle: string | null; body: string | null;
  status: string; meta: string | null; created_at: string; owner_name: string; school_name: string;
};

export default async function CertificateDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const cert = await one<Cert>(
    `SELECT r.*, u.name AS owner_name, s.name AS school_name
     FROM records r JOIN users u ON u.id = r.owner_id JOIN schools s ON s.id = r.school_id
     WHERE r.id = ? AND r.app = 'certificates'`, id
  );
  if (!cert) notFound();
  let meta: Record<string, string> = {};
  try { meta = JSON.parse(cert.meta || "{}"); } catch {}
  let studentId: string | undefined = meta.student_id || undefined;
  if (!studentId && cert.subtitle) {
    const byName = await one<{ id: string }>("SELECT id FROM users WHERE school_id = ? AND role = 'student' AND name = ? LIMIT 1", cert.school_id, cert.subtitle);
    studentId = byName?.id;
  }
  const studentAllowed = studentId ? await canAccessStudent(user, studentId) : false;
  const canManage = cert.owner_id === user.id || isSchoolAdmin(user);
  const allowed = !!user.school_id && user.school_id === cert.school_id
    && (canManage || (cert.status !== "revoked" && studentAllowed));
  if (!allowed) notFound();
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/certificates">Certificates</Link><Icon name="chevron-right" size={12} /><span>{cert.title}</span></div>
      <div className="no-print">
        <PageHeader
          eyebrow="Certificate"
          title={cert.title}
          subtitle={`Awarded to ${meta.student_name || cert.subtitle || "Student"} · ${formatDate(meta.issued || cert.created_at)}`}
          actions={
            <div className="row wrap">
              {cert.status !== "revoked" ? <PrintButton /> : null}
              <Link className="btn btn-sm" href={`/certificates/verify?code=${encodeURIComponent(meta.verification_code || "")}`}><Icon name="shield" /> Verify</Link>
              {canManage && cert.status === "revoked" ? (
                <form action={restoreCertificateAction}>
                  <input type="hidden" name="certificate_id" value={cert.id} />
                  <button className="btn btn-sm" type="submit"><Icon name="refresh" /> Restore</button>
                </form>
              ) : null}
              {canManage ? (
                <form action={deleteCertificate}>
                  <input type="hidden" name="certificate_id" value={cert.id} />
                  <button className="btn btn-danger" type="submit"><Icon name="trash" /> Remove</button>
                </form>
              ) : null}
            </div>
          }
        />
        {cert.status === "revoked" ? <div className="mb-2"><Alert tone="danger"><strong>Revoked certificate.</strong> {String(meta.revoked_reason || "The issuing school revoked this record.")} This certificate is hidden from students and guardians.</Alert></div> : null}
      </div>
      <div className="certificate" style={{ marginTop: 10, borderTop: meta.template === "modern" ? "6px solid #0f766e" : meta.template === "formal" ? "6px solid #1e3a8a" : "6px solid #b08d44" }}>
        <div style={{ fontSize: 11, letterSpacing: ".25em", textTransform: "uppercase", color: "#8a6d2f" }}>{cert.school_name}</div>
        <div style={{ width: 54, height: 54, borderRadius: "50%", border: "2px solid #b08d44", display: "grid", placeItems: "center", margin: "14px auto 0", color: "#8a6d2f", fontSize: 18, fontWeight: 700 }}>S</div>
        <div className="cert-title">Certificate of Achievement</div>
        <div className="small" style={{ color: "#64748b" }}>This certificate is presented to</div>
        <div className="cert-name">{meta.student_name || cert.subtitle || "Student"}</div>
        <p style={{ maxWidth: 540, margin: "8px auto 18px", color: "#334155", fontSize: 13 }}>
          {cert.body || `For outstanding participation and achievement in ${cert.title}.`}
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 30, maxWidth: 520, margin: "24px auto 0", fontSize: 11 }}>
          <div style={{ borderTop: "1px solid #cbd5e1", paddingTop: 6 }}>
            <strong>{meta.signer || cert.owner_name}</strong>
            <div style={{ color: "#64748b" }}>Issued by</div>
          </div>
          <div style={{ borderTop: "1px solid #cbd5e1", paddingTop: 6 }}>
            <strong>{formatDate(meta.issued || cert.created_at)}</strong>
            <div style={{ color: "#64748b" }}>Date</div>
          </div>
        </div>
        <div style={{ marginTop: 22, fontSize: 9.5, color: "#94a3b8", letterSpacing: ".08em" }}>
          Certificate record {cert.id.toUpperCase()} · Verification {meta.verification_code || "not assigned"} · Schoolink · Made By Anyel Gonzalez
        </div>
      </div>
      {canManage && cert.status !== "revoked" ? (
        <Card className="no-print mt-3">
          <div className="card-body">
            <h2 style={{ fontSize: 14, margin: "0 0 4px" }}>Revoke this certificate</h2>
            <p className="small muted" style={{ margin: "0 0 8px" }}>Revocation keeps the record and audit history but hides it from the student and guardians.</p>
            <form action={revokeCertificateAction} className="row wrap" style={{ gap: 6 }}>
              <input type="hidden" name="certificate_id" value={cert.id} />
              <input name="reason" maxLength={500} placeholder="Reason for revocation" aria-label="Reason for revocation" style={{ flex: 1, minWidth: 200 }} required />
              <button className="btn btn-danger" type="submit">Revoke certificate</button>
            </form>
          </div>
        </Card>
      ) : null}
      <p className="no-print tiny muted" style={{ textAlign: "center", marginTop: 14 }}>
        Use “Print / Save as PDF” for a copy. Student certificates are protected school records and require a verified school or family link.
      </p>
    </div>
  );
}
