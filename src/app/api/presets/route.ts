import { NextRequest, NextResponse } from "next/server";
import { CreateCustomPresetSchema, toCustomPresetDto, CustomPresetDto } from "@/lib/grids";
import { createCustomPreset, listCustomPresets } from "@/lib/db/repositories/preset-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const records = await listCustomPresets();
    const presets: CustomPresetDto[] = [];
    const unusable: Array<{ id: string; name: string; reason: string }> = [];
    for (const record of records) {
      try {
        presets.push(toCustomPresetDto(record));
      } catch (error: unknown) {
        unusable.push({
          id: record.id,
          name: record.name,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return NextResponse.json({ success: true, data: presets, unusable });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest | Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const validation = CreateCustomPresetSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json(
      { error: "Validation failed", details: validation.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const record = await createCustomPreset({
      name: validation.data.name,
      description: validation.data.description,
      slotsJson: validation.data.slots,
    });
    return NextResponse.json({ success: true, data: toCustomPresetDto(record) }, { status: 201 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
