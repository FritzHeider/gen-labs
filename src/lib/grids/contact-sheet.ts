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
  format?: "webp" | "png" | "jpeg";
  quality?: number;
  studioBrand?: string;
  projectTitle?: string;
  director?: string;
  studioLogoBuffer?: Buffer;
  date?: string;
}

export interface StitchedContactSheet {
  buffer: Buffer;
  width: number;
  height: number;
}

async function renderContactSheetFromInput(input: StitchGridContactSheetInput): Promise<StitchedContactSheet> {
  const {
    grid,
    project,
    framesInSlotOrder,
    tileBuffers,
    format = "webp",
    quality,
    studioBrand,
    projectTitle,
    director,
    studioLogoBuffer,
    date,
  } = input;

  const buffer = await generateContactSheet(tileBuffers, {
    columns: 3,
    rows: Math.max(1, Math.ceil(tileBuffers.length / 3)),
    format,
    quality,
    header: {
      studioBrand: studioBrand || project?.studioBrand || "GRIDFORGE STUDIO V2",
      projectTitle: projectTitle || project?.title || "Master Visual Grid",
      director: director || undefined,
      aspectRatio: grid.aspectRatio,
      gridId: grid.id,
      date: date || undefined,
      studioLogo: studioLogoBuffer,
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

/**
 * Stitches the 3×3 master contact sheet of a grid (WebP by default, slate header, one badge per slot).
 * The badge number is the position in `framesInSlotOrder`, so a reordered grid gets badges that
 * match where each picture now sits.
 */
export async function stitchGridContactSheet(
  input: StitchGridContactSheetInput
): Promise<StitchedContactSheet> {
  if (input.framesInSlotOrder.length !== 9 || input.tileBuffers.length !== 9) {
    throw new Error(
      `A contact sheet needs exactly 9 frames and 9 tiles (got ${input.framesInSlotOrder.length} and ${input.tileBuffers.length})`
    );
  }
  return renderContactSheetFromInput(input);
}

/**
 * Renders a branded contact sheet for any completed grid (1 to 9 tiles) in the requested format.
 */
export async function renderBrandedContactSheet(
  input: StitchGridContactSheetInput
): Promise<StitchedContactSheet> {
  if (input.framesInSlotOrder.length === 0 || input.framesInSlotOrder.length !== input.tileBuffers.length) {
    throw new Error(
      `Branded contact sheet requires matching non-empty frames and tiles (got ${input.framesInSlotOrder.length} and ${input.tileBuffers.length})`
    );
  }
  return renderContactSheetFromInput(input);
}
