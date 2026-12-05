# Canvas Components

## CameraRigPanel

Opened from the camera button on a tile of a completed grid (`GridCanvas`). Sends only the fields the
user changed to `POST /api/grids/{gridId}/frames/{frameIndex}/regenerate` together with
`expectedFrameId`; with nothing changed it re-rolls the tile with a new seed. The answer is applied
like a reorder (`onLayoutChange` + `recordAction`), so Undo / Redo and the history list cover it. An
API error is shown inside the panel and the tile keeps its picture. A tile that has a
`previousImageUrl` gets a Before / After toggle.

## BranchPanel

Opened from the branch button on a tile of a completed grid, or with `B` on a focused tile; the
camera rig, inpaint and branch panels are exclusive. It takes an optional "what to explore" text and
the anchor slot of the new grid. `GridCanvas` calls its `onBranch` prop with the request plus
`expectedFrameId`; the page posts it to `POST /api/grids/{gridId}/frames/{frameIndex}/branch` and,
on 201, shows the child grid and follows its stream. An API error is shown inside the panel and the
current grid stays. Branching is not an undoable action: it changes nothing in the current grid.

The lineage bar above the canvas (`data-testid="grid-lineage"`, in `src/app/page.tsx`) shows "Branched
from slot N of …" with an "Open parent" button for a child grid, and one chip per branch for a parent.


## UpscalePanel

"Upscale / Export" for one tile. Opened with the tile's upscale button (`grid-upscale-{n}`) or `U` on a focused tile; only one of the five tile panels (camera rig, inpaint, branch, upscale, transition: see `src/components/video/README.md`) is open at a time.

- Controls: tier buttons with the target pixel size (`upscale-tier-1K|2K|4K`), format (`upscale-format`), face restoration (`upscale-face-enhance`), apply (`upscale-apply`).
- The panel talks to `/api/frames/{frameId}/upscale` itself. It does not lock the grid, because an export does not change it.
- The tile's stored exports are listed (`upscale-item-{id}`) with a download link each (`upscale-download-{id}`); one made from an earlier picture of the tile carries a "stale" badge (`upscale-stale-{id}`). An API error is shown in the panel (`upscale-error`).
- "Depth & Cutout" section (`depth-cutout-section`): checkboxes `depth-cutout-depth` / `depth-cutout-cutout` (both on), button `depth-cutout-apply`, error `depth-cutout-error`. It talks to `/api/frames/{frameId}/depth-and-cutout` itself and loads the tile's current state when the panel opens. Results show as previews (`depth-preview`, `cutout-preview` on a checkerboard so transparency is visible) with download links (`depth-download`, `cutout-download`). When one output fails, the other is still shown next to the error.
- A tile whose current picture has a depth map or cutout shows a badge `grid-derived-badge-{n}` ("D", "C" or "D+C"). The badge is computed against the tile's picture, so it disappears as soon as the tile is regenerated or inpainted and returns after a restore.
- A tile with a current export shows its best tier as a badge (`grid-upscale-badge-{n}`). The toolbar's ZIP link (`grid-download-zip`) downloads `include=best` and is inactive until the grid is completed.
