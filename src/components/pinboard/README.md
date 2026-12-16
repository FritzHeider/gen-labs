# Pinboard & Branching Tree Components

## PinboardPanel

Interactive Parent/Child Branching Tree + "Best-Of" Pinboard Aggregator (`GET /api/projects/{projectId}/grids`).

- **Tree & List Views (`pinboard-view-tree` / `pinboard-view-list`):** Uses `buildBranchingTree` and `flattenBranchTree` (`src/lib/grids/branching-tree.ts`) to render multi-generation parent/child hierarchy with indentation, `Slot #N` branch badges, active-path highlighting, node collapse/expand (`tree-toggle-{gridId}`), and Expand All / Collapse All controls.
- **Ordered Pinned Sequence Tray (`pinboard-tray`):** Clicking any completed grid's tiles pins/unpins up to 9 frames across parent and branch grids. The tray displays each pinned frame in order with Move Left (`pinboard-tray-left-{frameId}`), Move Right (`pinboard-tray-right-{frameId}`), Remove (`pinboard-tray-remove-{frameId}`), and Clear (`pinboard-clear`).
- **Best-Of Synthesis:** Includes optional title (`pinboard-title`) and target aspect ratio selector (`pinboard-aspect-select`). "Create Best-Of Grid" (`pinboard-create`) calls `onCreate({ sourceFrameIds, title?, aspectRatio? })`; `src/app/page.tsx` posts to `POST /api/projects/{projectId}/pinboard-grid` and streams the new grid onto the canvas.
- **"Open" (`project-grid-open-{gridId}`):** Loads any stored grid onto the canvas (`openGrid` in `src/app/page.tsx`).
