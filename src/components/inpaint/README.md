# Inpaint Components

## MaskBrushPanel

Opened from the brush button on a tile of a completed grid (`GridCanvas`); opening it closes the
camera rig panel and the other way round. It shows the tile with a canvas over it whose backing size
is the tile's own pixel size, so a stroke covers exactly the tile pixels the server will let change.

- Paint / Erase with mouse, touch or pen; brush size 4–200 px (tile pixels); Clear.
- Edge softness (`maskBlurPx`, 0–64) softens only the mask the image model sees.
- "Apply Inpaint" is enabled once something is painted and the prompt is not empty.
- The mask is exported with `canvas.toDataURL("image/png")`: opaque white where painted, transparent elsewhere.
  The stroke colour (`mask-stroke.ts`) is white on purpose: a mask painted over the whole tile has no
  transparent pixel, and the API then reads it by luminance (white = edit). The translucent look and the
  rose outline come from the canvas CSS only.

`GridCanvas` sends `{ maskDataUrl, editPrompt, maskBlurPx, expectedFrameId }` to
`POST /api/grids/{gridId}/frames/{frameIndex}/inpaint` and applies the answer like a reorder
(`onLayoutChange` + `recordAction`), so Undo / Redo, the history list and the Before / After toggle
cover it. An API error is shown inside the panel and the strokes and prompt stay. After a successful
edit the panel starts again on the new picture with an empty mask.
