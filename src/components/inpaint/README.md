# Inpaint Components

## InpaintModal (Task 9.4)

Opened from the brush button (`grid-inpaint-{n}`), pressing `M` on a focused tile, or clicking `inspector-open-inpaint` in `TileInspectorPanel`.

- **Left Pane — HTML5 Brush-Mask Canvas:**
  - Paint / Erase / Invert Mask / Clear over a 1:1 pixel-aligned canvas matching the tile's natural resolution, with a live proportional circular brush cursor preview (`inpaint-brush-cursor`).
  - Adjustable brush size (`4–200px`, slider + quick presets), edge softness (`maskBlurPx`, `0–64px`), optional numeric seed (`0–2147483647`), edit prompt, and coverage readout (`inpaint-coverage`).
  - Mask inversion (`invertMaskRgba` in `src/lib/grids/inpaint-mask.ts`) swaps masked (`alpha >= 128`) and unmasked (`alpha < 128`) pixels into opaque white `#ffffff` or transparent `[0, 0, 0, 0]`, keeping `readMaskWeights` parity across partial and 100%-white masks.
  - Submits `{ maskDataUrl, editPrompt, maskBlurPx, seed?, expectedFrameId }` to `POST /api/grids/{gridId}/frames/{frameIndex}/inpaint` via `GridCanvas.applyInpaint`, preserving Undo/Redo (`Cmd/Ctrl+Z`) and A/B wipe history.
- **Right Pane — Cutout & 2.5D Depth Inspector:**
  - Loads and extracts 16-bit grayscale depth maps & BRIA-RMBG RGBA transparent cutouts via `GET`/`POST /api/frames/{frameId}/depth-and-cutout`, updating `GridCanvas` derived badges (`D`, `C`, `D+C`) on completion.
  - **2.5D Depth-Parallax Preview (`inpaint-parallax-stage`):** Inverse-mapped bilinear pixel displacement (`displaceRgbaByDepth`) driven by pointer tilt, intensity slider (`0–32px`), reset button, and `requestAnimationFrame` Auto-Orbit toggle, plus raw 16-bit depth map preview & download.
  - **1-Click Cutout Download (`inpaint-cutout-oneclick`):** Checkerboard preview (`inpaint-cutout-preview`) and 1-click extract-and-download flow for the transparent PNG cutout.

## MaskBrushPanel

Legacy inline brush panel retained for reference/compatibility; `GridCanvas` renders `InpaintModal`.
