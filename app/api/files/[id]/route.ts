import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getObject, isStorageBucket } from "@/lib/storage";
import { one, all } from "@/lib/db";
import { canReadFile, type FileRow } from "@/components/productivity/access";

export const runtime = "nodejs";

function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const clean = String(name || "file").replace(/[\r\n"\\/]/g, "_").replace(/[\x00-\x1f\x7f]/g, "_").trim() || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_") || "file";
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const file = await one<FileRow>(
    `SELECT f.*, u.name AS owner_name FROM files f JOIN users u ON u.id = f.owner_id WHERE f.id = ?`, id
  );
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const shares = (await all<{ file_id: string }>("SELECT file_id FROM file_shares WHERE user_id = ?", user.id)).map((s) => s.file_id);
  if (!(await canReadFile(user, file, shares))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (file.deleted_at && file.owner_id !== user.id && !["admin", "principal", "it_admin"].includes(user.role)) {
    return NextResponse.json({ error: "File is in the recycle bin" }, { status: 410 });
  }

  const url = new URL(request.url);
  const versionId = url.searchParams.get("version");
  let key = file.storage_key;
  if (versionId) {
    const version = await one<{ storage_key: string }>("SELECT storage_key FROM file_versions WHERE id = ? AND file_id = ?", versionId, file.id);
    if (!version) return NextResponse.json({ error: "Version not found" }, { status: 404 });
    key = version.storage_key;
  }
  const bucket = isStorageBucket(file.storage_bucket) ? file.storage_bucket : "school-files";
  let buffer: Buffer;
  try {
    buffer = await getObject(bucket, key);
  } catch {
    return NextResponse.json({ error: "File content is missing" }, { status: 404 });
  }
  const mime = String(file.mime || "application/octet-stream").split(";")[0].trim().toLowerCase();
  const safeInline = new Set([
    "application/pdf", "text/plain", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif",
    "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm", "video/mp4", "video/webm",
  ]).has(mime);
  const inline = url.searchParams.get("download") !== "1" && safeInline;
  const contentType = safeInline ? (mime === "text/plain" ? "text/plain; charset=utf-8" : mime) : "application/octet-stream";
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(buffer.byteLength),
      "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", file.name),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...(inline ? {} : { "Content-Security-Policy": "sandbox; default-src 'none'" }),
    },
  });
}
