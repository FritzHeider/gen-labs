import path from "node:path";
import { Readable } from "node:stream";
import { ZipArchive } from "archiver";
import { getGridById } from "@/lib/db/repositories/grid-repository";
import { getMediaStore, MediaStore } from "@/lib/storage/media-store";
import { gridStreamManager } from "./grid-events";
import { GridRequestError } from "./presets";
import { DerivedOutput, derivedFileName, isCurrentDerivedUrl } from "./derived-plan";
import {
  exportFileName,
  isUpscaleStale,
  isUpscaleTier,
  pickBestUpscale,
  slugifyShotType,
} from "./upscale-plan";

export const ZIP_INCLUDE_MODES = ["best", "tiles", "upscales"] as const;
export type ZipIncludeMode = (typeof ZIP_INCLUDE_MODES)[number];

export function isZipIncludeMode(value: unknown): value is ZipIncludeMode {
  return typeof value === "string" && (ZIP_INCLUDE_MODES as readonly string[]).includes(value);
}

/** One picture of the archive as `manifest.json` lists it. */
export interface GridZipManifestFile {
  name: string;
  slot: number;
  frameId: string;
  /** "depth" is the tile's 16-bit depth map, "cutout" its transparent subject cutout. */
  source: "tile" | "upscale" | "depth" | "cutout";
  /** "1K" | "2K" | "4K" for an upscale, null otherwise. */
  resolutionTier: string | null;
  format: string;
  width: number;
  height: number;
  faceEnhance: boolean;
  shotType: string;
  prompt: string;
}

export interface GridZipManifest {
  gridId: string;
  include: ZipIncludeMode;
  userPrompt: string;
  aspectRatio: string;
  createdAt: string;
  contactSheet: string | null;
  files: GridZipManifestFile[];
}

interface ZipEntry {
  name: string;
  /** Storage key of the file. */
  key: string;
}

export interface GridZipPlan {
  fileName: string;
  manifest: GridZipManifest;
  /** Stored files in archive order; `manifest.json` is added after them. */
  entries: ZipEntry[];
}

export interface GridZip {
  fileName: string;
  manifest: GridZipManifest;
  /** The archive bytes; files are read from storage one at a time as the stream is consumed. */
  stream: ReadableStream<Uint8Array>;
}

export interface GridZipOptions {
  mediaStore?: MediaStore;
}

type GridRecord = NonNullable<Awaited<ReturnType<typeof getGridById>>>;

