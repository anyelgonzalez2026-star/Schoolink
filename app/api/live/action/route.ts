import { NextRequest, NextResponse } from "next/server";
import {
  heartbeatLive,
  leaveLive,
  LiveAccessError,
  reactLive,
  setHandLive,
} from "@/lib/live-service";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  let body: { classId?: unknown; action?: unknown; raised?: unknown; value?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const classId = typeof body.classId === "string" ? body.classId : "";
  try {
    if (body.action === "heartbeat") {
      const people = await heartbeatLive(classId);
      return NextResponse.json({ people }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "hand") {
      const people = await setHandLive(classId, body.raised === true);
      return NextResponse.json({ people }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "leave") {
      await leaveLive(classId);
      return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
    }
    if (body.action === "reaction") {
      const value = typeof body.value === "string" ? body.value : "";
      const reaction = await reactLive(classId, value);
      return NextResponse.json({ reaction }, { headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: "Unknown live action." }, { status: 400 });
  } catch (error) {
    if (error instanceof LiveAccessError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "Live classroom action failed." }, { status: 500 });
  }
}
