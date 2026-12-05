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

