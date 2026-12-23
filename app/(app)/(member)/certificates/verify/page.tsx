import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { one } from "@/lib/db";
import { Alert, Badge, Card, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Verify certificate" };

type VerifiedCertificate = {
  id: string; title: string; subtitle: string | null; status: string; meta: string | null;
  created_at: string; owner_name: string; school_name: string;
};

export default async function VerifyCertificatePage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const rawCode = Array.isArray(sp.code) ? sp.code[0] : sp.code;
  const code = (rawCode || "").trim().toUpperCase().slice(0, 40);
  const cert = code && user.school_id
    ? await one<VerifiedCertificate>(
      `SELECT r.id, r.title, r.subtitle, r.status, r.meta, r.created_at, u.name AS owner_name, s.name AS school_name
       FROM records r JOIN users u ON u.id = r.owner_id JOIN schools s ON s.id = r.school_id
       WHERE r.app = 'certificates' AND r.school_id = ? AND (r.meta::jsonb ->> 'verification_code') = ?`,
      user.school_id, code
    )
    : undefined;
  let meta: Record<string, string> = {};
  try { meta = JSON.parse(cert?.meta || "{}"); } catch {}
  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/certificates">Certificates</Link><Icon name="chevron-right" size={12} /><span>Verify</span></div>
      <PageHeader
        eyebrow="School record check"
        title="Verify a certificate"
        subtitle="Enter the verification code printed on a Schoolink certificate. Only records in your school can be checked."
        actions={<Link href="/certificates" className="btn btn-sm"><Icon name="certificates" /> Certificates</Link>}
      />
      <Card className="mb-3">
        <form method="get" className="card-body row wrap" style={{ gap: 8 }}>
          <input name="code" defaultValue={code} placeholder="Verification code" aria-label="Verification code" required maxLength={40} style={{ flex: 1, minWidth: 220, textTransform: "uppercase" }} />
          <button className="btn btn-primary" type="submit"><Icon name="search" /> Verify code</button>
        </form>
      </Card>
      {code ? (
        cert ? (
          <Card>
            <div className="card-head">
              <h2>Certificate found</h2>
              <Badge tone={cert.status === "revoked" ? "red" : "green"}>{cert.status === "revoked" ? "Revoked" : "Valid record"}</Badge>
            </div>
            <div className="card-body stack-sm">
              <div className="row-between"><span>School</span><strong>{cert.school_name}</strong></div>
              <div className="row-between"><span>Certificate</span><strong>{cert.title}</strong></div>
              <div className="row-between"><span>Awarded to</span><strong>{meta.student_name || cert.subtitle || "Student"}</strong></div>
              <div className="row-between"><span>Issued by</span><strong>{meta.signer || cert.owner_name}</strong></div>
              <div className="row-between"><span>Issue date</span><strong>{formatDate(meta.issued || cert.created_at)}</strong></div>
              <div className="row-between"><span>Code</span><strong>{meta.verification_code || code}</strong></div>
              {cert.status === "revoked" ? <Alert tone="danger">{String(meta.revoked_reason || "This certificate was revoked by the issuing school.")}</Alert> : null}
              <div><Link href={`/certificates/${cert.id}`} className="btn btn-sm">Open certificate record</Link></div>
            </div>
          </Card>
        ) : (
          <Alert tone="danger">No certificate in your school matches this code. Check the code or ask the issuing school.</Alert>
        )
      ) : (
        <Card><div className="card-body"><p className="small muted" style={{ margin: 0 }}>A valid certificate shows its verification code at the bottom of the printed record.</p></div></Card>
      )}
    </div>
  );
}
