# Grid services

| File | What it does |
| --- | --- |
| `grid-generator.ts` | Plans a grid with the Grid Director and renders its 9 tiles (SSE events through `grid-events.ts`). |
| `grid-history.ts` | Reorder, restore and history list. `applyLayout` is the one place a completed grid's frames change: it re-stitches the contact sheet and writes the history entry in one transaction. |
| `frame-regenerate.ts` | Task 4.1: re-renders one tile with camera rig values or a new seed. |
| `frame-inpaint.ts` | Task 4.2: repaints a brush-masked region of one tile. |
| `grid-branching.ts` | Task 4.3: branch a grid from one frame, build a pinboard grid, list a project's grids. |
| `image-source.ts` | Loads `data:`, `/media/` and public `https:` assets (SSRF guard, size limit). |
| `grid-lock.ts` | Serialises changes per grid inside one process. |

## Changing one tile of a completed grid

Both single-tile services follow the same steps: `withGridLock` → `loadEditableGrid` → build the new
tile → save it under a new key `grids/{gridId}/frame_{frameId}_{hex12}.webp` (tile files are never
overwritten; history snapshots point at the old ones) → `applyLayout` with an action type
(`regenerate_tile`, `inpaint_tile`) → delete the new file if the commit fails.

## Inpainting (`frame-inpaint.ts`)

`POST /api/grids/{gridId}/frames/{frameIndex}/inpaint` with
`{ maskDataUrl, editPrompt, maskBlurPx?, seed?, expectedFrameId? }`.

- Mask: a PNG data URL, at most 8 MB, each side 8–4096 px, stretched to the tile when the sizes
  differ. A PNG with transparency is read by alpha (painted = opaque); a fully opaque PNG by
  luminance (white = edit). A pixel is edited when its weight is 128 or more after scaling.
- The image provider gets the stored tile and the mask as PNGs at tile size (white = repaint).
  `maskBlurPx` (default 4) softens that copy of the mask only.
- The server takes the masked pixels from the provider's picture and every other pixel from the
  stored tile, and stores the result as lossless WebP. Pixels outside the mask therefore decode to
  the same values as before, whatever the provider returned. Edited tiles are larger files than the
  q92 tiles grid generation writes.
- The grid LUT is not applied again (the stored tile is already graded). The frame's prompt, seed and
  camera values are unchanged; only `imageUrl`, `previousImageUrl` and `version` move.
- Refusals: 400 slot / body / mask, 404 unknown grid, 409 grid not completed or generating / slot
  holds another frame / stored tile unreadable, 502 providers failed or returned an unusable
  picture, 503 no image provider configured.

## Branching and the pinboard (`grid-branching.ts`)

Both start a **new** grid and only read their sources. Pictures taken from another grid are copied
under the new grid's own keys, so a later regenerate, inpaint or delete of a source never changes
the new grid.

`POST /api/grids/{gridId}/frames/{frameIndex}/branch` with `{ userPrompt?, anchorSlot?,
workflowPreset?, expectedFrameId? }` (an empty body is allowed) answers 201 with `gridId` and
`streamUrl` once the Grid Director has planned the child.

- The source tile is copied byte for byte to `grids/{childId}/frame_{anchorSlot}.webp`, is the
  child's `referenceImageUrl`, and is not LUT-graded again. Its frame keeps the source frame's shot
  definition. The slot cannot be regenerated (as any reference slot).
- The child inherits aspect ratio, LUT, preset (with the custom preset) and asset tokens. A body
  `workflowPreset` (built-in only) replaces the preset.
- The director gets the tile as an inline JPEG, the source frame's definition and the parent's
  style anchor (`*** SPECIAL MODE: BRANCHED IDEATION ***`). The 8 other tiles are rendered from its
  text prompts; no image-conditioned model is used.
- The plan is made before any record is written. If storing the anchor tile fails afterwards, the
  child row and its files are removed.
- Refusals: 400 slot / body, 404 unknown grid, 409 parent not completed or generating / slot holds
  another frame / source tile unreadable / the parent's custom preset is gone, 502 director failed,
  503 no LLM or image provider configured.

`POST /api/projects/{projectId}/pinboard-grid` with `{ sourceFrameIds, title?, aspectRatio? }`
(1 to 9 distinct frame ids of completed grids of that project) answers 201 the same way.

- Picks fill slots 1..N in the order given. A picture of the target tile size is copied byte for
  byte; another size is cover-fitted and stored as WebP q92 (`pinned[].resized`).
- Aspect ratio: the body's, else the first pick's grid. LUT: the sources' shared one, else Natural.
- 9 picks: no AI provider is called. Fewer: one director call (`*** SPECIAL MODE: PINBOARD
  BEST-OF GRID ***`) plans slots N+1..9 and the worker renders them.
- Refusals: 400 body, 404 unknown project or a frame id that is unknown or of another project
  (same text for both), 409 source grid not completed / picture unreadable, 502, 503.

The worker (`startGridTileGeneration`) keeps every frame that already has an `imageUrl` exactly as
stored and still reports `tile_started` / `tile_completed` for it, so each stream carries 9 of each.

`GET /api/projects/{projectId}/grids` lists the project's grids newest first with their 9 tiles,
`parentGridId`, `branchedFromSlot` and `childCount`.

## Upscale exports (`frame-upscale.ts`, `upscale-plan.ts`)

