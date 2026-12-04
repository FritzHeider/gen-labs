import sharp from "sharp";
import { generateContactSheet } from "@/lib/media/image-processor";

export interface ContactSheetFrame {
  shotType: string;
  focalLengthMm: number;
  aperture: string;
  cameraAzimuthDeg: number;
  cameraElevationDeg: number;
}

export interface StitchGridContactSheetInput {
  grid: { id: string; aspectRatio: string };
  project: { studioBrand?: string | null; title?: string | null } | null;
  /** The frames in slot order: entry 0 is drawn in slot 1, entry 8 in slot 9. */
  framesInSlotOrder: ContactSheetFrame[];
  /** One encoded tile image per frame, in the same order. */
  tileBuffers: Buffer[];
}

export interface StitchedContactSheet {
  buffer: Buffer;
  width: number;
  height: number;
}

/**
 * Stitches the 3×3 master contact sheet of a grid (WebP, slate header, one badge per slot).
 * The badge number is the position in `framesInSlotOrder`, so a reordered grid gets badges that
 * match where each picture now sits.
 */
export async function stitchGridContactSheet(
  input: StitchGridContactSheetInput
): Promise<StitchedContactSheet> {
  const { grid, project, framesInSlotOrder, tileBuffers } = input;
  if (framesInSlotOrder.length !== 9 || tileBuffers.length !== 9) {
    throw new Error(
      `A contact sheet needs exactly 9 frames and 9 tiles (got ${framesInSlotOrder.length} and ${tileBuffers.length})`
    );
  }

  const buffer = await generateContactSheet(tileBuffers, {
    columns: 3,
    rows: 3,
    format: "webp",
    header: {
      studioBrand: project?.studioBrand || "GRIDFORGE STUDIO V2",
      projectTitle: project?.title || "Master Visual Grid",
      aspectRatio: grid.aspectRatio,
      gridId: grid.id,
    },
    tileAnnotations: framesInSlotOrder.map((frame, idx) => ({
      slot: idx + 1,
      label: `Slot ${idx + 1}`,
      shotType: frame.shotType,
      focalLength: `${frame.focalLengthMm}mm`,
      aperture: frame.aperture,
      cameraAngle: `${frame.cameraAzimuthDeg}° / ${frame.cameraElevationDeg}°`,
    })),
  });

  const meta = await sharp(buffer).metadata();
  if (!meta.width || !meta.height) {
    throw new Error("Stitched contact sheet has no readable dimensions");
  }
  return { buffer, width: meta.width, height: meta.height };
}
