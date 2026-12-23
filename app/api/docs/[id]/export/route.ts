import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { one } from "@/lib/db";
import { canReadDoc, type DocRow } from "@/components/productivity/access";
import { sanitizeHtml } from "@/components/productivity/sanitize";

export const runtime = "nodejs";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function htmlToMarkdown(html: string): string {
  return decodeEntities(
    html
      .replace(/<\s*h1[^>]*>/gi, "\n# ")
      .replace(/<\s*h2[^>]*>/gi, "\n## ")
      .replace(/<\s*h3[^>]*>/gi, "\n### ")
      .replace(/<\s*li[^>]*>/gi, "\n- ")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\s*\/p\s*>/gi, "\n\n")
      .replace(/<\s*\/h[1-6]\s*>/gi, "\n\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function safeName(title: string): string {
  return (title || "document").replace(/[^a-z0-9-_ ]/gi, "").trim().replace(/\s+/g, "-").slice(0, 80) || "document";
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const doc = await one<DocRow>(
    `SELECT d.*, u.name AS owner_name FROM docs d JOIN users u ON u.id = d.owner_id WHERE d.id = ?`, id
  );
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!(await canReadDoc(user, doc))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const format = new URL(request.url).searchParams.get("format") === "html" ? "html" : "md";
  const filename = `${safeName(doc.title)}.${format}`;
  const headers = {
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };

  if (format === "html") {
    const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(doc.title)}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; max-width: 820px; margin: 40px auto; padding: 0 20px; line-height: 1.7; color: #0f172a; }
  h1 { font-size: 2rem; margin-bottom: 0.25rem; }
  h2 { font-size: 1.35rem; margin-top: 1.6rem; }
  ul, ol { padding-left: 1.4rem; }
  .meta { color: #64748b; font-size: 0.85rem; margin-bottom: 1.6rem; }
  footer { margin-top: 3rem; border-top: 1px solid #e2e8f0; padding-top: 0.8rem; color: #64748b; font-size: 0.8rem; }
</style>
</head>
<body>
<h1>${escapeHtml(doc.title)}</h1>
<p class="meta">Owned by ${escapeHtml(doc.owner_name || "Schoolink user")} · exported ${new Date().toISOString().slice(0, 10)}</p>
${sanitizeHtml(doc.content || "<p>Empty document.</p>")}
<footer>Made By Anyel Gonzalez</footer>
</body>
</html>`;
    return new NextResponse(body, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  }

  const markdown = `# ${doc.title}\n\n_Owned by ${doc.owner_name || "Schoolink user"} · exported ${new Date().toISOString().slice(0, 10)}_\n\n${htmlToMarkdown(doc.content || "") || "Empty document."}\n\n---\n\nMade By Anyel Gonzalez\n`;
  return new NextResponse(markdown, { headers: { ...headers, "Content-Type": "text/markdown; charset=utf-8" } });
}
