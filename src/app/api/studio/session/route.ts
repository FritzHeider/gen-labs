import { NextRequest, NextResponse } from "next/server";
import {
  STUDIO_SESSION_COOKIE,
  buildStudioSessionCookieOptions,
  hasStudioSession,
  isStudioAccessKeyRequired,
  signStudioSessionToken,
  verifyStudioAccessKey,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readAccessKey(req: Request): Promise<unknown> {
  const body = (await req.json().catch(() => null)) as { accessKey?: unknown } | null;
  return body && typeof body === "object" ? body.accessKey : undefined;
}

/**
 * Issues the HttpOnly Studio session cookie that share-link management and frame comment and
 * approval writes without a share token require. The Studio UI calls this on demand through
 * `studioFetch`; the client review page never does.
 *
 * There are no user accounts. When `STUDIO_ACCESS_KEY` is set, the cookie is only issued to a
 * caller that sends that key as `accessKey`, which is what stops a reviewer on a share link from
 * obtaining it. When it is not set, any caller that can reach this endpoint receives the cookie.
 */
/**
 * Reports whether this browser already holds a valid Studio session and whether obtaining one
 * needs the access key. The Studio page reads this on load so it can obtain the session up front
 * instead of having its first Studio write refused.
 */
export async function GET(req: NextRequest | Request) {
  return NextResponse.json(
    { active: hasStudioSession(req), requiresStudioAccessKey: isStudioAccessKeyRequired() },
    { status: 200 }
  );
}

export async function POST(req: NextRequest | Request) {
  if (isStudioAccessKeyRequired() && !verifyStudioAccessKey(await readAccessKey(req))) {
    return NextResponse.json(
      { error: "A valid Studio access key is required", requiresStudioAccessKey: true },
      { status: 401 }
    );
  }
  const response = NextResponse.json({ success: true }, { status: 200 });
  response.cookies.set(STUDIO_SESSION_COOKIE, signStudioSessionToken(), buildStudioSessionCookieOptions(req));
  return response;
}
