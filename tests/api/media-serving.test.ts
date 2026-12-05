import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { GET as mediaRoute } from "@/app/media/[...path]/route";
import { parseByteRange, parseMediaKey, serveMediaFile } from "@/lib/storage/media-http";
import { LocalMediaStore, MediaStore, getMediaStore } from "@/lib/storage/media-store";

let sandbox: string;
let rootDir: string;
let store: LocalMediaStore;
const SECRET = "SECRET_VALUE=do-not-leak";

const get = (segments: string[], headers?: Record<string, string>, mediaStore: MediaStore = store) =>
  serveMediaFile(new Request("http://localhost:3000/media/x", { headers }), segments, { mediaStore });

async function body(res: Response) {
  return Buffer.from(await res.arrayBuffer());
}

beforeAll(async () => {
  sandbox = await fs.promises.mkdtemp(path.join(os.tmpdir(), "gridforge-media-"));
  rootDir = path.join(sandbox, "media");
  await fs.promises.mkdir(rootDir, { recursive: true });
  // Files a traversal would be after: next to the root, and in a directory sharing its name prefix.
  await fs.promises.writeFile(path.join(sandbox, ".env"), SECRET);
  await fs.promises.mkdir(path.join(sandbox, "media-old"), { recursive: true });
  await fs.promises.writeFile(path.join(sandbox, "media-old", "secret.png"), SECRET);
  store = new LocalMediaStore({ rootDir });
});

afterAll(async () => {
  await fs.promises.rm(sandbox, { recursive: true, force: true });
});

describe("parseMediaKey", () => {
  it("joins ordinary segments", () => {
    expect(parseMediaKey(["grids", "abc", "tile-1.webp"])).toBe("grids/abc/tile-1.webp");
  });

  it.each([
    [[]],
    [[""]],
    [["."]],
    [[".."]],
    [["..", ".env"]],
    [[".env"]],
    [["assets", ".hidden", "a.png"]],
    [["assets", "%2e%2e", "a.png"]],
    [["assets", "..\\..\\.env"]],
    [["assets", "../../.env"]],
    [["assets", "a..b.png"]],
    [["assets", "a\u0000.png"]],
    [["assets", "a\n.png"]],
  ])("refuses %j", (segments) => {
    expect(parseMediaKey(segments)).toBeNull();
  });
});

