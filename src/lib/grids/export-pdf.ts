import sharp from "sharp";
import { PDFDocument, PDFFont, PageSizes, StandardFonts, rgb } from "pdf-lib";
import { z } from "zod";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import { MediaStore, getMediaStore } from "@/lib/storage/media-store";
import { renderBrandedContactSheet } from "./contact-sheet";
import { gridStreamManager } from "./grid-events";
import { HostResolver, UnsafeAssetUrlError, loadAssetBytes } from "./image-source";
import { GridRequestError } from "./presets";
import { assetUrlField } from "./types";

const RASTER_IMAGE_FORMATS = new Set(["jpeg", "png", "webp", "gif", "avif", "tiff", "heif"]);

const BrandingFields = {
  studioBrand: z.string().trim().min(1, "studioBrand must not be empty").max(80).optional(),
  studioLogoUrl: assetUrlField("studioLogoUrl"),
  directorName: z.string().trim().min(1, "directorName must not be empty").max(80).optional(),
  projectTitle: z.string().trim().min(1, "projectTitle must not be empty").max(120).optional(),
};

export const PdfExportRequestSchema = z
  .object({
    ...BrandingFields,
    paperSize: z.enum(["LETTER", "A4"]).default("LETTER"),
    includePrompts: z.boolean().default(true),
    includeContactSheet: z.boolean().default(true),
    includeComments: z.boolean().default(true),
  })
  .strict();

export type PdfExportInput = z.input<typeof PdfExportRequestSchema>;
export type PdfExportRequest = z.output<typeof PdfExportRequestSchema>;

export const ContactSheetExportRequestSchema = z
  .object({
    ...BrandingFields,
    format: z.enum(["png", "webp", "jpeg"]).default("png"),
  })
  .strict();

export type ContactSheetExportInput = z.input<typeof ContactSheetExportRequestSchema>;
export type ContactSheetExportRequest = z.output<typeof ContactSheetExportRequestSchema>;

export interface ExportAssetDependencies {
  mediaStore?: MediaStore;
  fetchFn?: typeof fetch;
  resolveHost?: HostResolver;
}

export interface GridPdfResult {
  bytes: Uint8Array;
  fileName: string;
  pageCount: number;
}

export interface BrandedContactSheetResult {
  buffer: Buffer;
  contentType: string;
  fileName: string;
  width: number;
  height: number;
}

/** Reads an optional JSON request body, treating an empty body as `{}` and malformed JSON as HTTP 400. */
export async function parseOptionalJsonBody(req: Request): Promise<unknown> {
  const raw = await req.text();
  if (raw.trim().length === 0) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new GridRequestError(400, "Invalid JSON request body");
  }
}

const SYMBOL_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\r\n?/g, "\n"],
  [/\t/g, "  "],
  [/\u00A0/g, " "],
  [/[\u2192\u2794\u279C]/g, "->"],
  [/\u2190/g, "<-"],
  [/\u2194/g, "<->"],
  [/\u21D2/g, "=>"],
  [/\u21D0/g, "<="],
  [/[\u2713\u2714\u2705]/g, "[OK]"],
  [/[\u2717\u2715\u2716\u2718]/g, "[X]"],
  [/\u2014/g, "--"],
  [/\u2013/g, "-"],
  [/\u2026/g, "..."],
  [/[\u201C\u201D]/g, '"'],
  [/[\u2018\u2019]/g, "'"],
  [/\u2022/g, "*"],
  [/\u00B0/g, " deg"],
  [/\u00D7/g, "x"],
];

/**
 * Normalizes arbitrary Unicode text into WinAnsi-safe text for pdf-lib StandardFonts.
 * Unsupported codepoints (emojis, non-Latin scripts, control characters) are mapped cleanly
 * so pdf-lib never throws during text measurement or drawing.
 */
export function sanitizePdfText(value: string): string {
  let normalized = value;
  for (const [pattern, replacement] of SYMBOL_REPLACEMENTS) {
    normalized = normalized.replace(pattern, replacement);
  }

  let result = "";
  for (const ch of normalized) {
    if (ch === "\n") {
      result += "\n";
      continue;
    }
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      continue;
    }
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
      result += ch;
    } else {
      result += "?";
    }
  }
  return result;
}

