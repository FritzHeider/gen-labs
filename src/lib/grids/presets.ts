import { z } from "zod";
import { CustomPresetSlot, CustomPresetSlotSchema } from "@/lib/ai/prompts";
import { getCustomPresetById } from "@/lib/db/repositories/preset-repository";

/** A request-level failure that maps directly onto an HTTP status code. */
export class GridRequestError extends Error {
  public readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "GridRequestError";
    this.status = status;
  }
}

export const PresetSlotSchema = CustomPresetSlotSchema.extend({
  shot_type: z.string().trim().min(1, "shot_type must not be empty").max(200),
  lens_and_camera: z.string().trim().min(1, "lens_and_camera must not be empty").max(200),
  focal_length_mm: z.number().min(8).max(600).optional(),
  aperture: z.string().trim().min(1).max(20).optional(),
  camera_azimuth_deg: z.number().min(-180).max(180).optional(),
  camera_elevation_deg: z.number().min(-90).max(90).optional(),
  notes: z.string().max(1000).optional(),
});

/** Exactly 9 slot definitions covering frame_index 1..9 once each, returned in slot order. */
export const PresetSlotsSchema = z
  .array(PresetSlotSchema)
  .length(9, "A custom workflow preset must define exactly 9 slots")
  .superRefine((slots, ctx) => {
    const seen = new Set<number>();
    for (const slot of slots) {
      if (seen.has(slot.frame_index)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `frame_index ${slot.frame_index} is used more than once; slots must cover 1..9 exactly once`,
        });
      }
      seen.add(slot.frame_index);
    }
  })
  .transform((slots) => [...slots].sort((a, b) => a.frame_index - b.frame_index));

export const CreateCustomPresetSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(80),
  description: z.string().trim().max(500).default(""),
  slots: PresetSlotsSchema,
});

export const UpdateCustomPresetSchema = z
  .object({
    name: z.string().trim().min(1, "name must not be empty").max(80).optional(),
    description: z.string().trim().max(500).optional(),
    slots: PresetSlotsSchema.optional(),
  })
  .refine((data) => data.name !== undefined || data.description !== undefined || data.slots !== undefined, {
    message: "Provide at least one of name, description or slots",
  });

export interface CustomPresetDto {
  id: string;
  name: string;
  description: string;
  slots: CustomPresetSlot[];
  createdAt: string;
}

export function parseStoredPresetSlots(slotsJson: string): CustomPresetSlot[] {
  let raw: unknown;
  try {
    raw = JSON.parse(slotsJson);
  } catch {
    throw new Error("stored slots are not valid JSON");
  }
  const parsed = PresetSlotsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  return parsed.data;
}

export function toCustomPresetDto(record: {
  id: string;
  name: string;
  description: string;
  slotsJson: string;
  createdAt: Date;
}): CustomPresetDto {
  return {
    id: record.id,
    name: record.name,
    description: record.description,
    slots: parseStoredPresetSlots(record.slotsJson),
    createdAt: record.createdAt.toISOString(),
  };
}

/**
 * Loads the 9 slot definitions of a stored CustomWorkflowPreset.
 * Throws GridRequestError 404 when the preset does not exist and 422 when its stored slots are unusable.
 */
export async function resolveCustomPresetSlots(customPresetId: string): Promise<CustomPresetSlot[]> {
  const preset = await getCustomPresetById(customPresetId);
  if (!preset) {
    throw new GridRequestError(404, `Custom workflow preset "${customPresetId}" not found`);
  }
  try {
    return parseStoredPresetSlots(preset.slotsJson);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new GridRequestError(
      422,
      `Custom workflow preset "${preset.name}" (${customPresetId}) cannot be used: ${reason}`
    );
  }
}
