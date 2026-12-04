import { NextRequest, NextResponse } from "next/server";
import { UpdateAssetSchema } from "@/lib/assets/types";
import { deleteAsset, getAsset, updateAsset } from "@/lib/assets/asset-service";
import { assetErrorResponse, readJsonBody } from "@/lib/assets/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ assetId: string }> };

export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { assetId } = await props.params;
  try {
    return NextResponse.json({ success: true, data: await getAsset(assetId) });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}

export async function PATCH(req: NextRequest | Request, props: RouteProps) {
  const { assetId } = await props.params;

  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  const validation = UpdateAssetSchema.safeParse(parsed.body);
  if (!validation.success) {
    const flat = validation.error.flatten();
    return NextResponse.json(
      {
        error: "Validation failed",
        details: { ...flat.fieldErrors, ...(flat.formErrors.length > 0 ? { body: flat.formErrors } : {}) },
      },
      { status: 400 }
    );
  }

  try {
    return NextResponse.json({ success: true, data: await updateAsset(assetId, validation.data) });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}

export async function DELETE(_req: NextRequest | Request, props: RouteProps) {
  const { assetId } = await props.params;
  try {
    await deleteAsset(assetId);
    return NextResponse.json({ success: true, deletedId: assetId });
  } catch (error: unknown) {
    return assetErrorResponse(error);
  }
}
