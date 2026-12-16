import { NextRequest, NextResponse } from "next/server";
import {
  createGridShareLink,
  listGridShareLinks,
  parseJsonBody,
  reviewErrorResponse,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> }
) {
  const { gridId } = await props.params;
  try {
    const links = await listGridShareLinks(gridId, req);
    return NextResponse.json({ success: true, data: links }, { status: 200 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "List grid share links");
  }
}

export async function POST(
  req: NextRequest | Request,
  props: { params: Promise<{ gridId: string }> }
) {
  const { gridId } = await props.params;
  try {
    const body = await parseJsonBody(req, true);
    const link = await createGridShareLink(gridId, body, req);
    return NextResponse.json({ success: true, data: link }, { status: 201 });
  } catch (error: unknown) {
    return reviewErrorResponse(error, "Create grid share link");
  }
}