describe("parseByteRange", () => {
  it("handles the single-range forms", () => {
    expect(parseByteRange("bytes=0-3", 10)).toEqual({ start: 0, end: 3 });
    expect(parseByteRange("bytes=4-", 10)).toEqual({ start: 4, end: 9 });
    expect(parseByteRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 });
    expect(parseByteRange("bytes=-30", 10)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=2-999", 10)).toEqual({ start: 2, end: 9 });
  });

  it("ignores absent, foreign-unit and multi-range headers", () => {
    expect(parseByteRange(null, 10)).toBe("ignore");
    expect(parseByteRange("items=0-1", 10)).toBe("ignore");
    expect(parseByteRange("bytes=0-1,4-5", 10)).toBe("ignore");
  });

  it("reports malformed and out-of-bounds ranges", () => {
    expect(parseByteRange("bytes=10-", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=5-2", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=abc", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=-0", 10)).toBe("unsatisfiable");
    expect(parseByteRange("bytes=0-", 0)).toBe("unsatisfiable");
  });
});

describe("serveMediaFile", () => {
  it("serves png, webp and mp4 with exact bytes and content type", async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const webp = await sharp(png).webp().toBuffer();
    const mp4 = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4]);
    await store.save("grids/g1/tile-1.png", png);
    await store.save("grids/g1/tile-1.webp", webp);
    await store.save("video/clip.mp4", mp4);

    for (const [segments, bytes, type] of [
      [["grids", "g1", "tile-1.png"], png, "image/png"],
      [["grids", "g1", "tile-1.webp"], webp, "image/webp"],
      [["video", "clip.mp4"], mp4, "video/mp4"],
    ] as const) {
      const res = await get([...segments]);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(res.headers.get("content-length")).toBe(String(bytes.byteLength));
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("cache-control")).toBe("no-cache");
      expect((await body(res)).equals(bytes)).toBe(true);
    }
  });

  it("serves a file written after the store was created, and its replacement", async () => {
    expect((await get(["late", "a.json"])).status).toBe(404);
    await store.save("late/a.json", Buffer.from('{"v":1}'));
    const first = await get(["late", "a.json"]);
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/json");
    expect(await first.text()).toBe('{"v":1}');

    await store.save("late/a.json", Buffer.from('{"v":2}'));
    const second = await get(["late", "a.json"], { "If-None-Match": first.headers.get("etag")! });
    expect(second.status).toBe(200);
    expect(await second.text()).toBe('{"v":2}');
  });

  it("answers 404 JSON for an unknown file and for a directory", async () => {
    const res = await get(["nope", "missing.png"]);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Media file not found" });
    await store.save("dir/inner/file.png", Buffer.from("x"));
    expect((await get(["dir", "inner"])).status).toBe(404);
    expect((await get(["dir", "inner", "file.png", "deeper"])).status).toBe(404);
  });

  it.each([
    [[".."]],
    [["..", ".env"]],
    [[".env"]],
    [["assets", "%2e%2e", "%2e%2e", ".env"]],
    [["..\\.env"]],
    [["assets", "../../.env"]],
    [[]],
  ])("answers 400 without file contents for %j", async (segments) => {
    const res = await get(segments);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(sandbox);
  });

  it("does not read a sibling directory that shares the root's name prefix", async () => {
    const sibling = new LocalMediaStore({ rootDir: path.join(sandbox, "med") });
    await expect(sibling.get("ia-old/secret.png")).rejects.toThrow(/not found/i);
    // Reaching it through the real root needs "..", which the store itself refuses.
    await expect(store.get("../media-old/secret.png")).rejects.toThrow(/traversal/i);
    await expect(store.exists("../media-old/secret.png")).rejects.toThrow(/traversal/i);
  });

  it("answers 404 for a symlink that points outside the media root", async () => {
    await fs.promises.mkdir(path.join(rootDir, "links"), { recursive: true });
    await fs.promises.symlink(path.join(sandbox, ".env"), path.join(rootDir, "links", "env.txt"));
    await fs.promises.symlink(path.join(sandbox, "media-old"), path.join(rootDir, "links", "old"));
    for (const segments of [["links", "env.txt"], ["links", "old", "secret.png"]]) {
      const res = await get(segments);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain(SECRET);
    }
    // A symlink that stays inside the root is still readable.
    await store.save("links/real.txt", Buffer.from("inside"));
    await fs.promises.symlink(path.join(rootDir, "links", "real.txt"), path.join(rootDir, "links", "alias.txt"));
    const ok = await get(["links", "alias.txt"]);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("inside");
  });

  it("sends a sha1 ETag and answers 304 to a matching If-None-Match", async () => {
    const bytes = Buffer.from("etag-me");
    await store.save("etag/a.png", bytes);
    const res = await get(["etag", "a.png"]);
    const etag = res.headers.get("etag");
    expect(etag).toBe(`"${createHash("sha1").update(bytes).digest("hex")}"`);

    for (const header of [etag!, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const cached = await get(["etag", "a.png"], { "If-None-Match": header });
      expect(cached.status).toBe(304);
      expect(cached.headers.get("etag")).toBe(etag);
      expect((await body(cached)).byteLength).toBe(0);
    }
    expect((await get(["etag", "a.png"], { "If-None-Match": '"stale"' })).status).toBe(200);
  });

  it("answers single byte ranges with 206 and bad ones with 416", async () => {
    const bytes = Buffer.from("0123456789");
    await store.save("range/clip.mp4", bytes);
    const seg = ["range", "clip.mp4"];

    const mid = await get(seg, { Range: "bytes=2-5" });
    expect(mid.status).toBe(206);
    expect(mid.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(mid.headers.get("content-length")).toBe("4");
    expect(await mid.text()).toBe("2345");

    const open = await get(seg, { Range: "bytes=7-" });
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe("bytes 7-9/10");
    expect(await open.text()).toBe("789");

    const suffix = await get(seg, { Range: "bytes=-3" });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("789");

    for (const header of ["bytes=10-", "bytes=20-30", "bytes=5-2", "bytes=x-y"]) {
      const bad = await get(seg, { Range: header });
      expect(bad.status).toBe(416);
      expect(bad.headers.get("content-range")).toBe("bytes */10");
    }

    const multi = await get(seg, { Range: "bytes=0-1,4-5" });
    expect(multi.status).toBe(200);
    expect(await multi.text()).toBe("0123456789");
  });

  it("sandboxes SVG and forces download for unknown extensions", async () => {
    await store.save("svg/logo.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
    const svg = await get(["svg", "logo.svg"]);
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(svg.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");

    await store.save("misc/page.html", Buffer.from("<script>alert(1)</script>"));
    const html = await get(["misc", "page.html"]);
    expect(html.headers.get("content-type")).toBe("application/octet-stream");
    expect(html.headers.get("content-disposition")).toBe("attachment");
    expect((await get(["grids", "g1", "tile-1.png"])).headers.get("content-security-policy")).toBeNull();
  });

  it("answers a generic 500 without the filesystem path when the read fails", async () => {
    const broken: MediaStore = {
      ...({} as MediaStore),
      get: async () => {
        throw Object.assign(new Error(`EACCES: permission denied, open '${rootDir}/x.png'`), { code: "EACCES" });
      },
    };
    const res = await get(["x.png"], undefined, broken);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: "Media file could not be read" });
    expect(text).not.toContain(rootDir);
  });
});

describe("GET /media/[...path]", () => {
  const previousDriver = process.env.STORAGE_DRIVER;
  const key = `route-test-${process.pid}/hello.png`;

  afterEach(async () => {
    if (previousDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = previousDriver;
    await getMediaStore("local").delete(key);
  });

  const call = (segments: string[]) =>
    mediaRoute(new Request(`http://localhost:3000/media/${segments.join("/")}`), {
      params: Promise.resolve({ path: segments }),
    });

  it("serves a file saved through the default local store", async () => {
    process.env.STORAGE_DRIVER = "local";
    const bytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#00ff00" } }).png().toBuffer();
    const saved = await getMediaStore("local").save(key, bytes);
    expect(saved.url).toBe(`/media/${key}`);

    const res = await call(key.split("/"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect((await body(res)).equals(bytes)).toBe(true);

    expect((await call(["..", ".env"])).status).toBe(400);
    expect((await call(["route-test-missing", "x.png"])).status).toBe(404);
  });

  it("answers 404 when the storage driver is s3", async () => {
    await getMediaStore("local").save(key, Buffer.from("local-file"));
    process.env.STORAGE_DRIVER = "s3";
    const res = await call(key.split("/"));
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("local-file");
  });
});
