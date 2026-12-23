import { notFound, redirect } from "next/navigation";
import { requireUser, isStaff } from "@/lib/auth";

export const metadata = { title: "Teaching template" };

export default async function LegacyTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!isStaff(user) || !user.school_id || user.role === "district_admin") notFound();
  const { id } = await params;
  redirect(`/teacher-tools/templates?template=${encodeURIComponent(id)}`);
}
