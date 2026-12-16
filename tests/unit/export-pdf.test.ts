import { describe, it, expect } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { generateContactSheet } from "@/lib/media/image-processor";
import {
  ContactSheetExportRequestSchema,
  PdfExportRequestSchema,
  sanitizePdfText,
  wrapPdfText,
} from "@/lib/grids/export-pdf";

describe("PDF Export helpers & schemas (task 7.2)", () => {
  it("sanitizes Unicode symbols, emojis, and non-Latin codepoints for WinAnsi fonts", async () => {
    const raw = "Push in → Subject ✓ — \"Hero\" 🎬 東京\tLine2\r\nLine3";
    const sanitized = sanitizePdfText(raw);

    expect(sanitized).toContain("->");
    expect(sanitized).toContain("[OK]");
    expect(sanitized).toContain("--");
    expect(sanitized).not.toContain("→");
    expect(sanitized).not.toContain("🎬");
    expect(sanitized).toContain("??"); // 東京 -> 2 codepoints

    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    // Must not throw when encoding or measuring
    expect(() => font.encodeText(sanitized.replace(/\n/g, " "))).not.toThrow();
  });

  it("wraps long lines and unbroken tokens within maxWidth and respects maxLines", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);

    const lines = wrapPdfText(
      "A_VERY_LONG_UNBROKEN_TOKEN_THAT_MUST_WRAP_CLEANLY_WITHOUT_OVERFLOWING next word and more words",
      font,
      9,
      100,
      3
    );

    expect(lines.length).toBeLessThanOrEqual(3);
    for (const line of lines) {
      expect(font.widthOfTextAtSize(line, 9)).toBeLessThanOrEqual(100.5);
    }
    expect(lines[2].endsWith("...")).toBe(true);
  });

  it("validates PdfExportRequestSchema and ContactSheetExportRequestSchema strictly", () => {
    const validPdf = PdfExportRequestSchema.safeParse({});
    expect(validPdf.success).toBe(true);
    if (validPdf.success) {
      expect(validPdf.data.paperSize).toBe("LETTER");
      expect(validPdf.data.includePrompts).toBe(true);
      expect(validPdf.data.includeContactSheet).toBe(true);
      expect(validPdf.data.includeComments).toBe(true);
    }

    expect(PdfExportRequestSchema.safeParse({ unknownField: true }).success).toBe(false);
    expect(PdfExportRequestSchema.safeParse({ paperSize: "TABLOID" }).success).toBe(false);
    expect(PdfExportRequestSchema.safeParse({ studioBrand: "" }).success).toBe(false);
    expect(
      PdfExportRequestSchema.safeParse({ studioLogoUrl: "http://127.0.0.1/logo.png" }).success
    ).toBe(false);
    expect(
      PdfExportRequestSchema.safeParse({ studioLogoUrl: "file:///etc/passwd" }).success
    ).toBe(false);
    expect(
      PdfExportRequestSchema.safeParse({ studioLogoUrl: "/media/../secret.png" }).success
    ).toBe(false);

    const validSheet = ContactSheetExportRequestSchema.safeParse({});
    expect(validSheet.success).toBe(true);
    if (validSheet.success) {
      expect(validSheet.data.format).toBe("png");
    }
    expect(ContactSheetExportRequestSchema.safeParse({ format: "gif" }).success).toBe(false);
    expect(ContactSheetExportRequestSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it("renders a contact sheet with an embedded studioLogo buffer", async () => {
    const tile = await sharp({
      create: { width: 160, height: 90, channels: 3, background: { r: 30, g: 50, b: 80 } },
    })
      .png()
      .toBuffer();

    const logo = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 220, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const pngOut = await generateContactSheet([tile, tile, tile], {
      columns: 3,
      rows: 1,
      format: "png",
      header: {
        studioBrand: "APEX PICTURES",
        projectTitle: "LOGO TEST",
        director: "A. Director",
        aspectRatio: "16:9",
        gridId: "GRID-LOGO-1",
        studioLogo: logo,
      },
    });

    const meta = await sharp(pngOut).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBeGreaterThan(480);
    expect(meta.height).toBeGreaterThan(200);

    // The logo box sits 16px / 19px inside the slate header (24px sheet padding), 72px square
    const pixelAt = async (sheet: Buffer, left: number, top: number): Promise<number[]> => {
      const { data } = await sharp(sheet)
        .extract({ left, top, width: 1, height: 1 })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return [...data];
    };
    const boxLeft = 24 + 16;
    const boxTop = 24 + 19;
    for (const [dx, dy] of [
      [2, 2],
      [36, 36],
      [69, 69],
    ]) {
      expect(await pixelAt(pngOut, boxLeft + dx, boxTop + dy)).toEqual([0, 220, 255]);
    }
    // Just outside the box the header keeps its slate fill
    expect(await pixelAt(pngOut, boxLeft + 36, boxTop - 6)).toEqual([0x14, 0x18, 0x24]);

    // The same sheet without a logo has plain slate where the logo would be
    const noLogoOut = await generateContactSheet([tile, tile, tile], {
      columns: 3,
      rows: 1,
      format: "png",
      header: {
        studioBrand: "APEX PICTURES",
        projectTitle: "LOGO TEST",
        director: "A. Director",
        aspectRatio: "16:9",
        gridId: "GRID-LOGO-1",
      },
    });
    const noLogoMeta = await sharp(noLogoOut).metadata();
    expect([noLogoMeta.width, noLogoMeta.height]).toEqual([meta.width, meta.height]);
    expect(await pixelAt(noLogoOut, boxLeft + 36, boxTop + 36)).toEqual([0x14, 0x18, 0x24]);
  });
});
