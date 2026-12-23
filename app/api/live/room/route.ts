import { NextRequest, NextResponse } from "next/server";
import { canAccessClass, getCurrentUser } from "@/lib/auth";
import { liveConfigured, livePeople, liveTopic } from "@/lib/live-room";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.status !== "active") {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }
  if (user.role === "parent") {
    return NextResponse.json({ error: "Not available to guardians." }, { status: 403 });
  }
  const classId = request.nextUrl.searchParams.get("classId") || "";
  if (!classId) return NextResponse.json({ error: "classId is required." }, { status: 400 });
  if (!user.school_id) return NextResponse.json({ error: "A school is required." }, { status: 403 });
  if (!(await canAccessClass(user, classId))) {
    return NextResponse.json({ error: "You do not have access to this class." }, { status: 403 });
  }
  if (!liveConfigured()) {
    return NextResponse.json({ error: "Live classroom is not configured." }, { status: 503 });
  }
  const people = await livePeople(user.school_id, classId);
  return NextResponse.json(
    { topic: liveTopic(user.school_id, classId), people },
    { headers: { "Cache-Control": "no-store" } }
  );
}
