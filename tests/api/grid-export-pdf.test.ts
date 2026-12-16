import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PDFDocument, PageSizes } from "pdf-lib";
import sharp from "sharp";
import { POST as exportPdfRoute } from "@/app/api/grids/[gridId]/export/pdf/route";
import { POST as exportContactSheetRoute } from "@/app/api/grids/[gridId]/export/contact-sheet/route";
import { prisma, createProject } from "@/lib/db";
import { gridStreamManager } from "@/lib/grids";
import { getMediaStore } from "@/lib/storage/media-store";
import { useProviderStub } from "../support/provider-env";
import { makeCompletedGrid, post, removeGridMedia, fileOf } from "../support/grid-test-helpers";
import { PdfDrawnImage, PdfPageContent, readPdfPages } from "../support/pdf-reader";
import { sanitizePdfText } from "@/lib/grids/export-pdf";

/** Studio logo used by the branding tests: a flat colour no tile, banner or slate header contains. */
const LOGO_RGB = { r: 10, g: 180, b: 240 };
/** Centre of the 72px logo box on the contact sheet slate (24px padding + 16/19px inset). */
const SHEET_LOGO_CENTRE = { left: 24 + 16 + 36, top: 24 + 19 + 36 };

function makeLogoPng(size: number): Promise<Buffer> {
  return sharp({ create: { width: size, height: size, channels: 4, background: { ...LOGO_RGB, alpha: 1 } } })
    .png()
    .toBuffer();
}

function isLogoColour(pixel: number[], tolerance = 14): boolean {
  return (
    Math.abs(pixel[0] - LOGO_RGB.r) <= tolerance &&
    Math.abs(pixel[1] - LOGO_RGB.g) <= tolerance &&
    Math.abs(pixel[2] - LOGO_RGB.b) <= tolerance
  );
}

