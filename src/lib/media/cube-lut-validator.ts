/**
 * Pure client- and server-safe Adobe `.cube` 3D LUT parser, validator, and URL checker.
 * Contains zero Node-only or `sharp` imports so `"use client"` components can validate `.cube`
 * files and URLs before submitting them to generation endpoints.
 */

export const MAX_CUBE_LUT_BYTES = 5 * 1024 * 1024;

export interface BuiltInLutOption {
  id: string;
  label: string;
}

export const BUILT_IN_LUT_OPTIONS: readonly BuiltInLutOption[] = [
  { id: "Natural", label: "Natural Rec.709" },
  { id: "cinematic_teal_orange", label: "Cinematic Teal & Orange" },
  { id: "bleach_bypass", label: "Bleach Bypass (High Contrast)" },
  { id: "warm_vintage", label: "Warm Vintage (Kodak 250D)" },
  { id: "noir_monochrome", label: "Noir Monochrome (B&W)" },
];

export interface ParsedCubeLutSummary {
  title?: string;
  size: number;
  entryCount: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

function parseTriplet(parts: string[], label: string): [number, number, number] {
  if (parts.length !== 3) {
    throw new Error(`${label} must have exactly 3 numeric values`);
  }
  const values = parts.map((part) => Number(part));
  if (values.some((n) => !Number.isFinite(n))) {
    throw new Error(`${label} contains non-numeric values`);
  }
  return [values[0], values[1], values[2]];
}

/**
 * Validates Adobe `.cube` 3D LUT text content and returns its parsed metadata summary.
 * Throws a descriptive Error if `LUT_3D_SIZE` is missing/invalid, data rows are malformed,
 * or fewer than `size^3` RGB triplets are present.
 */
export function validateCubeLutContent(content: string): ParsedCubeLutSummary {
  if (typeof content !== "string" || content.trim().length === 0) {
    throw new Error(".cube file is empty");
  }

  const lines = content.split(/\r?\n/);
  let title: string | undefined;
  let size = 0;
  let domainMin: [number, number, number] = [0.0, 0.0, 0.0];
  let domainMax: [number, number, number] = [1.0, 1.0, 1.0];
  let entryCount = 0;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx].trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    if (/^TITLE\b/i.test(line)) {
      const match = line.match(/^TITLE\s+"?([^"]+)"?/i);
      if (match && match[1].trim().length > 0) {
        title = match[1].trim();
      }
      continue;
    }

    if (/^LUT_1D_SIZE\b/i.test(line)) {
      throw new Error("1D LUTs (LUT_1D_SIZE) are not supported; upload a 3D .cube LUT with LUT_3D_SIZE");
    }

    if (/^LUT_3D_SIZE\b/i.test(line)) {
      if (size !== 0) {
        throw new Error("Duplicate LUT_3D_SIZE header in .cube file");
      }
      const parts = line.split(/\s+/);
      if (parts.length !== 2 || !/^-?\d+$/.test(parts[1])) {
        throw new Error(`Invalid LUT_3D_SIZE: ${parts[1] ?? "(missing)"}`);
      }
      const parsedSize = Number(parts[1]);
      if (!Number.isInteger(parsedSize) || parsedSize < 2 || parsedSize > 128) {
        throw new Error(`Invalid LUT_3D_SIZE "${parts[1]}": must be an integer between 2 and 128`);
      }
      size = parsedSize;
      continue;
    }

    if (/^DOMAIN_MIN\b/i.test(line)) {
      domainMin = parseTriplet(line.split(/\s+/).slice(1), "DOMAIN_MIN");
      continue;
    }

    if (/^DOMAIN_MAX\b/i.test(line)) {
      domainMax = parseTriplet(line.split(/\s+/).slice(1), "DOMAIN_MAX");
      continue;
    }

    if (/^LUT_3D_INPUT_RANGE\b/i.test(line)) {
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length !== 3) {
      throw new Error(`Malformed .cube line ${idx + 1}: expected 3 RGB floats, found "${line.slice(0, 60)}"`);
    }
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw new Error(`Malformed RGB triplet on line ${idx + 1}: "${line.slice(0, 60)}"`);
    }
    entryCount += 1;
  }

  if (size === 0) {
    throw new Error("LUT_3D_SIZE not found in .cube file");
  }

  for (let c = 0; c < 3; c++) {
    if (domainMax[c] <= domainMin[c]) {
      throw new Error("DOMAIN_MAX values must be greater than DOMAIN_MIN values");
    }
  }

  const expectedEntries = size * size * size;
  if (entryCount < expectedEntries) {
    throw new Error(
      `Incomplete .cube data: expected ${expectedEntries} RGB entries for size ${size}^3, found ${entryCount}`
    );
  }

  return {
    title,
    size,
    entryCount,
    domainMin,
    domainMax,
  };
}