function toEncodablePdfText(text: string, font: PDFFont): string {
  const sanitized = sanitizePdfText(text);
  let out = "";
  for (const ch of sanitized) {
    if (ch === "\n") {
      out += "\n";
      continue;
    }
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += "?";
    }
  }
  return out;
}

/**
 * Wraps sanitized text to fit within `maxWidth` in PDF points, splitting overly long tokens
 * and capping to `maxLines` with an ellipsis when provided.
 */
export function wrapPdfText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
  maxLines?: number
): string[] {
  const safe = toEncodablePdfText(text, font);
  const paragraphs = safe.split("\n");
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      if (lines.length > 0) lines.push("");
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = "";

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
        continue;
      }

      if (currentLine) {
        lines.push(currentLine);
        currentLine = "";
      }

      if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
        currentLine = word;
        continue;
      }

      // Break long unbroken token by character so it never overflows the bounding box
      let chunk = "";
      for (const ch of word) {
        const nextChunk = chunk + ch;
        if (chunk && font.widthOfTextAtSize(nextChunk, fontSize) > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk = nextChunk;
        }
      }
      currentLine = chunk;
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  if (maxLines !== undefined && maxLines > 0 && lines.length > maxLines) {
    const clipped = lines.slice(0, maxLines);
    let last = clipped[maxLines - 1];
    const suffix = "...";
    while (last.length > 0 && font.widthOfTextAtSize(`${last}${suffix}`, fontSize) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    clipped[maxLines - 1] = last ? `${last}${suffix}` : suffix;
    return clipped;
  }

  return lines.length > 0 ? lines : ["-"];
}

function fitToBox(width: number, height: number, maxWidth: number, maxHeight: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: maxWidth, height: maxHeight };
  }
  const scale = Math.min(maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, width * scale),
    height: Math.max(1, height * scale),
  };
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    }
  } catch {
    // Keep empty array when tags field is not valid JSON
  }
  return [];
}

function summarizeStyleDna(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "Default studio visual style";
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const fields: Array<[string, unknown]> = [
        ["Subject", obj.subject_dna ?? obj.subject],
        ["Environment", obj.environment_dna ?? obj.environment],
        ["Lighting", obj.lighting_and_lut ?? obj.lighting],
        ["Style", obj.visual_style ?? obj.style],
        ["Camera", obj.camera_geometry ?? obj.lens],
      ];
      const parts = fields
        .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim().length > 0)
        .map(([label, value]) => `${label}: ${value.trim()}`);
      if (parts.length > 0) {
        return parts.join(" | ");
      }
    }
  } catch {
    // Non-JSON globalStyleJson falls back to plain text
  }
  return trimmed;
}

