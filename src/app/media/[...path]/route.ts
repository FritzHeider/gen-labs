import { serveMediaFile } from "@/lib/storage/media-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves files of the local media store (`STORAGE_DRIVER=local`). Files that existed in
 * `public/media` when the server booted are answered by Next's static handler first; this route
 * answers everything written afterwards, which `next start` would otherwise report as 404.
 */
export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  return serveMediaFile(request, path);
}