`POST /api/frames/{frameId}/upscale` with `{ resolutionTier: "1K" | "2K" | "4K", format?: "png" | "jpg" | "webp", faceEnhance?: boolean }` makes a high-resolution export of one tile. `GET` on the same path lists the frame's exports, newest first.

- An export is a separate file and an `UpscaledAsset` row. The tile, its grid, the history and the contact sheet are not changed, and the grid's lock is not held. Requests for one frame run one after the other (`withFrameExportLock`).
- Size: the long edge is 1920 / 2560 / 3840 px; the short edge follows the tile's own aspect ratio, rounded to an even number (16:9 gives 1920×1080, 2560×1440, 3840×2160).
- A *render* is "this tile picture, this tier, this face setting". Its first request asks the Upscale Director (Engine 2) for prompts and strengths (denoise clamped to 0.20–0.45, ControlNet weight to 0.80–1.00), sends the tile to the upscale model with a whole factor of 1–4, scales the answer to the exact size and stores a lossless WebP master at `upscales/{frameId}/{renderId}/master.webp`.
- Each format is encoded from the master in one pass with EXIF and XMP metadata (prompt, shot type, lens, focal length, aperture, azimuth, elevation, seed, tier, provider, model): PNG at 16 bits per channel, JPEG q95 4:4:4, WebP q95. The master itself is 8-bit, so the PNG's extra bits add no detail.
- The same request again answers 200 with `reused: true`. Another format of a stored render answers 201 without calling a provider.
- `stale`: an export is stale when the tile no longer shows the picture it was made from (regenerate, inpaint). Restoring the old picture from history makes it current again. Exports stay with their frame through a reorder.
- Face restoration: Replicate's real-esrgan gets `face_enhance`. Fal's clarity-upscaler has no such input; there the setting acts only through the director's prompt and denoise strength.
- Errors: 400 bad body, 404 unknown frame, 409 no picture or grid generating, 502 director or image providers failed, 503 nothing configured. A failed request leaves no file and no row.
- Stale exports and their masters are never deleted; there is no DELETE route yet.

## ZIP download (`grid-download.ts`)

`GET /api/grids/{gridId}/download-zip?include=best|tiles|upscales` (default `best`) streams one archive.

- `best`: per slot the best current upscale (highest tier, then PNG, WebP, JPEG, then newest), else the tile file, followed by the tile's current depth map and cutout when they exist (manifest source `depth` / `cutout`). `tiles`: the 9 tile files. `upscales`: every current upscale.
- Names: `{slot, 2 digits}_{shot type}_{tier or "tile"}[_face].{ext}`, `{slot}_{shot type}_depth.png` / `_cutout.png`, plus `contact_sheet.webp` and `manifest.json` (grid id, prompt, aspect ratio, and per file: slot, frame id, source, tier, format, size, face flag, prompt).
- Entries are stored uncompressed with `archiver` and read from storage one at a time. Every file is checked to exist before the first byte is sent, so a missing file is a 500 JSON answer, not a cut-off archive.
- Errors: 400 unknown `include`, 404 unknown grid, 409 grid generating, no tile picture, or (`upscales`) no current upscale.

## Depth map and cutout (`frame-derived.ts`, `derived-plan.ts`)

`POST /api/frames/{frameId}/depth-and-cutout` with an optional body `{ outputs?: ("depth" | "cutout")[] }` (default both) makes the tile's depth map and its transparent subject cutout. `GET` on the same path returns what the tile's current picture has.

- Files: `derived/{frameId}/{sourceKey}/depth.png` and `cutout.png`, each with a small `.json` beside it (size, provider, model, and for depth the provider picture's bit depth). `sourceKey` is the first 12 hex digits of SHA-256 of the tile's `imageUrl`, so the files belong to one picture of one frame.
- `GridFrame.depthMapUrl` / `cutoutImageUrl` hold the URLs for the picture the frame shows now, or null. `applyLayout` keeps this true for every layout change: a frame that keeps its picture keeps its values (reorder); a frame whose picture changes gets the files stored for that picture, else null (regenerate and inpaint clear them, a history restore finds the old files again). The values in a history snapshot are not used.
- Depth map: the provider picture is converted to one grey channel, stretched so its darkest and brightest value become 0 and 65535, resized to the tile's size if needed, and written as a 16-bit greyscale PNG. The provider's polarity is kept. The file is 16-bit; the precision is the provider's, reported as `sourceBitDepth` (8 means 256 levels). A colour-mapped or flat picture is refused (502).
- Cutout: must have an alpha channel with some transparent and some visible pixels (else 502); stored as 8-bit RGBA PNG at the tile's size.
- An output already stored for the current picture is not made again (200 `reused: true` when nothing was made, 201 otherwise). The two provider calls run in parallel. If one fails and the other is stored, the answer is 502 with `error`, `failedOutput` and the stored output; a retry makes only the missing one.
- Locks: requests for one frame run one after the other (`withFrameExportLock`). The providers are called without the grid lock; the frame row is then written under `withGridLock`, which checks the tile still shows the same picture (409 if not; the files stay and are found if that picture is restored). No history entry is written and `version` does not change. Order is always frame-export lock, then grid lock.
- Errors: 400 bad body, 404 unknown frame, 409 grid generating / no picture / picture changed, 422 tile unreadable, 502 providers failed or returned an unusable picture, 503 no provider configured. If the row write fails, the files written by the request are removed.
- Not done: no `force` option to make an output again, no DELETE, and files of earlier pictures or deleted frames are never removed.