async function pixelAt(image: Buffer | Uint8Array, left: number, top: number): Promise<number[]> {
  const { data } = await sharp(Buffer.from(image))
    .extract({ left, top, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

/** Embedded PNG images of a page whose every sampled pixel is the logo colour. */
function logoImagesOf(page: PdfPageContent): PdfDrawnImage[] {
  return page.images.filter((image) => {
    if (image.filter !== "FlateDecode" || image.data.length !== image.width * image.height * 3) return false;
    const samples = [0, Math.floor((image.width * image.height) / 2), image.width * image.height - 1];
    return samples.every((idx) => isLogoColour([...image.data.subarray(idx * 3, idx * 3 + 3)], 2));
  });
}

/** The contact sheet JPEG on a cover page: the one image far larger than a tile or a logo. */
function contactSheetOf(page: PdfPageContent): PdfDrawnImage {
  const sheets = page.images.filter((image) => image.filter === "DCTDecode" && image.width > 2000);
  expect(sheets).toHaveLength(1);
  return sheets[0];
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

let projectId: string;
const createdMediaKeys: string[] = [];

const callPdf = (gridId: string, body?: unknown, raw?: string) =>
  exportPdfRoute(post(`http://localhost:3000/api/grids/${gridId}/export/pdf`, body, raw), {
    params: Promise.resolve({ gridId }),
  });

const callContactSheet = (gridId: string, body?: unknown, raw?: string) =>
  exportContactSheetRoute(
    post(`http://localhost:3000/api/grids/${gridId}/export/contact-sheet`, body, raw),
    {
      params: Promise.resolve({ gridId }),
    }
  );

describe("Annotated PDF Shot-List & Branded Contact Sheet API (task 7.2)", { timeout: 120000 }, () => {
  useProviderStub();

  beforeAll(async () => {
    const project = await createProject({
      title: "PDF Export Studio Project",
      studioBrand: "NORTHERN LIGHTS VFX",
    });
    projectId = project.id;
  });

  afterEach(() => {
    gridStreamManager.resetAll();
  });

  afterAll(async () => {
    const grids = await prisma.gridGeneration.findMany({ where: { projectId }, select: { id: true } });
    await removeGridMedia(grids.map((g) => g.id));
    const store = getMediaStore();
    for (const key of createdMediaKeys) {
      await store.delete(key);
    }
    await prisma.project.deleteMany({ where: { id: projectId } });
  });

  it("exports a 4-page US Letter PDF shot-list with default empty body and verifies structure", async () => {
    const grid = await makeCompletedGrid(projectId);

    const res = await callPdf(grid.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain(`gridforge_${grid.id.slice(-8)}_shotlist.pdf`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");

    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.subarray(0, 5)).toString("ascii")).toBe("%PDF-");

    const pdfDoc = await PDFDocument.load(bytes);
    expect(pdfDoc.getPageCount()).toBe(4);
    expect(pdfDoc.getCreator()).toBe("GridForge Studio V2");
    expect(pdfDoc.getTitle()).toContain("PDF Export Studio Project");

    const page0Size = pdfDoc.getPage(0).getSize();
    expect(Math.round(page0Size.width)).toBe(Math.round(PageSizes.Letter[0]));
    expect(Math.round(page0Size.height)).toBe(Math.round(PageSizes.Letter[1]));

    // Cover page: studio slate, master prompt, style DNA and the 3x3 contact sheet, with no logo
    const pages = readPdfPages(pdfDoc);
    const cover = pages[0];
    expect(cover.textRuns).toContain("NORTHERN LIGHTS VFX");
    expect(cover.textRuns).toContain("PDF Export Studio Project");
    expect(cover.text).toContain(`DIR: AI Director | GRID: #${grid.id.slice(-8)}`);
    expect(cover.text).toContain(`ASPECT ${grid.aspectRatio} | ${grid.workflowPreset.toUpperCase()}`);
    expect(cover.text).toContain(`LUT: ${grid.colorLut}`);
    expect(cover.text).toContain(`DATE: ${grid.createdAt.toISOString().slice(0, 10)}`);
    expect(cover.text).toContain("MASTER PROMPT Lighthouse keeper watching a storm roll in");
    expect(cover.text).toMatch(/STYLE DNA Subject: \S+/);
    expect(cover.text).toContain("Page 1 of 4");
    expect(cover.images).toHaveLength(1);
    const sheet = contactSheetOf(cover);
    expect(sheet.width / sheet.height).toBeGreaterThan(1.4);
    expect(logoImagesOf(cover)).toHaveLength(0);
    expect(isLogoColour(await pixelAt(sheet.data, SHEET_LOGO_CENTRE.left, SHEET_LOGO_CENTRE.top))).toBe(false);

    // Breakdown pages: 3 frames each, every frame with its thumbnail and all four spec sections
    const frames = [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex);
    expect(frames).toHaveLength(9);
    for (let pageIdx = 1; pageIdx <= 3; pageIdx++) {
      const page = pages[pageIdx];
      const firstSlot = (pageIdx - 1) * 3 + 1;
      expect(page.text).toContain(`ANNOTATED SHOT LIST | FRAMES ${firstSlot}-${firstSlot + 2} OF 9`);
      expect(page.text).toContain(`Page ${pageIdx + 1} of 4`);
      expect(page.images).toHaveLength(3);
      for (const image of page.images) {
        expect(image.filter).toBe("DCTDecode");
        expect(image.drawCount).toBe(1);
        expect([image.width, image.height]).toEqual([frames[0].width, frames[0].height]);
      }
      expect(logoImagesOf(page)).toHaveLength(0);
      expect(countOf(page.text, "LENS & CAMERA SPECS")).toBe(3);
      expect(countOf(page.text, "SAFE-ZONE & MOTION CUE")).toBe(3);
      expect(countOf(page.text, "DIRECTOR NOTES")).toBe(3);
      expect(countOf(page.text, "GENERATION PROMPT")).toBe(3);
      expect(page.text).not.toContain("REVIEW COMMENTS");

      for (const frame of frames.slice(firstSlot - 1, firstSlot + 2)) {
        const label = `FRAME ${String(frame.frameIndex).padStart(2, "0")} ${frame.gridCoordinate}`;
        expect(page.text).toContain(`${label} ${sanitizePdfText(frame.shotType)} PENDING`);
        // Lens/camera specs with the real focal length, aperture, angles and seed
        expect(page.text).toContain(
          sanitizePdfText(
            `LENS & CAMERA SPECS ${frame.lensAndCamera} | ${frame.focalLengthMm}mm | ${frame.aperture} | ` +
              `Az ${frame.cameraAzimuthDeg} deg / El ${frame.cameraElevationDeg} deg | Seed: ${frame.seed}`
          )
        );
        // Safe-zone notes followed by the motion cue
        expect(page.text).toContain(
          sanitizePdfText(`SAFE-ZONE & MOTION CUE Safe-Zone: ${frame.safeZoneNotes} | Motion: ${frame.animaticMotionCue}`)
        );
        expect(page.text).toContain(sanitizePdfText(`DIRECTOR NOTES ${frame.directorNote}`));
        expect(page.text).toContain(sanitizePdfText(`GENERATION PROMPT ${frame.generationPrompt}`));
      }
    }
  });

  it("supports custom studio branding, data:/media logos, A4 sizing, and section toggles", async () => {
    const grid = await makeCompletedGrid(projectId);

    // Add a FrameComment, an UpscaledAsset, and Unicode/emoji text in frame 1 to test full rendering + WinAnsi sanitization
    const f1 = grid.frames[0];
    await prisma.gridFrame.update({
      where: { id: f1.id },
      data: {
        directorNote: "Camera pushes in → holds on hero ✓ 🎬 東京",
        generationPrompt: "Dramatic rim light — wide 24mm lens © 2026 🚀",
      },
    });
    await prisma.frameComment.create({
      data: {
        frameId: f1.id,
        authorName: "Client Reviewer",
        posX: 0.4,
        posY: 0.6,
        body: "Love the contrast → keep framing tight!",
      },
    });
    await prisma.upscaledAsset.create({
      data: {
        frameId: f1.id,
        resolutionTier: "4K",
        format: "png",
        faceEnhance: true,
        width: 3840,
        height: 2160,
        imageUrl: f1.imageUrl,
        upscaleConfigJson: "{}",
      },
    });

    const logoPng = await makeLogoPng(80);
    const logoDataUrl = `data:image/png;base64,${logoPng.toString("base64")}`;

    // A4 with cover contact sheet + logo data URL
    const a4Res = await callPdf(grid.id, {
      studioBrand: "OBSIDIAN PICTURES",
      projectTitle: "Monolith Sequence",
      directorName: "Elena Vance",
      studioLogoUrl: logoDataUrl,
      paperSize: "A4",
      includePrompts: false,
      includeContactSheet: true,
      includeComments: true,
    });
    expect(a4Res.status).toBe(200);
    const a4Doc = await PDFDocument.load(await a4Res.arrayBuffer());
    expect(a4Doc.getPageCount()).toBe(4);
    expect(a4Doc.getAuthor()).toBe("Elena Vance");
    expect(a4Doc.getTitle()).toBe("Monolith Sequence - Storyboard Shot List");
    const a4Size = a4Doc.getPage(0).getSize();
    expect(Math.round(a4Size.width)).toBe(Math.round(PageSizes.A4[0]));
    expect(Math.round(a4Size.height)).toBe(Math.round(PageSizes.A4[1]));

    // Custom branding reaches the slate, the running headers and the footers
    const a4Pages = readPdfPages(a4Doc);
    const a4Cover = a4Pages[0];
    expect(a4Cover.textRuns).toContain("OBSIDIAN PICTURES");
    expect(a4Cover.textRuns).toContain("Monolith Sequence");
    expect(a4Cover.text).toContain(`DIR: Elena Vance | GRID: #${grid.id.slice(-8)}`);
    expect(a4Cover.text).not.toContain("NORTHERN LIGHTS VFX");
    for (const [idx, page] of a4Pages.entries()) {
      expect(page.text).toContain(`| OBSIDIAN PICTURES Page ${idx + 1} of 4`);
    }
    expect(a4Pages[1].text).toContain("OBSIDIAN PICTURES * Monolith Sequence");

    // The studio logo is embedded once in the banner and composited onto the contact sheet slate
    const coverLogos = logoImagesOf(a4Cover);
    expect(coverLogos).toHaveLength(1);
    expect([coverLogos[0].width, coverLogos[0].height, coverLogos[0].drawCount]).toEqual([80, 80, 1]);
    expect(a4Cover.images).toHaveLength(2);
    const a4Sheet = contactSheetOf(a4Cover);
    expect(isLogoColour(await pixelAt(a4Sheet.data, SHEET_LOGO_CENTRE.left, SHEET_LOGO_CENTRE.top))).toBe(true);
    // ...and only inside its box: the slate to the right of it keeps its own colour
    expect(isLogoColour(await pixelAt(a4Sheet.data, SHEET_LOGO_CENTRE.left + 600, SHEET_LOGO_CENTRE.top))).toBe(false);

    // includePrompts: false drops every prompt section; the other sections stay
    const a4Body = a4Pages.slice(1).map((page) => page.text).join(" ");
    expect(a4Body).not.toContain("GENERATION PROMPT");
    expect(a4Body).not.toContain("Dramatic rim light");
    expect(countOf(a4Body, "LENS & CAMERA SPECS")).toBe(9);
    expect(countOf(a4Body, "SAFE-ZONE & MOTION CUE")).toBe(9);
    expect(countOf(a4Body, "DIRECTOR NOTES")).toBe(9);

    // Frame 1: Unicode director note sanitized for WinAnsi, 4K upscale listed, review comment printed
    const frame1Page = a4Pages[1].text;
    expect(frame1Page).toContain("DIRECTOR NOTES Camera pushes in -> holds on hero [OK]");
    expect(frame1Page).not.toMatch(/[\u2192\u2713]/);
    expect(frame1Page).toContain(`| ${f1.focalLengthMm}mm | ${f1.aperture} |`);
    expect(frame1Page).toContain(`Seed: ${f1.seed} | Upscales: 4K PNG`);
    expect(frame1Page).toContain(`Safe-Zone: ${sanitizePdfText(f1.safeZoneNotes)} | Motion:`);
    expect(frame1Page).toContain("REVIEW COMMENTS (1) Client Reviewer: Love the contrast -> keep framing tight!");
    expect(countOf(a4Body, "REVIEW COMMENTS")).toBe(1);
    expect(countOf(a4Body, "Upscales:")).toBe(1);

    // Stored /media/ logo + includeContactSheet: false => 3 pages
    const logoKey = `logos/test-logo-${Date.now()}.png`;
    createdMediaKeys.push(logoKey);
    const savedLogo = await getMediaStore().save(logoKey, logoPng, "image/png");

    const noCoverRes = await callPdf(grid.id, {
      studioLogoUrl: savedLogo.url,
      includeContactSheet: false,
      includeComments: false,
    });
    expect(noCoverRes.status).toBe(200);
    const noCoverDoc = await PDFDocument.load(await noCoverRes.arrayBuffer());
    expect(noCoverDoc.getPageCount()).toBe(3);

    // Without a cover the first breakdown page carries the full slate, the logo and the prompt strip
    const noCoverPages = readPdfPages(noCoverDoc);
    const firstPage = noCoverPages[0];
    expect(firstPage.textRuns).toContain("NORTHERN LIGHTS VFX");
    expect(firstPage.textRuns).toContain("PDF Export Studio Project");
    expect(firstPage.text).toContain("PROMPT: Lighthouse keeper watching a storm roll in");
    expect(firstPage.text).not.toContain("MASTER PROMPT");
    expect(firstPage.text).toContain("Page 1 of 3");
    expect(firstPage.images).toHaveLength(4);
    expect(firstPage.images.filter((image) => image.filter === "DCTDecode" && image.width > 2000)).toHaveLength(0);
    const storedLogos = logoImagesOf(firstPage);
    expect(storedLogos).toHaveLength(1);
    expect([storedLogos[0].width, storedLogos[0].height, storedLogos[0].drawCount]).toEqual([80, 80, 1]);
    expect(logoImagesOf(noCoverPages[1])).toHaveLength(0);
    expect(noCoverPages[1].images).toHaveLength(3);

    // includeComments: false hides the stored comment; prompts are back (default) and sanitized
    const noCoverBody = noCoverPages.map((page) => page.text).join(" ");
    expect(noCoverBody).not.toContain("REVIEW COMMENTS");
    expect(noCoverBody).not.toContain("Client Reviewer");
    expect(countOf(noCoverBody, "GENERATION PROMPT")).toBe(9);
    expect(firstPage.text).toContain("GENERATION PROMPT Dramatic rim light -- wide 24mm lens \u00a9 2026 ?");
    expect(firstPage.text).toContain("DIRECTOR NOTES Camera pushes in -> holds on hero [OK]");
  });

  it("exports standalone branded contact sheets in png, webp, and jpeg formats", async () => {
    const grid = await makeCompletedGrid(projectId);
    const logoPng = await makeLogoPng(48);

    const pngRes = await callContactSheet(grid.id, {
      studioBrand: "SOLARIS STUDIO",
      directorName: "K. Takahashi",
      studioLogoUrl: `data:image/png;base64,${logoPng.toString("base64")}`,
      format: "png",
    });
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    const pngSheet = Buffer.from(await pngRes.arrayBuffer());
    const pngMeta = await sharp(pngSheet).metadata();
    expect(pngMeta.format).toBe("png");
    expect(pngMeta.width).toBeGreaterThan(1000);
    // The logo is composited into its box on the slate header, and nowhere else on the header
    expect(await pixelAt(pngSheet, SHEET_LOGO_CENTRE.left, SHEET_LOGO_CENTRE.top)).toEqual([
      LOGO_RGB.r,
      LOGO_RGB.g,
      LOGO_RGB.b,
    ]);
    expect(isLogoColour(await pixelAt(pngSheet, SHEET_LOGO_CENTRE.left + 600, SHEET_LOGO_CENTRE.top))).toBe(false);

    const webpRes = await callContactSheet(grid.id, { format: "webp" });
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get("content-type")).toBe("image/webp");
    // Same sheet without a logo: the box is plain slate
    const webpSheet = Buffer.from(await webpRes.arrayBuffer());
    expect((await sharp(webpSheet).metadata()).width).toBe(pngMeta.width);
    expect(isLogoColour(await pixelAt(webpSheet, SHEET_LOGO_CENTRE.left, SHEET_LOGO_CENTRE.top))).toBe(false);

    const jpgRes = await callContactSheet(grid.id, { format: "jpeg" });
    expect(jpgRes.status).toBe(200);
    expect(jpgRes.headers.get("content-type")).toBe("image/jpeg");
  });

  it("returns explicit 400, 404, 409, and 422 errors for invalid requests and states", async () => {
    const grid = await makeCompletedGrid(projectId);

    // 400 malformed JSON
    const badJson = await callPdf(grid.id, undefined, "{bad-json");
    expect(badJson.status).toBe(400);

    // 400 unknown field
    const unknownField = await callPdf(grid.id, { unsupportedOption: true });
    expect(unknownField.status).toBe(400);

    // 400 unsafe SSRF logo URL
    const ssrfLoopback = await callPdf(grid.id, { studioLogoUrl: "http://127.0.0.1/internal.png" });
    expect(ssrfLoopback.status).toBe(400);

    const ssrfFile = await callContactSheet(grid.id, { studioLogoUrl: "file:///etc/passwd" });
    expect(ssrfFile.status).toBe(400);

    // 404 unknown grid
    const missingGrid = await callPdf("nonexistent_grid_id", {});
    expect(missingGrid.status).toBe(404);

    // 422 SVG logo rejected
    const svgBase64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>').toString("base64");
    const svgLogoRes = await callPdf(grid.id, {
      studioLogoUrl: `data:image/svg+xml;base64,${svgBase64}`,
    });
    expect(svgLogoRes.status).toBe(422);

    // 422 corrupt logo bytes
    const corruptBase64 = Buffer.from("not-a-valid-image").toString("base64");
    const corruptLogoRes = await callContactSheet(grid.id, {
      studioLogoUrl: `data:image/png;base64,${corruptBase64}`,
    });
    expect(corruptLogoRes.status).toBe(422);

    // 409 generating / failed grid
    const genGrid = await prisma.gridGeneration.create({
      data: {
        projectId,
        userPrompt: "In-progress test",
        globalStyleJson: "{}",
        status: "generating",
      },
    });
    const genRes = await callPdf(genGrid.id, {});
    expect(genRes.status).toBe(409);

    // 422 missing tile file on disk
    await fs.promises.unlink(fileOf(grid.frames[0].imageUrl));
    const missingTileRes = await callPdf(grid.id, {});
    expect(missingTileRes.status).toBe(422);
  });
});
