import { NextRequest, NextResponse } from "next/server";
import {
  STUDIO_SESSION_COOKIE,
  buildStudioSessionCookieOptions,
  signStudioSessionToken,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Issues the HttpOnly Studio session cookie that frame comment and approval writes require when
 * they carry no share token. The Studio UI calls this on demand through `studioFetch`; the client
 * review page never does. There are no user accounts, so this endpoint is the one place to put
 * behind network or proxy access control when the Studio must be closed to reviewers.
 */
export async function POST(req: NextRequest | Request) {
  const response = NextResponse.json({ success: true }, { status: 200 });
  response.cookies.set(STUDIO_SESSION_COOKIE, signStudioSessionToken(), buildStudioSessionCookieOptions(req));
  return response;
}
