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

    const logoPng = await sharp({
      create: { width: 80, height: 80, channels: 4, background: { r: 10, g: 180, b: 240, alpha: 1 } },
    })
      .png()
      .toBuffer();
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
  });

  it("exports standalone branded contact sheets in png, webp, and jpeg formats", async () => {
    const grid = await makeCompletedGrid(projectId);
    const logoPng = await sharp({
      create: { width: 48, height: 48, channels: 4, background: { r: 245, g: 158, b: 11, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const pngRes = await callContactSheet(grid.id, {
      studioBrand: "SOLARIS STUDIO",
      directorName: "K. Takahashi",
      studioLogoUrl: `data:image/png;base64,${logoPng.toString("base64")}`,
      format: "png",
    });
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-type")).toBe("image/png");
    const pngMeta = await sharp(Buffer.from(await pngRes.arrayBuffer())).metadata();
    expect(pngMeta.format).toBe("png");
    expect(pngMeta.width).toBeGreaterThan(1000);

    const webpRes = await callContactSheet(grid.id, { format: "webp" });
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get("content-type")).toBe("image/webp");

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
