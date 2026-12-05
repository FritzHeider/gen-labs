import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { expect } from "vitest";
import { POST as generateRoute } from "@/app/api/grids/generate/route";
import { prisma, getGridById } from "@/lib/db";
import { GridStreamEvent, gridStreamManager, isTerminalGridEvent } from "@/lib/grids";

/** Helpers shared by the API tests that build grids through the real generate route and the stub. */

export const MEDIA_ROOT = path.join(process.cwd(), "public", "media");

export async function waitForTerminal(gridId: string, timeoutMs = 20000): Promise<GridStreamEvent[]> {
  if (!gridStreamManager.getHistory(gridId).some(isTerminalGridEvent)) {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timeout waiting for grid ${gridId} to finish`));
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
  return gridStreamManager.getHistory(gridId);
}

export function post(url: string, body?: unknown, raw?: string): Request {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
}

/** A completed 9-tile grid made by the real generate route against the provider stub. */
export async function makeCompletedGrid(projectId: string, extra: Record<string, unknown> = {}) {
  const res = await generateRoute(
    post("http://localhost:3000/api/grids/generate", {
      projectId,
      userPrompt: "Lighthouse keeper watching a storm roll in",
      ...extra,
    })
  );
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBe(201);
  const events = await waitForTerminal(json.gridId);
  expect(events.at(-1)?.type).toBe("grid_completed");
  return (await getGridById(json.gridId))!;
}

export function fileOf(url: string): string {
  return path.join(MEDIA_ROOT, url.replace(/^\/media\//, "").split("?")[0]);
}

export function readMedia(url: string): Promise<Buffer> {
  return fs.promises.readFile(fileOf(url));
}

export function frameRows(gridId: string) {
  return prisma.gridFrame.findMany({ where: { gridId }, orderBy: { frameIndex: "asc" } });
}

/** One pixel of a tile file, away from the darker centre block the stub draws. */
export async function tilePixel(url: string): Promise<number[]> {
  const { data } = await sharp(await readMedia(url))
    .extract({ left: 40, top: 40, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data];
}

export function distance(a: number[], b: number[]): number {
  return Math.max(...a.map((value, idx) => Math.abs(value - b[idx])));
}

/** Rows and file contents of a grid: what a request that only reads the grid must leave untouched. */
export async function stateOf(gridId: string) {
  const grid = await prisma.gridGeneration.findUnique({ where: { id: gridId } });
  const frames = await frameRows(gridId);
  const history = await prisma.gridActionHistory.findMany({ where: { gridId }, orderBy: { id: "asc" } });
  const dir = path.join(MEDIA_ROOT, "grids", gridId);
  const names = (await fs.promises.readdir(dir)).sort();
  const files: Record<string, string> = {};
  for (const name of names) {
    files[name] = (await fs.promises.readFile(path.join(dir, name))).toString("base64").slice(0, 4000);
  }
  return { grid, frames, history, files };
}

export async function removeGridMedia(gridIds: Iterable<string>): Promise<void> {
  for (const gridId of gridIds) {
    await fs.promises.rm(path.join(MEDIA_ROOT, "grids", gridId), { recursive: true, force: true });
  }
}