async function loadStudioLogoPng(
  logoUrl: string | undefined,
  deps: ExportAssetDependencies
): Promise<Buffer | undefined> {
  const trimmed = logoUrl?.trim();
  if (!trimmed) return undefined;

  let rawBytes: Buffer;
  try {
    rawBytes = await loadAssetBytes(trimmed, {
      mediaStore: deps.mediaStore ?? getMediaStore(),
      fetchFn: deps.fetchFn,
      resolveHost: deps.resolveHost,
    });
  } catch (error: unknown) {
    if (error instanceof UnsafeAssetUrlError) {
      throw new GridRequestError(400, error.message);
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new GridRequestError(422, `Studio logo could not be loaded: ${reason}`);
  }

  try {
    const metadata = await sharp(rawBytes).metadata();
    if (!metadata.format || !RASTER_IMAGE_FORMATS.has(metadata.format)) {
      throw new GridRequestError(
        422,
        `Studio logo must be a raster image (${[...RASTER_IMAGE_FORMATS].join(", ")})`
      );
    }
    return await sharp(rawBytes)
      .resize({ width: 160, height: 160, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
  } catch (error: unknown) {
    if (error instanceof GridRequestError) throw error;
    throw new GridRequestError(422, "Studio logo is not a readable raster image");
  }
}

async function loadReadyGridForExport(gridId: string, deps: ExportAssetDependencies) {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found`);
  }
  if (grid.status !== "completed" || gridStreamManager.isActive(gridId)) {
    throw new GridRequestError(
      409,
      `Grid "${gridId}" is ${grid.status}; export is only available once the grid is completed`
    );
  }

  const frames = [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex);
  if (frames.length === 0 || frames.some((frame) => !frame.imageUrl || frame.imageUrl.trim().length === 0)) {
    throw new GridRequestError(409, `Grid "${gridId}" is missing rendered tile images for export`);
  }

  const mediaStore = deps.mediaStore ?? getMediaStore();
  const tileBuffers: Buffer[] = [];
  const tileJpegs: Buffer[] = [];

  for (const frame of frames) {
    let rawTile: Buffer;
    try {
      rawTile = await loadAssetBytes(frame.imageUrl, {
        mediaStore,
        fetchFn: deps.fetchFn,
        resolveHost: deps.resolveHost,
      });
    } catch (error: unknown) {
      if (error instanceof UnsafeAssetUrlError) {
        throw new GridRequestError(400, error.message);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Tile ${frame.frameIndex} could not be read: ${reason}`);
    }

    try {
      const meta = await sharp(rawTile).metadata();
      if (!meta.width || !meta.height) {
        throw new Error("missing image dimensions");
      }
      const jpeg = await sharp(rawTile)
        .flatten({ background: "#0b0d13" })
        .jpeg({ quality: 90 })
        .toBuffer();
      tileBuffers.push(rawTile);
      tileJpegs.push(jpeg);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GridRequestError(422, `Tile ${frame.frameIndex} is not a valid image: ${reason}`);
    }
  }

  return { grid, frames, tileBuffers, tileJpegs };
}

/**
 * Generates an annotated multi-page studio storyboard PDF for a completed grid using pdf-lib.
 */
