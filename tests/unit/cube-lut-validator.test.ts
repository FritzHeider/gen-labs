import { describe, expect, it } from "vitest";
import {
  BUILT_IN_LUT_OPTIONS,
  MAX_CUBE_LUT_BYTES,
  encodeCubeFileToDataUrl,
  validateCubeLutContent,
  validateCustomLutUrl,
} from "@/lib/media/cube-lut-validator";

function makeValidCube(size = 2, title = "Studio Teal"): string {
  const lines = [
    "# Generated test 3D LUT",
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${size}`,
    "DOMAIN_MIN 0.0 0.0 0.0",
    "DOMAIN_MAX 1.0 1.0 1.0",
    "",
  ];
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        lines.push(
          `${(r / (size - 1)).toFixed(4)} ${(g / (size - 1)).toFixed(4)} ${(b / (size - 1)).toFixed(4)}`
        );
      }
    }
  }
  return lines.join("\n");
}

describe("cube-lut-validator", () => {
  it("exposes all 5 built-in LUT options", () => {
    expect(BUILT_IN_LUT_OPTIONS.map((o) => o.id)).toEqual([
      "Natural",
      "cinematic_teal_orange",
      "bleach_bypass",
      "warm_vintage",
      "noir_monochrome",
    ]);
  });

  it("parses valid .cube content with TITLE, LUT_3D_SIZE, DOMAIN_MIN/MAX, and comments", () => {
    const summary = validateCubeLutContent(makeValidCube(2, "Kodak 2383"));
    expect(summary).toEqual({
      title: "Kodak 2383",
      size: 2,
      entryCount: 8,
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
    });
  });

  it("rejects empty, missing LUT_3D_SIZE, 1D LUT, invalid size, malformed lines, and incomplete data", () => {
    expect(() => validateCubeLutContent("   \n")).toThrow(/empty/i);
    expect(() => validateCubeLutContent('TITLE "No Size"\n0 0 0')).toThrow(/LUT_3D_SIZE not found/);
    expect(() => validateCubeLutContent("LUT_1D_SIZE 16\n0 0 0")).toThrow(/1D LUTs/);
    expect(() => validateCubeLutContent("LUT_3D_SIZE 1\n0 0 0")).toThrow(/between 2 and 128/);
    expect(() => validateCubeLutContent("LUT_3D_SIZE 2.5\n0 0 0")).toThrow(/Invalid LUT_3D_SIZE/);
    expect(() => validateCubeLutContent("LUT_3D_SIZE 2\nnot a triplet")).toThrow(/Malformed/);
    expect(() => validateCubeLutContent("LUT_3D_SIZE 2\n0 0 0\n1 1 1")).toThrow(/Incomplete .cube data/);
    expect(() =>
      validateCubeLutContent("LUT_3D_SIZE 2\nDOMAIN_MIN 1 0 0\nDOMAIN_MAX 1 1 1\n0 0 0")
    ).toThrow(/DOMAIN_MAX/);
  });

  it("encodes valid .cube text to base64 data URI and enforces the 5 MB cap", () => {
    const cube = makeValidCube(2, "Rec709");
    const dataUrl = encodeCubeFileToDataUrl(cube);
    expect(dataUrl.startsWith("data:text/plain;base64,")).toBe(true);
    const decoded = Buffer.from(dataUrl.slice("data:text/plain;base64,".length), "base64").toString("utf8");
    expect(decoded).toBe(cube);

    expect(() => encodeCubeFileToDataUrl("")).toThrow(/empty/i);
    const oversized = "a".repeat(MAX_CUBE_LUT_BYTES + 1);
    expect(() => encodeCubeFileToDataUrl(oversized)).toThrow(/5 MB/);
  });

  it("validates customLutUrl safely on the client", () => {
    expect(validateCustomLutUrl("")).toBeNull();
    expect(validateCustomLutUrl("https://cdn.example.com/luts/film.cube")).toBeNull();
    expect(validateCustomLutUrl("/media/luts/film.cube")).toBeNull();
    expect(validateCustomLutUrl("data:text/plain;base64,VEVTVA==")).toBeNull();

    expect(validateCustomLutUrl("http://cdn.example.com/film.cube")).toMatch(/scheme/i);
    expect(validateCustomLutUrl("https://localhost/film.cube")).toMatch(/public host/i);
    expect(validateCustomLutUrl("https://127.0.0.1/film.cube")).toMatch(/private|loopback/i);
    expect(validateCustomLutUrl("https://192.168.1.50/film.cube")).toMatch(/private|loopback/i);
    expect(validateCustomLutUrl("https://[::1]/film.cube")).toMatch(/private|loopback/i);
    expect(validateCustomLutUrl("https://user:pass@example.com/film.cube")).toMatch(/credentials/i);
    expect(validateCustomLutUrl("/media/../etc/passwd")).toMatch(/\.\./);
    expect(validateCustomLutUrl("not a url")).toMatch(/Custom LUT URL/);
  });
});
