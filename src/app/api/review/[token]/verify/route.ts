import { NextRequest, NextResponse } from "next/server";
import {
  buildReviewCookieOptions,
  parseJsonBody,
  reviewCookieName,
  reviewErrorResponse,
  verifyShareLinkPassword,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest | Request,
  props: { params: Promise<{ token: string }> }
) {
  const { token } = await props.params;
  try {
    const body = await parseJsonBody(req, false);
    const result = await verifyShareLinkPassword(token, body);
    const response = NextResponse.json(
      {
        success: true,
        reviewAccessToken: result.accessToken,
        data: result.payload,
      },
      { status: 200 }
    );
    if (result.accessToken) {
      response.cookies.set(
        reviewCookieName(result.shareLinkId),
        result.accessToken,
        buildReviewCookieOptions(req)
      );
    }
    return response;
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Verify client review password");
  }
}
