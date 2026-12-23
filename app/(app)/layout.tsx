import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { unreadCount } from "@/lib/notify";
import { AppShell } from "@/components/AppShell";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Schoolink", description: "School All in One Link" };
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  if (user.status !== "active") redirect("/pending");
  const unread = await unreadCount(user.id);
  return (
    <div style={{ "--text-scale": String((user.text_size || 100) / 100) } as React.CSSProperties}>
      <AppShell user={user} unread={unread}>{children}</AppShell>
    </div>
  );
}
