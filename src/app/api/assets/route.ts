import { NextRequest, NextResponse } from "next/server";
import { ASSET_CATEGORIES, CreateAssetSchema, isAssetCategory } from "@/lib/assets/types";
import { createAsset, listAssets } from "@/lib/assets/asset-service";
import { assetErrorResponse, readJsonBody } from "@/lib/assets/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest | Request) {
  const category = new URL(req.url).searchParams.get("category");
  if (category !== null && !isAssetCategory(category)) {
    return NextResponse.json(
      { error: `Unknown category "${category}"; expected one of ${ASSET_CATEGORIES.join(", ")}` },
      { status: 400 }
    );
  }
  try {
    const assets = await listAssets(category ?? undefined);
    return NextResponse.json({ success: true, data: assets });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}

export async function POST(req: NextRequest | Request) {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const validation = CreateAssetSchema.safeParse(parsed.body);
  if (!validation.success) {
    return NextResponse.json(
      { error: "Validation failed", details: validation.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  try {
    const { asset, cutout } = await createAsset(validation.data);
    return NextResponse.json({ success: true, data: asset, cutout }, { status: 201 });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}
