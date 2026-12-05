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
