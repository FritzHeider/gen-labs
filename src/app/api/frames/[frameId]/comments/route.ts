import { NextRequest, NextResponse } from "next/server";
import { GridRequestError } from "@/lib/grids/presets";
import {
  createCommentForFrame,
  listCommentsForFrame,
  parseJsonBody,
  reviewErrorResponse,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseResolvedFilter(req: NextRequest | Request): boolean | undefined {
  const url = new URL(req.url);
  const raw = url.searchParams.get("resolved");
  if (raw === null) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new GridRequestError(400, 'Query parameter "resolved" must be "true" or "false"');
}

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ frameId: string }> }
) {
  const { frameId } = await props.params;
  try {
    const resolvedFilter = parseResolvedFilter(req);
    const comments = await listCommentsForFrame(frameId, resolvedFilter);
    return NextResponse.json({ success: true, data: comments }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "List frame comments");
  }
}

export async function POST(
  req: NextRequest | Request,
  props: { params: Promise<{ frameId: string }> }
) {
  const { frameId } = await props.params;
  try {
    const body = await parseJsonBody(req, false);
    const comment = await createCommentForFrame(frameId, body, req);
    return NextResponse.json({ success: true, data: comment }, { status: 201 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Create frame comment");
  }
}
