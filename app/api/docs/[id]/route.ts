import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { db, one, all, uid, now } from "@/lib/db";
import { canEditDoc, canReadDoc, type DocRow } from "@/components/productivity/access";
import { sanitizeHtml } from "@/components/productivity/sanitize";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const doc = await one<DocRow>("SELECT * FROM docs WHERE id = ?", id);
  if (!doc || !(await canReadDoc(user, doc))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const url = new URL(request.url);
  if (url.searchParams.get("history") === "1") {
    const revisions = await all<{ id: string; title: string; content: string; author_id: string; created_at: string }>(
      "SELECT id, title, content, author_id, created_at FROM doc_revisions WHERE doc_id = ? ORDER BY created_at DESC LIMIT 40", id
    );
    return NextResponse.json({ revisions });
  }
  return NextResponse.json({ doc });
}

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const doc = await one<DocRow>("SELECT * FROM docs WHERE id = ?", id);
  if (!doc || !(await canEditDoc(user, doc))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  let body: { title?: unknown; content?: unknown; snapshot?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 180) || "Untitled document" : doc.title;
  const content = typeof body.content === "string" ? sanitizeHtml(body.content.slice(0, 500000)) : doc.content;
  const stamp = now();
  await db.prepare("UPDATE docs SET title = ?, content = ?, updated_at = ? WHERE id = ?").run(title, content, stamp, id);
  const last = await one<{ id: string; content: string; created_at: string }>(
    "SELECT id, content, created_at FROM doc_revisions WHERE doc_id = ? ORDER BY created_at DESC LIMIT 1", id
  );
  const age = last ? Date.now() - new Date(last.created_at).getTime() : Infinity;
  if (body.snapshot === true || !last || (last.content !== content && age > 120000)) {
    await db.prepare("INSERT INTO doc_revisions (id, doc_id, title, content, author_id, created_at) VALUES (?,?,?,?,?,?)")
      .run(uid("rev_"), id, title, content, user.id, stamp);
  }
  return NextResponse.json({ ok: true, updated_at: stamp });
}
