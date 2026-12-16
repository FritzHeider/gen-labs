import crypto from "node:crypto";

const SCRYPT_PREFIX = "scrypt";
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const DEFAULT_TTL_SECONDS = 12 * 3600;

declare global {
  var __gridforgeShareTokenSecret: string | undefined;
}

function getShareTokenSecret(): string {
  const configured = process.env.SHARE_TOKEN_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (configured) return configured;
  if (!globalThis.__gridforgeShareTokenSecret) {
    globalThis.__gridforgeShareTokenSecret = crypto.randomBytes(32).toString("hex");
  }
  return globalThis.__gridforgeShareTokenSecret;
}

function hashDigestPrefix(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 16);
}

/**
 * Hashes a client-review share password using Node built-in scrypt with a random 16-byte salt.
 */
export function hashSharePassword(password: string): string {
  const saltHex = crypto.randomBytes(SALT_BYTES).toString("hex");
  const derived = crypto.scryptSync(password, saltHex, KEY_BYTES);
  return `${SCRYPT_PREFIX}$${saltHex}$${derived.toString("hex")}`;
}

/**
 * Verifies a plaintext password against a stored `scrypt$<salt>$<hash>` string in constant time.
 */
export function verifySharePassword(password: string, storedHash: string): boolean {
  if (!password || !storedHash) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== SCRYPT_PREFIX) return false;
  const [, saltHex, hashHex] = parts;
  if (
    saltHex.length !== SALT_BYTES * 2 ||
    hashHex.length !== KEY_BYTES * 2 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    !/^[0-9a-f]+$/i.test(hashHex)
  ) {
    return false;
  }

  try {
    const expected = Buffer.from(hashHex, "hex");
    const actual = crypto.scryptSync(password, saltHex, KEY_BYTES);
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

interface ReviewTokenPayload {
  sid: string;
  ph: string;
  exp: number;
}

/**
 * Issues a signed HMAC-SHA256 access token scoped to one ShareLink and bound to its passwordHash.
 */
export function signReviewAccessToken(
  shareLink: { id: string; passwordHash: string },
  ttlSeconds = DEFAULT_TTL_SECONDS
): string {
  const payload: ReviewTokenPayload = {
    sid: shareLink.id,
    ph: hashDigestPrefix(shareLink.passwordHash),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getShareTokenSecret())
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

/**
 * Validates a signed review access token against the target ShareLink's id, passwordHash digest, and expiry.
 */
export function verifyReviewAccessToken(
  tokenStr: string | null | undefined,
  shareLink: { id: string; passwordHash: string }
): boolean {
  if (!tokenStr || typeof tokenStr !== "string") return false;
  const dotIdx = tokenStr.indexOf(".");
  if (dotIdx <= 0 || dotIdx === tokenStr.length - 1) return false;

  const encodedPayload = tokenStr.slice(0, dotIdx);
  const providedSig = tokenStr.slice(dotIdx + 1);
  if (!encodedPayload || !providedSig) return false;

  const expectedSig = crypto
    .createHmac("sha256", getShareTokenSecret())
    .update(encodedPayload, "utf8")
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as Partial<ReviewTokenPayload>;
    if (parsed.sid !== shareLink.id) return false;
    if (parsed.ph !== hashDigestPrefix(shareLink.passwordHash)) return false;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) return false;
    return parsed.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function reviewCookieName(shareLinkId: string): string {
  return `gf_review_${shareLinkId}`;
}

export function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto) return forwardedProto === "https";
  return req.url.toLowerCase().startsWith("https://");
}

export function buildReviewCookieOptions(req: Request, ttlSeconds = DEFAULT_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: ttlSeconds,
    secure: process.env.NODE_ENV === "production" && isHttpsRequest(req),
  };
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = pair.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = pair.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

/**
 * Extracts a review access token from `x-review-token`, `Authorization: Bearer ...`, or the HttpOnly cookie.
 */
export function extractReviewAccessToken(req: Request, shareLinkId: string): string | null {
  const headerToken = req.headers.get("x-review-token")?.trim();
  if (headerToken) return headerToken;

  const authHeader = req.headers.get("authorization")?.trim();
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  return parseCookieValue(req.headers.get("cookie"), reviewCookieName(shareLinkId));
}

