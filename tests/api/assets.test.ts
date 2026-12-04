import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { GET as listAssetsRoute, POST as createAssetRoute } from "@/app/api/assets/route";
import {
  GET as getAssetRoute,
  PATCH as patchAssetRoute,
  DELETE as deleteAssetRoute,
} from "@/app/api/assets/[assetId]/route";
import { POST as removeBgRoute } from "@/app/api/assets/[assetId]/remove-bg/route";
import { POST as generateGridPost } from "@/app/api/grids/generate/route";
import { GET as getGridRoute } from "@/app/api/grids/[gridId]/route";
import { prisma, createProject, createAssetLockerItem } from "@/lib/db";
import { gridStreamManager, isTerminalGridEvent } from "@/lib/grids";
import { createAsset, removeAssetBackground, updateAsset, AssetRequestError } from "@/lib/assets";
import * as assetRepository from "@/lib/db/repositories/asset-locker-repository";
import { aiRegistry } from "@/lib/ai/providers/registry";
import { LocalMediaStore } from "@/lib/storage/media-store";

const MEDIA_ROOT = path.join(process.cwd(), "public", "media");
const createdAssetIds = new Set<string>();
const createdGridIds = new Set<string>();
const createdProjectIds: string[] = [];

async function pngDataUrl(color: { r: number; g: number; b: number }, width = 320, height = 240, alpha?: number) {
  const buffer = await sharp({
    create: {
      width,
      height,
      channels: alpha === undefined ? 3 : 4,
      background: alpha === undefined ? color : { ...color, alpha },
    },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

function jsonRequest(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const params = (assetId: string) => ({ params: Promise.resolve({ assetId }) });

async function postAsset(body: unknown) {
  const res = await createAssetRoute(jsonRequest("http://localhost:3000/api/assets", "POST", body));
  const json = await res.json();
  if (json?.data?.id) createdAssetIds.add(json.data.id);
  return { res, json };
}

function mediaPath(url: string) {
  return path.join(MEDIA_ROOT, url.replace(/^\/media\//, "").split("?")[0]);
}

async function waitForTerminal(gridId: string, timeoutMs = 12000) {
  createdGridIds.add(gridId);
  if (gridStreamManager.getHistory(gridId).some(isTerminalGridEvent)) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timeout waiting for grid ${gridId}`));
    }, timeoutMs);
    const unsubscribe = gridStreamManager.subscribe(gridId, (event) => {
      if (isTerminalGridEvent(event)) {
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      }
    });
  });
}

describe("Asset Locker API (task 3.2)", () => {
  const originalEnv = { ...process.env };
  let projectId = "";

  beforeEach(async () => {
    process.env = { ...originalEnv };
    process.env.MOCK_LLM = "true";
    process.env.MOCK_AI_PROVIDERS = "true";
    aiRegistry.setMockMode(true);
    gridStreamManager.resetAll();
    const project = await createProject({ title: "Asset Locker Test Project" });
    projectId = project.id;
    createdProjectIds.push(project.id);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    aiRegistry.setMockMode(null);
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const assetId of createdAssetIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "assets", assetId), { recursive: true, force: true });
    }
    for (const gridId of createdGridIds) {
      await fs.promises.rm(path.join(MEDIA_ROOT, "grids", gridId), { recursive: true, force: true });
    }
    await prisma.assetLockerItem.deleteMany({ where: { id: { in: [...createdAssetIds] } } });
    await prisma.project.deleteMany({ where: { id: { in: createdProjectIds } } });
  });

  describe("CRUD", () => {
    it("creates an asset, stores a real image under /media/assets/{id}/ and never a data: URL", async () => {
      const { res, json } = await postAsset({
        name: "  Captain Mara  ",
        category: "character",
        referenceImageUrl: await pngDataUrl({ r: 200, g: 30, b: 30 }, 3000, 1500),
        lockedVisualDna: { hair: "silver bob", jacket: "red flight jacket" },
      });
      expect(res.status).toBe(201);
      expect(json.data.name).toBe("Captain Mara");
      expect(json.data.referenceImageUrl).toMatch(new RegExp(`^/media/assets/${json.data.id}/reference\\.webp\\?v=`));
      expect(JSON.parse(json.data.lockedVisualDna)).toEqual({ hair: "silver bob", jacket: "red flight jacket" });

      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id: json.data.id } });
      expect(stored.referenceImageUrl.startsWith("data:")).toBe(false);
      expect(stored.cutoutImageUrl?.startsWith("data:")).toBe(false);

      const meta = await sharp(await fs.promises.readFile(mediaPath(json.data.referenceImageUrl))).metadata();
      expect(meta.format).toBe("webp");
      expect(meta.width).toBe(2048);
      expect(meta.height).toBe(1024);

      // character → background removed automatically
      expect(json.cutout.status).toBe("completed");
      expect(json.data.cutoutImageUrl).toMatch(new RegExp(`^/media/assets/${json.data.id}/cutout\\.png\\?v=`));
      const cutoutMeta = await sharp(await fs.promises.readFile(mediaPath(json.data.cutoutImageUrl))).metadata();
      expect(cutoutMeta.format).toBe("png");
      expect(cutoutMeta.hasAlpha).toBe(true);
    });

    it("skips the automatic cutout for environment assets and when told not to", async () => {
      const spy = vi.spyOn(aiRegistry, "removeBackground");
      const env = await postAsset({
        name: "Obsidian Canyon",
        category: "environment",
        referenceImageUrl: await pngDataUrl({ r: 10, g: 10, b: 30 }),
        lockedVisualDna: "black glass canyon walls, low fog",
      });
      expect(env.res.status).toBe(201);
      expect(env.json.cutout).toEqual({ status: "skipped" });
      expect(env.json.data.cutoutImageUrl).toBeNull();

      const product = await postAsset({
        name: "Fizz Can",
        category: "product",
        referenceImageUrl: await pngDataUrl({ r: 0, g: 120, b: 120 }),
        lockedVisualDna: "matte teal soda can",
        autoRemoveBackground: false,
      });
      expect(product.json.cutout).toEqual({ status: "skipped" });
      expect(spy).not.toHaveBeenCalled();
    });

    it("keeps the asset when the automatic cutout fails and reports why", async () => {
      vi.spyOn(aiRegistry, "removeBackground").mockRejectedValue(new Error("rmbg quota exceeded"));
      const { res, json } = await postAsset({
        name: "Bolt",
        category: "mascot",
        referenceImageUrl: await pngDataUrl({ r: 250, g: 220, b: 0 }),
        lockedVisualDna: "round yellow robot",
      });
      expect(res.status).toBe(201);
      expect(json.cutout.status).toBe("failed");
      expect(json.cutout.message).toContain("rmbg quota exceeded");
      expect(json.data.cutoutImageUrl).toBeNull();
      expect(await prisma.assetLockerItem.findUnique({ where: { id: json.data.id } })).not.toBeNull();
    });

    it("lists (with category filter), reads, updates and deletes", async () => {
      const a = await postAsset({
        name: "List Product",
        category: "product",
        referenceImageUrl: await pngDataUrl({ r: 1, g: 2, b: 3 }),
        lockedVisualDna: "chrome flask",
      });
      const b = await postAsset({
        name: "List Style",
        category: "style_dna",
        referenceImageUrl: await pngDataUrl({ r: 3, g: 2, b: 1 }),
        lockedVisualDna: "risograph print, two-colour",
      });
      const id = a.json.data.id as string;

      const all = await (await listAssetsRoute(new Request("http://localhost:3000/api/assets"))).json();
      const allIds = all.data.map((item: { id: string }) => item.id);
      expect(allIds).toContain(id);
      expect(allIds).toContain(b.json.data.id);

      const filtered = await (
        await listAssetsRoute(new Request("http://localhost:3000/api/assets?category=style_dna"))
      ).json();
      const filteredIds = filtered.data.map((item: { id: string }) => item.id);
      expect(filteredIds).toContain(b.json.data.id);
      expect(filteredIds).not.toContain(id);
      expect(filtered.data.every((item: { category: string }) => item.category === "style_dna")).toBe(true);

      const got = await getAssetRoute(new Request(`http://localhost:3000/api/assets/${id}`), params(id));
      expect(got.status).toBe(200);
      expect((await got.json()).data.name).toBe("List Product");

      const patched = await patchAssetRoute(
        jsonRequest(`http://localhost:3000/api/assets/${id}`, "PATCH", {
          name: "Renamed Flask",
          lockedVisualDna: "brushed chrome flask with cork",
        }),
        params(id)
      );
      expect(patched.status).toBe(200);
      const patchedJson = await patched.json();
      expect(patchedJson.data.name).toBe("Renamed Flask");
      expect(patchedJson.data.lockedVisualDna).toBe("brushed chrome flask with cork");
      expect(patchedJson.data.cutoutImageUrl).toBe(a.json.data.cutoutImageUrl);

      const referenceFile = mediaPath(a.json.data.referenceImageUrl);
      const cutoutFile = mediaPath(a.json.data.cutoutImageUrl);
      expect(fs.existsSync(referenceFile)).toBe(true);
      expect(fs.existsSync(cutoutFile)).toBe(true);

      const deleted = await deleteAssetRoute(new Request(`http://localhost:3000/api/assets/${id}`, { method: "DELETE" }), params(id));
      expect(deleted.status).toBe(200);
      expect((await deleted.json()).deletedId).toBe(id);
      expect(fs.existsSync(referenceFile)).toBe(false);
      expect(fs.existsSync(cutoutFile)).toBe(false);
      expect(fs.existsSync(path.join(MEDIA_ROOT, "assets", id))).toBe(false);
      const after = await getAssetRoute(new Request(`http://localhost:3000/api/assets/${id}`), params(id));
      expect(after.status).toBe(404);
    });

    it("replacing the reference image re-ingests it and drops the old cutout", async () => {
      const created = await postAsset({
        name: "Swap Hero",
        category: "character",
        referenceImageUrl: await pngDataUrl({ r: 9, g: 9, b: 9 }, 100, 100),
        lockedVisualDna: "grey coat",
      });
      const id = created.json.data.id as string;
      const oldCutout = mediaPath(created.json.data.cutoutImageUrl);
      expect(fs.existsSync(oldCutout)).toBe(true);

      const res = await patchAssetRoute(
        jsonRequest(`http://localhost:3000/api/assets/${id}`, "PATCH", {
          referenceImageUrl: await pngDataUrl({ r: 0, g: 255, b: 0 }, 640, 360),
        }),
        params(id)
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.cutoutImageUrl).toBeNull();
      expect(fs.existsSync(oldCutout)).toBe(false);
      const meta = await sharp(await fs.promises.readFile(mediaPath(json.data.referenceImageUrl))).metadata();
      expect([meta.width, meta.height]).toEqual([640, 360]);
    });
  });

  describe("validation and failures", () => {
    it("rejects bad create requests with 400", async () => {
      const image = await pngDataUrl({ r: 1, g: 1, b: 1 });
      const cases: Array<[string, unknown]> = [
        ["invalid category", { name: "X", category: "villain", referenceImageUrl: image, lockedVisualDna: "x" }],
        ["missing DNA", { name: "X", category: "character", referenceImageUrl: image }],
        ["blank DNA", { name: "X", category: "character", referenceImageUrl: image, lockedVisualDna: "   " }],
        ["empty DNA object", { name: "X", category: "character", referenceImageUrl: image, lockedVisualDna: {} }],
        ["blank name", { name: " ", category: "character", referenceImageUrl: image, lockedVisualDna: "x" }],
        ["missing image", { name: "X", category: "character", lockedVisualDna: "x" }],
        ["loopback URL", { name: "X", category: "character", referenceImageUrl: "https://127.0.0.1/a.png", lockedVisualDna: "x" }],
        ["metadata URL", { name: "X", category: "character", referenceImageUrl: "http://169.254.169.254/latest", lockedVisualDna: "x" }],
        ["file URL", { name: "X", category: "character", referenceImageUrl: "file:///etc/passwd", lockedVisualDna: "x" }],
        ["media traversal", { name: "X", category: "character", referenceImageUrl: "/media/../../.env", lockedVisualDna: "x" }],
        ["encoded media traversal", { name: "X", category: "character", referenceImageUrl: "/media/%2e%2e/%2e%2e/.env", lockedVisualDna: "x" }],
        ["malformed media encoding", { name: "X", category: "character", referenceImageUrl: "/media/%zz/a.png", lockedVisualDna: "x" }],
      ];
      const before = await prisma.assetLockerItem.count();
      for (const [label, body] of cases) {
        const { res } = await postAsset(body);
        expect(res.status, label).toBe(400);
      }
      expect(await prisma.assetLockerItem.count()).toBe(before);

      const badJson = await createAssetRoute(
        new Request("http://localhost:3000/api/assets", { method: "POST", body: "{not json" })
      );
      expect(badJson.status).toBe(400);
    });

    it("rejects bytes that are not a raster image with 422 and stores nothing", async () => {
      const before = await prisma.assetLockerItem.count();
      const text = await postAsset({
        name: "Not An Image",
        category: "product",
        referenceImageUrl: `data:image/png;base64,${Buffer.from("this is plain text, not a PNG").toString("base64")}`,
        lockedVisualDna: "x",
      });
      expect(text.res.status).toBe(422);
      expect(text.json.error).toContain("not a usable image");

      const svg = await postAsset({
        name: "SVG Document",
        category: "product",
        referenceImageUrl: `data:image/svg+xml;base64,${Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'
        ).toString("base64")}`,
        lockedVisualDna: "x",
      });
      expect(svg.res.status).toBe(422);

      const missing = await postAsset({
        name: "Missing Media",
        category: "product",
        referenceImageUrl: "/media/assets/does-not-exist/reference.webp",
        lockedVisualDna: "x",
      });
      expect(missing.res.status).toBe(422);
      expect(await prisma.assetLockerItem.count()).toBe(before);
    });

    it("blocks a public-looking host that resolves to a private address", async () => {
      const fetchFn = vi.fn();
      await expect(
        createAsset(
          {
            name: "Rebind",
            category: "product",
            referenceImageUrl: "https://assets.example.com/a.png",
            lockedVisualDna: "x",
          },
          { fetchFn: fetchFn as unknown as typeof fetch, resolveHost: async () => ["10.0.0.7"] }
        )
      ).rejects.toMatchObject({ status: 400 });
      expect(fetchFn).not.toHaveBeenCalled();
    });

    it("rejects invalid list filters and bad PATCH bodies", async () => {
      const list = await listAssetsRoute(new Request("http://localhost:3000/api/assets?category=villain"));
      expect(list.status).toBe(400);

      const created = await postAsset({
        name: "Patch Target",
        category: "environment",
        referenceImageUrl: await pngDataUrl({ r: 5, g: 5, b: 5 }),
        lockedVisualDna: "x",
      });
      const id = created.json.data.id as string;
      for (const body of [{}, { category: "villain" }, { name: "" }, { cutoutImageUrl: "/media/x.png" }, { referenceImageUrl: "http://localhost/a.png" }]) {
        const res = await patchAssetRoute(jsonRequest(`http://localhost:3000/api/assets/${id}`, "PATCH", body), params(id));
        expect(res.status, JSON.stringify(body)).toBe(400);
      }
      const notImage = await patchAssetRoute(
        jsonRequest(`http://localhost:3000/api/assets/${id}`, "PATCH", {
          referenceImageUrl: `data:image/png;base64,${Buffer.from("nope").toString("base64")}`,
        }),
        params(id)
      );
      expect(notImage.status).toBe(422);
      const still = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      expect(still.referenceImageUrl).toBe(created.json.data.referenceImageUrl);
    });

    it("returns 404 for an unknown asset on GET, PATCH, DELETE and remove-bg", async () => {
      const id = "asset_does_not_exist";
      const url = `http://localhost:3000/api/assets/${id}`;
      expect((await getAssetRoute(new Request(url), params(id))).status).toBe(404);
      expect((await patchAssetRoute(jsonRequest(url, "PATCH", { name: "x" }), params(id))).status).toBe(404);
      expect((await deleteAssetRoute(new Request(url, { method: "DELETE" }), params(id))).status).toBe(404);
      expect((await removeBgRoute(new Request(`${url}/remove-bg`, { method: "POST" }), params(id))).status).toBe(404);
    });
  });

  describe("POST /api/assets/[assetId]/remove-bg", () => {
    async function assetWithoutCutout(name: string) {
      const { json } = await postAsset({
        name,
        category: "product",
        referenceImageUrl: await pngDataUrl({ r: 40, g: 80, b: 160 }, 400, 300),
        lockedVisualDna: "blue bottle",
        autoRemoveBackground: false,
      });
      return json.data.id as string;
    }

    it("sends the stored reference inline to the provider and saves a PNG cutout with alpha", async () => {
      const id = await assetWithoutCutout("Cutout OK");
      const spy = vi.spyOn(aiRegistry, "removeBackground");

      const res = await removeBgRoute(new Request(`http://localhost:3000/api/assets/${id}/remove-bg`, { method: "POST" }), params(id));
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.cutout.status).toBe("completed");
      expect(json.data.cutoutImageUrl).toMatch(new RegExp(`^/media/assets/${id}/cutout\\.png\\?v=`));

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0][0].imageUrl.startsWith("data:image/webp;base64,")).toBe(true);

      const meta = await sharp(await fs.promises.readFile(mediaPath(json.data.cutoutImageUrl))).metadata();
      expect(meta.format).toBe("png");
      expect(meta.hasAlpha).toBe(true);
      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      expect(stored.cutoutImageUrl).toBe(json.data.cutoutImageUrl);
    });

    it("stores exactly the pixels the provider returned", async () => {
      const id = await assetWithoutCutout("Cutout Pixels");
      vi.spyOn(aiRegistry, "removeBackground").mockResolvedValue({
        cutoutImageUrl: await pngDataUrl({ r: 255, g: 0, b: 0 }, 400, 300, 0.5),
        provider: "fal",
        model: "fal-ai/bria-rmbg",
        latencyMs: 1,
        estimatedUsd: 0,
      });
      const { asset, cutout } = await removeAssetBackground(id);
      expect(cutout).toEqual({ status: "completed", provider: "fal", model: "fal-ai/bria-rmbg" });
      const { data, info } = await sharp(await fs.promises.readFile(mediaPath(asset.cutoutImageUrl!)))
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect([info.width, info.height, info.channels]).toEqual([400, 300, 4]);
      expect([data[0], data[1], data[2]]).toEqual([255, 0, 0]);
      expect(data[3]).toBeGreaterThan(120);
      expect(data[3]).toBeLessThan(135);
    });

    it("returns 502 and changes nothing when the provider fails", async () => {
      const id = await assetWithoutCutout("Cutout Provider Down");
      vi.spyOn(aiRegistry, "removeBackground").mockRejectedValue(new Error("[Fal.ai] Background removal failed (503)"));
      const res = await removeBgRoute(new Request(`http://localhost:3000/api/assets/${id}/remove-bg`, { method: "POST" }), params(id));
      expect(res.status).toBe(502);
      expect((await res.json()).error).toContain("Background removal failed (503)");
      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      expect(stored.cutoutImageUrl).toBeNull();
      expect(fs.existsSync(path.join(MEDIA_ROOT, "assets", id, "cutout.png"))).toBe(false);
    });

    it("returns 502 when the provider result has no transparency, is not an image, or cannot be loaded", async () => {
      const id = await assetWithoutCutout("Cutout Bad Result");
      const base = { provider: "fal" as const, model: "fal-ai/bria-rmbg", latencyMs: 1, estimatedUsd: 0 };
      const results = [
        await pngDataUrl({ r: 1, g: 2, b: 3 }, 400, 300), // no alpha channel
        await pngDataUrl({ r: 1, g: 2, b: 3 }, 400, 300, 1), // alpha channel, fully opaque
        `data:image/png;base64,${Buffer.from("garbage").toString("base64")}`,
        "http://169.254.169.254/latest/meta-data", // refused by the SSRF guard
      ];
      for (const cutoutImageUrl of results) {
        vi.spyOn(aiRegistry, "removeBackground").mockResolvedValue({ ...base, cutoutImageUrl });
        const res = await removeBgRoute(new Request(`http://localhost:3000/api/assets/${id}/remove-bg`, { method: "POST" }), params(id));
        expect(res.status, cutoutImageUrl.slice(0, 40)).toBe(502);
        expect((await res.json()).error).toContain("unusable cutout");
      }
      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      expect(stored.cutoutImageUrl).toBeNull();
      expect(fs.existsSync(path.join(MEDIA_ROOT, "assets", id, "cutout.png"))).toBe(false);
    });

    it("keeps the previous cutout when a retry fails", async () => {
      const id = await assetWithoutCutout("Cutout Retry");
      const first = await removeAssetBackground(id);
      vi.spyOn(aiRegistry, "removeBackground").mockRejectedValue(new Error("down"));
      await expect(removeAssetBackground(id)).rejects.toBeInstanceOf(AssetRequestError);
      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      expect(stored.cutoutImageUrl).toBe(first.asset.cutoutImageUrl);
      expect(fs.existsSync(mediaPath(first.asset.cutoutImageUrl!))).toBe(true);
    });

    it("works against an injected media store", async () => {
      const rootDir = await fs.promises.mkdtemp(path.join(process.cwd(), "public", "media", "tmp-assets-"));
      try {
        const mediaStore = new LocalMediaStore({ rootDir });
        const { asset, cutout } = await createAsset(
          {
            name: "Injected Store",
            category: "character",
            referenceImageUrl: await pngDataUrl({ r: 7, g: 7, b: 7 }),
            lockedVisualDna: "x",
          },
          { mediaStore }
        );
        createdAssetIds.add(asset.id);
        expect(cutout.status).toBe("completed");
        expect(fs.existsSync(path.join(rootDir, "assets", asset.id, "reference.webp"))).toBe(true);
        expect(fs.existsSync(path.join(rootDir, "assets", asset.id, "cutout.png"))).toBe(true);
        expect(fs.existsSync(path.join(MEDIA_ROOT, "assets", asset.id))).toBe(false);
      } finally {
        await fs.promises.rm(rootDir, { recursive: true, force: true });
      }
    });
  });

  describe("asset deleted while another request is still working on it", () => {
    const assetDir = (id: string) => path.join(MEDIA_ROOT, "assets", id);

    async function plainAsset(name: string) {
      const { json } = await postAsset({
        name,
        category: "product",
        referenceImageUrl: await pngDataUrl({ r: 200, g: 100, b: 50 }, 200, 200),
        lockedVisualDna: "orange box",
        autoRemoveBackground: false,
      });
      return json.data.id as string;
    }

    const deleteNow = async (id: string) => {
      const res = await deleteAssetRoute(jsonRequest(`http://localhost:3000/api/assets/${id}`, "DELETE"), params(id));
      expect(res.status).toBe(200);
    };

    it("remove-bg answers 404 and leaves no cutout when the asset is deleted during the provider call", async () => {
      const id = await plainAsset("Race Cutout");
      const cutoutImageUrl = await pngDataUrl({ r: 255, g: 0, b: 0 }, 200, 200, 0.5);
      vi.spyOn(aiRegistry, "removeBackground").mockImplementation(async () => {
        await deleteNow(id);
        return { cutoutImageUrl, provider: "fal", model: "fal-ai/bria-rmbg", latencyMs: 1, estimatedUsd: 0 };
      });

      const res = await removeBgRoute(new Request(`http://localhost:3000/api/assets/${id}/remove-bg`, { method: "POST" }), params(id));
      expect(res.status).toBe(404);
      const error = (await res.json()).error as string;
      expect(error).toBe(`Asset locker item "${id}" not found`);
      expect(fs.existsSync(assetDir(id))).toBe(false);
      expect(await prisma.assetLockerItem.findUnique({ where: { id } })).toBeNull();
    });

    it("PATCH with a new reference answers 404 and leaves no file when the asset is deleted before the row update", async () => {
      const id = await plainAsset("Race Reference");
      const originalSave = LocalMediaStore.prototype.save;
      vi.spyOn(LocalMediaStore.prototype, "save").mockImplementation(async function (this: LocalMediaStore, ...args) {
        // The DELETE completes (row and files gone) just before this request writes its new reference.
        if (args[0] === `assets/${id}/reference.webp`) await deleteNow(id);
        return originalSave.apply(this, args);
      });

      const res = await patchAssetRoute(
        jsonRequest(`http://localhost:3000/api/assets/${id}`, "PATCH", {
          name: "Renamed",
          referenceImageUrl: await pngDataUrl({ r: 0, g: 0, b: 255 }, 300, 300),
        }),
        params(id)
      );
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe(`Asset locker item "${id}" not found`);
      expect(fs.existsSync(assetDir(id))).toBe(false);
    });

    it("PATCH of text fields answers 404 when the asset is deleted between lookup and update", async () => {
      const id = await plainAsset("Race Rename");
      const stored = await prisma.assetLockerItem.findUniqueOrThrow({ where: { id } });
      await deleteNow(id);
      // The service's existence check saw the row; the delete landed before its update.
      vi.spyOn(assetRepository, "getAssetLockerItemById").mockResolvedValueOnce(stored);
      await expect(updateAsset(id, { name: "Renamed" })).rejects.toMatchObject({
        status: 404,
        message: `Asset locker item "${id}" not found`,
      });
    });

    it("two DELETEs sent together give one 200 and one 404, never a 500", async () => {
      const id = await plainAsset("Race Double Delete");
      const send = () => deleteAssetRoute(jsonRequest(`http://localhost:3000/api/assets/${id}`, "DELETE"), params(id));
      const statuses = (await Promise.all([send(), send()])).map((res) => res.status).sort();
      expect(statuses).toEqual([200, 404]);
      expect(fs.existsSync(assetDir(id))).toBe(false);
    });

    it("a save racing the removal of its now-empty directory still writes the file", async () => {
      const rootDir = await fs.promises.mkdtemp(path.join(MEDIA_ROOT, "tmp-race-"));
      try {
        const store = new LocalMediaStore({ rootDir });
        for (let round = 0; round < 40; round++) {
          await store.save("assets/x/reference.webp", Buffer.from("a"));
          const [, saved] = await Promise.all([
            store.delete("assets/x/reference.webp"),
            store.save("assets/x/cutout.png", Buffer.from("b")),
          ]);
          expect(saved.key).toBe("assets/x/cutout.png");
          expect(fs.existsSync(path.join(rootDir, "assets", "x", "cutout.png"))).toBe(true);
          await store.delete("assets/x/cutout.png");
        }
      } finally {
        await fs.promises.rm(rootDir, { recursive: true, force: true });
      }
    });
  });

  describe("grid generation with asset tokens and per-frame presence", () => {
    async function threeAssets() {
      const make = async (name: string, category: string, dna: string) => {
        const { json } = await postAsset({
          name,
          category,
          referenceImageUrl: await pngDataUrl({ r: 90, g: 90, b: 90 }, 64, 64),
          lockedVisualDna: dna,
          autoRemoveBackground: false,
        });
        return json.data.id as string;
      };
      return {
        hero: await make("Captain Mara", "character", "DNA_HERO silver bob haircut"),
        robot: await make("Bolt", "mascot", "DNA_ROBOT round yellow robot"),
        can: await make("Fizz Can", "product", "DNA_CAN matte teal soda can"),
      };
    }

    function postGenerate(body: Record<string, unknown>) {
      return generateGridPost(jsonRequest("http://localhost:3000/api/grids/generate", "POST", body));
    }

    it("stores the rules and writes only the present tokens into each frame prompt", async () => {
      const ids = await threeAssets();
      const res = await postGenerate({
        projectId,
        userPrompt: "Soda launch ad on a rooftop",
        assetLockerTokens: [
          { assetId: ids.hero, frames: [3, 1, 2] },
          { assetId: ids.robot, frames: [3, 4] },
          { assetId: ids.can },
        ],
      });
      expect(res.status).toBe(201);
      const json = await res.json();
      await waitForTerminal(json.gridId);

      const expectedRules = [
        { assetId: ids.hero, frames: [1, 2, 3] },
        { assetId: ids.robot, frames: [3, 4] },
        { assetId: ids.can, frames: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
      ];
      expect(json.assetPresence).toEqual(expectedRules);
      expect(json.notice).toBeUndefined();

      const gridRes = await getGridRoute(new Request(`http://localhost:3000/api/grids/${json.gridId}`), {
        params: Promise.resolve({ gridId: json.gridId }),
      });
      const grid = (await gridRes.json()).data;
      expect(JSON.parse(grid.assetPresenceJson)).toEqual(expectedRules);
      expect(JSON.parse(grid.assetTokenIds)).toEqual([ids.hero, ids.robot, ids.can]);
      expect(grid.frames).toHaveLength(9);
      for (const frame of grid.frames as Array<{ frameIndex: number; generationPrompt: string }>) {
        const label = `frame ${frame.frameIndex}`;
        expect(frame.generationPrompt.includes("DNA_HERO"), label).toBe([1, 2, 3].includes(frame.frameIndex));
        expect(frame.generationPrompt.includes("DNA_ROBOT"), label).toBe([3, 4].includes(frame.frameIndex));
        expect(frame.generationPrompt.includes("DNA_CAN"), label).toBe(true);
        if (frame.frameIndex >= 5) {
          expect(frame.generationPrompt, label).toContain(
            "Must NOT appear in this frame: Captain Mara (character), Bolt (mascot)."
          );
        }
      }
    });

    it("treats assetLockerTokenIds as all-frames shorthand and keeps an environment asset's type", async () => {
      const { json: env } = await postAsset({
        name: "Obsidian Canyon",
        category: "environment",
        referenceImageUrl: await pngDataUrl({ r: 10, g: 10, b: 30 }, 64, 64),
        lockedVisualDna: "DNA_ENV black glass canyon",
      });
      const res = await postGenerate({ projectId, userPrompt: "Explorer walks", assetLockerTokenIds: [env.data.id] });
      expect(res.status).toBe(201);
      const json = await res.json();
      await waitForTerminal(json.gridId);
      expect(json.assetPresence).toEqual([{ assetId: env.data.id, frames: [1, 2, 3, 4, 5, 6, 7, 8, 9] }]);
      for (const frame of json.plan.frames as Array<{ generation_prompt: string }>) {
        expect(frame.generation_prompt).toContain("Obsidian Canyon (environment) — DNA_ENV black glass canyon");
      }
    });

    it("tells the caller that the anchor frame shows the reference image as supplied", async () => {
      const ids = await threeAssets();
      const res = await postGenerate({
        projectId,
        referenceImageUrl: await pngDataUrl({ r: 200, g: 0, b: 0 }, 128, 72),
        anchorSlot: 2,
        assetLockerTokens: [{ assetId: ids.hero, frames: [5] }],
      });
      expect(res.status).toBe(201);
      const json = await res.json();
      await waitForTerminal(json.gridId);
      expect(json.notice).toContain("Frame 2 shows the reference image exactly as supplied");
    });

    it("rejects invalid token requests before creating a grid", async () => {
      const ids = await threeAssets();
      const { json: fourth } = await postAsset({
        name: "Fourth",
        category: "style_dna",
        referenceImageUrl: await pngDataUrl({ r: 1, g: 1, b: 1 }, 64, 64),
        lockedVisualDna: "x",
      });
      const legacy = await createAssetLockerItem({
        name: "Legacy",
        // a row written before categories were validated
        category: "vehicle" as "character",
        referenceImageUrl: "https://example.com/legacy.png",
        lockedVisualDna: "x",
      });
      createdAssetIds.add(legacy.id);

      const base = { projectId, userPrompt: "Bad request" };
      const cases: Array<[string, Record<string, unknown>, number]> = [
        ["4 tokens", { assetLockerTokens: [ids.hero, ids.robot, ids.can, fourth.data.id].map((assetId) => ({ assetId })) }, 400],
        ["4 ids", { assetLockerTokenIds: [ids.hero, ids.robot, ids.can, fourth.data.id] }, 400],
        ["duplicate token", { assetLockerTokens: [{ assetId: ids.hero }, { assetId: ids.hero, frames: [1] }] }, 400],
        ["duplicate id", { assetLockerTokenIds: [ids.hero, ids.hero] }, 400],
        ["frame 0", { assetLockerTokens: [{ assetId: ids.hero, frames: [0] }] }, 400],
        ["frame 10", { assetLockerTokens: [{ assetId: ids.hero, frames: [10] }] }, 400],
        ["fractional frame", { assetLockerTokens: [{ assetId: ids.hero, frames: [1.5] }] }, 400],
        ["repeated frame", { assetLockerTokens: [{ assetId: ids.hero, frames: [2, 2] }] }, 400],
        ["empty frames", { assetLockerTokens: [{ assetId: ids.hero, frames: [] }] }, 400],
        ["both fields", { assetLockerTokens: [{ assetId: ids.hero }], assetLockerTokenIds: [ids.robot] }, 400],
        ["blank asset id", { assetLockerTokens: [{ assetId: "  " }] }, 400],
        ["unknown asset", { assetLockerTokens: [{ assetId: "asset_missing" }] }, 404],
        ["unknown id", { assetLockerTokenIds: ["asset_missing"] }, 404],
        ["unsupported stored category", { assetLockerTokenIds: [legacy.id] }, 422],
      ];
      const before = await prisma.gridGeneration.count({ where: { projectId } });
      for (const [label, extra, status] of cases) {
        const res = await postGenerate({ ...base, ...extra });
        expect(res.status, label).toBe(status);
      }
      expect(await prisma.gridGeneration.count({ where: { projectId } })).toBe(before);
    });

    it("still generates for a grid whose asset was deleted afterwards (ids kept as history)", async () => {
      const ids = await threeAssets();
      const res = await postGenerate({ projectId, userPrompt: "History", assetLockerTokens: [{ assetId: ids.hero, frames: [9] }] });
      const json = await res.json();
      await waitForTerminal(json.gridId);
      const del = await deleteAssetRoute(new Request(`http://localhost:3000/api/assets/${ids.hero}`, { method: "DELETE" }), params(ids.hero));
      expect(del.status).toBe(200);
      const grid = await prisma.gridGeneration.findUniqueOrThrow({ where: { id: json.gridId } });
      expect(JSON.parse(grid.assetPresenceJson)).toEqual([{ assetId: ids.hero, frames: [9] }]);
      expect(grid.status).toBe("completed");
    });
  });
});
