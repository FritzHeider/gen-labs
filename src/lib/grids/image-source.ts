import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";

/** Hard cap for any image or LUT payload pulled into the server process. */
export const MAX_REMOTE_ASSET_BYTES = 25 * 1024 * 1024;

export type HostResolver = (hostname: string) => Promise<string[]>;

export interface AssetLoadOptions {
  fetchFn?: typeof fetch;
  mediaStore?: MediaStore;
  /** Resolves a hostname to its IP addresses. Defaults to the system DNS resolver. */
  resolveHost?: HostResolver;
  maxBytes?: number;
}

export class UnsafeAssetUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeAssetUrlError";
  }
}

const defaultResolveHost: HostResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true });
  return records.map((record) => record.address);
};

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "::" || normalized === "::1") return true;

  // IPv4-mapped / IPv4-compatible addresses carry an embedded IPv4 address
  const dotted = normalized.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateIpv4(dotted[1]);
  const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    return isPrivateIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }

  const firstGroup = parseInt(normalized.split(":")[0] || "0", 16);
  return (
    (firstGroup & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (firstGroup & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (firstGroup & 0xff00) === 0xff00 || // ff00::/8 multicast
    normalized.startsWith("64:ff9b:") || // NAT64
    normalized.startsWith("2001:db8:") // documentation range
  );
}

export function isPrivateAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "");
  const version = isIP(bare);
  if (version === 4) return isPrivateIpv4(bare);
  if (version === 6) return isPrivateIpv6(bare);
  return true;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

/**
 * Static (no network) check of a caller-supplied asset URL. Accepts only inline `data:` payloads,
 * keys inside our own media store (`/media/...`), and public `https:` URLs.
 * Returns an error message, or null when the URL is acceptable.
 */
export function describeUnsafeAssetUrl(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (url.length === 0) return "URL is empty";

  if (url.startsWith("data:")) {
    return /^data:[a-z0-9.+-]+\/[a-z0-9.+-]+(;[a-z0-9=.+-]+)*;base64,/i.test(url)
      ? null
      : "data: URLs must be base64-encoded (data:<mime>;base64,<payload>)";
  }

  if (url.startsWith("/media/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(url);
    } catch {
      return "media path is not valid percent-encoding";
    }
    return decoded.includes("..") ? "media paths must not contain '..'" : null;
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "URL must be a data: URL, a /media/ path, or an absolute https: URL";
  }

  if (parsed.protocol !== "https:") {
    return `unsupported URL scheme "${parsed.protocol}" (only https:, data: and /media/ paths are allowed)`;
  }
  if (parsed.username || parsed.password) {
    return "URLs with embedded credentials are not allowed";
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "localhost" || BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return `host "${hostname}" is not a public host`;
  }
  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (isIP(bareHost) !== 0 && isPrivateAddress(bareHost)) {
    return `host "${hostname}" is a private, loopback or link-local address`;
  }
  return null;
}

async function readBodyWithLimit(response: Response, maxBytes: number, label: string): Promise<Buffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label} is too large (${declared} bytes, limit ${maxBytes})`);
  }

  if (!response.body) {
    const whole = Buffer.from(await response.arrayBuffer());
    if (whole.byteLength > maxBytes) {
      throw new Error(`${label} is too large (${whole.byteLength} bytes, limit ${maxBytes})`);
    }
    return whole;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`${label} is too large (more than ${maxBytes} bytes)`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * Loads the raw bytes behind an asset URL (`data:`, `/media/...`, or public `https:`).
 * Throws a descriptive error when the URL is not allowed or the asset cannot be loaded;
 * it never substitutes stand-in content.
 */
export async function loadAssetBytes(rawUrl: string, options?: AssetLoadOptions): Promise<Buffer> {
  const url = rawUrl.trim();
  const maxBytes = options?.maxBytes ?? MAX_REMOTE_ASSET_BYTES;
  const label = url.startsWith("data:") ? "inline data: asset" : `asset "${url.slice(0, 200)}"`;

  const unsafeReason = describeUnsafeAssetUrl(url);
  if (unsafeReason) {
    throw new UnsafeAssetUrlError(`Refusing to load ${label}: ${unsafeReason}`);
  }

  if (url.startsWith("data:")) {
    const payload = url.slice(url.indexOf(",") + 1);
    const bytes = Buffer.from(payload, "base64");
    if (bytes.byteLength === 0) {
      throw new Error(`Cannot load ${label}: base64 payload is empty`);
    }
    if (bytes.byteLength > maxBytes) {
      throw new Error(`${label} is too large (${bytes.byteLength} bytes, limit ${maxBytes})`);
    }
    return bytes;
  }

  if (url.startsWith("/media/")) {
    const mediaStore = options?.mediaStore ?? getMediaStore();
    const key = decodeURIComponent(url.replace(/^\/media\//, "").split(/[?#]/)[0]);
    const bytes = await mediaStore.get(key);
    if (bytes.byteLength > maxBytes) {
      throw new Error(`${label} is too large (${bytes.byteLength} bytes, limit ${maxBytes})`);
    }
    return bytes;
  }

  const parsed = new URL(url);
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) === 0) {
    const resolveHost = options?.resolveHost ?? defaultResolveHost;
    let addresses: string[];
    try {
      addresses = await resolveHost(hostname);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Cannot load ${label}: host "${hostname}" could not be resolved (${reason})`);
    }
    if (addresses.length === 0) {
      throw new Error(`Cannot load ${label}: host "${hostname}" has no addresses`);
    }
    const privateAddress = addresses.find((address) => isPrivateAddress(address));
    if (privateAddress) {
      throw new UnsafeAssetUrlError(
        `Refusing to load ${label}: host "${hostname}" resolves to non-public address ${privateAddress}`
      );
    }
  }

  const fetchFn = options?.fetchFn ?? fetch;
  let response: Response;
  try {
    // Redirects are refused so a public host cannot bounce the request to an internal one.
    response = await fetchFn(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot load ${label}: request failed (${reason})`);
  }
  if (!response.ok) {
    throw new Error(`Cannot load ${label}: server responded with HTTP ${response.status}`);
  }

  const bytes = await readBodyWithLimit(response, maxBytes, label);
  if (bytes.byteLength === 0) {
    throw new Error(`Cannot load ${label}: response body is empty`);
  }
  return bytes;
}
