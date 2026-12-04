import { NextRequest, NextResponse } from "next/server";
import { removeAssetBackground } from "@/lib/assets/asset-service";
import { assetErrorResponse } from "@/lib/assets/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ assetId: string }> };

export async function POST(_req: NextRequest | Request, props: RouteProps) {
  const { assetId } = await props.params;
  try {
    const { asset, cutout } = await removeAssetBackground(assetId);
    return NextResponse.json({ success: true, data: asset, cutout });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}