/**
 * Encodes `.cube` text into a `data:text/plain;base64,...` URI using Web APIs (`TextEncoder` + `btoa`)
 * without touching `Buffer`, enforcing the 5 MB upload cap.
 */
export function encodeCubeFileToDataUrl(content: string): string {
  const bytes = new TextEncoder().encode(content);
  if (bytes.byteLength === 0) {
    throw new Error(".cube file is empty");
  }
  if (bytes.byteLength > MAX_CUBE_LUT_BYTES) {
    throw new Error(
      `.cube file is too large (${(bytes.byteLength / (1024 * 1024)).toFixed(2)} MB); limit is 5 MB`
    );
  }

  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return `data:text/plain;base64,${btoa(binary)}`;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

function isPrivateIpv4Literal(host: string): boolean {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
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

function isPrivateIpv6Literal(host: string): boolean {
  if (!host.includes(":")) return false;
  const normalized = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "::" || normalized === "::1") return true;
  const dotted = normalized.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted && isPrivateIpv4Literal(dotted[1])) return true;
  const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const high = parseInt(mappedHex[1], 16);
    const low = parseInt(mappedHex[2], 16);
    return isPrivateIpv4Literal(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  const firstGroup = parseInt(normalized.split(":")[0] || "0", 16);
  if (Number.isNaN(firstGroup)) return true;
  return (
    (firstGroup & 0xfe00) === 0xfc00 ||
    (firstGroup & 0xffc0) === 0xfe80 ||
    (firstGroup & 0xff00) === 0xff00 ||
    normalized.startsWith("64:ff9b:") ||
    normalized.startsWith("2001:db8:")
  );
}

/**
 * Client-side validation for `customLutUrl`, mirroring `describeUnsafeAssetUrl`.
 * Returns `null` when empty or safe, otherwise a human-readable error message.
 */
export function validateCustomLutUrl(rawUrl: string): string | null {
  const url = rawUrl.trim();
  if (url.length === 0) return null;

  if (url.startsWith("data:")) {
    return /^data:(text|application)\/[a-z0-9.+-]+(;[a-z0-9=.+-]+)*;base64,[A-Za-z0-9+/=]+$/i.test(url)
      ? null
      : "data: LUT URLs must be base64-encoded text or application payloads";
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
    return "Custom LUT URL must be a /media/ path, data: base64 URI, or public https: URL";
  }

  if (parsed.protocol !== "https:") {
    return `Unsupported URL scheme "${parsed.protocol}" (only https:, /media/ paths, or uploaded .cube files are allowed)`;
  }
  if (parsed.username || parsed.password) {
    return "URLs with embedded credentials are not allowed";
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname === "localhost" || BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return `Host "${hostname}" is not a public host`;
  }

  const bareHost = hostname.replace(/^\[|\]$/g, "");
  if (isPrivateIpv4Literal(bareHost) || isPrivateIpv6Literal(bareHost)) {
    return `Host "${hostname}" is a private, loopback, or link-local address`;
  }

  return null;
}