/** Storage key behind a stored picture URL (`/media/{key}` or the store's own URL of that key). */
function storageKeyOf(url: string, mediaStore: MediaStore): string | null {
  const clean = url.split(/[?#]/)[0];
  if (clean.startsWith("/media/")) {
    try {
      return decodeURIComponent(clean.slice("/media/".length));
    } catch {
      return null;
    }
  }
  const at = clean.search(/\/(grids|upscales|derived)\//);
  if (at < 0) return null;
  const key = clean.slice(at + 1);
  return mediaStore.getUrl(key) === clean ? key : null;
}

function extensionOf(url: string, fallback: string): string {
  const ext = path.extname(url.split(/[?#]/)[0]).replace(/^\./, "").toLowerCase();
  return ext || fallback;
}

/**
 * Decides which stored files go into the archive and what they are called. Pure apart from reading
 * the grid record it is given.
 *
 * Throws GridRequestError 409 when the grid is generating, has no tile with a picture, or (mode
 * `upscales`) has no current upscale; 500 when a picture's URL does not point into the storage.
 */
export function planGridZip(grid: GridRecord, include: ZipIncludeMode, mediaStore: MediaStore): GridZipPlan {
  const frames = [...grid.frames].sort((a, b) => a.frameIndex - b.frameIndex).filter((frame) => frame.imageUrl);
  if (frames.length === 0) {
    throw new GridRequestError(409, `Grid "${grid.id}" has no tile with a picture to download`);
  }

  const files: GridZipManifestFile[] = [];
  const entries: ZipEntry[] = [];
  const taken = new Set<string>();
  const add = (file: Omit<GridZipManifestFile, "name">, url: string, proposedName: string) => {
    const key = storageKeyOf(url, mediaStore);
    if (!key) {
      throw new Error(`Picture "${url.slice(0, 200)}" of grid "${grid.id}" is not a stored media file`);
    }
    let name = proposedName;
    for (let n = 2; taken.has(name); n++) {
      name = proposedName.replace(/(\.[^.]+)$/, `_${n}$1`);
    }
    taken.add(name);
    files.push({ ...file, name });
    entries.push({ name, key });
  };

  for (const frame of frames) {
    const common = {
      slot: frame.frameIndex,
      frameId: frame.id,
      shotType: frame.shotType,
      prompt: frame.generationPrompt,
    };
    const addTile = () => {
      const ext = extensionOf(frame.imageUrl, "webp");
      add(
        {
          ...common,
          source: "tile",
          resolutionTier: null,
          format: ext,
          width: frame.width,
          height: frame.height,
          faceEnhance: false,
        },
        frame.imageUrl,
        exportFileName({ slot: frame.frameIndex, shotType: frame.shotType, tier: "tile", ext })
      );
    };
    const addUpscale = (row: (typeof frame.upscales)[number]) => {
      add(
        {
          ...common,
          source: "upscale",
          resolutionTier: row.resolutionTier,
          format: row.format,
          width: row.width,
          height: row.height,
          faceEnhance: row.faceEnhance,
        },
        row.imageUrl,
        exportFileName({
          slot: frame.frameIndex,
          shotType: frame.shotType,
          tier: isUpscaleTier(row.resolutionTier) ? row.resolutionTier : "tile",
          faceEnhance: row.faceEnhance,
          ext: row.format,
        })
      );
    };

    // The depth map / cutout of the picture the tile shows now, when one is stored
    const addDerived = (output: DerivedOutput, url: string | null) => {
      if (!isCurrentDerivedUrl(url, frame.id, frame.imageUrl, output)) return;
      add(
        {
          ...common,
          source: output,
          resolutionTier: null,
          format: "png",
          width: frame.width,
          height: frame.height,
          faceEnhance: false,
        },
        url,
        derivedFileName(frame.frameIndex, slugifyShotType(frame.shotType), output)
      );
    };

    if (include === "tiles") {
      addTile();
    } else if (include === "best") {
      const best = pickBestUpscale(frame.upscales, frame.imageUrl);
      if (best) addUpscale(best);
      else addTile();
      addDerived("depth", frame.depthMapUrl);
      addDerived("cutout", frame.cutoutImageUrl);
    } else {
      [...frame.upscales]
        .filter((row) => !isUpscaleStale(row.upscaleConfigJson, frame.imageUrl))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .forEach(addUpscale);
    }
  }

  if (include === "upscales" && files.length === 0) {
    throw new GridRequestError(409, `Grid "${grid.id}" has no current upscale to download`);
  }

  let contactSheet: string | null = null;
  if (grid.compositeGridUrl) {
    const key = storageKeyOf(grid.compositeGridUrl, mediaStore);
    if (key) {
      contactSheet = `contact_sheet.${extensionOf(grid.compositeGridUrl, "webp")}`;
      entries.push({ name: contactSheet, key });
    }
  }

  return {
    fileName: `gridforge_${grid.id.slice(-8)}_${include}.zip`,
    manifest: {
      gridId: grid.id,
      include,
      userPrompt: grid.userPrompt,
      aspectRatio: grid.aspectRatio,
      createdAt: new Date().toISOString(),
      contactSheet,
      files,
    },
    entries,
  };
}

/** Appends one entry and resolves when the archive has taken it in (or rejects when it failed). */
function appendEntry(archive: ZipArchive, data: Buffer, name: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      archive.off("entry", done);
      archive.off("error", failed);
      resolve();
    };
    const failed = (error: Error) => {
      archive.off("entry", done);
      archive.off("error", failed);
      reject(error);
    };
    archive.once("entry", done);
    archive.once("error", failed);
    archive.append(data, { name });
  });
}

/**
 * Opens a ZIP of a grid's pictures (task 5.1): the chosen picture files (mode `best` adds each
 * tile's current depth map and cutout, task 5.2), the contact sheet when
 * the grid has one, and `manifest.json`. Entries are stored without compression (the pictures are
 * compressed already) and read from storage one at a time while the stream is consumed, so nine 4K
 * files are never in memory together.
 *
 * Every file is checked to exist before the stream is returned, so a missing file is an error
 * response and not a cut-off archive.
 *
 * Throws GridRequestError: 404 unknown grid, 409 grid generating / nothing to download; any other
 * error (a missing file) is a server error.
 */
export async function openGridZip(gridId: string, include: ZipIncludeMode, options?: GridZipOptions): Promise<GridZip> {
  const grid = await getGridById(gridId);
  if (!grid) {
    throw new GridRequestError(404, `Grid with ID "${gridId}" not found`);
  }
  if (grid.status === "generating" || gridStreamManager.isActive(gridId)) {
    throw new GridRequestError(409, `Grid "${gridId}" is generating; download it once it is done`);
  }

  const mediaStore = options?.mediaStore ?? getMediaStore();
  const plan = planGridZip(grid, include, mediaStore);
  for (const entry of plan.entries) {
    if (!(await mediaStore.exists(entry.key))) {
      throw new Error(`File "${entry.key}" of grid "${gridId}" is missing from the media store`);
    }
  }

  const archive = new ZipArchive({ store: true });
  const fill = async () => {
    for (const entry of plan.entries) {
      await appendEntry(archive, await mediaStore.get(entry.key), entry.name);
    }
    await appendEntry(archive, Buffer.from(JSON.stringify(plan.manifest, null, 2), "utf8"), "manifest.json");
    await archive.finalize();
  };
  fill().catch((error: unknown) => {
    // A file vanished after the check: end the stream with an error so the client sees a failed download
    console.error(`ZIP of grid ${gridId} failed while streaming:`, error);
    archive.destroy(error instanceof Error ? error : new Error(String(error)));
  });

  return {
    fileName: plan.fileName,
    manifest: plan.manifest,
    stream: Readable.toWeb(archive) as ReadableStream<Uint8Array>,
  };
}
