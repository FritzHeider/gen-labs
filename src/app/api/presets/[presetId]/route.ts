import { NextRequest, NextResponse } from "next/server";
import { UpdateCustomPresetSchema, toCustomPresetDto } from "@/lib/grids";
import {
  deleteCustomPreset,
  getCustomPresetById,
  updateCustomPreset,
} from "@/lib/db/repositories/preset-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteProps = { params: Promise<{ presetId: string }> };

function notFound(presetId: string) {
  return NextResponse.json(
    { error: `Custom workflow preset "${presetId}" not found` },
    { status: 404 }
  );
}

function serverError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET(_req: NextRequest | Request, props: RouteProps) {
  const { presetId } = await props.params;
  try {
    const record = await getCustomPresetById(presetId);
    if (!record) return notFound(presetId);
    try {
      return NextResponse.json({ success: true, data: toCustomPresetDto(record) });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      return NextResponse.json(
        { error: `Custom workflow preset "${presetId}" has unusable stored slots: ${reason}` },
        { status: 422 }
      );
    }
  } catch (error: unknown) {
    return serverError(error);
  }
}

export async function PATCH(req: NextRequest | Request, props: RouteProps) {
  const { presetId } = await props.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const validation = UpdateCustomPresetSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json(
      { error: "Validation failed", details: validation.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const existing = await getCustomPresetById(presetId);
    if (!existing) return notFound(presetId);

    const record = await updateCustomPreset(presetId, {
      name: validation.data.name,
      description: validation.data.description,
      slotsJson: validation.data.slots,
    });
    try {
      return NextResponse.json({ success: true, data: toCustomPresetDto(record) });
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      return NextResponse.json(
        {
          error: `Preset updated, but its stored slots are unusable (${reason}); send a full "slots" array to repair it`,
        },
        { status: 422 }
      );
    }
  } catch (error: unknown) {
    return serverError(error);
  }
}

export async function DELETE(_req: NextRequest | Request, props: RouteProps) {
  const { presetId } = await props.params;
  try {
    const existing = await getCustomPresetById(presetId);
    if (!existing) return notFound(presetId);
    await deleteCustomPreset(presetId);
    return NextResponse.json({ success: true, deletedId: presetId });
  } catch (error: unknown) {
    return serverError(error);
  }
}
