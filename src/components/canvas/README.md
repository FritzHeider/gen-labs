# Canvas Components

## CameraRigPanel

Opened from the camera button on a tile of a completed grid (`GridCanvas`). Sends only the fields the
user changed to `POST /api/grids/{gridId}/frames/{frameIndex}/regenerate` together with
`expectedFrameId`; with nothing changed it re-rolls the tile with a new seed. The answer is applied
like a reorder (`onLayoutChange` + `recordAction`), so Undo / Redo and the history list cover it. An
API error is shown inside the panel and the tile keeps its picture. A tile that has a
`previousImageUrl` gets a Before / After toggle.

