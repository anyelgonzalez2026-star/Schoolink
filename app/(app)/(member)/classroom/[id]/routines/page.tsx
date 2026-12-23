import Link from "next/link";
import { notFound } from "next/navigation";
import { canAccessClass, classRole, isSchoolAdmin, requireUser } from "@/lib/auth";
import { classById } from "@/lib/queries";
import { ClassRoutineBoard } from "@/components/classroom/ClassRoutineBoard";
import { PageHeader } from "@/components/ui";
import { Icon } from "@/components/icons";

export const metadata = { title: "Class routines" };

export default async function ClassRoutinesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    routine?: string;
    q?: string;
    category?: string;
    status?: string;
    created?: string;
    updated?: string;
    organized?: string;
    shared?: string;
    reviewed?: string;
    notified?: string;
    error?: string;
  }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  if (!(await canAccessClass(user, id))) notFound();
  const cls = await classById(id);
  if (!cls) notFound();
  const role = await classRole(user, id);
  const canManage = role === "teacher" || isSchoolAdmin(user);
  const canView = canManage || role === "student" || role === "parent";
  if (!canView) notFound();

  return (
    <div className="fade-in">
      <div className="crumbs"><Link href="/classroom">Classroom</Link><Icon name="chevron-right" size={12} /><Link href={`/classroom/${id}`}>{cls.name}</Link><Icon name="chevron-right" size={12} /><span>Routines</span></div>
      <PageHeader
        eyebrow={cls.name}
        title="Class routines"
        subtitle="Clear steps for arrival, transitions, materials and dismissal. Staff publish; students and verified families read."
        actions={<Link href={`/classroom/${id}`} className="btn btn-sm"><Icon name="classroom" /> Back to class</Link>}
      />
      <ClassRoutineBoard
        user={user}
        cls={{ id: cls.id, name: cls.name }}
        role={role}
        canManage={canManage}
        params={await searchParams}
      />
    </div>
  );
}
