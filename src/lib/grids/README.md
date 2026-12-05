# Grid services

| File | What it does |
| --- | --- |
| `grid-generator.ts` | Plans a grid with the Grid Director and renders its 9 tiles (SSE events through `grid-events.ts`). |
| `grid-history.ts` | Reorder, restore and history list. `applyLayout` is the one place a completed grid's frames change: it re-stitches the contact sheet and writes the history entry in one transaction. |
| `frame-regenerate.ts` | Task 4.1: re-renders one tile with camera rig values or a new seed. |
| `frame-inpaint.ts` | Task 4.2: repaints a brush-masked region of one tile. |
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
