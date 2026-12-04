import { createHash } from "node:crypto";
import { getContentType, getMediaStore, isMediaNotFoundError, MediaStore } from "@/lib/storage/media-store";

export interface ServeMediaOptions {
  mediaStore?: MediaStore;
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Turns the path segments of a `/media/...` request into a storage key, or null when the path must
 * not be served. Segments arrive decoded once by the router, so a remaining `%` means the client
 * encoded twice (`%252e%252e`): it is refused instead of being decoded again.
 */
export function parseMediaKey(segments: readonly string[]): string | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  for (const segment of segments) {
    if (typeof segment !== "string" || segment.length === 0) return null;
    if (segment.startsWith(".")) return null; // ".", "..", dotfiles such as ".env"
    if (segment.includes("..")) return null;
    if (segment.includes("/") || segment.includes("\\") || segment.includes("%")) return null;
    if (hasControlCharacter(segment)) return null;
  }
  return segments.join("/");
}

type ByteRange = { start: number; end: number };

/**
 * Parses a single `bytes=` range against a body of `size` bytes.
 * Returns "ignore" when the header should not change the answer (absent, other unit, multi-range),
 * "unsatisfiable" for a malformed or out-of-bounds range, or the inclusive byte range.
 */
export function parseByteRange(header: string | null, size: number): ByteRange | "ignore" | "unsatisfiable" {
  if (!header) return "ignore";
  const trimmed = header.trim();
  if (!/^bytes=/i.test(trimmed)) return "ignore";
  const spec = trimmed.slice(6).trim();
  if (spec.includes(",")) return "ignore";
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return "unsatisfiable";
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return "unsatisfiable";

  if (rawStart === "") {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start >= size) return "unsatisfiable";
  if (rawEnd === "") return { start, end: size - 1 };
  const end = Number(rawEnd);
  if (!Number.isSafeInteger(end) || end < start) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}

function jsonError(status: number, message: string, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((candidate) => candidate.trim().replace(/^W\//, ""))
    .some((candidate) => candidate === "*" || candidate === etag);
}

/**
 * Serves one file of the local media store over HTTP. `next start` only serves the `public/` files
 * it listed at boot, so tiles, composites and asset images written afterwards need this handler.
 * The whole file is read into memory (the store interface returns a Buffer).
 */
export async function serveMediaFile(
  request: Request,
  segments: readonly string[],
  options?: ServeMediaOptions
): Promise<Response> {
  if (!options?.mediaStore && process.env.STORAGE_DRIVER === "s3") {
    return jsonError(404, "Media file not found");
  }

  const key = parseMediaKey(segments);
  if (key === null) {
    return jsonError(400, "Invalid media path");
  }

  const mediaStore = options?.mediaStore ?? getMediaStore("local");

  let bytes: Buffer;
  try {
    bytes = await mediaStore.get(key);
  } catch (err: unknown) {
    if (isMediaNotFoundError(err)) {
      return jsonError(404, "Media file not found");
    }
    console.error(`[media] failed to read "${key}":`, err);
    return jsonError(500, "Media file could not be read");
  }

  const contentType = getContentType(key);
  const etag = `"${createHash("sha1").update(bytes).digest("hex")}"`;
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    ETag: etag,
    // Keys such as assets/{id}/reference.webp are overwritten in place: always revalidate.
    "Cache-Control": "no-cache",
  };
  if (contentType === "image/svg+xml") {
    headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  }
  if (contentType === "application/octet-stream") {
    headers["Content-Disposition"] = "attachment";
  }

  if (etagMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
  }

  const size = bytes.byteLength;
  const range = parseByteRange(request.headers.get("range"), size);
  if (range === "unsatisfiable") {
    return jsonError(416, "Requested range not satisfiable", {
      "Content-Range": `bytes */${size}`,
      "Accept-Ranges": "bytes",
    });
  }

  if (range === "ignore") {
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: { ...headers, "Content-Length": String(size) },
    });
  }

  const slice = bytes.subarray(range.start, range.end + 1);
  return new Response(new Uint8Array(slice), {
    status: 206,
    headers: {
      ...headers,
      "Content-Length": String(slice.byteLength),
      "Content-Range": `bytes ${range.start}-${range.end}/${size}`,
    },
  });
}
