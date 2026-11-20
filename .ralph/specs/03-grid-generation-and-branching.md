# SPEC 03: Progressive Streaming, 3D Camera Controls, Inpainting & Pinboard

## 1. Progressive SSE 3×3 Grid Generation (`POST /api/grids/generate` + `GET /api/grids/[gridId]/stream`)
- `POST /api/grids/generate` immediately creates the `GridGeneration` record (`status: "generating"`), runs Engine 1 (`V2 Grid Visual Director`) to store the 9 structured frame plans, and returns `{ gridId, streamUrl }`.
- Background worker executes all 9 tile generations concurrently (or anchors `anchorSlot`), pushing SSE events (`tile_completed`, `composite_ready`, `grid_completed`) as each frame finishes so the UI renders tiles progressively in real time.

## 2. Interactive 3D Spatial Camera Controls (`POST /api/grids/[gridId]/frames/[frameIndex]/regenerate`)
- Accepts `{ cameraAdjustment?, cameraAzimuthDeg?, cameraElevationDeg?, focalLengthMm?, aperture?, seed?, lockSeed?, customPromptOverride? }`.
- Saves current 9-frame snapshot into `GridActionHistory` before mutating so `Cmd+Z` / Undo can restore any prior state.
- Translates 3D spherical coordinates (`azimuth` `-180°..+180°`, `elevation` `-45°..+85°`, `focalLengthMm` `14..135`) directly into Engine 1's regeneration prompt and updates `GridFrame.previousImageUrl` so the A/B Split-Screen Comparator can wipe between old and new renders.

## 3. Brush-Masked Regional Inpainting (`POST /api/grids/[gridId]/frames/[frameIndex]/inpaint`)
- Accepts `{ maskDataUrl: string, editPrompt: string, maskBlurPx?: number }`.
- Saves pre-edit snapshot to `GridActionHistory`.
- Composites the binary mask via `sharp` to exact tile dimensions and invokes `ImageProvider.inpaintTile(...)` (Flux-Fill / ControlNet Inpaint) with locked `global_style_anchor`.
- Updates `GridFrame.imageUrl` + `previousImageUrl`, increments `version`, and re-stitches `compositeGridUrl`.

## 4. "Best-Of" Pinboard Grid Synthesizer (`POST /api/projects/[projectId]/pinboard-grid`)
- Accepts `{ title?: string, sourceFrameIds: string[] }` (1 to 9 frames selected across any grids in the project).
- Copies/adapts the selected frames into slots `1..N`, fills any remaining slots (`N+1..9`) via Engine 1 using the shared visual context, and creates a unified master 3×3 `GridGeneration`.
