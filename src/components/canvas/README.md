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

## BeforeAfterSlider & TileInspectorPanel (Task 9.2)

- **Clean Hover Toolbar (`grid-tile-toolbar-{n}`):** Per-tile action buttons (`grid-inspect-{n}`, `grid-before-after-{n}`, `grid-rig-{n}`, `grid-stage3d-{n}`, `grid-inpaint-{n}`, `grid-branch-{n}`, `grid-upscale-{n}`, `grid-preview-{n}`, `grid-transition-{n}`, `grid-comments-{n}`, and `grid-move-{n}`) live in a compact single-row hover / focus-within toolbar at the top-right (`opacity-0` at rest, revealed on hover, focus-within, or while a control on that tile is active), with `pointer-events-none` on empty overlay space and `pointer-events-auto` on buttons/select so it never blocks tile center drag-reorder or inline A/B wipe scrubbing. Pressing `M` on a focused tile opens `InpaintModal`; pressing `Space` opens `ThumbnailPreviewModal`.
- **A/B Wipe Comparator (`BeforeAfterSlider.tsx`):** Rendered inline inside a tile (`testIdPrefix="grid-ab-{n}"`) when `grid-before-after-{n}` is toggled on a tile with `previousImageUrl`, and inside `TileInspectorPanel` (`testIdPrefix="inspector-ab"` with `0% Before`, `50/50`, `100% After` presets). A tile with a current (not stale) 2K / 4K export gets the same `grid-before-after-{n}` button even without a `previousImageUrl`: it then wipes the tile (`Original`, left) against its best upscale (tier label, right; `grid-tile-upscale-image-{n}`). On a tile that offers both wipes the one button steps closed → previous vs current → tile vs upscale → closed (`data-comparison-kind` says which is showing), so the single-row toolbar gets no wider; in the inspector the same pair is offered, and when the tile has both a previous render and an upscale the `inspector-ab-kind-previous` / `inspector-ab-kind-upscale` toggle picks the pair. `planTileComparisons` in `src/lib/grids/tile-inspector.ts` decides which wipes a tile offers. Supports pointer dragging, range input (`{prefix}-range`), and keyboard arrows while isolating `data-no-tile-drag="true"` so dragging the wipe handle never initiates HTML5 tile drag-reorder.
- **Seed & Lens Inspector (`TileInspectorPanel.tsx`):** Opened from `grid-inspect-{n}` or pressing `I` on a focused tile (mutually exclusive with the other tile panels). Displays seed with copy button (`inspector-seed`, `inspector-copy-seed`), lens/camera (`inspector-lens`), focal length & aperture (`inspector-optics`), 3D spherical rig (`inspector-angles`), shot type (`inspector-shot-type`), director note, safe-zone notes, animatic motion cue, video handoff tags, generation prompt with copy button (`inspector-prompt`, `inspector-copy-prompt`), resolution (`inspector-resolution`), prev/next slot navigation (`inspector-prev`, `inspector-next`), and quick handoffs to Camera Rig, 3D Stage, Inpaint, Upscale, and Safe-Zone Preview (`inspector-open-preview`).

## Canvas Review Mode & ClientReviewDrawer (Task 9.6)

- **Canvas Review Mode (`grid-review-mode-toggle`):** Toggles `grid-review-mode-banner`, pauses HTML5 tile drag-reorder, renders spatial pin badges (`canvas-pin-{commentId}`) on all 9 tiles, and attaches click-capture overlays (`grid-review-overlay-{n}`) so clicking anywhere on a canvas tile drops a pin at `(posX, posY)` and opens `ClientReviewDrawer`.
- **Slide-Over Client Review Drawer (`ClientReviewDrawer.tsx`):** Opened from `grid-review-drawer-open`, a Review Mode tile click, or clicking an existing `canvas-pin-{commentId}`. Summarizes grid-wide approvals & unresolved pins (`computeGridReviewSummary`), provides a 1–9 slot switcher, per-frame approval toggles (`PATCH /api/frames/{frameId}/approval`), interactive spatial pin stage + composer (`POST /api/frames/{frameId}/comments`), grid-wide filterable comment feed (`all`, `unresolved`, `revision_needed`, `approved`, `pending`) with resolve/reopen and delete actions, and quick access to `ShareReviewModal` (`review-drawer-share-btn`).

## 1-Click Studio Exports & Coordinated Export Modals (Task 9.7)

- **1-Click Export Toolbar (`grid-quick-exports` in `GridCanvas.tsx`):** Provides instant 1-click downloads for `quick-export-pdf` (`POST /api/grids/[gridId]/export/pdf`), `quick-export-mp4` (`POST /api/grids/[gridId]/export/animatic`), `quick-export-edl` (`GET /api/grids/[gridId]/export/nle?format=edl`), and `quick-export-fcpxml` (`GET /api/grids/[gridId]/export/nle?format=fcpxml`) with inline busy feedback and `grid-quick-export-status` confirmation banner.
- **Coordinated Studio Modals (`ExportPdfModal.tsx` & `ExportAnimaticModal.tsx`):** Both render at `z-[55]`, support `Escape` & backdrop dismissal when idle, share client export helpers from `src/lib/grids/export-studio.ts`, and include `export-tab-pdf` / `export-tab-animatic` tab switching. `ExportPdfModal` adds `export-pdf-summary` plus 1-click `.EDL` / `.FCPXML` / `MP4` shortcuts; `ExportAnimaticModal` adds a 24fps NLE clip & timecode preview table (`animatic-nle-preview`), live `.EDL` / `.FCPXML` source inspection (`animatic-nle-inspect-edl`, `animatic-nle-inspect-fcpxml`, `animatic-nle-raw-preview`, `animatic-nle-copy`), and a 1-click `PDF` button (`animatic-export-pdf-submit`).
