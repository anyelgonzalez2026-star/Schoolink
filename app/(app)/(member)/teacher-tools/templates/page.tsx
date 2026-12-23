import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, isStaff } from "@/lib/auth";
import { TeachingTemplateBoard } from "@/components/teacher-tools/TeachingTemplateBoard";
import { Badge, PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Teaching templates" };

export default async function TeachingTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{
    template?: string;
    rq?: string;
    rcategory?: string;
    rstatus?: string;
    template_saved?: string;
    template_error?: string;
  }>;
}) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") redirect("/dashboard");
  const params = await searchParams;

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/teacher-tools">Teacher Tools</Link><Icon name="chevron-right" size={12} /><span>Teaching templates</span></div>
      <PageHeader
        eyebrow="Teacher workspace"
        title="Teaching templates"
        subtitle="Create reusable teaching structures, review them, share them with the right staff, and keep a school-scoped record of every change."
        actions={<div className="row wrap"><Badge tone="blue"><Icon name="shield" size={12} /> Staff only</Badge><Link href="/teacher-tools" className="btn btn-sm">Teacher Tools</Link></div>}
      />
      <TeachingTemplateBoard user={user} params={params} />
    </div>
  );
}
