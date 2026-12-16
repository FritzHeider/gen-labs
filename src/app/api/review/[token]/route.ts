import { NextRequest, NextResponse } from "next/server";
import { resolveShareLinkForReview, reviewErrorResponse } from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ token: string }> }
) {
  const { token } = await props.params;
  try {
    const payload = await resolveShareLinkForReview(token, req);
    return NextResponse.json({ success: true, data: payload }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Fetch client review");
  }
}