const STUDIO_SESSION_TTL_SECONDS = 30 * 24 * 3600;
const STUDIO_SESSION_KIND = "studio";

export const STUDIO_SESSION_COOKIE = "gf_studio_session";

interface StudioSessionPayload {
  k: string;
  ak: string;
  exp: number;
}

function getStudioAccessKey(): string {
  return process.env.STUDIO_ACCESS_KEY?.trim() ?? "";
}

/**
 * True when `STUDIO_ACCESS_KEY` is configured, i.e. when the Studio session is only issued to a
 * caller that presents the key. This is what keeps a reviewer on a share link out of the Studio
 * writes: the review page is served from the same origin as the Studio and the app has no accounts,
 * so without a key anyone who can reach the server can obtain the Studio session.
 */
export function isStudioAccessKeyRequired(): boolean {
  return getStudioAccessKey().length > 0;
}

/**
 * Compares a presented Studio access key with `STUDIO_ACCESS_KEY` in constant time.
 * Always false when no key is configured.
 */
export function verifyStudioAccessKey(candidate: unknown): boolean {
  const configured = getStudioAccessKey();
  if (!configured || typeof candidate !== "string" || !candidate) return false;
  const expected = crypto.createHash("sha256").update(configured, "utf8").digest();
  const actual = crypto.createHash("sha256").update(candidate.trim(), "utf8").digest();
  return crypto.timingSafeEqual(expected, actual);
}

/**
 * Digest that ties a Studio session to the access key in force when it was issued, so a session
 * minted before a key was configured (or under a previous key) stops being accepted.
 */
function studioAccessKeyBinding(): string {
  const configured = getStudioAccessKey();
  return configured ? hashDigestPrefix(configured) : "";
}

function signStudioSessionPayload(encodedPayload: string): string {
  return crypto
    .createHmac("sha256", getShareTokenSecret())
    .update(`${STUDIO_SESSION_KIND}:${encodedPayload}`, "utf8")
    .digest("base64url");
}

/**
 * Issues the signed Studio session token that `POST /api/studio/session` stores in an HttpOnly cookie.
 * It marks a browser that loaded the Studio app; review pages never receive one. The app has no user
 * accounts: with `STUDIO_ACCESS_KEY` set the endpoint only issues it to a caller presenting that key,
 * and without it anyone who can reach the endpoint can obtain it.
 */
export function signStudioSessionToken(ttlSeconds = STUDIO_SESSION_TTL_SECONDS): string {
  const payload: StudioSessionPayload = {
    k: STUDIO_SESSION_KIND,
    ak: studioAccessKeyBinding(),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encodedPayload}.${signStudioSessionPayload(encodedPayload)}`;
}

/**
 * Validates a Studio session token's signature, kind, access-key binding, and expiry.
 */
export function verifyStudioSessionToken(tokenStr: string | null | undefined): boolean {
  if (!tokenStr || typeof tokenStr !== "string") return false;
  const dotIdx = tokenStr.indexOf(".");
  if (dotIdx <= 0 || dotIdx === tokenStr.length - 1) return false;

  const encodedPayload = tokenStr.slice(0, dotIdx);
  const providedBuf = Buffer.from(tokenStr.slice(dotIdx + 1), "utf8");
  const expectedBuf = Buffer.from(signStudioSessionPayload(encodedPayload), "utf8");
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as Partial<StudioSessionPayload>;
    if (parsed.k !== STUDIO_SESSION_KIND) return false;
    if (parsed.ak !== studioAccessKeyBinding()) return false;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) return false;
    return parsed.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

export function buildStudioSessionCookieOptions(req: Request) {
  return buildReviewCookieOptions(req, STUDIO_SESSION_TTL_SECONDS);
}

/**
 * True when the request carries a valid Studio session cookie.
 */
export function hasStudioSession(req: Request): boolean {
  return verifyStudioSessionToken(parseCookieValue(req.headers.get("cookie"), STUDIO_SESSION_COOKIE));
}