export async function exportGridPdf(
  gridId: string,
  rawInput: unknown = {},
  deps: ExportAssetDependencies = {}
): Promise<GridPdfResult> {
  const parsed = PdfExportRequestSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new GridRequestError(400, firstIssue?.message || "Invalid PDF export request");
  }
  const input = parsed.data;

  const [logoPng, ready] = await Promise.all([
    loadStudioLogoPng(input.studioLogoUrl, deps),
    loadReadyGridForExport(gridId, deps),
  ]);

  const { grid, frames, tileBuffers, tileJpegs } = ready;
  const studioBrand = input.studioBrand || grid.project?.studioBrand || "GRIDFORGE STUDIO V2";
  const projectTitle = input.projectTitle || grid.project?.title || "Master Visual Grid";
  const directorName = input.directorName || "AI Director";
  const dateStr = grid.createdAt.toISOString().slice(0, 10);

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`${projectTitle} - Storyboard Shot List`);
  pdfDoc.setAuthor(directorName);
  pdfDoc.setCreator("GridForge Studio V2");
  pdfDoc.setSubject(`Grid ${grid.id} (${grid.aspectRatio} | ${grid.workflowPreset})`);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const embeddedLogo = logoPng ? await pdfDoc.embedPng(logoPng) : undefined;
  const embeddedTiles = await Promise.all(tileJpegs.map((buf) => pdfDoc.embedJpg(buf)));

  const [pageWidth, pageHeight] = input.paperSize === "A4" ? PageSizes.A4 : PageSizes.Letter;
  const margin = 28;
  const contentWidth = pageWidth - margin * 2;
  const footerY = 18;
  const framesPerPage = 3;
  const breakdownPageCount = Math.ceil(frames.length / framesPerPage);
  const totalPages = (input.includeContactSheet ? 1 : 0) + breakdownPageCount;

  const colors = {
    pageBg: rgb(0.975, 0.98, 0.99),
    bannerBg: rgb(0.08, 0.095, 0.14),
    cyan: rgb(0.0, 0.72, 0.85),
    cyanBright: rgb(0.13, 0.83, 0.93),
    amber: rgb(0.98, 0.75, 0.14),
    white: rgb(1, 1, 1),
    slateLight: rgb(0.84, 0.87, 0.92),
    slateMuted: rgb(0.45, 0.51, 0.6),
    ink: rgb(0.06, 0.09, 0.16),
    inkSoft: rgb(0.22, 0.27, 0.35),
    panelBg: rgb(0.94, 0.96, 0.98),
    cardBg: rgb(1, 1, 1),
    border: rgb(0.82, 0.85, 0.9),
    indigo: rgb(0.31, 0.27, 0.9),
    emeraldBg: rgb(0.85, 0.97, 0.9),
    emeraldInk: rgb(0.02, 0.47, 0.27),
    amberBg: rgb(0.99, 0.94, 0.78),
    amberInk: rgb(0.65, 0.35, 0.02),
    slatePillBg: rgb(0.91, 0.93, 0.96),
  };

  const drawTextLine = (
    page: ReturnType<PDFDocument["addPage"]>,
    text: string,
    opts: { x: number; y: number; size: number; font: PDFFont; color: ReturnType<typeof rgb> }
  ) => {
    page.drawText(toEncodablePdfText(text, opts.font), {
      x: opts.x,
      y: opts.y,
      size: opts.size,
      font: opts.font,
      color: opts.color,
    });
  };

  const drawFooter = (page: ReturnType<PDFDocument["addPage"]>, pageNum: number) => {
    page.drawLine({
      start: { x: margin, y: footerY + 12 },
      end: { x: pageWidth - margin, y: footerY + 12 },
      thickness: 0.6,
      color: colors.border,
    });
    drawTextLine(page, `GridForge Studio V2  |  Grid #${grid.id.slice(-8)}  |  ${studioBrand}`, {
      x: margin,
      y: footerY,
      size: 7.5,
      font: fontRegular,
      color: colors.slateMuted,
    });
    const pageLabel = `Page ${pageNum} of ${totalPages}`;
    const labelW = fontBold.widthOfTextAtSize(pageLabel, 7.5);
    drawTextLine(page, pageLabel, {
      x: pageWidth - margin - labelW,
      y: footerY,
      size: 7.5,
      font: fontBold,
      color: colors.slateMuted,
    });
  };

  const drawFullBanner = (page: ReturnType<PDFDocument["addPage"]>, topY: number): number => {
    const bannerH = 74;
    const bannerY = topY - bannerH;
    page.drawRectangle({
      x: margin,
      y: bannerY,
      width: contentWidth,
      height: bannerH,
      color: colors.bannerBg,
    });
    page.drawRectangle({
      x: margin,
      y: bannerY,
      width: contentWidth,
      height: 2,
      color: colors.cyan,
    });

    let textX = margin + 14;
    if (embeddedLogo) {
      const dims = fitToBox(embeddedLogo.width, embeddedLogo.height, 48, 48);
      page.drawImage(embeddedLogo, {
        x: margin + 14 + (48 - dims.width) / 2,
        y: bannerY + 13 + (48 - dims.height) / 2,
        width: dims.width,
        height: dims.height,
      });
      textX = margin + 74;
    }

    const rightMeta1 = `ASPECT ${grid.aspectRatio} | ${grid.workflowPreset.toUpperCase()}`;
    const rightMeta2 = `LUT: ${grid.colorLut}`;
    const rightMeta3 = `DATE: ${dateStr}`;
    const rightColW = Math.max(
      fontBold.widthOfTextAtSize(toEncodablePdfText(rightMeta1, fontBold), 8),
      fontRegular.widthOfTextAtSize(toEncodablePdfText(rightMeta2, fontRegular), 7.5),
      130
    );
    const leftMaxW = Math.max(120, contentWidth - (textX - margin) - rightColW - 24);

    const brandLine = wrapPdfText(studioBrand.toUpperCase(), fontBold, 8.5, leftMaxW, 1)[0];
    const titleLine = wrapPdfText(projectTitle, fontBold, 14, leftMaxW, 1)[0];
    const dirLine = wrapPdfText(`DIR: ${directorName}  |  GRID: #${grid.id.slice(-8)}`, fontRegular, 8, leftMaxW, 1)[0];

    drawTextLine(page, brandLine, { x: textX, y: bannerY + 53, size: 8.5, font: fontBold, color: colors.cyanBright });
    drawTextLine(page, titleLine, { x: textX, y: bannerY + 34, size: 14, font: fontBold, color: colors.white });
    drawTextLine(page, dirLine, { x: textX, y: bannerY + 16, size: 8, font: fontRegular, color: colors.slateLight });

    const r1W = fontBold.widthOfTextAtSize(toEncodablePdfText(rightMeta1, fontBold), 8);
    const r2W = fontRegular.widthOfTextAtSize(toEncodablePdfText(rightMeta2, fontRegular), 7.5);
    const r3W = fontRegular.widthOfTextAtSize(toEncodablePdfText(rightMeta3, fontRegular), 7.5);
    drawTextLine(page, rightMeta1, {
      x: pageWidth - margin - 12 - r1W,
      y: bannerY + 53,
      size: 8,
      font: fontBold,
      color: colors.amber,
    });
    drawTextLine(page, rightMeta2, {
      x: pageWidth - margin - 12 - r2W,
      y: bannerY + 35,
      size: 7.5,
      font: fontRegular,
      color: colors.slateLight,
    });
    drawTextLine(page, rightMeta3, {
      x: pageWidth - margin - 12 - r3W,
      y: bannerY + 17,
      size: 7.5,
      font: fontRegular,
      color: colors.slateMuted,
    });

    return bannerY;
  };

  let currentPageNumber = 0;

  // Page 1 (when includeContactSheet is true): Studio Cover + Prompt/Style DNA + Branded Contact Sheet
  if (input.includeContactSheet) {
    currentPageNumber += 1;
    const coverPage = pdfDoc.addPage([pageWidth, pageHeight]);
    coverPage.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: colors.pageBg });

    const bannerBottom = drawFullBanner(coverPage, pageHeight - margin);

    const promptLines = wrapPdfText(grid.userPrompt, fontRegular, 8.5, contentWidth - 88, 3);
    const styleSummary = summarizeStyleDna(grid.globalStyleJson);
    const styleLines = wrapPdfText(styleSummary, fontRegular, 8, contentWidth - 88, 3);

    const summaryBoxH = 20 + promptLines.length * 11 + styleLines.length * 10.5 + 10;
    const summaryBoxY = bannerBottom - 10 - summaryBoxH;

    coverPage.drawRectangle({
      x: margin,
      y: summaryBoxY,
      width: contentWidth,
      height: summaryBoxH,
      color: colors.panelBg,
      borderColor: colors.border,
      borderWidth: 0.8,
    });

    let sy = summaryBoxY + summaryBoxH - 14;
    drawTextLine(coverPage, "MASTER PROMPT", {
      x: margin + 10,
      y: sy,
      size: 7.5,
      font: fontBold,
      color: colors.indigo,
    });
    for (const line of promptLines) {
      drawTextLine(coverPage, line, { x: margin + 84, y: sy, size: 8.5, font: fontRegular, color: colors.ink });
      sy -= 11;
    }

    sy -= 4;
    drawTextLine(coverPage, "STYLE DNA", {
      x: margin + 10,
      y: sy,
      size: 7.5,
      font: fontBold,
      color: colors.cyan,
    });
    for (const line of styleLines) {
      drawTextLine(coverPage, line, { x: margin + 84, y: sy, size: 8, font: fontRegular, color: colors.inkSoft });
      sy -= 10.5;
    }

    const contactSheet = await renderBrandedContactSheet({
      grid: { id: grid.id, aspectRatio: grid.aspectRatio },
      project: grid.project,
      framesInSlotOrder: frames,
      tileBuffers,
      format: "jpeg",
      quality: 92,
      studioBrand,
      projectTitle,
      director: directorName,
      studioLogoBuffer: logoPng,
      date: dateStr,
    });

    const embeddedSheet = await pdfDoc.embedJpg(contactSheet.buffer);
    const sheetAreaTop = summaryBoxY - 12;
    const sheetAreaBottom = footerY + 22;
    const availableH = Math.max(120, sheetAreaTop - sheetAreaBottom);
    const sheetDims = fitToBox(embeddedSheet.width, embeddedSheet.height, contentWidth, availableH);

    coverPage.drawImage(embeddedSheet, {
      x: margin + (contentWidth - sheetDims.width) / 2,
      y: sheetAreaBottom + (availableH - sheetDims.height) / 2,
      width: sheetDims.width,
      height: sheetDims.height,
    });

    drawFooter(coverPage, currentPageNumber);
  }

  // Breakdown Pages (3 frames per page)
  for (let start = 0; start < frames.length; start += framesPerPage) {
    currentPageNumber += 1;
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: colors.pageBg });

    const pageFrames = frames.slice(start, start + framesPerPage);
    const firstSlot = pageFrames[0]?.frameIndex ?? start + 1;
    const lastSlot = pageFrames[pageFrames.length - 1]?.frameIndex ?? start + pageFrames.length;

    let contentTopY: number;
    if (!input.includeContactSheet && currentPageNumber === 1) {
      const bannerBottom = drawFullBanner(page, pageHeight - margin);
      const promptLine = wrapPdfText(`PROMPT: ${grid.userPrompt}`, fontRegular, 7.5, contentWidth - 16, 1)[0];
      const stripH = 18;
      const stripY = bannerBottom - stripH - 4;
      page.drawRectangle({
        x: margin,
        y: stripY,
        width: contentWidth,
        height: stripH,
        color: colors.panelBg,
        borderColor: colors.border,
        borderWidth: 0.6,
      });
      drawTextLine(page, promptLine, { x: margin + 8, y: stripY + 5.5, size: 7.5, font: fontRegular, color: colors.ink });
      contentTopY = stripY - 8;
    } else {
      const headerH = 30;
      const headerY = pageHeight - margin - headerH;
      page.drawRectangle({ x: margin, y: headerY, width: contentWidth, height: headerH, color: colors.bannerBg });
      page.drawRectangle({ x: margin, y: headerY, width: contentWidth, height: 1.5, color: colors.cyan });

      const leftHeader = wrapPdfText(`${studioBrand.toUpperCase()}  *  ${projectTitle}`, fontBold, 9, contentWidth * 0.6, 1)[0];
      const rightHeader = `ANNOTATED SHOT LIST  |  FRAMES ${firstSlot}-${lastSlot} OF ${frames.length}`;
      const rightW = fontBold.widthOfTextAtSize(rightHeader, 8);

      drawTextLine(page, leftHeader, { x: margin + 10, y: headerY + 10.5, size: 9, font: fontBold, color: colors.white });
      drawTextLine(page, rightHeader, {
        x: pageWidth - margin - 10 - rightW,
        y: headerY + 11,
        size: 8,
        font: fontBold,
        color: colors.cyanBright,
      });
      contentTopY = headerY - 10;
    }

    const contentBottomY = footerY + 20;
    const cardGap = 9;
    const cardHeight = (contentTopY - contentBottomY - cardGap * (framesPerPage - 1)) / framesPerPage;

    pageFrames.forEach((frame, offsetIdx) => {
      const globalIdx = start + offsetIdx;
      const cardY = contentTopY - (offsetIdx + 1) * cardHeight - offsetIdx * cardGap;

      page.drawRectangle({
        x: margin,
        y: cardY,
        width: contentWidth,
        height: cardHeight,
        color: colors.cardBg,
        borderColor: colors.border,
        borderWidth: 0.8,
      });
      page.drawRectangle({
        x: margin,
        y: cardY,
        width: 3,
        height: cardHeight,
        color: frame.isAnchorReference ? colors.cyan : colors.indigo,
      });

      // Left column: thumbnail + badges
      const leftColX = margin + 11;
      const thumbW = 166;
      const thumbH = Math.min(104, cardHeight - 72);
      const thumbY = cardY + cardHeight - 10 - thumbH;

      page.drawRectangle({
        x: leftColX,
        y: thumbY,
        width: thumbW,
        height: thumbH,
        color: rgb(0.04, 0.05, 0.08),
      });

      const embeddedThumb = embeddedTiles[globalIdx];
      const thumbDims = fitToBox(embeddedThumb.width, embeddedThumb.height, thumbW - 4, thumbH - 4);
      page.drawImage(embeddedThumb, {
        x: leftColX + (thumbW - thumbDims.width) / 2,
        y: thumbY + (thumbH - thumbDims.height) / 2,
        width: thumbDims.width,
        height: thumbDims.height,
      });

      let leftTextY = thumbY - 13;
      drawTextLine(page, `FRAME ${String(frame.frameIndex).padStart(2, "0")}  ${frame.gridCoordinate}`, {
        x: leftColX,
        y: leftTextY,
        size: 8.5,
        font: fontBold,
        color: colors.ink,
      });

      leftTextY -= 11;
      const shotLines = wrapPdfText(frame.shotType, fontBold, 8, thumbW, 2);
      for (const sLine of shotLines) {
        drawTextLine(page, sLine, { x: leftColX, y: leftTextY, size: 8, font: fontBold, color: colors.inkSoft });
        leftTextY -= 10;
      }

      const statusLabel = frame.approvalStatus.replace(/_/g, " ").toUpperCase();
      const statusBg =
        frame.approvalStatus === "approved"
          ? colors.emeraldBg
          : frame.approvalStatus === "revision_needed"
            ? colors.amberBg
            : colors.slatePillBg;
      const statusInk =
        frame.approvalStatus === "approved"
          ? colors.emeraldInk
          : frame.approvalStatus === "revision_needed"
            ? colors.amberInk
            : colors.inkSoft;

      const pillY = Math.max(cardY + 8, leftTextY - 4);
      const pillW = Math.min(96, fontBold.widthOfTextAtSize(statusLabel, 6.8) + 12);
      page.drawRectangle({ x: leftColX, y: pillY, width: pillW, height: 13, color: statusBg });
      drawTextLine(page, statusLabel, { x: leftColX + 6, y: pillY + 3.8, size: 6.8, font: fontBold, color: statusInk });

      if (frame.isAnchorReference) {
        const anchorX = leftColX + pillW + 5;
        page.drawRectangle({ x: anchorX, y: pillY, width: 58, height: 13, color: colors.bannerBg });
        drawTextLine(page, "ANCHOR REF", {
          x: anchorX + 5,
          y: pillY + 3.8,
          size: 6.5,
          font: fontBold,
          color: colors.cyanBright,
        });
      }

      // Right column: Lens/Camera, Safe-Zone, Motion Cues, Director Notes, Prompt & Comments
      const rightX = leftColX + thumbW + 14;
      const rightW = margin + contentWidth - rightX - 10;
      let cursorY = cardY + cardHeight - 16;
      const minCursorY = cardY + 8;

      const drawSpecSection = (label: string, body: string, maxLines: number, useMono = false) => {
        if (cursorY < minCursorY + 10) return;
        const bodyFont = useMono ? fontMono : fontRegular;
        const fontSize = useMono ? 7.2 : 7.8;
        const lineStep = 9.8;
        drawTextLine(page, label, { x: rightX, y: cursorY, size: 7, font: fontBold, color: colors.indigo });
        cursorY -= 9.5;
        const remainingLines = Math.max(1, Math.floor((cursorY - minCursorY) / lineStep) + 1);
        const lines = wrapPdfText(body, bodyFont, fontSize, rightW, Math.min(maxLines, remainingLines));
        for (const line of lines) {
          if (cursorY < minCursorY) break;
          drawTextLine(page, line, { x: rightX, y: cursorY, size: fontSize, font: bodyFont, color: colors.ink });
          cursorY -= lineStep;
        }
        cursorY -= 3.5;
      };

      const upscaleSummary =
        frame.upscales.length > 0
          ? ` | Upscales: ${frame.upscales.map((u) => `${u.resolutionTier} ${u.format.toUpperCase()}`).join(", ")}`
          : "";
      const seedLabel = frame.seed !== null && frame.seed !== undefined ? String(frame.seed) : "Auto";
      const cameraSpecs = `${frame.lensAndCamera} | ${frame.focalLengthMm}mm | ${frame.aperture} | Az ${frame.cameraAzimuthDeg} deg / El ${frame.cameraElevationDeg} deg | Seed: ${seedLabel}${upscaleSummary}`;
      drawSpecSection("LENS & CAMERA SPECS", cameraSpecs, 2);

      const tags = parseJsonStringArray(frame.videoHandoffTags);
      const motionSummary =
        tags.length > 0 ? `${frame.animaticMotionCue} [Tags: ${tags.join(", ")}]` : frame.animaticMotionCue;
      drawSpecSection("SAFE-ZONE & MOTION CUE", `Safe-Zone: ${frame.safeZoneNotes} | Motion: ${motionSummary}`, 2);

      drawSpecSection("DIRECTOR NOTES", frame.directorNote, 2);

      if (input.includePrompts) {
        drawSpecSection("GENERATION PROMPT", frame.generationPrompt, 3, true);
      }

      if (input.includeComments && frame.comments.length > 0) {
        const commentsText = frame.comments
          .map((c) => `${c.authorName}${c.resolved ? " [Resolved]" : ""}: ${c.body}`)
          .join(" | ");
        drawSpecSection(`REVIEW COMMENTS (${frame.comments.length})`, commentsText, 2);
      }
    });

    drawFooter(page, currentPageNumber);
  }

  const bytes = await pdfDoc.save();
  return {
    bytes,
    fileName: `gridforge_${grid.id.slice(-8)}_shotlist.pdf`,
    pageCount: pdfDoc.getPageCount(),
  };
}

