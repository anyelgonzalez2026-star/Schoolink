import { redirect } from "next/navigation";
import { requireUser, isVerifiedMember } from "@/lib/auth";

/**
 * Private school workspace routes live in this group. URLs do not change
 * because `(member)` is a route group. An account without a verified school
 * membership is sent to onboarding and cannot open school records.
 */
export default async function MemberLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (!isVerifiedMember(user)) redirect("/onboarding?school=required");
  return children;
}
