import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: { theme?: string; text_size?: number; locale?: string };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (body.theme === "dark" || body.theme === "light") {
    await db.prepare("UPDATE users SET theme = ? WHERE id = ?").run(body.theme, user.id);
  }
  return NextResponse.json({ ok: true });
}