/**
 * Renders a standalone branded 3×3 contact sheet image (PNG, WebP, or JPEG) for a completed grid.
 */
export async function exportBrandedContactSheet(
  gridId: string,
  rawInput: unknown = {},
  deps: ExportAssetDependencies = {}
): Promise<BrandedContactSheetResult> {
  const parsed = ContactSheetExportRequestSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new GridRequestError(400, firstIssue?.message || "Invalid contact sheet export request");
  }
  const input = parsed.data;

  const [logoPng, ready] = await Promise.all([
    loadStudioLogoPng(input.studioLogoUrl, deps),
    loadReadyGridForExport(gridId, deps),
  ]);

  const { grid, frames, tileBuffers } = ready;
  const studioBrand = input.studioBrand || grid.project?.studioBrand || "GRIDFORGE STUDIO V2";
  const projectTitle = input.projectTitle || grid.project?.title || "Master Visual Grid";
  const directorName = input.directorName || "AI Director";
  const dateStr = grid.createdAt.toISOString().slice(0, 10);

  const sheet = await renderBrandedContactSheet({
    grid: { id: grid.id, aspectRatio: grid.aspectRatio },
    project: grid.project,
    framesInSlotOrder: frames,
    tileBuffers,
    format: input.format,
    quality: input.format === "jpeg" ? 95 : 92,
    studioBrand,
    projectTitle,
    director: directorName,
    studioLogoBuffer: logoPng,
    date: dateStr,
  });

  const ext = input.format === "jpeg" ? "jpg" : input.format;
  const contentType =
    input.format === "png" ? "image/png" : input.format === "jpeg" ? "image/jpeg" : "image/webp";

  return {
    buffer: sheet.buffer,
    contentType,
    fileName: `gridforge_${grid.id.slice(-8)}_contact_sheet.${ext}`,
    width: sheet.width,
    height: sheet.height,
  };
}
